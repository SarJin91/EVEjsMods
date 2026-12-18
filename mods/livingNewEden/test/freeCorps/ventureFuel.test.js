"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../../config");
const V = require("../../lib/freeCorps/ventures");
const { COUNTER_NAMES } = require("../../lib/freeCorps/schema");
const { fuelIskFor, ventureShipTypeOf } = require("../../lib/freeCorps/fuelCost");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 2000000000000;
const A = 30000001;
const B = 30000002;
const UNITS = 3;
const UNIT_ISK = 1000;
const ON_ENV = Object.freeze({ EVEJS_LNE_FREE_CORPS_ENABLED: "1", EVEJS_LNE_VIRTUALCORPS_ENABLED: "1" });

function settings() {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: ON_ENV });
  assert.deepStrictEqual(r.errors, []);
  const f = r.config.freeCorps;
  return { ...f, ventures: { ...f.ventures, enabled: true } };
}

const survival = Object.freeze({ unitsPerJumpForType: () => UNITS, isotopeUnitIsk: () => UNIT_ISK });

const env = (over = {}) => ({ now: T0, linkedCount: 5, memberRoom: 0,
  reachOf: () => Object.freeze([{ systemId: A, jumps: 0, secClass: "highsec" },
    { systemId: B, jumps: 1, secClass: "highsec" }]),
  beltsOf: () => null, stationsOf: (id) => (id === B ? [{ stationId: 60000002 }] : []),
  isObserved: () => false, ...over });

const corp = (isk) => ({ corp_id: 1, archetype: "miner", state: "ACTIVE", open: 1, sec_band: "highsec",
  home_system_id: A, members_target: 5, isk, struggle_count: 0, seed: 77, venture_seq: 0, recover_until: 0,
  recover_crew: 0, ventures_done: 0, ventures_lost: 0, isk_earned: 0, isk_lost: 0, last_review_at: 0,
  ended_at: null, end_reason: null });

const fuelEnv = () => env({ fuelIsk: (jumps, kind) => fuelIskFor(survival, jumps, ventureShipTypeOf(kind)) });

module.exports = ({ test }) => {
  const S = settings();
  const upkeep = S.lifecycle.upkeepIskPerMember * 5;
  const tripIsk = 2 * UNITS * UNIT_ISK;

  test("VF1 a venture whose gate fuel costs more than the corporation has does not start: GATE_FUEL_SHORT, "
    + "fuelShort tally, isk unchanged", () => {
    const isk = upkeep + tripIsk - 1;
    const base = V.stepCorpVenture(corp(isk), null, env(), S);
    assert.strictEqual(base.venture.op, "insert");
    const r = V.stepCorpVenture(corp(isk), null, fuelEnv(), S);
    assert.deepStrictEqual([r.venture, r.rest, r.corp.isk, r.corp.venture_seq], [null,
      { reason: "GATE_FUEL_SHORT" }, base.corp.isk, 0]);
    assert.ok(r.tallies.includes("fuelShort") && r.tallies.includes("ventureRest"), r.tallies.join(","));
    assert.ok(COUNTER_NAMES.includes("fuelShort"));
  });

  test("VF2 a venture with enough isk starts and pays round-trip gate jumps x units x price", () => {
    const isk = upkeep + tripIsk + 500;
    const base = V.stepCorpVenture(corp(isk), null, env(), S);
    const r = V.stepCorpVenture(corp(isk), null, fuelEnv(), S);
    assert.deepStrictEqual([r.venture.op, r.venture.row.kind, r.venture.row.jumps], ["insert", "HAUL", 1]);
    assert.deepStrictEqual(r.venture.row, base.venture.row);
    assert.strictEqual(r.corp.isk, base.corp.isk - tripIsk);
    assert.strictEqual(fuelIskFor(null, 2, ventureShipTypeOf("HAUL")), 0);
  });

  test("VF3 a corporation that cannot pay the fuel of one venture kind plans a kind it can pay for instead", () => {
    const isk = upkeep + tripIsk - 1;
    const belts = { beltsOf: (id) => (id === A ? 2 : null) };
    const kinds = { free: new Set(), fuel: new Set() };
    for (let seed = 1; seed <= 24; seed += 1) {
      const c = { ...corp(isk), seed };
      const free = V.stepCorpVenture(c, null, env(belts), S);
      const paid = V.stepCorpVenture(c, null, { ...fuelEnv(), ...belts }, S);
      kinds.free.add(free.venture.row.kind);
      assert.ok(paid.venture, JSON.stringify(paid.rest));
      kinds.fuel.add(paid.venture.row.kind);
      assert.strictEqual(paid.corp.isk, free.corp.isk);
    }
    assert.deepStrictEqual([[...kinds.free].sort(), [...kinds.fuel]], [["HAUL", "MINE"], ["MINE"]]);
  });
};
