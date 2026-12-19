"use strict";

const fs = require("node:fs");
const path = require("node:path");

const UNIVERSE_VERSION = 3;
const READABLE_VERSIONS = Object.freeze([1, 2, UNIVERSE_VERSION]);
const UNIVERSE_FILE = path.join(__dirname, "..", "data", "universe.json");
const ZARZAKH_GATES = 4;

const isIdList = (value) => Array.isArray(value) && value.every(Number.isSafeInteger);

function readZarzakh(value) {
  if (value === null || typeof value !== "object" || !Number.isSafeInteger(value.id) || typeof value.name !== "string"
    || !Number.isFinite(value.security) || !Number.isSafeInteger(value.factionId) || !isIdList(value.gates)
    || value.gates.length !== ZARZAKH_GATES || new Set(value.gates).size !== ZARZAKH_GATES) return null;
  return { id: value.id, name: value.name, security: value.security, factionId: value.factionId, gates: [...value.gates] };
}

/**
 * Version 1 has no owners of the stations, so stationFactions is null there.
 * Versions 1 and 2 have no Zarzakh, so zarzakh is null there.
 * @returns {{ok:true, universe:object}|{ok:false, reason:"INVALID"}}
 */
function parseUniverse(doc) {
  if (!doc || !READABLE_VERSIONS.includes(doc.version) || !Array.isArray(doc.systems) || doc.systems.length === 0) {
    return { ok: false, reason: "INVALID" };
  }
  const withOwners = doc.version >= 2;
  if (withOwners && !doc.systems.every((row) => Array.isArray(row) && isIdList(row[10]))) {
    return { ok: false, reason: "INVALID" };
  }
  const zarzakh = doc.version >= 3 ? readZarzakh(doc.zarzakh) : null;
  if (doc.version >= 3 && zarzakh === null) return { ok: false, reason: "INVALID" };
  const readSystem = ([id, name, x, y, z, security, factionId, region, stations, gates, stationFactions]) => ({ id, name,
    x, y, z, security, factionId, regionName: doc.regions[region], stations, gates,
    stationFactions: withOwners ? stationFactions : null });
  return { ok: true, universe: { sdeBuild: doc.sdeBuild, systems: doc.systems.map(readSystem), factions: doc.factions,
    pochven: { systems: doc.pochven.systems.map(([id, name]) => ({ id, name })), links: doc.pochven.links }, zarzakh } };
}

function readUniverse(file = UNIVERSE_FILE) {
  try {
    return parseUniverse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (err) {
    return { ok: false, reason: err && err.code === "ENOENT" ? "MISSING" : "UNREADABLE" };
  }
}

module.exports = { UNIVERSE_FILE, UNIVERSE_VERSION, parseUniverse, readUniverse };
