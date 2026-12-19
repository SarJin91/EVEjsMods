"use strict";

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { METERS_PER_LIGHT_YEAR, generateGalaxy } = require("../lib/generator");
const { approveSeason } = require("../lib/season");
const { readUniverse } = require("../lib/universe");

const MOD_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(MOD_DIR, "..", "..");
const SERVER_SRC = path.join(REPO_ROOT, "server", "src");
const PYTHON27_CANDIDATES = Object.freeze([
  process.env.CREATE_NEW_EDEN_PYTHON27,
  path.join(REPO_ROOT, "tools", ".elysian-suite", "runtime", "python27", "python.exe"),
  "python2.7",
  "python2",
].filter((candidate) => typeof candidate === "string" && candidate !== ""));

const SYSTEM_BASE = 30000000;
const ORIGIN_ID = 36000001;
const ORIGIN_GATE_BASE = 51990001;
const APPROVED_AT = "2026-12-17T10:00:00.000Z";
const SCHOOL_RACES = Object.freeze({ 31: 4, 32: 4, 33: 2, 34: 2, 35: 1, 36: 1, 37: 8, 38: 8 });

let small = null;

function smallGalaxy() {
  if (small === null) {
    const { universe } = readUniverse();
    small = { universe, galaxy: generateGalaxy({ seed: "alpha", params: { systemsPerFaction: 40 }, universe }).galaxy };
  }
  return small;
}

const approveSmallGalaxy = (file) => approveSeason({ file, ...smallGalaxy(), approvedAt: APPROVED_AT });

function findPython27() {
  for (const candidate of PYTHON27_CANDIDATES) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
    const probe = childProcess.spawnSync(candidate, ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
      { encoding: "utf8", timeout: 10000 });
    if (!probe.error && probe.status === 0 && probe.stdout.trim() === "2.7") return candidate;
  }
  return null;
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `create-new-eden-${label}-`));
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function gateRow(itemID, system, destinationID, destination) {
  return { itemID, typeID: 16, solarSystemID: system, itemName: `Stargate (S${destination - SYSTEM_BASE})`,
    position: { x: itemID % 1000, y: 0, z: 0 }, radius: 100, destinationID, destinationSolarSystemID: destination,
    destinationName: `Stargate (S${system - SYSTEM_BASE})` };
}

// Static tables of the server in their EveJS shape, made from the game data of the mod. The last gate pairs are invented.
function serverTables(universe) {
  const source = { buildNumber: universe.sdeBuild };
  const row = (id, name, position, security, factionID = null) => ({ solarSystemID: id, solarSystemName: name, security,
    factionID, regionID: 10000001, constellationID: 20000001, position });
  const solarSystems = universe.systems.map(({ id, name, x, y, z, security, factionId }) => row(id, name,
    { x: x * METERS_PER_LIGHT_YEAR, y: y * METERS_PER_LIGHT_YEAR, z: z * METERS_PER_LIGHT_YEAR }, security, factionId))
    .concat(universe.pochven.systems.map(({ id, name }) => row(id, name, { x: id, y: 0, z: 0 }, -1, 500026)),
      [row(ORIGIN_ID, "Origin", { x: 1, y: 1, z: 1 }, 0)],
      [row(universe.zarzakh.id, universe.zarzakh.name, { x: 2, y: 2, z: 2 }, -1, 500029)]);
  const gates = universe.systems.flatMap((system) => system.gates.map((gate) => ({ gate, system: system.id })));
  const half = Math.floor(gates.length / 2);
  const pair = (left, right) => [gateRow(left.gate, left.system, right.gate, right.system),
    gateRow(right.gate, right.system, left.gate, left.system)];
  const stargates = gates.slice(0, half).flatMap((left, index) => pair(left, gates[half + index]))
    .concat(universe.zarzakh.gates.flatMap((gate, index) => pair({ gate, system: universe.zarzakh.id },
      { gate: ORIGIN_GATE_BASE + index, system: ORIGIN_ID })));
  const stations = universe.systems.filter((system) => system.stations > 0).flatMap((system) => [2, 1].map((number) => ({
    stationID: 60000000 + (system.id - SYSTEM_BASE) * 10 + number, stationName: `${system.name} ${number}`,
    solarSystemID: system.id, security: system.security })));
  const classOf = (security) => (security >= 0.45 ? 7 : security >= 0 ? 8 : 9);
  const systemsByClass = { 7: [], 8: [], 9: [], 1: [31000001], 25: universe.pochven.systems.map((system) => system.id) };
  for (const system of universe.systems) systemsByClass[classOf(system.security)].push(system.id);
  const { stationID } = stations.at(-1);
  const schools = Object.fromEntries(Object.entries(SCHOOL_RACES).map(([id, raceID]) => [id, { schoolID: Number(id), raceID,
    corporationID: 1000100 + Number(id), stationID, homeStationID: stationID, solarSystemID: stations.at(-1).solarSystemID,
    starterSystemID: stations.at(-1).solarSystemID, careerAgents: [] }]));
  return { characterCreationSchools: { source, count: Object.keys(schools).length, schools },
    solarSystems: { source, count: solarSystems.length, solarSystems },
    stargates: { source, count: stargates.length, stargates }, stations: { source, count: stations.length, stations },
    explorationAuthority: { source, wormholeAuthority: { version: 1, systemsByClass } } };
}

module.exports = { MOD_DIR, REPO_ROOT, SERVER_SRC, APPROVED_AT, SCHOOL_RACES, tempDir, removeDir, findPython27, smallGalaxy,
  approveSmallGalaxy, serverTables };
