"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { STATE, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { createPopulationService } = require("../../lib/population/service");
const { CORP_STATE, FOCUS } = require("../../lib/population/corps/schema");
const { populationLossSettingsOf } = require("../../lib/population/corps/lossCover");
const { createPopulationSalesWriter, planSales } = require("../../lib/economy/market/populationSales");
const MS = require("../../lib/economy/market/schema");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { loadDriver } = require("../notices/storeHelper");
const F = require("../population/fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 7411;
const T0 = 1700000000000;
const MIN = 60000;
const F1 = 500010;
const F2 = 500011;
const F3 = 500012;
const MERLIN = 603;
const CATALYST = 16240;
const VEXOR = 626;
const POOL = [MERLIN, CATALYST, VEXOR];
const COSTS = "1000000,3000000,9000000,0,0,0,0,0,0,0,0,0";
const ENV0 = Object.freeze({ EVEJS_DATA_ROOT: os.tmpdir() });

const marketOf = (env) => resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, ...env } }).config.market;
const MARKET = marketOf({ EVEJS_LNE_MARKET_POPULATION_SALES_ENABLED: "1" });

const sale = (over) => Object.freeze({ payer: "corp", payerId: 1, regionId: 10, factionId: F1, group: "cruiser",
  units: 1, unitIsk: 1000, ...over });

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
  population: { insuranceEnabled: false, noFreeHulls: true, bankruptcyEnabled: false, popPremiumPermillePerDay: 1000,
    insuranceGraceMs: 0, bankruptFloorIsk: 1000, bankruptAfterReviews: 3, reequipPerPass: 16, walletEnabled: true,
    pilotIncomePermille: 1000, pilotMineIncomePermille: 1000, pilotMaxIsk: 500000000, ...over } } });
const corpRow = (over) => ({ corpId: 1, name: "Faction 1", ticker: "F1", focus: FOCUS.PVE, state: CORP_STATE.ACTIVE,
  homeId: F.sid(1), regionId: 10, profile: 0, ceoPilotId: 1, members: 6, seq: 0, foundedAt: T0 - MIN, nextAt: T0,
  lowSince: 0, endedAt: 0, version: 1, ...over });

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

function corpsHarness(isk, hulls) {
  const S = F.settings({ enabled: true, standings: { enabled: true },
    corps: corpsBase({ economy: unitEconomy, smallFaction: unitFaction }) });
  const table = F.table(S, F.fakeGraph());
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const notes = [];
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED, shipOf: () => MERLIN };
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => F.fakeGraph(),
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }), bump: () => {},
    metric: () => {}, lossCover: lossSettings({}), noteLedger: () => {}, onHullPurchase: (e) => notes.push(e) });
  assert.strictEqual(svc.load([corpRow({ isk, ...(hulls ? { hulls } : {}) })], T0).ok, true);
  return { svc, notes };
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
    for (const f of opts.treasuries || [F1, F2]) {
      assert.ok(treasuryRepo.seedInTx(db, { factionId: f, kind: "pirate", initialIsk: 1000000, at: T0 },
        `test:seed:${f}`).ok);
    }
    for (const [stationId, f, systemId, stock] of opts.stations || []) {
      const c = stations.createStation(db, { stationId, kind: "upwell", structureFamily: "astrahus", systemId,
        ownerFactionId: f, ownerCorporationId: 1000101, origin: "seed", at: T0 }, `test:st:${stationId}`);
      assert.ok(c.ok, JSON.stringify(c));
      const deltas = Object.entries(stock).map(([g, n]) => ({ itemKind: "hull", itemKey: `group:${g}`, delta: n }));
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
  const treasuryRow = (f) => tx((db) => {
    const row = db.prepare("SELECT isk_balance AS b, market_sales_total AS s FROM world_faction_treasury "
      + "WHERE faction_id = ?").get(f);
    return { b: Number(row.b), s: Number(row.s) };
  });
  const stockOf = (stationId, group) => tx((db) => {
    const got = stations.getStock(db, stationId);
    const it = got.items.find((i) => i.itemKey === `group:${group}`);
    return it ? it.quantity : 0;
  });
  const flows = () => tx((db) => db.prepare(`SELECT * FROM ${MS.FLOW_TABLE} ORDER BY region_id, faction_id, commodity`)
    .all().map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))));
  const seq = () => tx((db) => {
    const r = db.prepare(`SELECT value FROM ${MS.STATE_TABLE} WHERE key = ?`).get(MS.SEQ_KEY);
    return r ? Number(r.value) : 0;
  });
  return { clock, journal, stations, treasury: started.treasury, writer, tx, treasuryRow, stockOf, flows, seq, metrics,
    graph };
}

