"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const faction = require("../../lib/population/corps/faction");
const { GOAL, CORP_STATE, CORPS_TABLE } = require("../../lib/population/corps/schema");
const { createPopulationService } = require("../../lib/population/service");
const { createPopulationSalesWriter } = require("../../lib/economy/market/populationSales");
const { planBuys, splitMix, budgetOf } = require("../../lib/economy/market/mineralBuys");
const catalog = require("../../lib/economy/prices/catalog");
const MS = require("../../lib/economy/market/schema");
const { populationLossSettingsOf } = require("../../lib/population/corps/lossCover");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { loadDriver } = require("../notices/storeHelper");
const F = require("../population/fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 7411;
const T0 = 1700000000000;
const MIN = 60000;
const DAY = 86400000;
const F1 = 500010;
const F2 = 500011;
const ENV0 = Object.freeze({ EVEJS_DATA_ROOT: os.tmpdir() });
const COSTS = "1000000,3000000,9000000,0,0,0,0,0,0,0,0,0";

const marketOf = (env) => resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, ...env } }).config.market;
const MARKET = marketOf({ EVEJS_LNE_MARKET_POPULATION_SALES_ENABLED: "1", EVEJS_LNE_MARKET_MINERAL_BUYS_ENABLED: "1",
  EVEJS_LNE_MARKET_MINERAL_BUYS_KEEP_MINERALS: "1000" });
const BUYS = MARKET.mineralBuys;

const offer = (over) => ({ corpId: 1, regionId: 10, factionId: F1, minerals: 80000, unitIsk: 10, iskRoom: 1e12,
  ...over });
const typeKeys = catalog.MINERAL_MIX.parts.map((p) => p.itemKey);

function factionGraph() {
  const g = F.fakeGraph();
  const get = g.getSystem;
  g.getSystem = (id) => {
    const s = get(id);
    if (!s) return s;
    return { ...s, factionId: s.regionId === 10 ? F1 : s.regionId === 20 ? F2 : 0 };
  };
  return g;
}

function rig(store, opts = {}) {
  const { createJournal } = require("../../lib/persistence/journal");
  const { createStationRepository } = require("../../lib/stations/stationRepository");
  const { HULL_GROUPS } = require("../../lib/fleets/schema");
  const { startTreasury } = require("../../lib/economy/treasury");
  const { createTreasuryRepository } = require("../../lib/economy/treasury/treasuryRepository");
  const clock = { t: T0, now() { return this.t; } };
  const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const limits = { maxPerSystem: 8, maxPerSystemPerFaction: 3, maxPerFaction: 64, maxStations: 2000,
    maxStockItemsPerStation: 256, maxStockQuantity: 1000000000000, maxDeltasPerChange: 32 };
  const stations = createStationRepository({ journal, isKnownFaction: () => true, hullGroups: HULL_GROUPS, limits });
  const cfg = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_TREASURY_ENABLED: "1",
    EVEJS_LNE_TRADE_CONTRACTS_ENABLED: "0" } }).config;
  const started = startTreasury({ config: cfg, persistence: { ok: true, store, journal }, clock });
  assert.ok(started.ok, JSON.stringify(started));
  const treasuryRepo = createTreasuryRepository({ journal, clock });
  const tx = (fn) => {
    const r = store.transaction("test", fn);
    assert.ok(r.ok, JSON.stringify(r));
    return r.value;
  };
  tx((db) => {
    for (const f of [F1, F2]) {
      assert.ok(treasuryRepo.seedInTx(db, { factionId: f, kind: "pirate", initialIsk: opts.initialIsk || 1000000,
        at: T0 }, `test:seed:${f}`).ok);
    }
    for (const [stationId, f, systemId, stock] of opts.stations || []) {
      const c = stations.createStation(db, { stationId, kind: "upwell", structureFamily: "astrahus", systemId,
        ownerFactionId: f, ownerCorporationId: 1000101, origin: "seed", at: T0 }, `test:st:${stationId}`);
      assert.ok(c.ok, JSON.stringify(c));
      const deltas = Object.entries(stock).map(([k, n]) => (k.startsWith("type:")
        ? { itemKind: "mineral", itemKey: k, delta: n } : { itemKind: "hull", itemKey: `group:${k}`, delta: n }));
      if (deltas.length > 0) {
        assert.ok(stations.applyStockChange(db, { stationId, key: `test:stock:${stationId}`, reason: "SEED", at: T0,
          deltas }).ok);
      }
    }
    return true;
  });
  const graph = factionGraph();
  const metrics = {};
  const telemetry = { count: (name, v) => { metrics[name] = (metrics[name] || 0) + v; }, gauge: () => {},
    observe: () => {} };
  const writer = createPopulationSalesWriter({ settings: opts.market || MARKET, telemetry,
    getTreasury: () => started.treasury, getStations: () => ({ repository: stations }),
    regionOf: (systemId) => {
      const s = graph.getSystem(systemId);
      return s ? s.regionId : -1;
    } });
  const num = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]));
  const treasuryRow = (f) => tx((db) => num(db.prepare("SELECT isk_balance AS b, market_sales_total AS s, "
    + "market_buys_total AS m FROM world_faction_treasury WHERE faction_id = ?").get(f)));
  const mineralsOf = (stationId) => tx((db) => {
    const got = stations.getStock(db, stationId);
    return typeKeys.map((k) => {
      const it = got.items.find((i) => i.itemKind === "mineral" && i.itemKey === k);
      return it ? it.quantity : 0;
    });
  });
  const flows = () => tx((db) => db.prepare(`SELECT * FROM ${MS.FLOW_TABLE} ORDER BY region_id, faction_id, commodity`)
    .all().map(num));
  const seq = () => tx((db) => {
    const r = db.prepare(`SELECT value FROM ${MS.STATE_TABLE} WHERE key = ?`).get(MS.SEQ_KEY);
    return r ? Number(r.value) : 0;
  });
  return { clock, stations, treasury: started.treasury, writer, tx, treasuryRow, mineralsOf, flows, seq, metrics,
    graph };
}

