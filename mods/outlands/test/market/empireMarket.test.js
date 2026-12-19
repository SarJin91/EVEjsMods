"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { createMarketPolicy } = require("../../lib/market/policy");
const { filterBook, filterSummary } = require("../../lib/market/filter");
const { MODULES } = require("../../lib/adapter/empireMarketWrap");
const { GAME_MODULES, PILLARS } = require("../../lib/adapter/gameModules");
const { probeModules, formatProbeLog } = require("../../lib/adapter/index");
const { createRuntime } = require("../../lib/runtime");
const { loadConfig } = require("../../config");
const { cfg, tempDir, removeDir } = require("../helpers");
const {
  JITA, PIRATE, NO_FACTION, STRUCTURE, JITA_SYSTEM, PIRATE_SYSTEM, FORGE, VENAL, EMPTY_REGION,
  VELDSPAR, HEAVY_WATER, SKILLBOOK, CANNON, BPO, UNKNOWN, TYPES,
  rules, world, row, bookOf, summaryRows, fakeVendor, capture, install, ids,
} = require("./fakeMarket");

const BPR_LIB = path.resolve(__dirname, "..", "..", "..", "blueprintResearch", "lib");
const { wrapMarketDaemon } = require(path.join(BPR_LIB, "adapter", "marketHook.js"));
const bprFilter = require(path.join(BPR_LIB, "core", "marketFilter.js"));

