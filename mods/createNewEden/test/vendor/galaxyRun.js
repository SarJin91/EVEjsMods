"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { CONTRACT_KEY } = require("../../lib/contract");
const { METERS_PER_LIGHT_YEAR } = require("../../lib/generator");
const { readUniverse } = require("../../lib/universe");
const { SCHOOL_RACES, SERVER_SRC, serverTables } = require("../helpers");

process.env.CREATE_NEW_EDEN_NO_INSTALL = "1";
const { install } = require("../../loader");

const dataDir = process.env.EVEJS_GAMESTORE_DATA_DIR;
const TABLES = ["solarSystems", "stations", "stargates", "explorationAuthority", "characterCreationSchools"];
const fileOf = (name) => path.join(dataDir, name, "data.json");
if (!fs.existsSync(dataDir)) {
  for (const [name, table] of Object.entries(serverTables(readUniverse().universe))) {
    fs.mkdirSync(path.dirname(fileOf(name)), { recursive: true });
    fs.writeFileSync(fileOf(name), JSON.stringify(table));
  }
}
const digest = () => createHash("sha256").update(TABLES.map((name) => fs.readFileSync(fileOf(name), "utf8")).join())
  .digest("hex");
const filesBefore = digest();

const native = {};
const load = Module._load;
Module._load = function captureReferenceReaders(request) {
  const loaded = load.apply(this, arguments);
  if (/referenceData(\.js)?$/.test(request) && !native.table) native.table = loaded.readStaticTable;
  return loaded;
};

const env = { ...process.env, EVEJS_CREATE_NEW_EDEN_ENABLED: "1", EVEJS_CREATE_NEW_EDEN_GALAXY_ENABLED: "1" };
delete env.CREATE_NEW_EDEN_NO_INSTALL;
const logs = [];
const globalObj = {};
const installed = install({ globalObj, env, logger: { log: (line) => logs.push(line), logError: (line) => logs.push(line) } });
const contractBeforeRead = CONTRACT_KEY in globalObj;

const worldData = require(path.join(SERVER_SRC, "space", "worldData.js"));
const reference = require(path.join(SERVER_SRC, "services", "_shared", "referenceData.js"));
const { getSystemSecurityClass } = require(path.join(SERVER_SRC, "space", "runtime", "systemSecurityBand.js"));
const exploration = require(path.join(SERVER_SRC, "services", "exploration", "explorationAuthority.js"));
const { NEW_CHARACTER_START_OVERRIDE } = require(path.join(SERVER_SRC, "services", "_shared",
  "newCharacterStartOverride.js"));
const { resolveSchoolHQStationID } = require(path.join(SERVER_SRC, "services", "character", "homeStationRuntime.js"));

const season = JSON.parse(fs.readFileSync(path.join(process.env.EVEJS_DATA_ROOT, "mods", "createNewEden", "galaxy.json"),
  "utf8"));
const galaxy = new Map(season.systems.map((system) => [system.id, system]));
const pochven = new Map(season.pochven.map((system) => [system.id, system]));
const BAND = { coreNull: 0, innerLow: 1, high: 2, outerLow: 1, outerNull: 0 };

function gateProblems() {
  const { zarzakh } = season;
  const zarzakhLinks = zarzakh ? zarzakh.links.map(({ gate, system, systemGate }) => ({ a: zarzakh.id, b: system,
    gateA: gate, gateB: systemGate })) : [];
  const expected = new Map([...season.links, ...zarzakhLinks].flatMap(({ a, b, gateA, gateB }) => [[gateA, [a, gateB, b]],
    [gateB, [b, gateA, a]]]));
  const linked = new Set([...galaxy.keys(), ...(zarzakh ? [zarzakh.id] : [])]);
  let wrong = 0;
  let seen = 0;
  for (const id of linked) {
    for (const gate of worldData.getStargatesForSystem(id)) {
      seen += 1;
      const back = worldData.getStargateByID(gate.destinationID);
      const [system, partner, target] = expected.get(gate.itemID) || [];
      const good = system === id && gate.destinationID === partner && gate.destinationSolarSystemID === target && back
        && back.solarSystemID === target && back.destinationID === gate.itemID && linked.has(target)
        && gate.itemName === `Stargate (${worldData.getSolarSystemByID(target).solarSystemName})`;
      if (!good) wrong += 1;
    }
  }
  if (zarzakh) {
    wrong += reference.readStaticRows("stargates").filter((row) => row.destinationSolarSystemID === zarzakh.id
      && !galaxy.has(row.solarSystemID)).length;
  }
  return { wrong, missing: expected.size - seen };
}

