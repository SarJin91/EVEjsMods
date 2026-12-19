"use strict";

const assert = require("node:assert/strict");
const { isSeedOrderId, filterBook, filterSummary } = require("../../lib/core/marketFilter");
const { WRAPPED, ALL_REGIONS_WRAPPED, wrapMarketDaemon } = require("../../lib/adapter/marketHook");
const { createRuntime } = require("../../lib/runtime");
const loader = require("../../loader");
const { cfg, tempDir, removeDir } = require("../helpers");

const SEED_MIN = 2000000000000000000n;
const BPO = 1001;
const MODULE = 2001;
const CATEGORIES = Object.freeze({ [BPO]: 9, [MODULE]: 7 });
const DAEMON_PATH = "/srv/services/market/marketDaemonClient";
const PARENT = Object.freeze({ filename: "/srv/services/market/marketProxyService.js" });
const OWN_REGION = 10000002;
const OTHER_REGION = 10000043;
const SUMMARY_METHODS = ["GetRegionBest", "GetSystemAsks", "GetStationAsks"];

function sell(orderId, typeId, source) {
  return { order_id: String(orderId), type_id: typeId, price: 100, bid: false, source };
}

function buy(orderId, typeId) {
  return { order_id: String(orderId), type_id: typeId, price: 50, bid: true, source: "seed" };
}

function mixedBook() {
  return {
    sells: [sell("2000000000000000005", BPO, "seed"), sell(123, BPO, "seed"), sell("2000000000000000006", MODULE,
      "seed")],
    buys: [buy("4000000000000000001", BPO)],
  };
}

function summaryRows() {
  return [{ type_id: BPO, best_ask_price: 10 }, { type_id: MODULE, best_ask_price: 20 }];
}

function rules(overrides = {}) {
  return { categoryOf: (typeId) => CATEGORIES[typeId] || 0, categories: new Set([9]), minSeedId: SEED_MIN,
    filterBuys: true, ...overrides };
}

function createDaemonModule(respond) {
  const calls = [];
  class MarketDaemonClient {
    async call(method, params) {
      calls.push({ method, params });
      return respond(method, params);
    }
  }
  return { exports: { MarketDaemonClient, marketDaemonClient: new MarketDaemonClient() }, calls };
}

function fakeAdapter(marketState) {
  const modules = {
    "services/inventory/itemTypeRegistry": { resolveItemByTypeID: (typeID) => ({ typeID,
      categoryID: CATEGORIES[typeID] || 0 }) },
  };
  return {
    runProbe: () => ({ passed: true, problems: [],
      pillars: { core: "ok", claim: "drift", discovery: "drift", market: marketState } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (modules[relPath] ? { ok: true, exports: modules[relPath] }
      : { ok: false, reason: "not_in_game_modules" }),
  };
}

function startRuntime(root, settings, marketState = "ok", marketWrapped = undefined) {
  const lines = [];
  const runtime = createRuntime({ settings: cfg({ discoveryEnabled: false, claimEnabled: false, ...settings }),
    dataDir: root, logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} },
    resolveDriver: () => ({ ok: true, Database: null }), openStore: () => ({ ok: true, store: { close() {} } }),
    bootId: "boot-market", marketWrapped });
  runtime.start(fakeAdapter(marketState));
  return { runtime, lines };
}

function installLoader(root, settings, daemonExports, beforeBlueprintResearch) {
  const lines = [];
  const logger = { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} };
  const moduleApi = { _load: (request) => (request === DAEMON_PATH ? daemonExports : {}), _cache: {},
    _resolveFilename: (request) => request };
  if (beforeBlueprintResearch) {
    const previousLoad = moduleApi._load;
    moduleApi._load = function allRegionsLoad(request) {
      const result = previousLoad.apply(this, arguments);
      if (request === DAEMON_PATH) beforeBlueprintResearch(result.MarketDaemonClient.prototype);
      return result;
    };
  }
  const installed = loader.install({ settings: cfg(settings), dataDir: root, moduleApi, globalObj: {}, logger,
    env: {}, isMainThread: true });
  assert.equal(installed.ok, true);
  return { ctx: installed.ctx, moduleApi, lines };
}

function wrapAllRegions(proto) {
  const previous = proto.call;
  if (previous[ALL_REGIONS_WRAPPED]) return;
  const wrapped = function call(method, params, options) {
    if (method !== "GetOrders") return previous.apply(this, arguments);
    const self = this;
    return Promise.all([params.region_id, OTHER_REGION].map((regionId) => previous.call(self, "GetOrders",
      { region_id: regionId, type_id: params.type_id }, options)))
      .then((books) => ({ sells: books.flatMap((b) => b.sells), buys: books.flatMap((b) => b.buys) }));
  };
  Object.defineProperty(wrapped, ALL_REGIONS_WRAPPED, { value: true });
  proto.call = wrapped;
}