module.exports = ({ test }) => {
  test("empire market policy station kinds and allowed types", () => {
    const policy = createMarketPolicy(rules(), world());
    assert.equal(policy.stationKind(PIRATE), "free");
    assert.equal(policy.stationKind(JITA), "restricted");
    assert.equal(policy.stationKind(NO_FACTION), "restricted");
    assert.equal(policy.stationKind(STRUCTURE), "free");
    assert.deepEqual(policy.counts, { free: 1, restricted: 2 });
    assert.equal(policy.systemHasFree(PIRATE_SYSTEM), true);
    assert.equal(policy.systemHasFree(JITA_SYSTEM), false);
    assert.equal(policy.regionHasFree(VENAL), true);
    assert.equal(policy.regionHasFree(FORGE), false);
    assert.equal(createMarketPolicy(rules({ restrictStructures: true }), world()).stationKind(STRUCTURE), "restricted");
    for (const typeID of [VELDSPAR, HEAVY_WATER, SKILLBOOK, BPO]) assert.equal(policy.isTypeAllowed(typeID), true, typeID);
    assert.equal(policy.isTypeAllowed(CANNON), false);
    assert.equal(createMarketPolicy(rules({ exemptTypeIds: [CANNON] }), world()).isTypeAllowed(CANNON), true);
    assert.equal(policy.isTypeAllowed(UNKNOWN), true);
    assert.equal(policy.isTypeAllowed(UNKNOWN), true);
    assert.equal(policy.unknownTypeCount(), 1);
    assert.equal(policy.isRowBlocked({ type_id: CANNON, station_id: JITA }), true);
    assert.equal(policy.isRowBlocked({ type_id: CANNON, station_id: PIRATE }), false);
    assert.equal(policy.isRowBlocked({ type_id: VELDSPAR, station_id: JITA }), false);
  });

  test("empire market pure filters keep the input when nothing is removed", () => {
    const policy = createMarketPolicy(rules(), world());
    const veldspar = bookOf(VELDSPAR);
    assert.equal(filterBook(veldspar, policy).result, veldspar);
    const cannon = bookOf(CANNON);
    const filtered = filterBook(cannon, policy);
    assert.equal(filtered.removed, 3);
    assert.deepEqual(ids(filtered.result.sells), [3, 4]);
    assert.deepEqual(ids(filtered.result.buys), [6]);
    assert.equal(cannon.sells.length, 4, "input not mutated");
    const rows = summaryRows();
    assert.equal(filterSummary(rows, policy, "station", PIRATE).result, rows);
    assert.deepEqual(filterSummary(rows, policy, "system", JITA_SYSTEM).result.map((entry) => entry.type_id), [VELDSPAR]);
  });

  test("empire market player order book hides forbidden rows at restricted stations", async () => {
    const vendor = fakeVendor();
    const installed = install(vendor);
    const cannon = await vendor.proxy.Handle_GetOrders([CANNON], {});
    assert.deepEqual(ids(cannon.sells), [3, 4]);
    assert.deepEqual(ids(cannon.buys), [6]);
    const heavyWater = bookOf(HEAVY_WATER);
    const same = fakeVendor(() => heavyWater);
    install(same);
    assert.equal(await same.proxy.Handle_GetOrders([HEAVY_WATER], {}), heavyWater);
    for (const typeID of [VELDSPAR, SKILLBOOK]) {
      const book = await vendor.proxy.Handle_GetOrders([typeID], {});
      assert.equal(book.sells.length, 4, typeID);
    }
    assert.equal(installed.counters.rowsRemoved, 3);
    assert.equal(installed.restore(), true);
    assert.equal(vendor.MarketDaemonClient.prototype.call, vendor.originals.call);
    assert.equal(vendor.MarketProxyService.prototype.Handle_GetOrders, vendor.originals.orders);
  });

  test("empire market daemon calls outside a player request are unchanged", async () => {
    const vendor = fakeVendor();
    const installed = install(vendor);
    const direct = await vendor.daemon.call("GetOrders", { region_id: FORGE, type_id: CANNON });
    assert.equal(direct.sells.length, 4);
    assert.equal(direct.buys.length, 2);
    assert.equal(installed.counters.calls, 0);
    const scoped = await installed.scope.run(() => vendor.daemon.call("GetOrders", { region_id: FORGE, type_id: CANNON }));
    assert.deepEqual(ids(scoped.sells), [3, 4]);
    installed.restore();
  });

  test("empire market summaries follow the scope", async () => {
    const vendor = fakeVendor();
    const installed = install(vendor);
    const types = (rows) => rows.map((entry) => entry.type_id);
    assert.deepEqual(types(await vendor.proxy.Handle_GetStationAsks([], { stationid: JITA })), [VELDSPAR]);
    assert.deepEqual(types(await vendor.proxy.Handle_GetStationAsks([], { stationid: PIRATE })), [VELDSPAR, CANNON]);
    assert.deepEqual(types(await vendor.proxy.Handle_GetSystemAsks([], { solarsystemid2: JITA_SYSTEM })), [VELDSPAR]);
    assert.deepEqual(types(await vendor.proxy.Handle_GetSystemAsks([], { solarsystemid2: PIRATE_SYSTEM })),
      [VELDSPAR, CANNON]);
    assert.deepEqual(types(await vendor.proxy.Handle_GetRegionBest([], { regionid: EMPTY_REGION })), [VELDSPAR]);
    assert.deepEqual(types(await vendor.proxy.Handle_GetRegionBest([], { regionid: VENAL })), [VELDSPAR, CANNON]);
    assert.equal(installed.counters.summaryRowsRemoved, 3);
    installed.restore();
  });

  test("empire market summaries keep forbidden types whose best ask is at a free station", () => {
    const policy = createMarketPolicy(rules(), world());
    const rows = [{ type_id: CANNON, best_ask_price: 99, best_ask_station_id: STRUCTURE },
      { type_id: CANNON, best_ask_price: 98, best_ask_station_id: JITA },
      { type_id: CANNON, best_ask_price: 97 }];
    const prices = (result) => result.map((entry) => entry.best_ask_price);
    assert.deepEqual(prices(filterSummary(rows, policy, "region", EMPTY_REGION).result), [99]);
    assert.deepEqual(prices(filterSummary(rows, policy, "system", JITA_SYSTEM).result), [99]);
    assert.deepEqual(prices(filterSummary(rows, policy, "station", JITA).result), []);
    const restricted = createMarketPolicy(rules({ restrictStructures: true }), world());
    assert.deepEqual(prices(filterSummary(rows, restricted, "region", EMPTY_REGION).result), []);
  });

  test("empire market composes with the blueprint research filter in both orders", async () => {
    const seedBpo = { ...row("2000000000000000123", BPO, JITA, false, "seed") };
    const customBpo = { ...row(7001, BPO, JITA, false, "player") };
    const book = (typeID) => (typeID === BPO ? { sells: [seedBpo, customBpo], buys: [] } : bookOf(typeID));
    const bprRules = { categoryOf: (typeID) => (TYPES.get(typeID) || {}).categoryID, categories: new Set([9]),
      minSeedId: BigInt("2000000000000000000"), filterBuys: true };
    const bprHandler = { shouldFilter: (method) => method === "GetOrders",
      apply: (_method, _params, result) => bprFilter.filterBook(result, bprRules).book };
    const run = async (outlandsFirst) => {
      const vendor = fakeVendor(book);
      if (outlandsFirst) install(vendor);
      assert.equal(wrapMarketDaemon({ MarketDaemonClient: vendor.MarketDaemonClient }, bprHandler).ok, true);
      if (!outlandsFirst) install(vendor);
      return { bpo: await vendor.proxy.Handle_GetOrders([BPO], {}),
        cannon: await vendor.proxy.Handle_GetOrders([CANNON], {}) };
    };
    const inner = await run(true);
    const outer = await run(false);
    assert.deepEqual(inner, outer);
    assert.deepEqual(ids(inner.bpo.sells), [7001]);
    assert.deepEqual(ids(inner.cannon.sells), [3, 4]);
  });

  test("empire market off or drift installs nothing", () => {
    const startWith = (settings, pillarState) => {
      const vendor = fakeVendor();
      const { lines, logger } = capture();
      const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false,
        iceBuyOrdersEnabled: false, gateTollEnabled: false, ...settings }), logger });
      runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1, pillarState,
        requireGame: vendor.requireGame });
      const unchanged = vendor.MarketDaemonClient.prototype.call === vendor.originals.call
        && vendor.MarketProxyService.prototype.Handle_GetOrders === vendor.originals.orders;
      return { runtime, unchanged, lines, line: lines.find((entry) => entry.startsWith("empire market")) };
    };
    const off = startWith({ empireMarketEnabled: false }, () => "ok");
    assert.equal(off.line, "empire market: off");
    assert.equal(off.unchanged, true);
    const drift = startWith({}, (pillar) => (pillar === PILLARS.EMPIRE_MARKET ? "drift" : "ok"));
    assert.equal(drift.line, "empire market: off - SEAM_UNAVAILABLE: probe");
    assert.equal(drift.unchanged, true);
    const on = startWith({}, () => "ok");
    assert.equal(on.line, "empire market: on (2 restricted stations, 1 free stations, listings refused)");
    assert.equal(on.unchanged, false);
    assert.equal(on.lines.some((entry) => entry.includes("warning")), false);
    on.runtime.empireMarket.restore();
    const none = startWith({ empireMarketFreeFactionIds: [500099], empireMarketRefuseListings: false }, () => "ok");
    assert.equal(none.line, "empire market: on (3 restricted stations, 0 free stations)");
    assert.ok(none.lines.includes(
      "empire market: warning - no NPC station belongs to a free faction, every NPC station is restricted"));
    none.runtime.empireMarket.restore();

    const vendor = fakeVendor();
    delete vendor.MarketProxyService.prototype.Handle_GetOrders;
    const table = GAME_MODULES.filter((entry) => entry.pillar === PILLARS.EMPIRE_MARKET);
    const report = probeModules(table, vendor.requireGame);
    assert.equal(report.pillars[PILLARS.EMPIRE_MARKET], "drift");
    assert.deepEqual(formatProbeLog(report, table.length),
      [`DRIFT ${MODULES.proxy}.Handle_GetOrders missing - empireMarket off`]);
  });

  test("empire market id lists accept arrays and comma text", () => {
    const dir = tempDir("empire-market");
    try {
      const env = { EVEJS_DATA_ROOT: dir, EVEJS_OUTLANDS_EMPIRE_MARKET_EXEMPT_TYPE_IDS: "2929, 691",
        EVEJS_OUTLANDS_EMPIRE_MARKET_ALLOWED_GROUP_IDS: "423,x" };
      const { settings, warnings } = loadConfig({ env, modDir: dir });
      assert.deepEqual(settings.empireMarketExemptTypeIds, [CANNON, BPO]);
      assert.deepEqual(settings.empireMarketAllowedGroupIds, [423, 711, 4168]);
      assert.ok(warnings.some((line) => line.includes("EMPIRE_MARKET_ALLOWED_GROUP_IDS")));
    } finally {
      removeDir(dir);
    }
  });
};
