"use strict";

const assert = require("node:assert");

const { createTradeExecutor } = require("../../lib/economy/trade/tradeExecutor");
const { chooseChannel } = require("../../lib/economy/trade/marketRules");
const S = require("../../lib/economy/trade/schema");
const { createFakeTradeAdapter } = require("../_support/fakeTradeAdapter");
const { harness: H } = require("../battle/settlement.test");
const { harness: W } = require("../economy/tradeSellEscrow.test");

const F = H.FACTION_A;

const isPosId = (v) => Number.isSafeInteger(v) && v > 0;
const priceCents = (offer) => (offer && Number.isSafeInteger(offer.unitPriceMilli) && offer.unitPriceMilli > 0
  ? Math.floor(offer.unitPriceMilli / 10) : 0);

function channelBeforeHubs(offer, station, flags) {
  const f = flags || {};
  const contract = f.contractsEnabled === true ? S.CHANNEL_CONTRACT : null;
  if (!offer) return contract;
  if (offer.side === S.SIDE_SELL) {
    const sellOk = f.sellOrdersEnabled === true && f.marketDown !== true
      && (offer.itemKind === S.ITEM_KIND_MINERAL || offer.itemKind === S.ITEM_KIND_MOON
        || offer.itemKind === S.ITEM_KIND_PI)
      && !isPosId(offer.assigneeCharacterId) && !isPosId(offer.issuerCharacterId)
      && Boolean(station) && station.kind === "npc" && priceCents(offer) >= 1;
    return sellOk ? S.CHANNEL_MARKET : contract;
  }
  const kindOk = offer.itemKind === S.ITEM_KIND_MINERAL
    || (f.hullBuyOrdersEnabled === true && offer.itemKind === S.ITEM_KIND_HULL)
    || (f.commodityBuyOrdersEnabled === true
      && (offer.itemKind === S.ITEM_KIND_MOON || offer.itemKind === S.ITEM_KIND_PI));
  const marketOk = f.buyOrdersEnabled === true && f.marketReady === true && f.marketDown !== true
    && (offer.side === undefined || offer.side === S.SIDE_BUY) && kindOk
    && !isPosId(offer.assigneeCharacterId) && !isPosId(offer.issuerCharacterId)
    && Boolean(station) && station.kind === "npc" && priceCents(offer) >= 1;
  return marketOk ? S.CHANNEL_MARKET : contract;
}

function matrix() {
  const cases = [];
  for (const side of [S.SIDE_SELL, S.SIDE_BUY, undefined]) {
    for (const itemKind of ["mineral", "moon", "pi", "hull", "ore"]) {
      for (const station of [{ kind: "npc" }, { kind: "upwell" }, null]) {
        for (const marketDown of [false, true]) {
          for (const sellOrdersEnabled of [true, false]) {
            for (const issuerCharacterId of [undefined, 9]) {
              cases.push([{ side, itemKind, unitPriceMilli: 1100, issuerCharacterId }, station,
                { contractsEnabled: true, buyOrdersEnabled: true, marketReady: true, marketDown, sellOrdersEnabled,
                  hullBuyOrdersEnabled: true, commodityBuyOrdersEnabled: true }]);
            }
          }
        }
      }
    }
  }
  return cases;
}

function makeExec(env, shared, fake, over, extra) {
  const trade = { ...W.DEFAULTS.trade, enabled: true, contractsEnabled: true, wtsEnabled: true, virtualIssuers: false,
    externalPriceEnabled: false, maxBuyOrderOrphansPerPass: 0, maxRefundSweepsPerPass: 0, maxIssuesPerPass: 8,
    maxIntakesPerPass: 8, marketSellOrdersEnabled: true, marketSellHubRoutingEnabled: true, iskBudgetCap: 1e9,
    ...over };
  return createTradeExecutor({
    store: env.store, journal: env.journal, offers: extra.offers || env.offers, budgets: env.budgets,
    getStations: () => env.stations, adapter: fake,
    priceCache: { put() {}, peek() { return null; }, getStatus() { return { entries: 0 }; } },
    config: { trade }, clock: shared.clock, mode: "run", telemetry: extra.telemetry, getHubs: extra.getHubs,
    getGovernor: () => ({ admits: () => true }), factionNames: new Map([[F, "Sansha"]]),
    logger: { log: (l) => extra.lines.push(l) },
  });
}

