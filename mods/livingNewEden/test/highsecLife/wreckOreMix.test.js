"use strict";

const assert = require("node:assert");

const { pickOreType, systemOreTable } = require("../../lib/highsecLife/traffic/fleetWreckOre");
const { WRECK_ORE_BY_BAND } = require("../../lib/highsecLife/data/fleetWreckOre");
const { planCargo } = require("../../lib/highsecLife/traffic/cargo");
const { HAULER_CARGO_STAGES, HAULER_CARGO } = require("../../lib/highsecLife/data/haulerCargo");

const TABLE = Object.freeze({ stages: HAULER_CARGO_STAGES, rows: HAULER_CARGO });
const VELDSPAR = 1230;
const VELDSPAR_ONLY = Object.freeze({ ok: true, source: "SYSTEM", ores: [VELDSPAR],
  mineralsPerMillionM3: { "type:34": 1000000, "type:35": 0, "type:36": 0 } });

function wreckTypes(table) {
  const seen = new Set();
  for (let id = 1; id <= 200; id += 1) seen.add(pickOreType(table, "highsec", 90000000 + id, 1700000000000, id % 5));
  return [...seen].sort((a, b) => a - b);
}

module.exports = ({ test }) => {
  test("WOM1 a traffic wreck in a Veldspar-only system holds only Veldspar; materials off keeps the band list", () => {
    assert.deepStrictEqual(wreckTypes(systemOreTable(WRECK_ORE_BY_BAND, "highsec", VELDSPAR_ONLY)), [VELDSPAR]);
    const off = { ok: false, reason: "MATERIALS_OFF" };
    assert.strictEqual(systemOreTable(WRECK_ORE_BY_BAND, "highsec", off), WRECK_ORE_BY_BAND);
    assert.ok(wreckTypes(WRECK_ORE_BY_BAND).length > 1);
    const C = { cargoMaxM3PerShip: 100000, cargoMaxM3PerFreighter: 100000 };
    const types = new Set();
    for (let i = 1; i <= 60; i += 1) {
      const ship = { role: "HAULER", profileId: "ore_mining_badger_hauler", entityId: 70000000 + i,
        spawnedAt: 1700000000000, target: { kind: "station" } };
      const p = planCargo(ship, TABLE, C, null, VELDSPAR_ONLY);
      if (p.ok) types.add(p.typeId);
    }
    assert.deepStrictEqual([...types].sort((a, b) => a - b), [34, VELDSPAR]);
  });
};
