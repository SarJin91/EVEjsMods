"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { STATE, ARCHETYPE, INTENT } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { CORP_STATE, FOCUS, GOAL } = require("../../lib/population/corps/schema");
const { populationLossSettingsOf } = require("../../lib/population/corps/lossCover");
const faction = require("../../lib/population/corps/faction");
const walletRules = require("../../lib/population/wallet");
const { createRegionPrices } = require("../../lib/population/corps/regionPrices");
const { scaleIsk, scaleCosts, basketIndexOf, MAX_ISK } = require("../../lib/economy/prices/pricing");
const { createUnavailablePrices } = require("../../lib/economy/prices");
const { priceLot } = require("../../lib/freeCorps/contracts");
const { contractPriceIndex } = require("../../lib/freeCorps");
const F = require("../population/fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 7411;
const T0 = 1700000000000;
const MIN = 60000;
const REGION = 10;
const MERLIN = 603;
const CATALYST = 16240;
const VEXOR = 626;
const POOL = [MERLIN, CATALYST, VEXOR];
const COSTS = "1000000,3000000,9000000,0,0,0,0,0,0,0,0,0";

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });
const unitEconomy = { enabled: true, orePerActivity: "0,0,0", iskPerActivity: "10000000,10000000,10000000",
  iskPerTrade: 0, corpTaxPermille: 100, upkeepIskPerMember: 10, hullIskCost: COSTS };
const unitFaction = { enabled: true, refineYieldPermille: 500, buildsPerReview: 0,
  hullMineralCost: "0,0,0,0,0,0,0,0,0,0,0,0", oreSellIsk: "0,0,0", mineralSellIsk: 0, marketTaxPermille: 0,
  rearmBelowPermille: 0, rearmDonePermille: 0, stockpileAboveIsk: 1000000000000, growRecruitPermille: 1000 };
const lossSettings = (over) => populationLossSettingsOf({ lossReplacement: { enabled: true,
  insurance: { premiumPermille: 100, payoutPermille: 1000, burnPermille: 200, poolCapIsk: 50000000000 },
  population: { insuranceEnabled: true, noFreeHulls: true, bankruptcyEnabled: false, popPremiumPermillePerDay: 1000,
    insuranceGraceMs: 5000, bankruptFloorIsk: 1000, bankruptAfterReviews: 3, reequipPerPass: 16, walletEnabled: true,
    pilotIncomePermille: 1000, pilotMineIncomePermille: 1000, pilotMaxIsk: 500000000, ...over } } });
const corpRow = (over) => ({ corpId: 1, name: "Faction 1", ticker: "F1", focus: FOCUS.PVE, state: CORP_STATE.ACTIVE,
  homeId: F.sid(1), regionId: REGION, profile: 0, ceoPilotId: 1, members: 6, seq: 0, foundedAt: T0 - MIN, nextAt: T0,
  lowSince: 0, endedAt: 0, version: 1, ...over });

function fakePrices(table, state = "on") {
  const snap = { size: Object.keys(table).length };
  return { indexOf: (regionId, commodity) => table[`${regionId}|${commodity}`] || 1000,
    snapshot: () => snap, getStatus: () => ({ state }) };
}

function harness(lossCover, isk, prices) {
  const S = F.settings({ enabled: true, standings: { enabled: true },
    corps: corpsBase({ economy: unitEconomy, smallFaction: unitFaction }) });
  const table = F.table(S, F.fakeGraph());
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const metrics = {};
  const ledger = [];
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED, shipOf: () => MERLIN };
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => F.fakeGraph(),
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }), bump: () => {},
    metric: (kind, name, v) => {
      if (kind === "count") metrics[name] = (metrics[name] || 0) + v;
    },
    ...(lossCover ? { lossCover, noteLedger: (row) => ledger.push(row) } : {}),
    ...(prices ? { prices: { getPrices: () => prices.current, maxCachedRegions: 4 } } : {}) });
  assert.strictEqual(svc.load([corpRow({ isk })], T0).ok, true);
  return { svc, metrics, ledger, S };
}

function spyCosts(fn) {
  const seen = [];
  const pick = faction.pickReshipHull;
  const reship = walletRules.walletReship;
  faction.pickReshipHull = (rec, wanted, pool, costs) => {
    seen.push(["pick", costs]);
    return pick(rec, wanted, pool, costs);
  };
  walletRules.walletReship = (args) => {
    seen.push(["wallet", args.hullIskCost]);
    return reship(args);
  };
  try {
    fn();
  } finally {
    faction.pickReshipHull = pick;
    walletRules.walletReship = reship;
  }
  return seen;
}

