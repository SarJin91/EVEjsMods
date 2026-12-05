"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { loadDriver, withStore } = require("../notices/storeHelper");
const { createManualClock } = require("../../lib/util/clock");
const { createJournal } = require("../../lib/persistence/journal");
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { createStationRepository } = require("../../lib/stations/stationRepository");
const { addRowsInTx } = require("../../lib/lossReplacement/ledgerRepository");
const { startLossReplacement } = require("../../lib/lossReplacement");
const catalog = require("../../lib/economy/prices/catalog");
const model = require("../../lib/economy/prices/model");
const { startPrices, createUnavailablePrices, settingsOf } = require("../../lib/economy/prices");
const { DAY_MS, INDEX_TABLE, DAYS_TABLE } = require("../../lib/economy/prices/schema");
const { bootCursor } = require("../../lib/economy/prices/service");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const TODAY = Math.floor(T0 / DAY_MS);
const REGION_A = 10000002;
const REGION_B = 10000043;
const SYSTEM_A = 30000142;
const SYSTEM_B = 30004759;
const GRAPH = Object.freeze({ getSystem: (id) => {
  if (id === SYSTEM_A) return { regionId: REGION_A };
  if (id === SYSTEM_B) return { regionId: REGION_B };
  return null;
} });
const NO_TIMER = () => ({ cancel() {}, hasRef: () => false });
const P = Object.freeze({ minIndexPermille: 500, maxIndexPermille: 3000, smoothingPermille: 250, maxStepPermille: 150,
  supplyWeightPermille: 400, demandWeightPermille: 500, demandRefUnits: 50, mineralDemandFromHulls: true,
  warWeightHullPermille: 300, warWeightAmmoPermille: 800, warWeightMineralPermille: 0, warRefIsk: 50000000000 });

function tx(store, fn) {
  const r = store.transaction("test", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function resolved(extra) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
    EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1", EVEJS_LNE_PRICES_ENABLED: "1", ...extra } });
  assert.deepStrictEqual(r.errors, []);
  return r.config;
}

function stationRepo(clock) {
  return createStationRepository({ journal: createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 }),
    limits: { maxPerSystem: 10, maxPerSystemPerFaction: 10, maxPerFaction: 100, maxStations: 100,
      maxStockItemsPerStation: 100, maxStockQuantity: 1000000000, maxDeltasPerChange: 32 },
    isKnownFaction: () => true, hullGroups: ["frigate"] });
}

function seedWorld(store) {
  tx(store, (db) => {
    const station = db.prepare(`INSERT INTO world_stations (station_id, kind, system_id, owner_faction_id,
      owner_corporation_id, state, origin, created_at, updated_at, version) VALUES (?, 'upwell', ?, 500001, 1000001,
      ?, 'built', ?, ?, 1)`);
    station.run("st-a", SYSTEM_A, "ONLINE", T0, T0);
    station.run("st-b", SYSTEM_B, "ONLINE", T0, T0);
    station.run("st-gone", SYSTEM_B, "DESTROYED", T0, T0);
    const stock = db.prepare(`INSERT INTO world_station_stock (station_id, item_kind, item_key, quantity, updated_at)
      VALUES (?, ?, ?, ?, ?)`);
    stock.run("st-a", "mineral", "type:34", 3000, T0);
    stock.run("st-b", "mineral", "type:34", 1000, T0);
    stock.run("st-gone", "mineral", "type:34", 90000, T0);
    stock.run("st-a", "supply", "unit:fuel", 5, T0);
  });
  tx(store, (db) => addRowsInTx(db, [
    { day: TODAY, actor: "faction", regionId: REGION_B, hull: "frigate", lost: 20, lostIsk: 10000000000 },
    { day: TODAY, actor: "population", regionId: REGION_B, hull: "FRIGATE", lost: 5, lostIsk: 0 },
    { day: TODAY, actor: "population", regionId: REGION_B, hull: "ALL", premiums: 700, payouts: 100 }], T0));
}

function boot(store, clock, cfg, over) {
  const lr = startLossReplacement({ config: cfg, persistence: { ok: true, store }, clock, setTimer: NO_TIMER,
    getGraph: () => GRAPH });
  assert.strictEqual(lr.ok, true, JSON.stringify(lr));
  const repo = stationRepo(clock);
  const started = startPrices({ config: cfg, persistence: { ok: true, store }, clock, setTimer: NO_TIMER,
    nowMs: () => 0, getLossReplacement: () => lr.lossReplacement, getStationRepository: () => repo,
    getGraph: () => GRAPH, ...over });
  assert.strictEqual(started.ok, true, JSON.stringify(started));
  return { prices: started.prices, loss: lr.lossReplacement };
}

