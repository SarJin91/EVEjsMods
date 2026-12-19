"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../../config");
const { createJournal } = require("../../lib/persistence/journal");
const { startTreasury, createUnavailableTreasury } = require("../../lib/economy/treasury");
const { createIdGenerator } = require("../../lib/util/ids");
const { createRng } = require("../../lib/util/rng");
const { harness: H } = require("../battle/settlement.test");
const { harness: L } = require("./logistics.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const { S, FACTION_A, FACTION_B } = H;
const SELLER = FACTION_A;
const BUYER = FACTION_B;
const START_ISK = 1000000;
const QTY = 20000;
const PRICE = 50000;
const MINERAL = "mineral/type:34";
const TREASURY_CFG = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_TREASURY_ENABLED: "1" } }).config;
const CONVOY = Object.freeze([{ hullGroup: "industrial", count: 2 }, { hullGroup: "frigate", count: 2 }]);

async function scene(opened, shared, seed) {
  const holder = { treasury: null };
  const env = await L.boot(opened, shared, true, {}, { getTreasury: () => holder.treasury });
  assert.ok(env.logistics && env.logistics.trades, JSON.stringify(env.started));
  const journal = createJournal({ clock: shared.clock, maxPayloadBytes: 16384, maxRows: 500 });
  const t = startTreasury({ config: TREASURY_CFG, persistence: { ok: true, store: env.store, journal },
    clock: shared.clock, getTrade: () => null });
  assert.ok(t.ok, JSON.stringify(t));
  holder.treasury = t.treasury;
  if (seed) {
    const t0 = shared.clock.now();
    L.addStation(env, "st-sell", S.N5, t0, SELLER);
    L.addStation(env, "st-buy", S.N0, t0, BUYER);
    L.putStock(env, "st-sell", [{ itemKind: "mineral", itemKey: "type:34", delta: 30000 }], "test:stock:sell", t0);
    env.tx((db) => {
      for (const f of [SELLER, BUYER]) {
        assert.ok(t.treasury.seedAllianceInTx(db, f, t0).ok);
        const c = t.treasury.creditIncomeInTx(db, { factionId: f, isk: START_ISK, at: t0 }, `test:income:${f}`);
        assert.ok(c.ok, JSON.stringify(c));
      }
    });
  }
  const start = env.tx((db) => [BUYER, SELLER].map((f) => t.treasury.readMarketAccountInDb(db, f, shared.clock.now())
    .balanceIsk));
  if (seed) assert.ok(start[0] === start[1] && start[0] >= START_ISK, JSON.stringify(start));
  return { ...env, treasury: t.treasury, start: start[0], holder };
}

function destroyStation(env, shared, stationId, tag) {
  env.tx((db) => {
    const repo = env.stations.repository;
    for (const [from, to] of [["ONLINE", "ARMOR_REINFORCE"], ["ARMOR_REINFORCE", "HULL_REINFORCE"],
      ["HULL_REINFORCE", "DESTROYED"]]) {
      const s = repo.getStation(db, stationId).record;
      const r = repo.transitionStation(db, { stationId, expectedVersion: s.version, from, to, key: `${tag}:${to}`,
        reason: "TEST", at: shared.clock.now() });
      assert.ok(r.ok, JSON.stringify(r));
    }
  });
}

async function shipped(env, shared, tag) {
  const a = agree(env, shared);
  assert.ok(a.ok, JSON.stringify(a));
  const fleetId = L.newConvoyFleet(env, tag, S.N5, CONVOY);
  const s = ship(env, shared, a.tradeId, fleetId);
  assert.ok(s.ok, JSON.stringify(s));
  return { tradeId: a.tradeId, convoyId: s.convoyId };
}

const balanceOf = (env, shared, f) => env.tx((db) => env.treasury.readMarketAccountInDb(db, f, shared.clock.now()))
  .balanceIsk;
const tradeOf = (env, id) => env.tx((db) => env.logistics.trades.getTradeInTx(db, id)).trade;