module.exports = ({ test }) => {
  test("SDP8 scaleIsk and scaleCosts: rounding, 0 stays 0, clamp to MAX_ISK, 1000 is the identity; basket mean", () => {
    assert.deepStrictEqual([scaleIsk(9000000, 1500), scaleIsk(10, 1143), scaleIsk(8, 1062), scaleIsk(8, 1063)],
      [13500000, 11, 8, 9]);
    assert.deepStrictEqual([scaleIsk(0, 3000), scaleIsk(-5, 2000), scaleIsk(1e15, 3000)], [0, 0, MAX_ISK]);
    assert.deepStrictEqual([scaleIsk(1234567, 1000), scaleIsk(1234567, 0), scaleIsk(1234567, 1.5)],
      [1234567, 1234567, 1234567]);
    const base = Object.freeze([1000000, 3000000, 0, 7]);
    const same = scaleCosts(base, () => 1000);
    assert.ok(Object.isFrozen(same) && same !== base);
    assert.deepStrictEqual(same, [...base]);
    assert.deepStrictEqual(scaleCosts(base, (k) => [500, 2000, 3000, 1500][k]), [500000, 6000000, 0, 11]);
    const idx = (r, c) => ({ a: 2000, b: 1001 })[c] || 1000;
    assert.strictEqual(basketIndexOf(idx, REGION, ["a", "b", "c"]), 1334);
    assert.strictEqual(basketIndexOf(idx, REGION, []), 1000);
  });

  test("SDP9 flag off: pickReshipHull and walletReship get the configured hullIskCost object; with every index at "
    + "1000 the wallet and corporation results match; config defaults and W395", () => {
    const LC = lossSettings({});
    const off = harness(LC, 20000000, null);
    const seen = spyCosts(() => {
      off.svc.reshipHull(5, VEXOR, POOL, T0, VEXOR);
      off.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 9000000);
      off.svc.reshipHullWallet(3, VEXOR, POOL, T0, VEXOR, 0);
      off.svc.reequipHullWallet(4, CATALYST, POOL, T0, 3000000);
    });
    assert.ok(seen.length >= 4 && seen.some(([k]) => k === "pick") && seen.some(([k]) => k === "wallet"));
    for (const [, costs] of seen) assert.strictEqual(costs, off.S.corps.economy.hullIskCost);
    assert.deepStrictEqual(off.metrics["prices.fallback"], undefined);

    const flat = harness(LC, 20000000, { current: fakePrices({}) });
    const ref = harness(LC, 20000000, null);
    const run = (h) => [h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 5000000),
      h.svc.reshipHullWallet(3, VEXOR, POOL, T0, VEXOR, 0), h.svc.reequipHullWallet(4, CATALYST, POOL, T0, 3000000),
      h.svc.corp(1).isk, h.ledger];
    assert.deepStrictEqual(run(flat), run(ref));

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const P = def.config.prices;
    assert.deepStrictEqual([P.population.enabled, P.population.maxCachedRegions, P.freeCorps.enabled],
      [false, 256, false]);
    assert.ok(!def.warnings.some((w) => w.includes("(W395)")));
    const lone = resolveConfig({ modDir: MOD_DIR, env: { ...env0, EVEJS_LNE_PRICES_POPULATION_ENABLED: "1",
      EVEJS_LNE_PRICES_FREE_CORPS_ENABLED: "1" } });
    const w = lone.warnings.find((x) => x.includes("(W395)"));
    assert.ok(w && w.includes("prices.population.enabled") && w.includes("prices.freeCorps.enabled"),
      lone.warnings.join(" | "));
    const wired = resolveConfig({ modDir: MOD_DIR, env: { ...env0, EVEJS_LNE_PRICES_POPULATION_ENABLED: "1",
      EVEJS_LNE_PRICES_ENABLED: "1", EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1" } });
    assert.ok(!wired.warnings.some((x) => x.includes("(W395)")), wired.warnings.join(" | "));
    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    for (const k of ["POPULATION_ENABLED", "POPULATION_MAX_CACHED_REGIONS", "FREE_CORPS_ENABLED"]) {
      assert.ok(modEnv.includes(`# EVEJS_LNE_PRICES_${k}=`), k);
    }
  });

  test("SDP10 hull:cruiser at 1500 in the region: the wallet and the corporation pay 1.5x for a cruiser; the "
    + "premium, the loss value and the payout stay on the base price", () => {
    const LC = lossSettings({});
    const prices = { current: fakePrices({ [`${REGION}|hull:cruiser`]: 1500, [`${REGION}|hull:frigate`]: 2000 }) };
    const h = harness(LC, 10000, prices);
    const ref = harness(LC, 10000, null);
    h.svc.setPoolCommitted(50000000);
    ref.svc.setPoolCommitted(50000000);
    h.svc.step(T0);
    ref.svc.step(T0);
    assert.ok(ref.svc.corp(1).insPremiums > 0);
    assert.strictEqual(h.svc.corp(1).insPremiums, ref.svc.corp(1).insPremiums);
    assert.strictEqual(h.svc.corp(1).isk, ref.svc.corp(1).isk);

    assert.deepStrictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0 + 1, VEXOR, 13500000),
      { typeId: VEXOR, walletPaid: 13500000, source: walletRules.SOURCE.WALLET });
    assert.deepStrictEqual(ref.svc.reshipHullWallet(2, VEXOR, POOL, T0 + 1, VEXOR, 13500000),
      { typeId: VEXOR, walletPaid: 9000000, source: walletRules.SOURCE.WALLET });
    const row = h.ledger.find((r) => r.lost === 1);
    const refRow = ref.ledger.find((r) => r.lost === 1);
    assert.deepStrictEqual([row.lostIsk, row.payouts, row.spentIsk], [9000000, refRow.payouts, 13500000]);
    assert.strictEqual(refRow.spentIsk, 9000000);
    assert.strictEqual(h.svc.reshipHullWallet(3, VEXOR, POOL, T0 + 1, VEXOR, 9000000).source,
      walletRules.SOURCE.CORP);

    const corp = harness(null, 20000000, prices);
    assert.strictEqual(corp.svc.reshipHull(5, VEXOR, POOL, T0, VEXOR), VEXOR);
    assert.strictEqual(corp.svc.corp(1).isk, 20000000 - 13500000);
    assert.strictEqual(corp.svc.corp(1).iskSpent, 13500000);
  });

  test("SDP11 convert STOCKPILE sells lowsec ore at ore:lowsec and minerals at the basket index; the cache is "
    + "bounded and cleared when the snapshot changes", () => {
    const SF = { oreSellIsk: Object.freeze([8, 10, 14]), mineralSellIsk: 10, marketTaxPermille: 0 };
    let table = { [`${REGION}|ore:lowsec`]: 1500, [`${REGION}|min:34`]: 2000 };
    let facade = fakePrices(table);
    const rp = createRegionPrices({ hullIskCost: Object.freeze([1, 2, 3]), faction: SF, getPrices: () => facade,
      maxCachedRegions: 2 });
    const priced = rp.factionOf(REGION);
    assert.deepStrictEqual([...priced.oreSellIsk, priced.mineralSellIsk], [8, 15, 14, 11]);
    const rec = () => ({ isk: 0, iskEarned: 0, iskSpent: 0, oreHs: 0, oreLs: 1000, oreNs: 0, minerals: 100,
      hulls: new Array(12).fill(0) });
    const a = rec();
    const la = faction.convert(a, GOAL.STOCKPILE, new Int32Array(12), priced, null);
    const b = rec();
    const lb = faction.convert(b, GOAL.STOCKPILE, new Int32Array(12), SF, null);
    assert.deepStrictEqual([la.saleIsk, a.isk, lb.saleIsk, b.isk], [16100, 16100, 11000, 11000]);
    assert.strictEqual(rp.factionOf(REGION + 1), rp.factionOf(REGION + 1));
    rp.factionOf(REGION + 2);
    assert.ok(rp.cachedRegions() <= 2);
    table = { [`${REGION}|ore:lowsec`]: 3000 };
    facade = fakePrices(table);
    assert.strictEqual(rp.factionOf(REGION).oreSellIsk[1], 30);
    assert.strictEqual(rp.cachedRegions(), 1);
  });

  test("SDP12 priceLot with indexPermille 2000 sells half the quantity for the same lotIsk; no index = 1000", () => {
    const S = { priceFactorPermille: 1000 };
    const entry = { unitPriceMilli: 5000 };
    const base = priceLot({ goods: "MINERAL", entry, lotIsk: 1000, portionSize: null, S });
    assert.deepStrictEqual(base, { ok: true, quantity: 200, priceIsk: 1000 });
    assert.deepStrictEqual(priceLot({ goods: "MINERAL", entry, lotIsk: 1000, portionSize: null, S,
      indexPermille: 1000 }), base);
    assert.deepStrictEqual(priceLot({ goods: "MINERAL", entry, lotIsk: 1000, portionSize: null, S,
      indexPermille: 0 }), base);
    assert.deepStrictEqual(priceLot({ goods: "MINERAL", entry, lotIsk: 1000, portionSize: null, S,
      indexPermille: 2000 }), { ok: true, quantity: 100, priceIsk: 1000 });
    const ore = priceLot({ goods: "ORE", entry: { portionPriceMilli: 4000 }, lotIsk: 1000, portionSize: 100, S,
      indexPermille: 500 });
    assert.deepStrictEqual(ore, { ok: true, quantity: 50000, priceIsk: 1000 });
  });

  test("SDP13 prices off or stopped: multiplier 1000, the base cost object and a prices.fallback count", () => {
    const LC = lossSettings({});
    const prices = { current: createUnavailablePrices("PRICES_DISABLED", "disabled_by_config") };
    const h = harness(LC, 20000000, prices);
    const seen = spyCosts(() => {
      h.svc.reshipHull(5, VEXOR, POOL, T0, VEXOR);
      h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 9000000);
    });
    for (const [, costs] of seen) assert.strictEqual(costs, h.S.corps.economy.hullIskCost);
    assert.ok(h.metrics["prices.fallback"] >= 2, JSON.stringify(h.metrics));

    const live = fakePrices({ [`${REGION}|hull:cruiser`]: 2000 });
    prices.current = live;
    assert.strictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 18000000).walletPaid, 18000000);
    prices.current = fakePrices({ [`${REGION}|hull:cruiser`]: 2000 }, "stopped");
    const before = h.metrics["prices.fallback"];
    assert.strictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 18000000).walletPaid, 9000000);
    assert.strictEqual(h.metrics["prices.fallback"], before + 1);
    prices.current = null;
    assert.strictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 18000000).walletPaid, 9000000);
    assert.strictEqual(h.metrics["prices.fallback"], before + 2);
  });

  test("SDP13b contractPriceIndex: mineral and ore contracts read the index of the contract region; prices off, "
    + "unknown system, region 0, other goods or a bad index read 1000; only prices off counts a fallback", () => {
    const systems = { 1: { regionId: REGION, secClass: "lowsec" }, 2: { regionId: 0, secClass: "highsec" } };
    const graph = { getSystem: (id) => systems[id] || null };
    let fallbacks = 0;
    const read = (c, prices, g = graph) => contractPriceIndex(c, () => prices, () => g, () => { fallbacks += 1; });
    const live = fakePrices({ [`${REGION}|min:34`]: 2000, [`${REGION}|ore:lowsec`]: 700, [`${REGION}|min:35`]: -5 });
    assert.deepStrictEqual([read({ goods: "MINERAL", type_id: 34, system_id: 1 }, live),
      read({ goods: "ORE", type_id: 1230, system_id: 1 }, live),
      read({ goods: "MINERAL", type_id: 35, system_id: 1 }, live),
      read({ goods: "HULL", type_id: 603, system_id: 1 }, live),
      read({ goods: "MINERAL", type_id: 34, system_id: 2 }, live),
      read({ goods: "MINERAL", type_id: 34, system_id: 9 }, live),
      read({ goods: "MINERAL", type_id: 34, system_id: 1 }, live, null)], [2000, 700, 1000, 1000, 1000, 1000, 1000]);
    assert.strictEqual(fallbacks, 0);
    assert.strictEqual(read({ goods: "MINERAL", type_id: 34, system_id: 1 }, fakePrices({}, "stopped")), 1000);
    assert.strictEqual(read({ goods: "MINERAL", type_id: 34, system_id: 1 }, null), 1000);
    assert.strictEqual(fallbacks, 2);
  });

  test("SDP13c economy without smallFaction: settle buys accumulated reships at the regional hull price, a flat "
    + "index matches the base cost, and each paid class reports one purchase", () => {
    const run = (prices, notes) => {
      const S = F.settings({ enabled: true, standings: { enabled: true }, corps: corpsBase({ economy: unitEconomy }) });
      const table = F.table(S, F.fakeGraph());
      const corp = new Int32Array(9);
      for (let id = 1; id <= 6; id += 1) corp[id] = 1;
      const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
        corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
        systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED, shipOf: () => MERLIN };
      const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table,
        getGraph: () => F.fakeGraph(), standings: { profileOfPilot: () => 0, distance: () => 0 },
        generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }), bump: () => {},
        metric: () => {}, onHullPurchase: (e) => notes.push(e),
        ...(prices ? { prices: { getPrices: () => prices, maxCachedRegions: 4 } } : {}) });
      assert.strictEqual(svc.load([corpRow({ isk: 40000000 })], T0).ok, true);
      for (const id of [2, 3]) {
        svc.noteEvent({ pilotId: id, state: STATE.POD, shipTypeId: VEXOR, systemId: F.sid(1) },
          { state: STATE.DOCKED, intent: INTENT.RESHIP, shipTypeId: VEXOR }, false);
      }
      assert.strictEqual(svc.settleAll(), 1);
      return svc.corp(1);
    };
    const notes = [];
    const priced = run(fakePrices({ [`${REGION}|hull:cruiser`]: 1500 }), notes);
    assert.strictEqual(priced.iskSpent, 2 * 13500000);
    assert.deepStrictEqual(notes.map((e) => [e.k, e.units, e.unitIsk]), [[2, 2, 13500000]]);
    const flat = run(fakePrices({}), []);
    const base = run(null, []);
    assert.deepStrictEqual([flat.isk, flat.iskSpent], [base.isk, base.iskSpent]);
    assert.strictEqual(base.iskSpent, 2 * 9000000);
  });
};