function systemProblems() {
  return [...galaxy.values()].filter((system) => {
    const row = worldData.getSolarSystemByID(system.id);
    return getSystemSecurityClass(row) !== BAND[system.zone] || row.security !== system.security
      || row.factionID !== system.factionId || row.position.x !== system.x || row.position.z !== system.z
      || worldData.getStationsForSystem(system.id).some((station) => station.security !== system.security);
  }).length;
}

function nearestOutside() {
  const rows = reference.readStaticRows("solarSystems");
  const isInside = (row) => galaxy.has(row.solarSystemID) || pochven.has(row.solarSystemID)
    || row.solarSystemID === zarzakhId;
  const outside = rows.filter((row) => !isInside(row));
  return Math.min(...rows.filter(isInside).map(({ position }) => Math.min(...outside.map((row) => Math.hypot(
    row.position.x - position.x, row.position.y - position.y, row.position.z - position.z))))) / METERS_PER_LIGHT_YEAR;
}

function wormholes() {
  const { systemsByClass } = exploration.getWormholeAuthorityPayload();
  const kinds = { 7: ["high"], 8: ["innerLow", "outerLow"], 9: ["coreNull", "outerNull"] };
  return { wrong: Object.entries(kinds).flatMap(([key, zones]) => systemsByClass[key]
    .filter((id) => !galaxy.has(id) || !zones.includes(galaxy.get(id).zone) || galaxy.get(id).capital)).length,
  open: systemsByClass[7].length + systemsByClass[8].length + systemsByClass[9].length,
  others: Object.keys(systemsByClass).filter((key) => ![7, 8, 9].includes(Number(key))).every((key) => systemsByClass[key]
    === native.table("explorationAuthority").wormholeAuthority.systemsByClass[key]) };
}

const UNKNOWN_SCHOOL = 11;
const homeOf = (schoolID, raceID) => {
  const station = worldData.getStationByID(resolveSchoolHQStationID({ schoolID, raceID, corporationID: 1000044 }));
  return station ? station.solarSystemID : null;
};

function sharedRows() {
  return TABLES.slice(0, 3).every((name) => {
    const rows = reference.readStaticRows(name);
    return rows === reference.readStaticTable(name)[name] && rows === reference.readStaticRows(name);
  }) && reference.readStaticRows("characterCreationSchools") === reference.readStaticRows("characterCreationSchools");
}

const zarzakhId = season.zarzakh ? season.zarzakh.id : null;
const outsideGates = (table) => table.stargates.filter((row) => !galaxy.has(row.solarSystemID)
  && row.solarSystemID !== zarzakhId && row.destinationSolarSystemID !== zarzakhId);
const first = { gates: gateProblems(), systems: systemProblems(), wormholes: wormholes(), nearestOutside: nearestOutside() };
const outsideSame = JSON.stringify(outsideGates(reference.readStaticTable("stargates")))
  === JSON.stringify(outsideGates(native.table("stargates")));
reference.clearReferenceCache("solarSystems");
const reloaded = reference.readStaticRows("solarSystems").filter((row) => galaxy.has(row.solarSystemID)
  && row.security !== galaxy.get(row.solarSystemID).security).length;
const contract = globalObj[CONTRACT_KEY];
if (installed.ok && installed.ctx.galaxy) installed.ctx.galaxy.announce();
console.log(`RESULT:${JSON.stringify({ installed: installed.reason, logs, contractBeforeRead,
  contract: contract ? { status: contract.status(), frozen: Object.isFrozen(contract.season().systems[0]), links: contract.links().length,
    inside: contract.isInGalaxy(season.systems[0].id), outside: contract.isInGalaxy(36000001) } : null,
  ...first, outsideSame, reloaded, start: { ...NEW_CHARACTER_START_OVERRIDE }, sharedRows: sharedRows(),
  homes: Object.entries(SCHOOL_RACES).map(([school, race]) => [race, homeOf(Number(school), race)]),
  unknownHomes: [1, 2, 4, 8].map((race) => homeOf(UNKNOWN_SCHOOL, race)),
  client: installed.ok ? { ok: installed.ctx.client.ok, reason: installed.ctx.client.reason || null } : null,
  filesUntouched: digest() === filesBefore,
  rowsUntouched: native.table("solarSystems").solarSystems.filter((row) => galaxy.has(row.solarSystemID)
    && row.position.x === galaxy.get(row.solarSystemID).x).length === 0 })}`);