function agree(env, shared) {
  return env.tx((db) => env.logistics.trades.agreeInTx(db, { buyerFactionId: BUYER, sellerFactionId: SELLER,
    itemKind: "mineral", itemKey: "type:34", quantity: QTY, unitPriceMilli: 2500, premiumPermille: 0, priceIsk: PRICE,
    sourceStationId: "st-sell", destStationId: "st-buy", at: shared.clock.now(), bucket: 1, maxOpenPerFaction: 2 }));
}

function ship(env, shared, tradeId, fleetId) {
  const t = tradeOf(env, tradeId);
  return env.tx((db) => env.logistics.trades.shipInTx(db, { tradeId, expectedVersion: t.version,
    sellerFactionId: SELLER, at: shared.clock.now() }, (key) => {
    const f = env.fleets.repository.getFleet(db, fleetId).fleet;
    return env.logistics.dispatchInTx(db, { factionId: SELLER, fleetId, expectedVersion: f.version, purpose: "TRADE",
      sourceStationId: "st-sell", destStationId: "st-buy",
      items: [{ itemKind: "mineral", itemKey: "type:34", quantity: QTY }], at: shared.clock.now() }, key);
  }));
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("material trade delivered: buyer pays once, seller ships by convoy, stock and ISK move exactly once",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = await scene(reopen(), shared, true);
      const a = agree(env, shared);
      assert.deepStrictEqual([a.ok, a.duplicate], [true, false], JSON.stringify(a));
      const START = env.start;
      assert.strictEqual(balanceOf(env, shared, BUYER), START - PRICE);
      const again = agree(env, shared);
      assert.deepStrictEqual([again.ok, again.duplicate], [true, true]);
      assert.strictEqual(balanceOf(env, shared, BUYER), START - PRICE, "paid once");
      const fleetId = L.newConvoyFleet(env, "mt1", S.N5, CONVOY);
      const s = ship(env, shared, a.tradeId, fleetId);
      assert.ok(s.ok && !s.duplicate, JSON.stringify(s));
      assert.deepStrictEqual(ship(env, shared, a.tradeId, fleetId).duplicate, true);
      assert.strictEqual(tradeOf(env, a.tradeId).state, "SHIPPING");
      assert.deepStrictEqual(L.stockOf(env, "st-sell"), { [MINERAL]: 10000 });
      const c = await L.untilEnded(env, shared, s.convoyId);
      assert.deepStrictEqual([c.state, c.deliveredStationId], ["DELIVERED", "st-buy"], env.lines.join("\n"));
      assert.deepStrictEqual(L.stockOf(env, "st-buy"), { [MINERAL]: QTY });
      const t = tradeOf(env, a.tradeId);
      assert.deepStrictEqual([t.state, t.deliveredUnits, t.settledIsk], ["DELIVERED", QTY, PRICE]);
      assert.deepStrictEqual([balanceOf(env, shared, BUYER), balanceOf(env, shared, SELLER)],
        [START - PRICE, START + PRICE]);
      const q = env.scheduler.enqueue("CONVOY_DELIVERY", s.convoyId, shared.clock.now(),
        { convoyId: s.convoyId, phaseSeq: 1, round: 0 }, "mt1:replay");
      assert.ok(q.ok, JSON.stringify(q));
      await L.settleAt(env, shared, shared.clock.now() + 1000);
      assert.deepStrictEqual([balanceOf(env, shared, BUYER), balanceOf(env, shared, SELLER)],
        [START - PRICE, START + PRICE], "no second settlement");
      assert.deepStrictEqual(L.stockOf(env, "st-buy"), { [MINERAL]: QTY });
      assert.ok(env.lines.some((l) => l === `materials: trade ${a.tradeId} delivered ${QTY} type:34 ${BUYER}<-${SELLER}`
        + ` settled ${PRICE}`), env.lines.join("\n"));
      assert.strictEqual(env.logistics.getStatus().counters.tradeDelivered, 1);
      env.logistics.stop("test");
    }));

  needsDriver("material trade lost: convoy destroyed -> buyer refunded, seller loses the goods, trade LOST",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = await scene(reopen(), shared, true);
      const a = agree(env, shared);
      assert.ok(a.ok, JSON.stringify(a));
      const fleetId = L.newConvoyFleet(env, "mt2", S.N5, CONVOY);
      const s = ship(env, shared, a.tradeId, fleetId);
      assert.ok(s.ok, JSON.stringify(s));
      env.tx((db) => {
        const x = env.fleets.repository.getFleet(db, fleetId).fleet;
        const e = env.fleets.repository.transition(db, { fleetId, expectedVersion: x.version, from: x.state,
          to: "ENGAGED" }, "mt2:engage");
        assert.ok(e.ok, JSON.stringify(e));
        const l = env.fleets.repository.applyLosses(db, { fleetId, expectedVersion: e.version,
          losses: CONVOY.map((c) => ({ hullGroup: c.hullGroup, typeId: null, count: c.count })) }, "mt2:loss");
        assert.ok(l.ok && l.destroyed, JSON.stringify(l));
      });
      const c = await L.untilEnded(env, shared, s.convoyId);
      assert.strictEqual(c.state, "LOST", env.lines.join("\n"));
      assert.strictEqual(tradeOf(env, a.tradeId).state, "LOST");
      assert.deepStrictEqual([balanceOf(env, shared, BUYER), balanceOf(env, shared, SELLER)], [env.start, env.start]);
      assert.deepStrictEqual([L.stockOf(env, "st-sell"), L.stockOf(env, "st-buy")], [{ [MINERAL]: 10000 }, {}]);
      assert.strictEqual(env.logistics.getStatus().counters.tradeLost, 1);
      env.logistics.stop("test");
    }));

  needsDriver("material trade restart: AGREED survives a restart, ships after it, no second payment",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const first = await scene(reopen(), shared, true);
      const a = agree(first, shared);
      assert.ok(a.ok, JSON.stringify(a));
      first.logistics.stop("test");
      first.store.close("test_restart");
      const shared2 = { ...shared, ids: createIdGenerator({ clock: shared.clock, rng: createRng(8) }) };
      const env = await scene(reopen(), shared2, false);
      assert.deepStrictEqual(agree(env, shared2).duplicate, true);
      assert.strictEqual(tradeOf(env, a.tradeId).state, "AGREED");
      const fleetId = L.newConvoyFleet(env, "mt3", S.N5, CONVOY);
      const s = ship(env, shared2, a.tradeId, fleetId);
      assert.ok(s.ok, JSON.stringify(s));
      const c = await L.untilEnded(env, shared2, s.convoyId);
      assert.strictEqual(c.state, "DELIVERED", env.lines.join("\n"));
      assert.deepStrictEqual([balanceOf(env, shared2, BUYER), balanceOf(env, shared2, SELLER)],
        [first.start - PRICE, first.start + PRICE]);
      env.logistics.stop("test");
    }));

  needsDriver("material trade partial delivery: the seller gets the share of the delivered units, the buyer the rest",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = await scene(reopen(), shared, true);
      const { tradeId, convoyId } = await shipped(env, shared, "mt4");
      const units = 7000;
      const r = env.tx((db) => env.logistics.trades.onConvoyDeliveredInTx(db, { convoyId, stationId: "st-buy",
        delivered: units, at: shared.clock.now(), toReceiver: true }));
      const sales = Math.floor((PRICE * units) / QTY);
      assert.deepStrictEqual([r.ok, r.trade.state, r.trade.settledIsk, r.trade.refunded], [true, "DELIVERED", sales,
        PRICE - sales], JSON.stringify(r));
      const t = tradeOf(env, tradeId);
      assert.deepStrictEqual([t.state, t.deliveredUnits, t.settledIsk], ["DELIVERED", units, sales]);
      assert.deepStrictEqual([balanceOf(env, shared, BUYER), balanceOf(env, shared, SELLER)],
        [env.start - sales, env.start + sales]);
      const again = env.tx((db) => env.logistics.trades.onConvoyDeliveredInTx(db, { convoyId, stationId: "st-buy",
        delivered: units, at: shared.clock.now(), toReceiver: true }));
      assert.deepStrictEqual([again.ok, again.trade], [true, null]);
      env.logistics.stop("test");
    }));

  needsDriver("material trade redirect: the buyer station destroyed on the way -> cargo home, CANCELLED, full refund",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = await scene(reopen(), shared, true);
      const { tradeId, convoyId } = await shipped(env, shared, "mt5");
      destroyStation(env, shared, "st-buy", "mt5");
      const c = await L.untilEnded(env, shared, convoyId);
      assert.deepStrictEqual([c.state, c.deliveredStationId], ["DELIVERED", "st-sell"], env.lines.join("\n"));
      const t = tradeOf(env, tradeId);
      assert.deepStrictEqual([t.state, t.endReason, t.settledIsk], ["CANCELLED", "RETURNED", 0]);
      assert.deepStrictEqual([balanceOf(env, shared, BUYER), balanceOf(env, shared, SELLER)], [env.start, env.start]);
      assert.deepStrictEqual(L.stockOf(env, "st-sell"), { [MINERAL]: 30000 });
      assert.strictEqual(env.logistics.getStatus().counters.tradeCancelled, 1);
      assert.ok(env.lines.some((l) => l === `materials: trade ${tradeId} cancelled RETURNED 0 type:34 ${BUYER}<-${SELLER}`
        + ` refunded ${PRICE}`), env.lines.join("\n"));
      env.logistics.stop("test");
    }));

  needsDriver("material trade with the treasury off at delivery: held unpaid, settled once when the treasury is back",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = await scene(reopen(), shared, true);
      const { tradeId, convoyId } = await shipped(env, shared, "mt6");
      const live = env.holder.treasury;
      env.holder.treasury = createUnavailableTreasury("test");
      const c = await L.untilEnded(env, shared, convoyId);
      assert.strictEqual(c.state, "DELIVERED", env.lines.join("\n"));
      const held = tradeOf(env, tradeId);
      assert.deepStrictEqual([held.state, held.endReason, held.deliveredUnits, held.settledIsk, held.endedAt !== null],
        ["SHIPPING", "DELIVERED", QTY, 0, true]);
      assert.strictEqual(env.logistics.getStatus().counters.tradeUnpaid, 1);
      assert.ok(env.lines.some((l) => l.startsWith(`materials: trade ${tradeId} unpaid DELIVERED`)), env.lines.join("\n"));
      assert.deepStrictEqual([balanceOf(env, shared, BUYER), balanceOf(env, shared, SELLER)],
        [env.start - PRICE, env.start]);
      const settle = () => env.tx((db) => env.logistics.trades.settleHeldInTx(db, { tradeId, at: shared.clock.now() }));
      assert.deepStrictEqual([settle().ok, settle().reason], [false, "TREASURY_OFF"]);
      env.holder.treasury = live;
      const s = settle();
      assert.deepStrictEqual([s.ok, s.duplicate, s.trade.state, s.trade.settledIsk], [true, false, "DELIVERED", PRICE],
        JSON.stringify(s));
      assert.deepStrictEqual(settle().duplicate, true);
      assert.deepStrictEqual([balanceOf(env, shared, BUYER), balanceOf(env, shared, SELLER)],
        [env.start - PRICE, env.start + PRICE]);
      assert.deepStrictEqual(tradeOf(env, tradeId).state, "DELIVERED");
      env.logistics.stop("test");
    }));

  needsDriver("material trade cancel waits while the treasury is off and refunds once it is back",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = await scene(reopen(), shared, true);
      const a = agree(env, shared);
      assert.ok(a.ok, JSON.stringify(a));
      const live = env.holder.treasury;
      env.holder.treasury = createUnavailableTreasury("test");
      const cancel = () => env.tx((db) => env.logistics.trades.cancelInTx(db, { tradeId: a.tradeId, reason: "TTL",
        at: shared.clock.now() }));
      assert.deepStrictEqual([cancel().ok, cancel().reason, tradeOf(env, a.tradeId).state],
        [false, "TREASURY_OFF", "AGREED"]);
      env.holder.treasury = live;
      assert.deepStrictEqual([cancel().ok, tradeOf(env, a.tradeId).state], [true, "CANCELLED"]);
      assert.strictEqual(balanceOf(env, shared, BUYER), env.start);
      env.logistics.stop("test");
    }));
};