function hubsOf(state, eligibleSystems, calls) {
  return { getStatus: () => ({ state }),
    marketEligible: (systemId, maxJumps) => {
      calls.push([systemId, maxJumps]);
      if (!isPosId(systemId)) return { ok: false, reason: "HUBS_INVALID_INPUT" };
      return { ok: true, eligible: eligibleSystems.includes(systemId), hubSystemId: null, jumps: 0 };
    } };
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("THR3 chooseChannel: without sellAtHub every case of the matrix matches the rules before hubs, "
    + "sellAtHub true -> market, false -> contract, the buy side ignores it", () => {
    const cases = matrix();
    const tally = { market: 0, contract: 0 };
    for (const [offer, station, flags] of cases) {
      const now = chooseChannel(offer, station, flags);
      assert.strictEqual(now, channelBeforeHubs(offer, station, flags), JSON.stringify([offer, station, flags]));
      tally[now] += 1;
    }
    assert.deepStrictEqual([cases.length, tally.market, tally.contract], [360, 19, 341]);
    const sell = { side: S.SIDE_SELL, itemKind: "mineral", unitPriceMilli: 1100 };
    const npc = { kind: "npc" };
    const flags = { contractsEnabled: true, sellOrdersEnabled: true, marketDown: false };
    assert.strictEqual(chooseChannel(sell, npc, { ...flags, sellAtHub: true }), S.CHANNEL_MARKET);
    assert.strictEqual(chooseChannel(sell, npc, { ...flags, sellAtHub: false }), S.CHANNEL_CONTRACT);
    for (const [offer, station, f] of cases.filter(([o]) => o.side !== S.SIDE_SELL)) {
      for (const sellAtHub of [true, false]) {
        assert.strictEqual(chooseChannel(offer, station, { ...f, sellAtHub }), channelBeforeHubs(offer, station, f));
      }
    }
  });

  needsDriver("THR4 executor: hubs loading -> the offer stays PLANNED and counts deferred; hubs off -> market "
    + "as without routing, unavailable counted and logged once; outside a hub or a station without system -> "
    + "contract", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = await W.boot(reopen(), shared, { wtsEnabled: true });
    W.addStation(env, "npc-a", F);
    const funded = env.tx((db) => env.budgets.fundIskInTx(db, { factionId: F, isk: 1000, capIsk: 1e12, at: env.at },
      "thr:fund"));
    assert.ok(funded.ok, JSON.stringify(funded));
    const fake = createFakeTradeAdapter({}, { now: () => shared.clock.now() });
    fake.tradeReadIssuer = (corporationId) => Promise.resolve({ ok: true,
      issuer: { corporationId, ceoId: 3019001, isNpc: true, hasRuntime: true } });
    const planned = (typeId, tag) => {
      W.seed(env, "npc-a", `type:${typeId}`, 100, tag);
      const r = W.create(env, W.sellSpec(env, "npc-a", `type:${typeId}`, 100), `thr:${tag}`);
      assert.ok(r.ok && !r.duplicate, JSON.stringify(r));
      return r.offer.offerId;
    };
    const run = async (hubs, over = {}, offers) => {
      const metrics = [];
      const lines = [];
      const calls = [];
      const exec = makeExec(env, shared, fake, over, { getHubs: () => (typeof hubs === "function" ? hubs(calls) : hubs),
        telemetry: { count: (n, v) => metrics.push([n, v]), observe() {} }, lines, offers });
      const res = await exec.runPass();
      const count = (name) => metrics.filter(([n]) => n === name).reduce((s, [, v]) => s + v, 0);
      return { res, count, lines, calls, status: exec.getStatus() };
    };

    const a = planned(34, "loading");
    const loading = await run((calls) => hubsOf("loading", [], calls));
    assert.strictEqual(W.offerOf(env, a).state, "PLANNED");
    assert.strictEqual(loading.count("trade.hubRoutingDeferred"), 1);
    assert.strictEqual(loading.count("trade.hubRoutedMarket") + loading.count("trade.hubRoutedContract"), 0);
    assert.deepStrictEqual(loading.status.hubRouting, { market: 0, contract: 0, deferred: 1, unavailable: 0 });

    const off = await run(null);
    assert.strictEqual(off.res.errors, 0, JSON.stringify(off.res));
    assert.strictEqual(W.offerOf(env, a).channel, S.CHANNEL_MARKET, "off -> the market rules as before");
    assert.strictEqual(off.count("trade.hubRoutingUnavailable"), 1);
    assert.strictEqual(off.lines.filter((l) => l.includes("hub routing unavailable")).length, 1);

    const systemId = H.S.N0;
    const b = planned(35, "outside");
    const outside = await run((calls) => hubsOf("ready", [systemId + 1], calls));
    assert.deepStrictEqual(outside.calls, [[systemId, 0]]);
    assert.strictEqual(W.offerOf(env, b).channel, S.CHANNEL_CONTRACT);
    assert.strictEqual(outside.count("trade.hubRoutedContract"), 1);

    const c = planned(36, "inside");
    const inside = await run((calls) => hubsOf("ready", [systemId], calls), { marketSellHubMaxJumps: 2 });
    assert.deepStrictEqual(inside.calls, [[systemId, 2]]);
    assert.strictEqual(W.offerOf(env, c).channel, S.CHANNEL_MARKET);
    assert.strictEqual(inside.count("trade.hubRoutedMarket"), 1);

    const d = planned(37, "nosystem");
    const offers = { ...env.offers, readForExecutor(store, opts) {
      const r = env.offers.readForExecutor(store, opts);
      if (r.ok) for (const [k, st] of r.value.stations) r.value.stations.set(k, { ...st, systemId: undefined });
      return r;
    } };
    const noSystem = await run((calls) => hubsOf("ready", [systemId], calls), {}, offers);
    assert.deepStrictEqual(noSystem.calls, [[undefined, 0]]);
    assert.strictEqual(W.offerOf(env, d).channel, S.CHANNEL_CONTRACT);

    const e = planned(38, "flagoff");
    const flagOff = await run(() => { throw new Error("hubs read with the flag off"); },
      { marketSellHubRoutingEnabled: false });
    assert.strictEqual(W.offerOf(env, e).channel, S.CHANNEL_MARKET);
    assert.strictEqual(flagOff.status.hubRouting, undefined);
  }));
};
