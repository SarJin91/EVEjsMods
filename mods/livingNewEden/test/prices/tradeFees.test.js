"use strict";

const assert = require("node:assert");
const crypto = require("node:crypto");
const path = require("node:path");

const config = require("../../config");
const { planTrade } = require("../../lib/strategy/ai/trade");
const { createReviewService } = require("../../lib/strategy/reviewService");
const { commodityOfItemKey, pricedRef } = require("../../lib/strategy/data/tradePricing");
const { createTradeExecutor } = require("../../lib/economy/trade/tradeExecutor");
const { startTreasury } = require("../../lib/economy/treasury");
const { createTreasuryRepository } = require("../../lib/economy/treasury/treasuryRepository");
const { feeOf, brokerFeeKey } = require("../../lib/economy/trade/marketFees");
const flows = require("../../lib/economy/market/flowRepository");
const { dayOf } = require("../../lib/economy/market/schema");
const { sellProceedsIsk } = require("../../lib/economy/trade/marketRules");
const { createFakeTradeAdapter } = require("../_support/fakeTradeAdapter");
const { harness: H } = require("../battle/settlement.test");
const { harness: W } = require("../economy/tradeSellEscrow.test");
const { fixtures: WP } = require("../economy/tradeWarPricing.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const F = H.FACTION_A;
const REGION = 10000001;
const FLAG_OFF_SHA = "203a9d36db78f6c4fb71a6eff733a1680040033e982475cb1e48413547cf0db2";
const NEW_KEYS = ["priceIndexEnabled", "marketFeesEnabled", "brokerFeePermille", "salesTaxPermille"];

const resolve = (env) => config.resolveConfig({ modDir: MOD_DIR, env });
const reviewTradeParams = (env) => createReviewService({ store: {}, journal: {},
  strategyRepository: { limits: { maxResourceUnits: 1 } }, intelRepository: {}, registry: {},
  kinds: { list: [], get: () => null }, powerTable: {}, scoring: {}, scheduler: {}, fleets: {},
  clock: { now: () => 0 }, worldSeed: 1, config: resolve(env).config,
  hostility: () => true, isCampaignOk: () => true, industryCatalog: {} }).params.trade;

const WAR = { "type:34": { ...WP.quoteOf(5000), unitMilli: 6000, warPermille: 500 } };
const plan = (trade) => planTrade(WP.makeSnapshot(trade), WP.makeParams(), { intents: [] }, { intents: [] });
const offersOf = (r, purpose) => r.intents.filter((i) => i.type === "TRADE_OFFER" && i.purpose === purpose);

function indexed(trade, byRegion) {
  const snap = WP.makeSnapshot(trade);
  const regions = { "npc-1": REGION, "npc-2": null };
  return { ...snap.trade, stations: snap.trade.stations.map((s) => ({ ...s, regionId: regions[s.stationId] })),
    priceIndex: { capMilli: WP.makeParams().trade.maxUnitPriceMilli, byRegion } };
}

function makeExec(env, shared, fake, treasury, over = {}) {
  const trade = { ...W.DEFAULTS.trade, enabled: true, contractsEnabled: true, wtsEnabled: true, virtualIssuers: false,
    externalPriceEnabled: false, maxBuyOrderOrphansPerPass: 0, maxRefundSweepsPerPass: 0, maxIssuesPerPass: 8,
    maxIntakesPerPass: 8, marketSellOrdersEnabled: true, buyOrdersEnabled: true, iskBudgetCap: 0,
    marketFeesEnabled: true, brokerFeePermille: 30, salesTaxPermille: 45, ...over };
  return createTradeExecutor({
    store: env.store, journal: env.journal, offers: env.offers, budgets: env.budgets,
    getStations: () => env.stations, adapter: fake,
    priceCache: { put() {}, peek() { return null; }, getStatus() { return { entries: 0 }; } },
    config: { trade, treasury: { enabled: true } }, clock: shared.clock, mode: "run",
    getGovernor: () => ({ admits: () => true }), factionNames: new Map([[F, "Sansha"]]), logger: { log() {} },
    market: { ready: true, reason: null }, getTreasury: () => treasury, regionOf: () => REGION,
  });
}

async function boot(reopen, shared) {
  const env = await W.boot(reopen(), shared, { wtsEnabled: true });
  W.addStation(env, "npc-a", F);
  env.tx((db) => env.budgets.fundIskInTx(db, { factionId: F, isk: 1000000, capIsk: 1e12, at: env.at }, "sdp:fund"));
  const t = startTreasury({ config: resolve({ EVEJS_LNE_TREASURY_ENABLED: "1" }).config,
    persistence: { ok: true, store: env.store, journal: env.journal }, clock: shared.clock });
  assert.ok(t.ok, JSON.stringify(t));
  const repo = createTreasuryRepository({ journal: env.journal, clock: shared.clock });
  env.tx((db) => repo.seedInTx(db, { factionId: F, kind: "empire", initialIsk: 1000000, at: env.at }, "sdp:seed"));
  const fake = createFakeTradeAdapter({}, { now: () => shared.clock.now() });
  fake.tradeReadIssuer = (corporationId) => Promise.resolve({ ok: true,
    issuer: { corporationId, ceoId: 3019001, isNpc: true, hasRuntime: true } });
  return Object.assign(env, { treasury: t.treasury, fake,
    balance: () => env.tx((db) => repo.getInDb(db, F)).treasury.balanceIsk,
    setBalance: (isk) => env.tx((db) => db.prepare("UPDATE world_faction_treasury SET isk_balance = ? "
      + "WHERE faction_id = ?").run(isk, F)),
    today: () => env.tx((db) => repo.daysInDb(db, F, { limit: 1 })).days[0],
    feeFlow: (commodity) => {
      const rows = env.tx((db) => flows.listDayInTx(db, dayOf(shared.clock.now()), 100)).flows;
      const row = rows.find((r) => r.regionId === REGION && r.factionId === F && r.commodity === commodity);
      return row ? row.feeIsk : 0;
    },
    journalHas: (key) => env.tx((db) => env.journal.findByKey(db, key)).found === true });
}

function newOffer(env, spec, tag) {
  const r = W.create(env, spec, `sdp:${tag}`);
  assert.ok(r.ok && !r.duplicate, JSON.stringify(r));
  return r.offer.offerId;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("SDP26 flags off: review params and the planTrade fixtures hash as before the change; an index of 1000 "
    + "everywhere plans the same as no index", () => {
    const params = reviewTradeParams({});
    assert.deepStrictEqual(NEW_KEYS.filter((k) => k in params), []);
    const plans = [plan(), plan({ warPressurePermille: 500, warQuotes: WAR }),
      plan({ warPressurePermille: 500, warQuotes: WAR, stationWarCaps: { "npc-1": { "type:34": 5500 } } })];
    const sha = crypto.createHash("sha256").update(JSON.stringify({ params, plans })).digest("hex");
    assert.strictEqual(sha, FLAG_OFF_SHA);
    const neutral = planTrade({ ...WP.makeSnapshot(), trade: indexed({}, { [REGION]: {} }) }, WP.makeParams(),
      { intents: [] }, { intents: [] });
    assert.deepStrictEqual(neutral, plans[0]);
  });

  test("SDP27 index 1200 for min:34 in the station region: WTB reference and price x1.2, the war price on the "
    + "indexed quote, the station cap after the index, another region untouched", () => {
    assert.deepStrictEqual([commodityOfItemKey("type:34"), commodityOfItemKey("group:cruiser"),
      commodityOfItemKey("ore:x"), pricedRef(5000, 1200), pricedRef(5000, 1000)],
    ["min:34", "hull:cruiser", null, 6000, 5000]);
    const byRegion = { [REGION]: { "type:34": 1200, "type:37": 1200 } };
    const snapOf = (trade) => ({ ...WP.makeSnapshot(), trade });
    const r = planTrade(snapOf(indexed({ warPressurePermille: 500, warQuotes: WAR }, byRegion)), WP.makeParams(),
      { intents: [] }, { intents: [] });
    const at = (purpose, stationId, itemKey) => offersOf(r, purpose)
      .find((i) => i.stationId === stationId && i.itemKey === itemKey);
    const mob = at("mobilization", "npc-1", "type:34");
    const sp = at("stockpile", "npc-1", "type:37");
    const other = at("stockpile", "npc-2", "type:37");
    assert.ok(mob && sp && other, JSON.stringify(r.intents.map((i) => `${i.purpose}/${i.stationId}/${i.itemKey}`)));
    assert.deepStrictEqual([mob.refPriceMilli, mob.unitPriceMilli, mob.warPermille], [6000, 7200, 500]);
    assert.deepStrictEqual([sp.refPriceMilli, sp.unitPriceMilli], [6000, 6000]);
    assert.deepStrictEqual([other.refPriceMilli, other.unitPriceMilli], [5000, 5000]);
    assert.ok(r.intents.filter((i) => i.type === "TRADE_OFFER" && i !== mob && i !== sp)
      .every((i) => i.refPriceMilli === 5000 && i.unitPriceMilli === 5000));

    const capped = planTrade(snapOf(indexed({ warPressurePermille: 500, warQuotes: WAR,
      stationWarCaps: { "npc-1": { "type:34": 6500 } } }, byRegion)), WP.makeParams(), { intents: [] }, { intents: [] });
    const cm = offersOf(capped, "mobilization").find((i) => i.itemKey === "type:34");
    assert.deepStrictEqual([cm.unitPriceMilli, cm.stationCapped], [6500, true]);

    const max = { ...indexed({}, { [REGION]: { "type:37": 1300 } }) };
    max.priceIndex = { ...max.priceIndex, capMilli: 6000 };
    const maxPlan = planTrade(snapOf(max), WP.makeParams(), { intents: [] }, { intents: [] });
    const top = offersOf(maxPlan, "stockpile").find((i) => i.itemKey === "type:37" && i.stationId === "npc-1");
    assert.ok(top, JSON.stringify(maxPlan.intents.map((i) => `${i.purpose}/${i.stationId}/${i.itemKey}`)));
    assert.deepStrictEqual([top.refPriceMilli, top.unitPriceMilli], [6500, 6000]);

    const away = planTrade(snapOf(indexed({}, { 10000099: { "type:34": 1200 } })), WP.makeParams(), { intents: [] },
      { intents: [] });
    assert.deepStrictEqual(away, plan());
  });

  test("SDP28 new trade keys reach the review params only with a flag on; W398 without prices.enabled", () => {
    const on = reviewTradeParams({ EVEJS_LNE_TRADE_PRICE_INDEX_ENABLED: "1" });
    assert.deepStrictEqual(NEW_KEYS.map((k) => on[k]), [true, false, 30, 45]);
    const fees = reviewTradeParams({ EVEJS_LNE_TRADE_MARKET_FEES_ENABLED: "1" });
    assert.deepStrictEqual(NEW_KEYS.map((k) => fees[k]), [false, true, 30, 45]);
    const def = resolve({});
    assert.deepStrictEqual(NEW_KEYS.map((k) => def.config.trade[k]), [false, false, 30, 45]);
    assert.ok(!def.warnings.some((w) => w.includes("(W398)")));
    const lone = resolve({ EVEJS_LNE_TRADE_PRICE_INDEX_ENABLED: "1" });
    assert.ok(lone.warnings.some((w) => w.includes("(W398)")), JSON.stringify(lone.warnings));
    const both = resolve({ EVEJS_LNE_TRADE_PRICE_INDEX_ENABLED: "1", EVEJS_LNE_PRICES_ENABLED: "1" });
    assert.ok(!both.warnings.some((w) => w.includes("(W398)")));
  });

  test("SDP31 fees on, empty treasury, positive trade budget: two reviews plan no market order and note "
    + "TRADE_BROKER_FEE_BROKE; a funded treasury plans them", () => {
    const fees = reviewTradeParams({ EVEJS_LNE_TRADE_MARKET_FEES_ENABLED: "1",
      EVEJS_LNE_TRADE_BUY_ORDERS_ENABLED: "1" });
    assert.deepStrictEqual(fees.marketChannels, { buy: true, hull: false, commodity: false, sell: false });
    assert.strictEqual(reviewTradeParams({}).marketChannels, undefined);
    const P = WP.makeParams();
    const params = { ...P, trade: { ...P.trade, marketFeesEnabled: true, brokerFeePermille: 30,
      marketChannels: fees.marketChannels } };
    const review = (balanceIsk) => planTrade({ ...WP.makeSnapshot(),
      treasury: { mode: "ready", balanceIsk, accountMode: "AUSTERITY" } }, params, { intents: [] }, { intents: [] });
    const offers = (r) => r.intents.filter((i) => i.type === "TRADE_OFFER");
    const funded = review(1e12);
    assert.ok(offers(funded).length > 0);
    assert.ok(!funded.notes.some((n) => n.startsWith("TRADE_BROKER_FEE_BROKE")));
    for (let round = 0; round < 2; round += 1) {
      const broke = review(0);
      assert.deepStrictEqual(offers(broke), [], `round ${round}`);
      assert.ok(broke.notes.includes(`TRADE_BROKER_FEE_BROKE:${offers(funded).length}`), JSON.stringify(broke.notes));
    }
    const fee = feeOf(offers(funded)[0].iskTotal, 30);
    const one = review(fee);
    assert.strictEqual(offers(one).length, 1);
    assert.strictEqual(offers(one)[0].iskTotal, offers(funded)[0].iskTotal);
  });

  test("SDP32 fees off: an empty treasury plans exactly as a funded one", () => {
    const P = WP.makeParams();
    const params = { ...P, trade: { ...P.trade, marketFeesEnabled: false, brokerFeePermille: 30,
      marketChannels: { buy: true, hull: true, commodity: true, sell: true } } };
    const review = (balanceIsk) => planTrade({ ...WP.makeSnapshot(),
      treasury: { mode: "ready", balanceIsk, accountMode: "NORMAL" } }, params, { intents: [] }, { intents: [] });
    const broke = review(0);
    assert.ok(broke.intents.some((i) => i.type === "TRADE_OFFER"));
    assert.deepStrictEqual(broke, review(1e12));
    assert.ok(!broke.notes.some((n) => n.startsWith("TRADE_BROKER_FEE_BROKE")));
  });

  needsDriver("SDP29 broker fee at ISSUING -> OPEN from the treasury, fee_isk in the flow day; no balance -> "
    + "CANCELLED BROKER_FEE_UNPAID without an order; the same key never charges twice; flag off charges nothing",
  () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = await boot(reopen, shared);
    const { fake } = env;
    const fee = feeOf(1100, 30);
    assert.strictEqual(fee, 33);

    const a = newOffer(env, W.buySpec(env, "npc-a", "type:34"), "buy-a");
    let res = await makeExec(env, shared, fake, env.treasury).runPass();
    assert.strictEqual(res.errors, 0, JSON.stringify(res));
    let o = W.offerOf(env, a);
    assert.deepStrictEqual([o.state, o.channel], ["OPEN", "market"], JSON.stringify(o));
    assert.deepStrictEqual([env.balance(), env.today().marketFees, env.feeFlow("min:34")], [1000000 - fee, fee, fee]);
    assert.strictEqual(env.journalHas(brokerFeeKey(a)), true);

    env.setBalance(0);
    const again = env.tx((db) => env.treasury.chargeMarketFeeInTx(db, { factionId: F, isk: fee,
      at: shared.clock.now() }, brokerFeeKey(a)));
    assert.deepStrictEqual([again.ok, again.duplicate, env.balance()], [true, true, 0]);
    const fresh = env.tx((db) => env.treasury.chargeMarketFeeInTx(db, { factionId: F, isk: fee,
      at: shared.clock.now() }, "sdp:fresh"));
    assert.deepStrictEqual([fresh.ok, fresh.reason, env.balance()], [false, "TREASURY_INSUFFICIENT", 0]);

    env.setBalance(10);
    const placed = fake._daemonCalls.PlaceOrder || 0;
    const reservedBefore = env.tx((db) => env.budgets.getBudget(db, F)).budget.reservedIsk;
    const b = newOffer(env, W.buySpec(env, "npc-a", "type:35"), "buy-b");
    res = await makeExec(env, shared, fake, env.treasury).runPass();
    assert.strictEqual(res.errors, 0, JSON.stringify(res));
    o = W.offerOf(env, b);
    assert.deepStrictEqual([o.state, o.endReason], ["CANCELLED", "BROKER_FEE_UNPAID"]);
    assert.deepStrictEqual([fake._daemonCalls.PlaceOrder || 0, env.balance(), env.feeFlow("min:35")], [placed, 10, 0]);
    assert.strictEqual(env.tx((db) => env.budgets.getBudget(db, F)).budget.reservedIsk, reservedBefore);

    const c = newOffer(env, W.buySpec(env, "npc-a", "type:36"), "buy-c");
    res = await makeExec(env, shared, fake, env.treasury, { marketFeesEnabled: false }).runPass();
    assert.strictEqual(res.errors, 0, JSON.stringify(res));
    assert.deepStrictEqual([W.offerOf(env, c).state, env.balance(), env.journalHas(brokerFeeKey(c))],
      ["OPEN", 10, false]);
  }));

  needsDriver("SDP30 sales tax: the treasury gets proceeds - tax, the tax is burned and lands in fee_isk of the "
    + "flow day next to the broker fee", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = await boot(reopen, shared);
    const { fake } = env;
    const Q = 100;
    W.seed(env, "npc-a", "type:37", Q, "tax");
    const id = newOffer(env, W.sellSpec(env, "npc-a", "type:37", Q), "sell-tax");
    let res = await makeExec(env, shared, fake, env.treasury).runPass();
    assert.strictEqual(res.errors, 0, JSON.stringify(res));
    let o = W.offerOf(env, id);
    assert.deepStrictEqual([o.state, o.channel], ["OPEN", "market"], JSON.stringify(o));
    const broker = feeOf(o.iskTotal, 30);
    const opened = env.balance();
    assert.strictEqual(opened, 1000000 - broker);

    assert.ok(fake._fillSell(o.marketOrderId, Q));
    res = await makeExec(env, shared, fake, env.treasury).runPass();
    assert.strictEqual(res.errors, 0, JSON.stringify(res));
    o = W.offerOf(env, id);
    assert.deepStrictEqual([o.state, o.deliveredQuantity], ["DELIVERED", Q]);
    const isk = sellProceedsIsk(o, Q);
    const tax = feeOf(isk, 45);
    assert.ok(tax > 0, `${isk}`);
    assert.deepStrictEqual([env.balance() - opened, env.today().tradeIn, env.feeFlow("min:37")],
      [isk - tax, isk - tax, broker + tax]);

    await makeExec(env, shared, fake, env.treasury).runPass();
    assert.deepStrictEqual([env.balance() - opened, env.feeFlow("min:37")], [isk - tax, broker + tax], "replay");
  }));
};
