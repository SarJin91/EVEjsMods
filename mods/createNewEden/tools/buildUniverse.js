"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { UNIVERSE_FILE, UNIVERSE_VERSION, parseUniverse } = require("../lib/universe");
const { METERS_PER_LIGHT_YEAR } = require("../lib/generator");

const USAGE = "usage: node mods/createNewEden/tools/buildUniverse.js <game data folder> [<output file>]";
const POCHVEN_REGION_ID = 10000070;
const FIRST_SYSTEM_ID = 30000001;
const LAST_SYSTEM_ID = 30099999;
const ZARZAKH_SYSTEM_ID = 30100000;
const ZARZAKH_GATES = 4;
const TABLES = Object.freeze(["solarSystems", "stargates", "stations", "factions", "corporations"]);

function largestNetwork(systemIds, gates) {
  const neighbors = new Map([...systemIds].map((id) => [id, []]));
  for (const gate of gates) neighbors.get(gate.solarSystemID).push(gate.destinationSolarSystemID);
  const open = new Set(systemIds);
  let best = [];
  for (const start of systemIds) {
    if (!open.delete(start)) continue;
    const queue = [start];
    for (const id of queue) {
      for (const next of neighbors.get(id)) if (open.delete(next)) queue.push(next);
    }
    if (queue.length > best.length) best = queue;
  }
  return new Set(best);
}

function zarzakhOf(solarSystems, stargates) {
  const row = solarSystems.solarSystems.find((system) => system.solarSystemID === ZARZAKH_SYSTEM_ID);
  const gates = stargates.stargates.filter((gate) => gate.solarSystemID === ZARZAKH_SYSTEM_ID)
    .map((gate) => gate.itemID).sort((a, b) => a - b);
  if (!row || gates.length !== ZARZAKH_GATES) {
    throw new Error("the game data has no Zarzakh with four stargates - nothing written");
  }
  return { id: ZARZAKH_SYSTEM_ID, name: row.solarSystemName, security: row.security, factionId: row.factionID || 0, gates };
}

/** Keeps the known systems that stargates connect to each other, so closed regions never enter a galaxy. */
function buildUniverse({ solarSystems, stargates, stations, factions, corporations }) {
  const known = solarSystems.solarSystems
    .filter((row) => row.solarSystemID >= FIRST_SYSTEM_ID && row.solarSystemID <= LAST_SYSTEM_ID)
    .sort((a, b) => a.solarSystemID - b.solarSystemID);
  const gatesBetween = (ids) => stargates.stargates
    .filter((gate) => ids.has(gate.solarSystemID) && ids.has(gate.destinationSolarSystemID));
  const idsOf = (rows) => new Set(rows.map((row) => row.solarSystemID));
  const pochven = known.filter((row) => row.regionID === POCHVEN_REGION_ID);
  const outside = idsOf(known.filter((row) => row.regionID !== POCHVEN_REGION_ID));
  const network = largestNetwork(outside, gatesBetween(outside));
  const gatesOf = new Map([...network].map((id) => [id, []]));
  for (const gate of gatesBetween(network)) gatesOf.get(gate.solarSystemID).push(gate.itemID);
  const stationCounts = new Map();
  const stationOwners = new Map();
  for (const { solarSystemID, corporationID } of stations.stations) {
    stationCounts.set(solarSystemID, (stationCounts.get(solarSystemID) || 0) + 1);
    const owner = corporations.records[String(corporationID)];
    if (!owner || !owner.factionID) continue;
    if (!stationOwners.has(solarSystemID)) stationOwners.set(solarSystemID, new Set());
    stationOwners.get(solarSystemID).add(owner.factionID);
  }
  const ownersOf = (id) => [...(stationOwners.get(id) || [])].sort((a, b) => a - b);
  const rows = known.filter((row) => network.has(row.solarSystemID));
  const regions = [...new Set(rows.map((row) => row.regionName))].sort();
  const lightYears = (meters) => Number((meters / METERS_PER_LIGHT_YEAR).toFixed(3));
  return {
    version: UNIVERSE_VERSION,
    sdeBuild: solarSystems.source.buildNumber,
    regions,
    factions: Object.values(factions.records).map((row) => ({ id: row.factionID, name: row.name,
      headquartersId: row.solarSystemID || 0 })).sort((a, b) => a.id - b.id),
    pochven: {
      systems: pochven.map((row) => [row.solarSystemID, row.solarSystemName]),
      links: gatesBetween(idsOf(pochven)).map((gate) => [gate.solarSystemID, gate.destinationSolarSystemID])
        .filter(([a, b]) => a < b),
    },
    zarzakh: zarzakhOf(solarSystems, stargates),
    systems: rows.map((row) => [row.solarSystemID, row.solarSystemName, lightYears(row.position.x),
      lightYears(row.position.y), lightYears(row.position.z), row.security, row.factionID || 0,
      regions.indexOf(row.regionName), stationCounts.get(row.solarSystemID) || 0,
      gatesOf.get(row.solarSystemID).sort((a, b) => a - b), ownersOf(row.solarSystemID)]),
  };
}

function main([folder, out = UNIVERSE_FILE]) {
  if (!folder) {
    console.log(USAGE);
    process.exitCode = 2;
    return;
  }
  const doc = buildUniverse(Object.fromEntries(TABLES
    .map((name) => [name, JSON.parse(fs.readFileSync(path.join(folder, name, "data.json"), "utf8"))])));
  if (!parseUniverse(doc).ok) throw new Error("the game data has no star systems - nothing written");
  const { systems, ...head } = doc;
  const lines = systems.map((row) => JSON.stringify(row)).join(",\n");
  fs.writeFileSync(out, `${JSON.stringify(head).slice(0, -1)},"systems":[\n${lines}\n]}\n`);
  console.log(`written: ${out} (${systems.length} systems, SDE ${doc.sdeBuild})`);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { buildUniverse };