function tableRows(store, table) {
  return tx(store, (db) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all());
}

module.exports = ({ test, skip }) => {
  test("SDP1 model: target clamps, a step moves at most maxStep, no signal stays at 1000", () => {
    assert.strictEqual(model.targetOf({}, P), 1000);
    assert.strictEqual(model.targetOf({ supply: 0, demand: 0, war: 0 }, P), 1000);
    assert.strictEqual(model.targetOf({ supply: -900, demand: 0, war: 0 }, P), 500);
    assert.strictEqual(model.targetOf({ supply: 400, demand: 5000, war: 800 }, P), 3000);
    assert.strictEqual(model.stepOf(1000, 1000, P), 1000);
    assert.strictEqual(model.stepOf(1000, 1310, P), 1077);
    assert.strictEqual(model.stepOf(1000, 3000, P), 1150);
    assert.strictEqual(model.stepOf(1000, 500, P), 875);
    assert.strictEqual(model.stepOf(1000, 1001, P), 1001);
    assert.strictEqual(model.stepOf(2990, 3000, { ...P, maxIndexPermille: 2995 }), 2992);
    let v = 1000;
    for (let i = 0; i < 60; i += 1) {
      const next = model.stepOf(v, 2400, P);
      assert.ok(Math.abs(next - v) <= P.maxStepPermille && next >= P.minIndexPermille && next <= P.maxIndexPermille);
      v = next;
    }
    assert.strictEqual(v, 2400);
    assert.strictEqual(model.supplyOf(3000, 2000, 400), -200);
    assert.strictEqual(model.supplyOf(0, 2000, 400), 400);
    assert.strictEqual(model.supplyOf(9000, 2000, 400), -400);
    assert.strictEqual(model.supplyOf(10, 0, 400), 0);
    assert.strictEqual(model.demandOf(25, P), 250);
    assert.strictEqual(model.demandOf(500, P), 500);
    assert.strictEqual(model.warOf(10000000000, 300, P), 60);
    const mix = catalog.ORE_BAND_MIX["ore:highsec"];
    const idx = new Map(catalog.MINERAL_COMMODITIES.map((c) => [c, 1000]));
    assert.strictEqual(model.oreIndexOf(idx, mix), 1000);
    idx.set("min:34", 1400);
    const ore = model.oreIndexOf(idx, mix);
    assert.ok(ore > 1000 && ore < 1400, String(ore));
    assert.strictEqual(model.oreIndexOf(idx, catalog.ORE_BAND_MIX["ore:lowsec"]), 1000);
  });

  test("SDP2 catalog: ledger hulls in both namings map to a commodity; ALL, UNKNOWN, capital, orca -> null", () => {
    assert.strictEqual(catalog.commodityOfLedgerHull("frigate"), "hull:frigate");
    assert.strictEqual(catalog.commodityOfLedgerHull("FRIGATE"), "hull:frigate");
    assert.strictEqual(catalog.commodityOfLedgerHull("BARGE"), "hull:mining_barge");
    assert.strictEqual(catalog.commodityOfLedgerHull("DST"), "hull:industrial");
    assert.strictEqual(catalog.commodityOfLedgerHull("EXPLORER"), "hull:frigate");
    assert.strictEqual(catalog.commodityOfLedgerHull("mining_barge"), "hull:mining_barge");
    for (const hull of ["ALL", "UNKNOWN", "capital", "ORCA", "orca", "", null, 7]) {
      assert.strictEqual(catalog.commodityOfLedgerHull(hull), null, String(hull));
    }
    assert.strictEqual(catalog.classToHullGroup("ORCA"), "orca");
    assert.strictEqual(catalog.classToHullGroup("frigate"), null);
    assert.strictEqual(catalog.COMMODITIES.length, 20);
    assert.ok(catalog.COMMODITIES.every((c) => c.length <= catalog.MAX_COMMODITY_LENGTH));
    assert.deepStrictEqual(["hull:cruiser", "ammo", "min:38", "ore:nullsec", "x"].map(catalog.warClassOf),
      ["hull", "ammo", "mineral", "ore", null]);
    assert.deepStrictEqual(catalog.stockKeyOf("min:34"), { itemKind: "mineral", itemKey: "type:34" });
    assert.deepStrictEqual(catalog.stockKeyOf("hull:frigate"), { itemKind: "hull", itemKey: "group:frigate" });
    assert.strictEqual(catalog.commodityOfStock("hull", "group:capital"), null);
    assert.strictEqual(catalog.commodityOfStock("mineral", "type:40"), "min:40");
    assert.ok(Object.isFrozen(catalog.ORE_BAND_MIX["ore:nullsec"]));
    assert.ok(catalog.ORE_BAND_MIX["ore:highsec"]["min:34"] > 0);
    assert.strictEqual(catalog.ORE_BAND_MIX["ore:highsec"]["min:40"], 0);
    assert.ok(catalog.MINERAL_HULL_WEIGHTS["min:34"].some(([h]) => h === "hull:frigate"));
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("SDP3-SDP7 price index on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("SDP3 replacementDemand returns no aggregate hull rows; regionLossTotals sums every actor", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seedWorld(s);
      const lr = startLossReplacement({ config: resolved(), persistence: { ok: true, store: s }, clock,
        setTimer: NO_TIMER });
      assert.strictEqual(lr.ok, true, JSON.stringify(lr));
      const demand = lr.lossReplacement.replacementDemand({ sinceDays: 7 });
      assert.strictEqual(demand.ok, true, JSON.stringify(demand));
      assert.deepStrictEqual(demand.rows.map((r) => [r.actor, r.regionId, r.hull, r.lost]),
        [["faction", REGION_B, "frigate", 20], ["population", REGION_B, "FRIGATE", 5]]);
      const totals = lr.lossReplacement.regionLossTotals({ sinceDays: 7 });
      assert.deepStrictEqual([totals.ok, totals.truncated, totals.rows.map((r) => [r.regionId, r.lost, r.lostIsk])],
        [true, false, [[REGION_B, 25, 10000000000]]]);
      assert.strictEqual(lr.lossReplacement.regionLossTotals({ sinceDays: 0 }).reason,
        "LOSS_REPLACEMENT_INVALID_INPUT");
      lr.lossReplacement.stop("test");
      assert.strictEqual(lr.lossReplacement.regionLossTotals({ sinceDays: 7 }).reason, "LOSS_REPLACEMENT_OFF");
    });
  });

  test("SDP4 pass: stock above the mean lowers the mineral, losses raise the frigate hull, the day is written", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seedWorld(s);
      const supply = tx(s, (db) => stationRepo(clock).stockByRegionInTx(db, { itemKinds: ["mineral", "hull"],
        regionOfSystem: (id) => GRAPH.getSystem(id).regionId, limit: 100 }));
      assert.deepStrictEqual(supply.rows.map((r) => [r.regionId, r.itemKey, r.quantity]),
        [[REGION_A, "type:34", 3000], [REGION_B, "type:34", 1000]]);
      assert.deepStrictEqual([supply.regions, supply.truncated], [[REGION_A, REGION_B], false]);
      const { prices } = boot(s, clock, resolved());
      const r = prices.runPass();
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.deepStrictEqual(r.regions, [REGION_A, REGION_B]);
      assert.strictEqual(prices.indexOf(REGION_A, "min:34"), 950);
      assert.ok(prices.indexOf(REGION_B, "min:34") > 1000);
      assert.strictEqual(prices.indexOf(REGION_B, "hull:frigate"), 1077);
      assert.ok(prices.indexOf(REGION_B, "ammo") > 1000);
      assert.strictEqual(prices.indexOf(REGION_A, "hull:frigate"), 1000);
      assert.ok(prices.indexOf(REGION_A, "ore:highsec") < 1000);
      assert.strictEqual(prices.snapshot().get(`${REGION_B}|hull:frigate`), 1077);
      const b = prices.listRegion(REGION_B).rows.find((x) => x.commodity === "hull:frigate");
      assert.deepStrictEqual([b.targetPermille, b.supplyPermille, b.demandPermille, b.warPermille], [1310, 0, 250, 60]);
      const days = tableRows(s, DAYS_TABLE).filter((d) => d.region_id === REGION_B && d.commodity === "hull:frigate");
      assert.deepStrictEqual(days.map((d) => [d.day, d.open_permille, d.close_permille, d.low_permille,
        d.high_permille]), [[TODAY, 1000, 1077, 1000, 1077]]);
      assert.deepStrictEqual(prices.historyOf(REGION_B, "hull:frigate", 7).rows,
        [{ day: TODAY, open: 1000, close: 1077, low: 1000, high: 1077 }]);
      const top = prices.topMovers({ sinceDays: 7, limit: 1 }).rows[0];
      assert.deepStrictEqual([top.regionId, top.commodity, top.deltaPermille], [REGION_B, "hull:frigate", 77]);
      assert.strictEqual(prices.indexOf(REGION_B, "nope"), 1000);
      assert.strictEqual(prices.historyOf(REGION_B, "nope", 7).reason, "PRICES_INVALID_INPUT");
      assert.strictEqual(prices.getStatus().state, "on");
    });
  });

  test("SDP5 same bucket again writes nothing, also after a restart; the next bucket takes one step", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seedWorld(s);
      const cfg = resolved();
      const first = boot(s, clock, cfg).prices;
      assert.ok(first.runPass().rows > 0);
      const before = tableRows(s, INDEX_TABLE);
      const again = first.runPass();
      assert.deepStrictEqual([again.ok, again.rows], [true, 0]);
      first.stop("restart");
      assert.strictEqual(first.getStatus().state, "stopped");
      assert.strictEqual(first.indexOf(REGION_B, "hull:frigate"), 1000);
      const second = boot(s, clock, cfg).prices;
      assert.strictEqual(second.indexOf(REGION_B, "hull:frigate"), 1077);
      assert.deepStrictEqual([second.runPass().rows, tableRows(s, INDEX_TABLE)], [0, before]);
      clock.advance(cfg.prices.passMs);
      const next = second.runPass();
      assert.ok(next.rows > 0);
      assert.strictEqual(second.indexOf(REGION_B, "hull:frigate"), model.stepOf(1077, 1310, cfg.prices));
      const row = tableRows(s, INDEX_TABLE).find((x) => x.region_id === REGION_B && x.commodity === "hull:frigate");
      assert.deepStrictEqual([row.version, row.pass_bucket], [2, Math.floor(clock.now() / cfg.prices.passMs)]);
      const day = tableRows(s, DAYS_TABLE).find((x) => x.region_id === REGION_B && x.commodity === "hull:frigate");
      assert.deepStrictEqual([day.open_permille, day.close_permille, day.version], [1000, 1135, 2]);
    });
  });

  test("SDP6 maxRegionsPerPass=1: two regions take two passes through the cursor", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seedWorld(s);
      const { prices } = boot(s, clock, resolved({ EVEJS_LNE_PRICES_MAX_REGIONS_PER_PASS: "1" }));
      const p1 = prices.runPass();
      assert.deepStrictEqual([p1.regions, prices.getStatus().regionsCursor], [[REGION_A], REGION_A]);
      assert.strictEqual(prices.indexOf(REGION_B, "hull:frigate"), 1000);
      const p2 = prices.runPass();
      assert.deepStrictEqual([p2.regions, prices.getStatus().regionsCursor], [[REGION_B], REGION_B]);
      assert.strictEqual(prices.indexOf(REGION_B, "hull:frigate"), 1077);
      const p3 = prices.runPass();
      assert.deepStrictEqual([p3.regions, p3.rows], [[REGION_A], 0]);
      assert.strictEqual(prices.getStatus().passes, 3);
    });
  });

  test("SDP6b maxPassMs counts from the end of the signal reads; a cut pass bumps budgetCut and keeps the cursor", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seedWorld(s);
      const cfg = resolved();
      const budget = cfg.prices.maxPassMs;
      let calls = 0;
      let step = 0;
      const nowMs = () => {
        calls += 1;
        return calls === 1 ? 0 : budget * 40 + (calls - 2) * step;
      };
      const { prices } = boot(s, clock, cfg, { nowMs });
      const slow = prices.runPass();
      assert.deepStrictEqual([slow.ok, slow.regions, slow.cut], [true, [REGION_A, REGION_B], null]);
      const st = prices.getStatus();
      assert.deepStrictEqual([st.lastReadMs, st.counters.budgetCut], [budget * 40, 0]);
      clock.advance(cfg.prices.passMs);
      calls = 0;
      step = budget + 1;
      const cut = prices.runPass();
      assert.deepStrictEqual([cut.ok, cut.cut, cut.regions.length], [true, "budgetCut", 1]);
      assert.strictEqual(prices.getStatus().counters.budgetCut, 1);
      assert.strictEqual(prices.getStatus().regionsCursor, cut.regions[0]);
      calls = 0;
      const rest = prices.runPass();
      assert.notDeepStrictEqual(rest.regions, cut.regions);
      assert.strictEqual(prices.getStatus().counters.budgetCut, 2);
    });
  });

  test("SDP6c the first pass after a boot starts at a region derived from the pass bucket", () => {
    assert.strictEqual(bootCursor([], 5), -1);
    assert.strictEqual(bootCursor([REGION_A, REGION_B], 0), REGION_B);
    assert.strictEqual(bootCursor([REGION_A, REGION_B], 1), REGION_A);
    assert.strictEqual(bootCursor([1, 2, 3, 4, 5], 2), 2);
    assert.deepStrictEqual([0, 1, 2, 3].map((b) => bootCursor([1, 2], b)), [2, 1, 2, 1]);
    assert.deepStrictEqual([0, 1, 2].map((b) => bootCursor([1, 2, 3], b)), [3, 1, 2]);
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seedWorld(s);
      const cfg = resolved({ EVEJS_LNE_PRICES_MAX_REGIONS_PER_PASS: "1" });
      const first = boot(s, clock, cfg).prices;
      assert.deepStrictEqual(first.runPass().regions, [REGION_A]);
      first.stop("restart");
      clock.advance(cfg.prices.passMs);
      const second = boot(s, clock, cfg).prices;
      assert.deepStrictEqual(second.runPass().regions, [REGION_B]);
    });
  });

  test("SDP7 flag off: no service, every index 1000, status off, no rows; migration 150 tables WIPE; W393 W394", () => {
    const m = MIGRATIONS.find((x) => x.version === 150);
    assert.ok(m && m.name === "price-index");
    for (const t of [INDEX_TABLE, DAYS_TABLE]) assert.strictEqual(TABLE_POLICY[t], ACTION.WIPE, t);
    const defaults = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    const C = defaults.config.prices;
    assert.deepStrictEqual([C.enabled, C.passMs, C.maxPassMs, C.windowDays, C.minIndexPermille, C.maxIndexPermille,
      C.maxRegionsPerPass], [false, 3600000, 25, 7, 500, 3000, 128]);
    assert.ok(settingsOf(defaults.config).ok);
    assert.ok(!defaults.warnings.some((w) => w.includes("(W393)") || w.includes("(W394)")));
    assert.deepStrictEqual(startPrices({ config: defaults.config }), { ok: false, reason: "disabled_by_config" });
    const lone = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
      EVEJS_LNE_PRICES_ENABLED: "1", EVEJS_LNE_PRICES_MAX_INDEX_PERMILLE: "1000",
      EVEJS_LNE_PRICES_MIN_INDEX_PERMILLE: "1000" } });
    assert.ok(lone.warnings.some((w) => w.includes("(W393)")), lone.warnings.join(" | "));
    assert.ok(lone.warnings.some((w) => w.includes("(W394)")), lone.warnings.join(" | "));
    const wired = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
      EVEJS_LNE_PRICES_ENABLED: "1", EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1" } });
    assert.ok(!wired.warnings.some((w) => w.includes("(W393)") || w.includes("(W394)")), wired.warnings.join(" | "));
    const off = createUnavailablePrices("PRICES_DISABLED", "disabled_by_config");
    assert.strictEqual(off.indexOf(REGION_B, "hull:frigate"), 1000);
    assert.strictEqual(off.snapshot().size, 0);
    assert.deepStrictEqual([off.getStatus().state, off.getStatus().rows], ["off", 0]);
    assert.strictEqual(off.listRegion(REGION_B).reason, "PRICES_OFF");
    assert.strictEqual(off.topMovers({ sinceDays: 1, limit: 1 }).reason, "PRICES_OFF");
    withStore(driver, (opened) => {
      seedWorld(opened.store);
      assert.deepStrictEqual([tableRows(opened.store, INDEX_TABLE), tableRows(opened.store, DAYS_TABLE)], [[], []]);
    });
  });
};