function sumFlows(rows) {
  const t = { sold: 0, soldIsk: 0, tax: 0, short: 0, importIsk: 0 };
  for (const r of rows) {
    t.sold += r.sold_units;
    t.soldIsk += r.sold_isk;
    t.tax += r.tax_isk;
    t.short += r.short_units;
    t.importIsk += r.import_isk;
  }
  return t;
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

module.exports = ({ test, skip }) => {
  test("SDP14 planSales groups by seller and station, taxes each sale, stops at the seller and row limits", () => {
    const stocks = { [F1]: [{ stationId: "a", stock: new Map([["cruiser", 1]]) },
      { stationId: "b", stock: new Map([["cruiser", 3], ["frigate", 1]]) }],
    [F2]: [{ stationId: "c", stock: new Map([["frigate", 5]]) }] };
    const ctx = (over) => ({ taxPermille: 30, maxSellers: 4, rowBudget: 1000, hasTreasury: (f) => f !== F3,
      stationsOf: (f, region) => (region === 10 ? stocks[f] || [] : []), ...over });
    const pending = [sale(), sale({ unitIsk: 2000 }), sale({ factionId: F2, group: "frigate", unitIsk: 500 }),
      sale({ group: "battleship" }), sale({ factionId: F3 }), sale({ factionId: 0, regionId: 30 })];
    const p = planSales(pending, ctx());
    assert.strictEqual(p.applied, 6);
    assert.deepStrictEqual(p.stock, [
      { stationId: "b", deltas: [{ itemKind: "hull", itemKey: "group:cruiser", delta: -2 }] },
      { stationId: "c", deltas: [{ itemKind: "hull", itemKey: "group:frigate", delta: -1 }] }]);
    assert.deepStrictEqual(p.credits, [{ factionId: F1, isk: 970 + 1940 }, { factionId: F2, isk: 485 }]);
    const flow = (r, f, c) => p.flows.find((x) => x.regionId === r && x.factionId === f && x.commodity === c);
    assert.deepStrictEqual([flow(10, F1, "hull:cruiser").soldUnits, flow(10, F1, "hull:cruiser").taxIsk], [2, 90]);
    assert.deepStrictEqual([flow(10, F1, "hull:battleship").shortUnits, flow(10, F1, "hull:battleship").importIsk],
      [1, 1000]);
    assert.deepStrictEqual([flow(10, 0, "hull:cruiser").shortUnits, flow(30, 0, "hull:cruiser").importIsk], [1, 1000]);
    assert.deepStrictEqual(p.stats, { sold: 3, short: 3, imported: 3000, taxIsk: 105, salesIsk: 3395 });
    assert.strictEqual(p.rows, 1 + 5 + 2 * 3 + 2 * 2 + 2);

    const one = planSales(pending, ctx({ maxSellers: 1 }));
    assert.strictEqual(one.applied, 2);
    assert.deepStrictEqual(one.credits, [{ factionId: F1, isk: 2910 }]);
    const tight = planSales(pending, ctx({ rowBudget: 8 }));
    assert.deepStrictEqual([tight.applied, tight.rows], [2, 8]);
    assert.deepStrictEqual(planSales(pending, ctx({ rowBudget: 7 })).applied, 0);
    const best = planSales([sale({ units: 5 })], ctx());
    assert.deepStrictEqual([best.stock[0].stationId, best.stats.sold, best.stats.short], ["b", 3, 2]);
  });

  test("SDP18 corporation STOCK and ROOKIE picks report no purchase, ISK picks report one corporation purchase; "
    + "wallet-paid hulls are not reported by the corporation", () => {
    const stock = corpsHarness(20000000, [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.strictEqual(stock.svc.reshipHull(5, VEXOR, POOL, T0, VEXOR), VEXOR);
    assert.deepStrictEqual(stock.notes, []);
    assert.strictEqual(stock.svc.reshipHull(5, VEXOR, POOL, T0, VEXOR), VEXOR);
    assert.deepStrictEqual(stock.notes, [{ corpId: 1, regionId: 10, homeId: F.sid(1), k: 2, units: 1,
      unitIsk: 9000000 }]);
    const wallet = corpsHarness(20000000, null);
    assert.strictEqual(wallet.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 9000000).walletPaid, 9000000);
    assert.deepStrictEqual(wallet.notes, []);
    assert.strictEqual(wallet.svc.reshipHullWallet(3, VEXOR, POOL, T0, VEXOR, 0).source, "CORP");
    assert.strictEqual(wallet.notes.length, 1);
    const broke = corpsHarness(0, null);
    assert.strictEqual(broke.svc.reshipHullWallet(3, VEXOR, POOL, T0, VEXOR, 0).source, "ROOKIE");
    assert.deepStrictEqual(broke.notes, []);
  });

  test("SDP20 flag off: config defaults, W396, no writer accepted, no purchase queued; migration 151 tables WIPE", () => {
    const def = resolveConfig({ modDir: MOD_DIR, env: ENV0 });
    const M = def.config.market;
    assert.deepStrictEqual([M.populationSales.enabled, M.salesTaxPermille, M.maxPendingSales, M.maxSalesPerFlush,
      M.maxSellersPerFlush, M.maxStationsScanned, M.flowDays, M.pruneBatch], [false, 30, 5000, 200, 4, 16, 30, 500]);
    assert.ok(!def.warnings.some((w) => w.includes("(W396)")));
    const lone = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_MARKET_POPULATION_SALES_ENABLED: "1",
      EVEJS_LNE_TREASURY_ENABLED: "0" } });
    const w = lone.warnings.find((x) => x.includes("(W396)"));
    assert.ok(w && w.includes("treasury.enabled") && w.includes("population.corps.economy.enabled")
      && w.includes("population.corps.enabled") && w.includes("population.standings.enabled"),
      lone.warnings.join(" | "));
    const wired = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_MARKET_POPULATION_SALES_ENABLED: "1",
      EVEJS_LNE_POPULATION_CORPS_ECONOMY_ENABLED: "1", EVEJS_LNE_POPULATION_CORPS_ENABLED: "1",
      EVEJS_LNE_POPULATION_STANDINGS_ENABLED: "1" } });
    assert.ok(!wired.warnings.some((x) => x.includes("(W396)")), wired.warnings.join(" | "));
    const m = MIGRATIONS.find((x) => x.version === 151);
    assert.ok(m && m.name === "market-population-sales");
    for (const t of [MS.FLOW_TABLE, MS.STATE_TABLE]) assert.strictEqual(TABLE_POLICY[t], ACTION.WIPE, t);
    const S = F.settings({ enabled: true, size: 20, standings: { enabled: true },
      corps: corpsBase({ economy: unitEconomy, smallFaction: unitFaction }) });
    const svc = createPopulationService({ store: { limits: { maxRowsPerTransaction: 500 } }, worldSeed: SEED,
      clock: { now: () => T0 }, settings: S, getGraph: () => null, listStations: F.listStations, buildHubDistance,
      generateName });
    assert.deepStrictEqual(svc.setMarketWriter({ writeInTx() {}, status() {}, committed() {} }),
      { ok: false, reason: "MARKET_OFF" });
    assert.deepStrictEqual(svc.noteHullPurchase({ payer: "corp", payerId: 1, regionId: 10, systemId: F.sid(1),
      className: "CRUISER", unitIsk: 1 }), { ok: false, reason: "MARKET_OFF" });
    assert.strictEqual(svc.pendingSales(), 0);
  });

  test("SDP19 a full queue drops the purchase with market.pop.dropped and writes nothing", () => {
    const metrics = {};
    const S = F.settings({ enabled: true, size: 20, standings: { enabled: true },
      corps: corpsBase({ economy: unitEconomy, smallFaction: unitFaction }) });
    const svc = createPopulationService({ store: { limits: { maxRowsPerTransaction: 500 } }, worldSeed: SEED,
      clock: { now: () => T0 }, settings: S, getGraph: () => null, listStations: F.listStations, buildHubDistance,
      generateName, market: { ...MARKET, maxPendingSales: 2 },
      telemetry: { count: (n, v) => { metrics[n] = (metrics[n] || 0) + v; } } });
    const writes = [];
    assert.deepStrictEqual(svc.setMarketWriter({ writeInTx: (...a) => writes.push(a), status: () => ({ active: true }),
      committed() {} }), { ok: true, attached: true });
    const buy = { payer: "pilot", payerId: 3, regionId: 10, systemId: F.sid(1), className: "CRUISER", unitIsk: 900 };
    assert.deepStrictEqual([svc.noteHullPurchase(buy).ok, svc.noteHullPurchase(buy).ok], [true, true]);
    assert.deepStrictEqual(svc.noteHullPurchase({ ...buy, units: 3 }), { ok: false, reason: "QUEUE_FULL" });
    assert.deepStrictEqual(svc.noteHullPurchase({ ...buy, className: "NOPE" }),
      { ok: false, reason: "INVALID_PURCHASE" });
    assert.deepStrictEqual([svc.pendingSales(), metrics["market.pop.dropped"], writes.length], [2, 3, 0]);
    assert.deepStrictEqual(svc.setMarketWriter(null), { ok: true, attached: false });
    assert.deepStrictEqual([svc.pendingSales(), metrics["market.pop.burned"]], [0, 2]);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("SDP15 SDP16 SDP17 market sales on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("SDP15 SDP16 one flush credits the seller treasury after tax, takes one hull from the fullest station, writes "
    + "the flow day and popSalesSeq; no stock or no treasury is an import that leaves treasury and stock alone",
  async () => {
    await F.withStore(driver, async (store) => {
      const r = rig(store, { stations: [["st1", F1, F.sid(1), { cruiser: 1 }], ["st2", F1, F.sid(2), { cruiser: 2 }],
        ["st3", F1, F.sid(7), { frigate: 4 }]] });
      const before = r.treasuryRow(F1).b;
      const batch = [sale({ unitIsk: 9000000 }), sale({ group: "frigate", unitIsk: 1000000 }),
        sale({ factionId: F2, regionId: 20, group: "cruiser", unitIsk: 9000000 }),
        sale({ factionId: F3, regionId: 20, group: "frigate", unitIsk: 1000000 })];
      const w = r.tx((db) => r.writer.writeInTx(db, batch, T0, 125));
      assert.ok(w.ok && w.applied === 4 && w.rows > 0 && w.rows <= 125, JSON.stringify(w));
      r.writer.committed(4);
      const tax = 270000;
      assert.deepStrictEqual(r.treasuryRow(F1), { b: before + 9000000 - tax, s: 9000000 - tax });
      assert.deepStrictEqual(r.treasuryRow(F2), { b: 1000000, s: 0 });
      assert.deepStrictEqual([r.stockOf("st1", "cruiser"), r.stockOf("st2", "cruiser"), r.stockOf("st3", "frigate")],
        [1, 1, 4]);
      const day = MS.dayOf(T0);
      const pick = (rows) => rows.map((x) => [x.day, x.region_id, x.faction_id, x.commodity, x.sold_units, x.sold_isk,
        x.tax_isk, x.short_units, x.import_isk]);
      assert.deepStrictEqual(pick(r.flows()), [[day, 10, F1, "hull:cruiser", 1, 9000000, tax, 0, 0],
        [day, 10, F1, "hull:frigate", 0, 0, 0, 1, 1000000], [day, 20, 0, "hull:frigate", 0, 0, 0, 1, 1000000],
        [day, 20, F2, "hull:cruiser", 0, 0, 0, 1, 9000000]]);
      assert.strictEqual(r.seq(), 1);
      const days = r.tx((db) => db.prepare("SELECT market_sales FROM world_faction_treasury_days WHERE faction_id = ?")
        .get(F1));
      assert.strictEqual(Number(days.market_sales), 9000000 - tax);
      const st = r.writer.status();
      assert.deepStrictEqual([st.active, st.sold, st.short, st.imported, st.taxIsk, st.salesIsk],
        [true, 1, 3, 11000000, tax, 9000000 - tax]);
      assert.strictEqual(r.metrics["market.pop.sold"], 1);
    });
  });

  test("SDP17 a rolled back flush keeps the purchases and credits once on the next flush; population run with "
    + "injected flush failures: flows equal every ISK purchase, treasury gets sold minus tax, stock drops by sold",
  async () => {
    await F.withStore(driver, async (store) => {
      const r = rig(store, { stations: [["st1", F1, F.sid(1), { cruiser: 3 }]] });
      const batch = [sale({ unitIsk: 9000000 })];
      const failed = store.transaction("test.fail", (tx) => {
        assert.strictEqual(r.writer.writeInTx(tx, batch, T0, 125).applied, 1);
        throw new Error("rollback");
      });
      assert.strictEqual(failed.ok, false);
      assert.deepStrictEqual([r.treasuryRow(F1).s, r.seq(), r.stockOf("st1", "cruiser"), r.writer.status().sold],
        [0, 0, 3, 0]);
      assert.strictEqual(r.tx((db) => r.writer.writeInTx(db, batch, T0, 125)).applied, 1);
      r.writer.committed(1);
      assert.deepStrictEqual([r.treasuryRow(F1).s, r.seq(), r.stockOf("st1", "cruiser"), r.writer.status().sold],
        [8730000, 1, 2, 1]);
    });

    await F.withStore(driver, async (store) => {
      const r = rig(store, { stations: [["st1", F1, F.sid(1), { frigate: 40, cruiser: 40, destroyer: 40 }]] });
      const startStock = 120;
      let flushes = 0;
      let failing = false;
      let armed = true;
      const shaky = failingStore(store, () => {
        flushes += 1;
        failing = armed && flushes % 3 === 0;
        return failing;
      });
      let failedWrites = 0;
      const writer = { ...r.writer, writeInTx(tx, batch, now, budget) {
        const w = r.writer.writeInTx(tx, batch, now, budget);
        if (failing && w.ok && w.applied > 0) failedWrites += 1;
        return w;
      } };
      const graph = r.graph;
      const svc = createPopulationService({ store: shaky, worldSeed: SEED, clock: r.clock,
        telemetry: { count: (n, v) => { r.metrics[n] = (r.metrics[n] || 0) + v; }, gauge: () => {}, observe: () => {} },
        settings: F.settings({ enabled: true, size: 12, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps: corpsBase({ targetCorps: 2, foundPerPass: 2, recruitsPerReview: 10,
            reviewMs: 10 * MIN, maxCorpsPerPass: 8, flushRowsPerSlice: 100,
            economy: { enabled: true, upkeepIskPerMember: 10, orePerActivity: "0,0,0",
              iskPerActivity: "20000000,40000000,60000000", hullIskCost: COSTS },
            smallFaction: { enabled: true, rearmBelowPermille: 0, rearmDonePermille: 0 } }) }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
        listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        generateName, lossCover: lossSettings({}), market: MARKET });
      assert.deepStrictEqual(svc.setMarketWriter(writer), { ok: true, attached: true });
      assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
      for (let i = 0; i < 288; i += 1) {
        const t = T0 + i * 5 * MIN;
        r.clock.t = t;
        for (let id = 1 + (i % 4); i % 12 === 0 && id <= 12; id += 4) {
          const p = svc.pilot(id);
          if (p && p.state !== "POD") svc.killVirtual(id, p.systemId, p.seq, t);
        }
        assert.strictEqual(svc.runPass(t).ok, true);
      }
      armed = false;
      svc.stop();
      const M = r.metrics;
      const bought = (M["population.corps.econ.reshipIsk"] || 0) + (M["lossReplacement.population.walletSpent"] || 0);
      const f = sumFlows(r.flows());
      const t1 = r.treasuryRow(F1);
      const t2 = r.treasuryRow(F2);
      const left = r.stockOf("st1", "frigate") + r.stockOf("st1", "cruiser") + r.stockOf("st1", "destroyer");
      const info = JSON.stringify({ bought, f, t1, t2, left, failedWrites, flushes, M });
      assert.ok(bought > 0 && f.sold > 0 && f.short > 0 && failedWrites > 0, info);
      assert.strictEqual(svc.pendingSales(), 0, info);
      assert.strictEqual(M["market.pop.dropped"] || M["market.pop.burned"] || M["market.pop.invalid"], undefined, info);
      assert.strictEqual(f.soldIsk + f.importIsk, bought, info);
      assert.strictEqual(t1.s + t2.s, f.soldIsk - f.tax, info);
      assert.strictEqual(t1.b + t2.b, 2000000 + f.soldIsk - f.tax, info);
      assert.strictEqual(startStock - left, f.sold, info);
    });
  });
};