function failingStore(store, shouldFail) {
  const out = {};
  for (const key of Object.keys(store)) {
    const v = store[key];
    out[key] = typeof v === "function" ? v.bind(store) : v;
  }
  out.transaction = (name, fn) => {
    if (name !== "population.flush" || !shouldFail()) return store.transaction(name, fn);
    return store.transaction(name, (tx) => {
      fn(tx);
      throw new Error("injected flush failure");
    });
  };
  return out;
}

const sum = (a) => a.reduce((s, n) => s + n, 0);

module.exports = ({ test, skip }) => {
  test("SDP21 convert in STOCKPILE with a mineral buyer refines the ore and sells nothing; without it the ore and "
    + "minerals are sold as before; GROW is the same with and without the buyer", () => {
    const F = Object.freeze({ refineYieldPermille: 700, buildsPerReview: 0, hullMineralCost: new Array(12).fill(0),
      oreSellIsk: [8, 10, 14], mineralSellIsk: 10, marketTaxPermille: 50, rearmDonePermille: 0, warStockPermille: 0,
      combatMask: null });
    const rec = () => ({ oreHs: 1000, oreLs: 200, oreNs: 0, minerals: 50, isk: 100, iskEarned: 0, iskSpent: 0,
      hulls: new Array(12).fill(0) });
    const counts = new Array(12).fill(0);
    const off = rec();
    const offLedger = faction.convert(off, GOAL.STOCKPILE, counts, F, null);
    assert.deepStrictEqual([off.oreHs, off.oreLs, off.minerals, off.isk, off.iskEarned, off.iskSpent],
      [0, 0, 0, 10075, 10500, 525]);
    assert.deepStrictEqual(offLedger, { oreRefined: 0, refineLoss: 0, mineralsRefined: 0, built: 0, mineralsBuilt: 0,
      oreSold: 1200, mineralsSold: 50, saleIsk: 10500, marketTax: 525, mineralsLevied: 0 });
    const on = rec();
    const onLedger = faction.convert(on, GOAL.STOCKPILE, counts, { ...F, mineralBuyer: true }, { permille: 100 });
    assert.deepStrictEqual([on.oreHs, on.oreLs, on.minerals, on.isk, on.iskEarned, on.iskSpent],
      [0, 0, 801, 100, 0, 0]);
    assert.deepStrictEqual(onLedger, { oreRefined: 1200, refineLoss: 360, mineralsRefined: 840, built: 0,
      mineralsBuilt: 0, oreSold: 0, mineralsSold: 0, saleIsk: 0, marketTax: 0, mineralsLevied: 89 });
    const growOff = rec();
    const growOn = rec();
    const a = faction.convert(growOff, GOAL.GROW, counts, F, null);
    const b = faction.convert(growOn, GOAL.GROW, counts, { ...F, mineralBuyer: true }, null);
    assert.deepStrictEqual([growOn, b], [growOff, a]);
    assert.strictEqual(growOff.minerals, 0);
  });

  test("SDP23 planBuys: balance share, daily cap and buys per flush cut the buy, the rest stays with the "
    + "corporation; mix split sums to the bought units", () => {
    for (const q of [1, 7, 1368, 5000, 123457]) assert.strictEqual(sum(splitMix(q)), q);
    assert.deepStrictEqual(splitMix(5000).slice(1), [730, 304, 60, 3, 2, 1]);
    const acc = { ok: true, mode: "ready", seeded: true, balanceIsk: 1000000, boughtTodayIsk: 0 };
    assert.strictEqual(budgetOf(acc, BUYS), 50000);
    assert.strictEqual(budgetOf({ ...acc, boughtTodayIsk: BUYS.maxDailyBuyIsk - 10000 }, BUYS), 10000);
    assert.strictEqual(budgetOf({ ...acc, boughtTodayIsk: BUYS.maxDailyBuyIsk }, BUYS), 0);
    assert.strictEqual(budgetOf({ ...acc, seeded: false }, BUYS), 0);
    assert.strictEqual(budgetOf({ ok: true, mode: "off" }, BUYS), 0);
    const station = { stationId: "a", stock: new Map(), minerals: new Map(), mineralTotal: 0, items: 0 };
    const ctx = (over) => ({ settings: BUYS, rowBudget: 1000, budgetOf: () => 30000, stationsOf: () => [station],
      maxStockQuantity: 1e12, maxStockItems: 256, ...over });
    const offers = [offer({ corpId: 2, minerals: 6000 }), offer({ minerals: 3000 })];
    const p = planBuys(offers, ctx());
    assert.deepStrictEqual([...p.patches], [[1, { mineralsDelta: -2000, iskDelta: 20000 }],
      [2, { mineralsDelta: -1000, iskDelta: 10000 }]]);
    assert.deepStrictEqual(p.debits, [{ factionId: F1, isk: 30000 }]);
    assert.deepStrictEqual(p.stats, { bought: 3000, boughtIsk: 30000, buyRefused: 0 });
    assert.strictEqual(sum(p.stock[0].deltas.map((d) => d.delta)), 3000);
    const one = planBuys(offers, ctx({ settings: { ...BUYS, maxBuysPerFlush: 1 } }));
    assert.deepStrictEqual([...one.patches.keys()], [1]);
    const broke = planBuys(offers, ctx({ budgetOf: () => 9 }));
    assert.deepStrictEqual([broke.patches.size, broke.stats.buyRefused, broke.rows], [0, 2, 0]);
    const full = { ...station, minerals: new Map([["type:34", 1e12 - 100]]), mineralTotal: 1e12 - 100, items: 1 };
    const capped = planBuys([offer()], ctx({ stationsOf: () => [full] }));
    const d34 = capped.stock[0].deltas.find((d) => d.itemKey === "type:34").delta;
    assert.ok(d34 <= 100 && capped.stats.bought > 0, JSON.stringify(capped.stats));
    assert.strictEqual(planBuys([offer()], ctx({ rowBudget: 5 })).patches.size, 0);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("SDP22 SDP24 SDP25 mineral buys on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("SDP22 one flush: the treasury pays the buy and gets the hull sale in one settle, the emptiest station "
    + "gets the mineral mix, the corporation patch and the flow day carry the same ISK", async () => {
    await F.withStore(driver, async (store) => {
      const r = rig(store, { stations: [["st1", F1, F.sid(1), { "type:34": 1000, cruiser: 1 }],
        ["st2", F1, F.sid(2), {}], ["st3", F1, F.sid(7), {}]] });
      const sale = Object.freeze({ payer: "corp", payerId: 9, regionId: 10, factionId: F1, group: "cruiser", units: 1,
        unitIsk: 9000000 });
      const w = r.tx((db) => r.writer.writeInTx(db, [sale], T0, 400, [offer()]));
      assert.ok(w.ok && w.applied === 1 && w.rows > 0 && w.rows <= 400, JSON.stringify(w));
      assert.deepStrictEqual([...w.patches], [[1, { mineralsDelta: -5000, iskDelta: 50000 }]]);
      r.writer.committed(1);
      assert.deepStrictEqual(r.treasuryRow(F1), { b: 1000000 + 8730000 - 50000, s: 8730000, m: 50000 });
      assert.deepStrictEqual(r.mineralsOf("st2"), splitMix(5000));
      assert.deepStrictEqual([sum(r.mineralsOf("st1")), sum(r.mineralsOf("st3"))], [1000, 0]);
      const day = MS.dayOf(T0);
      const buyFlow = r.flows().find((f) => f.commodity === MS.BUY_COMMODITY);
      assert.deepStrictEqual([buyFlow.day, buyFlow.region_id, buyFlow.faction_id, buyFlow.bought_units,
        buyFlow.bought_isk], [day, 10, F1, 5000, 50000]);
      const keys = r.tx((db) => db.prepare("SELECT idempotency_key AS k FROM world_event_journal "
        + "WHERE idempotency_key LIKE 'mkt:pop:1:%' ORDER BY k").all().map((x) => x.k));
      assert.deepStrictEqual(keys, ["mkt:pop:1:b:st2", "mkt:pop:1:s:st1", `mkt:pop:1:t:${F1}`]);
      const days = r.tx((db) => db.prepare("SELECT market_buys AS m FROM world_faction_treasury_days "
        + "WHERE faction_id = ?").get(F1));
      assert.strictEqual(Number(days.m), 50000);
      const st = r.writer.status();
      assert.deepStrictEqual([st.bought, st.boughtIsk, st.buyRefused, r.metrics["market.pop.boughtIsk"]],
        [5000, 50000, 0, 50000]);
      assert.strictEqual(r.seq(), 1);
    });
  });

  test("SDP23 SDP24 the daily cap cuts the second buy of the day; no faction station in the region writes nothing "
    + "and keeps the minerals; mineral buys off keeps the writer status and result of hull sales", async () => {
    await F.withStore(driver, async (store) => {
      const market = { ...MARKET, mineralBuys: { ...BUYS, maxDailyBuyIsk: 70000 } };
      const r = rig(store, { market, stations: [["st1", F1, F.sid(1), {}]] });
      const buy = (at, o) => {
        const w = r.tx((db) => r.writer.writeInTx(db, [], at, 400, [o]));
        r.writer.committed(w.applied);
        return w.patches.has(o.corpId) ? -w.patches.get(o.corpId).mineralsDelta : 0;
      };
      assert.strictEqual(buy(T0, offer()), 5000);
      assert.strictEqual(buy(T0 + MIN, offer({ corpId: 2 })), 2000);
      assert.strictEqual(buy(T0 + 2 * MIN, offer({ corpId: 3 })), 0);
      assert.strictEqual(buy(T0 + DAY, offer({ corpId: 4 })), 4650);
      assert.deepStrictEqual(r.treasuryRow(F1), { b: 1000000 - 116500, s: 0, m: 116500 });
      assert.strictEqual(r.writer.status().buyRefused, 1);

      const none = r.tx((db) => r.writer.writeInTx(db, [], T0 + DAY, 400, [offer({ corpId: 5, regionId: 20,
        factionId: F2 })]));
      assert.deepStrictEqual([none.ok, none.applied, none.rows, none.patches.size], [true, 0, 0, 0]);
      r.writer.committed(0);
      assert.deepStrictEqual([r.treasuryRow(F2), r.seq(), r.writer.status().buyRefused],
        [{ b: 1000000, s: 0, m: 0 }, 3, 2]);
    });
    await F.withStore(driver, async (store) => {
      const plain = marketOf({ EVEJS_LNE_MARKET_POPULATION_SALES_ENABLED: "1" });
      const r = rig(store, { market: plain, stations: [["st1", F1, F.sid(1), {}]] });
      const w = r.tx((db) => r.writer.writeInTx(db, [], T0, 400, [offer()]));
      assert.deepStrictEqual([w.ok, w.applied, w.rows, w.patches.size], [true, 0, 0, 0]);
      assert.deepStrictEqual(Object.keys(r.writer.status()), ["active", "sold", "short", "imported", "taxIsk",
        "salesIsk", "refused"]);
      assert.deepStrictEqual([r.treasuryRow(F1).m, r.seq()], [0, 0]);
    });
  });

  test("SDP25 population run with mineral buys and injected flush failures: a failed flush leaves corporation rows "
    + "and treasury alone, every buy is paid once; treasury loss = corporation gain = flow ISK = station minerals",
  async () => {
    await F.withStore(driver, async (store) => {
      const r = rig(store, { stations: [["st1", F1, F.sid(1), { frigate: 40, cruiser: 40, destroyer: 40 }],
        ["st7", F2, F.sid(7), { frigate: 40 }]], initialIsk: 100000000 });
      let flushes = 0;
      let failing = false;
      let armed = true;
      const shaky = failingStore(store, () => {
        flushes += 1;
        failing = armed && flushes % 3 === 0;
        return failing;
      });
      let failedBuys = 0;
      const writer = { ...r.writer, writeInTx(...args) {
        const w = r.writer.writeInTx(...args);
        if (failing && w.ok && w.patches.size > 0) failedBuys += 1;
        return w;
      } };
      const svc = createPopulationService({ store: shaky, worldSeed: SEED, clock: r.clock,
        telemetry: { count: (n, v) => { r.metrics[n] = (r.metrics[n] || 0) + v; }, gauge: () => {}, observe: () => {} },
        settings: F.settings({ enabled: true, size: 12, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true },
          corps: { enabled: true, targetCorps: 2, foundPerPass: 2, foundingIntervalMs: 1000, maxCorpsPerPass: 8,
            reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 0, membersMin: 1,
            membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000,
            joinMaxDistance: 60, dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100,
            maxNameAttempts: 8,
            economy: { enabled: true, upkeepIskPerMember: 10, orePerActivity: "20000,20000,20000",
              iskPerActivity: "20000000,40000000,60000000", hullIskCost: COSTS },
            smallFaction: { enabled: true, rearmBelowPermille: 0, rearmDonePermille: 0, stockpileAboveIsk: 1000000,
              buildsPerReview: 0 } } }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: r.graph }) }),
        listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        generateName, market: MARKET,
        lossCover: populationLossSettingsOf({ lossReplacement: { enabled: true,
          insurance: { premiumPermille: 100, payoutPermille: 1000, burnPermille: 200, poolCapIsk: 50000000000 },
          population: { insuranceEnabled: false, noFreeHulls: true, bankruptcyEnabled: false,
            popPremiumPermillePerDay: 1000, insuranceGraceMs: 0, bankruptFloorIsk: 1000, bankruptAfterReviews: 3,
            reequipPerPass: 16, walletEnabled: false } } }) });
      assert.deepStrictEqual(svc.setMarketWriter(writer), { ok: true, attached: true });
      assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
      for (let i = 0; i < 288; i += 1) {
        const t = T0 + i * 5 * MIN;
        r.clock.t = t;
        assert.strictEqual(svc.runPass(t).ok, true);
      }
      armed = false;
      svc.stop();
      const M = r.metrics;
      const flowRows = r.flows();
      const boughtIsk = sum(flowRows.map((f) => f.bought_isk));
      const boughtUnits = sum(flowRows.map((f) => f.bought_units));
      const soldNet = sum(flowRows.map((f) => f.sold_isk - f.tax_isk));
      const t1 = r.treasuryRow(F1);
      const t2 = r.treasuryRow(F2);
      const econ = svc.getStatus().corps.economy;
      const db = r.tx((d) => d.prepare(`SELECT COALESCE(SUM(isk), 0) AS isk, COALESCE(SUM(minerals), 0) AS minerals `
        + `FROM ${CORPS_TABLE} WHERE state = ?`).get(CORP_STATE.ACTIVE));
      const stationMinerals = sum(r.mineralsOf("st1")) + sum(r.mineralsOf("st7"));
      const info = JSON.stringify({ boughtIsk, boughtUnits, soldNet, t1, t2, failedBuys, flushes, econ,
        db: { isk: Number(db.isk), minerals: Number(db.minerals) }, stationMinerals,
        buy: M["population.corps.econ.mineralBuyIsk"], oreSold: M["population.corps.econ.oreSold"] });
      assert.ok(boughtIsk > 0 && failedBuys > 0, info);
      assert.strictEqual(M["population.corps.econ.oreSold"] || 0, 0, info);
      assert.strictEqual(M["population.corps.econ.mineralBuyIsk"], boughtIsk, info);
      assert.strictEqual(M["population.corps.econ.mineralsBought"], boughtUnits, info);
      assert.strictEqual(r.writer.status().boughtIsk, boughtIsk, info);
      assert.strictEqual(t1.m + t2.m, boughtIsk, info);
      assert.strictEqual(t1.b + t2.b, 200000000 + soldNet - boughtIsk, info);
      assert.strictEqual(stationMinerals, boughtUnits, info);
      assert.deepStrictEqual([Number(db.isk), Number(db.minerals)], [econ.isk, econ.minerals], info);
    });
  });
};