function regionBook(method, params) {
  if (method !== "GetOrders") return [];
  const region = params.region_id;
  return {
    sells: [sell(`20000000000000${region}`, params.type_id, "seed"), sell(region, params.type_id, "player")],
    buys: [buy(`40000000000000${region}`, params.type_id)],
  };
}

function seedCategoryRows(book) {
  return [...book.sells, ...book.buys].filter((row) => isSeedOrderId(row.order_id, SEED_MIN)
    && CATEGORIES[row.type_id] === 9);
}

module.exports = ({ test }) => {
  test("market filter drops seed blueprints only", async () => {
    assert.equal(isSeedOrderId("2000000000000000000", SEED_MIN), true);
    assert.equal(isSeedOrderId(4000000000000000001n, SEED_MIN), true);
    assert.equal(isSeedOrderId("1999999999999999999", SEED_MIN), false);
    assert.equal(isSeedOrderId(123, SEED_MIN), false);
    assert.equal(isSeedOrderId("abc", SEED_MIN), false);
    assert.equal(isSeedOrderId(null, SEED_MIN), false);

    const book = mixedBook();
    const filtered = filterBook(book, rules());
    assert.equal(filtered.removed, 2);
    assert.deepEqual(filtered.book.sells.map((r) => r.order_id), ["123", "2000000000000000006"]);
    assert.deepEqual(filtered.book.buys, []);
    assert.equal(book.sells.length, 3);
    const keptBuys = filterBook(book, rules({ filterBuys: false }));
    assert.equal(keptBuys.book.buys, book.buys);
    const untouched = { sells: [sell(5, BPO, "player")], buys: [] };
    assert.equal(filterBook(untouched, rules()).book, untouched);
    const rows = summaryRows();
    assert.deepEqual(filterSummary(rows, rules()).rows.map((r) => r.type_id), [MODULE]);
    const moduleRows = [{ type_id: MODULE }];
    assert.equal(filterSummary(moduleRows, rules()).rows, moduleRows);

    const root = tempDir("market");
    try {
      const { runtime, lines } = startRuntime(root, {});
      assert.equal(runtime.pillars.market, "on");
      assert.ok(lines.some((line) => / market=on /.test(line)), lines.join("\n"));
      const daemon = createDaemonModule((method) => (method === "GetOrders" ? mixedBook() : summaryRows()));
      const { ctx, moduleApi } = installLoader(root, {}, daemon.exports);
      moduleApi._load(DAEMON_PATH, PARENT);
      ctx.runtime = runtime;
      const client = daemon.exports.marketDaemonClient;
      const result = await client.call("GetOrders", { region_id: OWN_REGION, type_id: BPO });
      assert.deepEqual(result.sells.map((r) => r.order_id), ["123", "2000000000000000006"]);
      assert.deepEqual(result.buys, []);
      for (const method of SUMMARY_METHODS) {
        assert.deepEqual((await client.call(method, {})).map((r) => r.type_id), [MODULE], method);
      }
      assert.equal(runtime.counters.market.rowsRemoved, 2);
      assert.equal(runtime.counters.market.summaryRowsRemoved, 3);
      assert.match(runtime.summary(), /marketRemoved=5 marketErrors=0/);

      const plain = { sells: [sell("2000000000000000007", MODULE, "seed")], buys: [] };
      assert.equal(runtime.onMarketResult("GetOrders", { type_id: MODULE }, plain), plain);

      const { runtime: noSummaries } = startRuntime(root, { marketFilterSummaries: false });
      assert.equal(noSummaries.shouldFilterMarket("GetRegionBest"), false);
      const summaryResult = summaryRows();
      const summaryDaemon = createDaemonModule(() => summaryResult);
      const second = installLoader(root, { marketFilterSummaries: false }, summaryDaemon.exports);
      second.moduleApi._load(DAEMON_PATH, PARENT);
      second.ctx.runtime = noSummaries;
      for (const method of SUMMARY_METHODS) {
        assert.equal(await summaryDaemon.exports.marketDaemonClient.call(method, {}), summaryResult, method);
      }
    } finally {
      removeDir(root);
    }
  });

  test("market filter is transparent when off", async () => {
    const root = tempDir("market-off");
    try {
      for (const settings of [{ marketFilterEnabled: false }, { enabled: false }]) {
        const daemon = createDaemonModule(() => mixedBook());
        const before = daemon.exports.MarketDaemonClient.prototype.call;
        const moduleApi = { _load: () => daemon.exports, _cache: {}, _resolveFilename: (request) => request };
        loader.install({ settings: cfg(settings), dataDir: root, moduleApi, globalObj: {}, env: {},
          isMainThread: true, logger: { log() {}, logError() {}, debug() {} } });
        moduleApi._load(DAEMON_PATH, PARENT);
        assert.equal(daemon.exports.MarketDaemonClient.prototype.call, before, JSON.stringify(settings));
      }

      const shared = mixedBook();
      const failure = new Error("daemon down");
      const daemon = createDaemonModule((method) => {
        if (method === "Health") throw failure;
        return shared;
      });
      const { ctx, moduleApi } = installLoader(root, {}, daemon.exports);
      moduleApi._load(DAEMON_PATH, PARENT);
      const client = daemon.exports.marketDaemonClient;
      assert.equal(await client.call("GetOrders", { type_id: BPO }), shared);

      const { runtime } = startRuntime(root, {});
      runtime.ready = false;
      ctx.runtime = runtime;
      assert.equal(await client.call("GetOrders", { type_id: BPO }), shared);

      const { runtime: drift } = startRuntime(root, {}, "drift");
      assert.equal(drift.pillars.market, "drift");
      ctx.runtime = drift;
      assert.equal(await client.call("GetOrders", { type_id: BPO }), shared);

      const { runtime: live } = startRuntime(root, {});
      ctx.runtime = live;
      for (const method of ["FillOrder", "PlaceOrder", "GetOrder"]) {
        assert.equal(await client.call(method, {}), shared, method);
      }
      await assert.rejects(client.call("Health", {}), (err) => err === failure);
      assert.notEqual(await client.call("GetOrders", { type_id: BPO }), shared);

      live.marketRules = Object.freeze({ ...live.marketRules, categoryOf: () => { throw new Error("registry"); } });
      assert.equal(await client.call("GetOrders", { type_id: BPO }), shared);
      assert.equal(live.counters.market.errors, 1);

      const proto = { call: async () => 1 };
      const bare = { MarketDaemonClient: function MarketDaemonClient() {} };
      bare.MarketDaemonClient.prototype = proto;
      const handler = { shouldFilter: () => false, apply: (m, p, r) => r, onError() {} };
      assert.deepEqual(wrapMarketDaemon(bare, handler), { ok: true, wrapsAllRegions: false });
      assert.deepEqual(wrapMarketDaemon(bare, handler), { ok: false, reason: "ALREADY_WRAPPED" });
      assert.deepEqual(wrapMarketDaemon({}, handler), { ok: false, reason: "SYMBOL_MISSING" });

      const taken = createDaemonModule(() => shared);
      Object.defineProperty(taken.exports.MarketDaemonClient.prototype.call, WRAPPED, { value: true });
      const refused = installLoader(root, {}, taken.exports);
      refused.moduleApi._load(DAEMON_PATH, PARENT);
      assert.equal(refused.ctx.state.marketWrapped, false);
      const { runtime: unwrapped, lines } = startRuntime(root, {}, "ok", () => refused.ctx.state.marketWrapped);
      assert.equal(unwrapped.pillars.market, "drift");
      assert.equal(unwrapped.marketRules, null);
      assert.ok(lines.some((line) => / market=drift /.test(line)), lines.join("\n"));
      assert.equal(startRuntime(root, {}, "ok", () => true).runtime.pillars.market, "on");
    } finally {
      removeDir(root);
    }
  });

  test("market filter chains with all regions", async () => {
    const root = tempDir("market-chain");
    try {
      for (const blueprintResearchInner of [true, false]) {
        const daemon = createDaemonModule(regionBook);
        const { runtime } = startRuntime(root, {});
        const setup = blueprintResearchInner
          ? installLoader(root, {}, daemon.exports)
          : installLoader(root, {}, daemon.exports, wrapAllRegions);
        setup.ctx.runtime = runtime;
        setup.moduleApi._load(DAEMON_PATH, PARENT);
        setup.moduleApi._load(DAEMON_PATH, PARENT);
        const proto = daemon.exports.MarketDaemonClient.prototype;
        if (blueprintResearchInner) {
          assert.equal(proto.call[WRAPPED], true);
          wrapAllRegions(proto);
        } else {
          assert.equal(proto.call[WRAPPED], true);
          assert.equal(proto.call[ALL_REGIONS_WRAPPED], true);
        }
        const book = await daemon.exports.marketDaemonClient.call("GetOrders", { region_id: OWN_REGION, type_id: BPO });
        assert.deepEqual(seedCategoryRows(book), [], `blueprintResearchInner=${blueprintResearchInner}`);
        assert.deepEqual(book.sells.map((r) => r.order_id), [String(OWN_REGION), String(OTHER_REGION)]);
        assert.equal(daemon.calls.filter((c) => c.method === "GetOrders").length, 2);
        const warnings = setup.lines.filter((line) => /market filter wraps marketAllRegions/.test(line));
        assert.equal(warnings.length, blueprintResearchInner ? 0 : 1, setup.lines.join("\n"));
      }
    } finally {
      removeDir(root);
    }
  });
};
