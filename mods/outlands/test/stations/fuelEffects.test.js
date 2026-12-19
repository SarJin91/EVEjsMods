"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { SPECS } = require("../../lib/stations/builtInServices");
const { STATION_TYPE_IDS } = require("../../lib/stations/types");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const SDE_DIR = path.join(REPO_ROOT, "_local", "sde", "eve-online-static-data-3724492-jsonl");
const PACK_FILE = path.join(REPO_ROOT, "mods", "customTypes", "data", "outlands-stations.json");
const FUEL_ATTRIBUTES = [2109, 2110];
const FUEL_BONUS_ATTRIBUTE = 2339;
const CHUNK_BYTES = 4 * 1024 * 1024;

function rowsByKey(file, keys) {
  const wanted = new Set(keys.map(Number));
  const rows = new Map();
  const fd = fs.openSync(path.join(SDE_DIR, file), "r");
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    let rest = "";
    let read;
    while (rows.size < wanted.size && (read = fs.readSync(fd, buffer, 0, CHUNK_BYTES, null)) > 0) {
      const lines = (rest + buffer.toString("utf8", 0, read)).split("\n");
      rest = lines.pop();
      for (const line of lines) collect(line, wanted, rows);
    }
    collect(rest, wanted, rows);
  } finally {
    fs.closeSync(fd);
  }
  return rows;
}

function collect(line, wanted, rows) {
  const match = /^\{"_key": (\d+),/u.exec(line);
  if (match && wanted.has(Number(match[1]))) rows.set(Number(match[1]), JSON.parse(line));
}

function hasFuelModifier(effects, groupID, attributeID) {
  return effects.some((effect) => (effect.modifierInfo || []).some((info) => info.domain === "structureID"
    && info.func === "LocationGroupModifier" && info.groupID === groupID
    && info.modifyingAttributeID === FUEL_BONUS_ATTRIBUTE && info.modifiedAttributeID === attributeID));
}

module.exports = ({ test }) => {
  test("outlands-stations pack gives every station type a no-fuel modifier for every built-in module group", () => {
    if (!fs.existsSync(path.join(SDE_DIR, "typeDogma.jsonl"))) return { skip: "SDE 3724492 not present" };
    const pack = JSON.parse(fs.readFileSync(PACK_FILE, "utf8"));
    const stations = pack.types.filter((entry) => STATION_TYPE_IDS.includes(entry.typeID));
    assert.equal(stations.length, 3);
    const modules = rowsByKey("types.jsonl", SPECS.map((spec) => spec.typeID));
    const sources = rowsByKey("typeDogma.jsonl", stations.map((entry) => entry.sourceTypeID));
    const effectIDs = new Set();
    for (const entry of stations) {
      for (const effect of sources.get(entry.sourceTypeID).dogmaEffects || []) effectIDs.add(effect.effectID);
      for (const effectID of (entry.dogma && entry.dogma.effects) || []) effectIDs.add(effectID);
    }
    const effects = rowsByKey("dogmaEffects.jsonl", [...effectIDs]);
    for (const spec of SPECS) {
      assert.equal(modules.get(spec.typeID).groupID, spec.moduleGroupID, `group of module ${spec.typeID}`);
      for (const entry of stations) {
        const ids = [...(sources.get(entry.sourceTypeID).dogmaEffects || []).map((effect) => effect.effectID),
          ...((entry.dogma && entry.dogma.effects) || [])];
        const records = ids.map((effectID) => effects.get(effectID)).filter(Boolean);
        assert.ok(FUEL_ATTRIBUTES.every((attributeID) => hasFuelModifier(records, spec.moduleGroupID, attributeID)),
          `effect set of ${entry.typeID} has no fuel modifier for group ${spec.moduleGroupID} (module ${spec.typeID})`);
        assert.equal(entry.dogma.attributes[String(FUEL_BONUS_ATTRIBUTE)], -100, `2339 of ${entry.typeID}`);
      }
    }
  });
};
