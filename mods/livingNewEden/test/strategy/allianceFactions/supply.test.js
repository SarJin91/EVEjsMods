"use strict";

const assert = require("node:assert");

const S = require("../../../lib/strategy/allianceFactions/schema");
const { MINERAL_KEYS, basketCostIsk } = require("../../../lib/strategy/allianceFactions/minerals");
const { harness: H } = require("../../battle/settlement.test");
const { S: SYS } = require("../../graph/fixtures/routeMap.fixture");
const A = require("./allianceFactions.test").helpers;

const { SLOT_A, ALLY_A, HOUR } = A;
const BUY = Object.freeze({ enabled: true, targetUnits: 1000000, maxUnitsPerCheck: 400000, maxIskPerCheck: 1e12,
  minTreasuryIsk: 1e8, markupPermille: 1200, intervalMs: HOUR });

const balanceOf = (env) => A.nOf(env, "SELECT isk_balance AS n FROM world_faction_treasury WHERE faction_id = ?", SLOT_A);
const tradeOutOf = (env) => A.nOf(env, "SELECT trade_out_total AS n FROM world_faction_treasury WHERE faction_id = ?",
  SLOT_A);
const buyKeys = (env) => A.nOf(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key LIKE ?",
  `allyfac:buy:${SLOT_A}:%`);

function mineralsAt(env, stationId) {
  const items = env.tx((db) => env.stations.getStock(db, stationId)).items;
  return Object.fromEntries(items.filter((i) => i.itemKind === "mineral").map((i) => [i.itemKey, i.quantity]));
}

const sum = (o) => Object.values(o).reduce((s, n) => s + n, 0);

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  if (!driver.ok) {
    skip("MS1 alliance faction mineral purchase", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("MS1 mineral purchase: an empty treasury buys nothing; HQ below target buys one basket in one transaction "
    + "(tradeOut debit = basket cost, stock + qty); a second check in the same bucket changes nothing; AUSTERITY "
    + "refuses without a write", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = A.bootEnv(reopen(), shared, undefined, { mineralBuy: BUY });
    const T0 = shared.clock.now();
    A.seedSystem(env, SYS.N5, {});
    const pop = A.fakePopulation([A.alliance(ALLY_A, 50, SYS.N5)]);
    const svc = env.make(pop.api);
    assert.ok(svc.boot().ok);
    assert.ok(svc.check(T0).activated);
    const hq = S.hqStationId(SLOT_A, SYS.N5, 1);
    assert.deepStrictEqual([balanceOf(env), buyKeys(env), sum(mineralsAt(env, hq))], [0, 0, 0]);

    assert.ok(env.tx((db) => env.treasury.creditIncomeInTx(db, { factionId: SLOT_A, isk: 5e9, at: T0 },
      "test:income")).ok);
    const tb = (Math.floor(T0 / HOUR) + 1) * HOUR;
    const r = svc.check(tb);
    assert.ok(r.ok, JSON.stringify(r));
    const cost = basketCostIsk(BUY.maxUnitsPerCheck, BUY.markupPermille);
    const stock = mineralsAt(env, hq);
    assert.deepStrictEqual(Object.keys(stock).sort(), [...MINERAL_KEYS].sort());
    assert.deepStrictEqual([sum(stock), balanceOf(env), tradeOutOf(env), buyKeys(env)],
      [BUY.maxUnitsPerCheck, 5e9 - cost, cost, 2], svc.getStatus().lastRefusal || "");
    assert.deepStrictEqual([A.counted(env, "mineralBuys"), A.counted(env, "mineralBuyIsk")], [1, cost]);

    assert.ok(svc.check(tb + 10).ok);
    assert.deepStrictEqual([sum(mineralsAt(env, hq)), balanceOf(env), buyKeys(env)],
      [BUY.maxUnitsPerCheck, 5e9 - cost, 2]);

    env.tx((db) => db.prepare("UPDATE world_faction_treasury SET mode = 'AUSTERITY' WHERE faction_id = ?").run(SLOT_A));
    assert.ok(svc.check(tb + HOUR).ok);
    assert.deepStrictEqual([sum(mineralsAt(env, hq)), balanceOf(env), buyKeys(env), A.counted(env, "mineralBuys"),
      A.counted(env, "mineralBuyRefused")], [BUY.maxUnitsPerCheck, 5e9 - cost, 2, 1, 1]);
    env.occupation.stop("test");
  }));
};
