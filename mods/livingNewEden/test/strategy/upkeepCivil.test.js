"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { planUpkeep, upkeepRates } = require("../../lib/strategy/ai/upkeep");
const { createReviewService, UPKEEP_PARAM_KEYS } = require("../../lib/strategy/reviewService");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const HOUR = 3600000;
const AT = 1760000000000 - (1760000000000 % HOUR) + 1234;
const CIVIL_KEYS = Object.freeze(["incomePerCivilStructure", "costPerCivilStructure", "costPerCivilAnchoring"]);
const UP = Object.freeze({ periodMs: HOUR, maxCatchUpPeriods: 48, incomePerSystem: 3, incomePerStation: 10,
  reservePerStation: 1, maxReserveUnits: 1000, costPerSystem: 1, capturedCostPerSystem: 4, costPerShipPermille: 100,
  offensiveReservePeriods: 24, abandonAfterUnpaidPeriods: 24, maxAbandonsPerReview: 1, tradeIncomeSharePermille: 200,
  maxResourceUnits: 1000000000 });
const CIVIL = Object.freeze({ ...UP, incomePerCivilStructure: 1, costPerCivilStructure: 1, costPerCivilAnchoring: 3 });

function snap(extra = {}, res = 1000) {
  return { factionId: 500001, round: 3, at: AT,
    faction: { status: "ACTIVE", resourceUnits: res, reserveUnits: 10, version: 2 },
    upkeep: { mode: "ready", paidUntil: AT - (AT % HOUR) - 3 * HOUR, unpaidPeriods: 0, controlledCount: 10,
      captured: [], capturedTruncated: false, liveShips: 40, stationCount: 2, tradeReady: true, ...extra } };
}

module.exports = ({ test }) => {
  test("civil-upkeep flag off is bit for bit, flag on adds income and cost per online and anchoring structure", () => {
    for (const res of [0, 5, 1000]) {
      const old = planUpkeep(snap({}, res), null, { upkeep: UP });
      assert.deepStrictEqual(planUpkeep(snap({}, res), null, { upkeep: CIVIL }), old);
      assert.deepStrictEqual(upkeepRates(snap({}, res), { upkeep: CIVIL }), upkeepRates(snap({}, res), { upkeep: UP }));
    }
    const base = upkeepRates(snap(), { upkeep: CIVIL });
    const zero = upkeepRates(snap({ civilOnline: 0, civilAnchoring: 0 }), { upkeep: CIVIL });
    assert.deepStrictEqual(zero, base, "zero structures change nothing");
    const on = upkeepRates(snap({ civilOnline: 5, civilAnchoring: 2 }), { upkeep: CIVIL });
    assert.deepStrictEqual([on.income - base.income, on.cost - base.cost, on.reserveIncome],
      [5, 5 + 2 * 3, base.reserveIncome]);
    const noKeys = upkeepRates(snap({ civilOnline: 5, civilAnchoring: 2 }), { upkeep: UP });
    assert.deepStrictEqual([noKeys.income, noKeys.cost], [base.income, base.cost], "missing keys count as zero");

    const planOff = planUpkeep(snap(), null, { upkeep: CIVIL }).intents[0];
    const planOn = planUpkeep(snap({ civilOnline: 5, civilAnchoring: 2 }), null, { upkeep: CIVIL }).intents[0];
    assert.deepStrictEqual([planOn.income - planOff.income, planOn.cost - planOff.cost, planOn.reserveDelta],
      [5, 11, planOff.reserveDelta]);
    assert.strictEqual(snap({ civilOnline: 5 }).upkeep.stationCount, 2);

    assert.ok(CIVIL_KEYS.every((k) => UPKEEP_PARAM_KEYS.includes(k)), "keys reach the review parameters");
    const resolved = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    const svc = createReviewService({ store: {}, journal: {}, strategyRepository: { limits: { maxResourceUnits: 1 } },
      intelRepository: {}, registry: {}, kinds: { list: [], get: () => null }, powerTable: {}, scoring: {},
      scheduler: {}, fleets: {}, clock: { now: () => 0 }, worldSeed: 1, config: resolved.config, hostility: () => true,
      isCampaignOk: () => true, industryCatalog: {} });
    assert.deepStrictEqual(CIVIL_KEYS.map((k) => svc.params.upkeep[k]), [1, 1, 3]);
    assert.deepStrictEqual(CIVIL_KEYS.map((k) => resolved.config.upkeep[k]), [1, 1, 3]);
  });
};
