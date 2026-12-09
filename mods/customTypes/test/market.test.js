"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const runtimeRoot = path.resolve(modDir, "../..");
const configModule = require(path.join(modDir, "config.js"));
const shopCatalog = require(path.join(modDir, "lib", "shop", "catalog.js"));
const marketPlan = require(path.join(modDir, "lib", "shop", "marketPlan.js"));
const marketVendor = require(path.join(modDir, "lib", "shop", "marketVendor.js"));
const market = require(path.join(modDir, "lib", "shop", "market.js"));
const loader = require(path.join(modDir, "loader.js"));
const packLib = require(path.join(modDir, "lib", "pack.js"));

const NO_DIR = path.join(modDir, "no-such-dir");
const JITA = 60003760;
const AMARR = 60008494;
const REGIONS = Object.freeze({ [JITA]: 10000002, [AMARR]: 10000043 });
const ISSUER = 1000129;
const BP_A = 341001;
const BP_B = 341002;
const BP_PLAIN = 341003;

const target = (stationID, typeID, price = 5000000, quantity = 5) => ({
  stationID, regionID: REGIONS[stationID], typeID, price, quantity,
});
const row = (orderID, stationID, typeID, price = 5000000, volRemaining = 5) => ({
  orderID: String(orderID), stationID, typeID, price, volRemaining,
});

function marketConfig(env = {}) {
  return configModule.load(NO_DIR, { EVEJS_CUSTOMTYPES_SHOP_STATIONS: `${JITA},${AMARR}`, ...env }).shop;
}

function rigPlan() {
  return {
    packs: [{
      packID: "hangar-fleet-rigs",
      typeRows: [
        { typeID: BP_A, marketGroupID: 1240 },
        { typeID: BP_B, marketGroupID: 1243 },
        { typeID: BP_PLAIN, marketGroupID: null },
      ],
      definitions: [BP_A, BP_B, BP_PLAIN].map((typeID) => ({ blueprintTypeID: typeID, blueprintName: `BP ${typeID}`,
        maxProductionLimit: 1, activities: {} })),
      shop: { [BP_A]: { listed: true, price: 5000000 }, [BP_B]: { listed: true, price: 50000000 },
        [BP_PLAIN]: { listed: true, price: 7000000 } },
    }],
  };
}

function makeFakeVendor() {
  const orders = new Map();
  let next = 100;
  const calls = [];
  const world = { unavailable: false, placeOutcome: null };
  const add = (fields) => {
    next += 1;
    const orderID = String(next);
    orders.set(orderID, { ownerID: ISSUER, isCorp: true, state: "open", source: "seed", ...fields });
    return orderID;
  };
  const rowsOf = (predicate) => [...orders.entries()]
    .filter(([, order]) => order.state === "open" && order.source === "seed" && predicate(order))
    .map(([orderID, order]) => row(orderID, order.stationID, order.typeID, order.price, order.volRemaining));
  const down = () => (world.unavailable ? { ok: false, reason: "unavailable", detail: "connection is not ready" } : null);
  const vendor = {
    station: (stationID) => (REGIONS[stationID] ? { stationID, solarSystemID: 1, constellationID: 2,
      regionID: REGIONS[stationID] } : null),
    async placeSell(p) {
      calls.push(["place", p.stationID, p.typeID]);
      if (down()) return down();
      const orderID = add({ ownerID: p.ownerID, stationID: p.stationID, regionID: REGIONS[p.stationID], typeID: p.typeID,
        price: p.price, volRemaining: p.quantity });
      if (world.placeOutcome === "unknown") return { ok: false, reason: "unknown", detail: "timed out" };
      return { ok: true, orderID };
    },
    async cancel(orderID) {
      calls.push(["cancel", orderID]);
      if (down()) return down();
      orders.get(orderID).state = "cancelled";
      return { ok: true, state: "cancelled" };
    },
    async readOrder(orderID) {
      calls.push(["read", orderID]);
      if (down()) return down();
      const order = orders.get(orderID);
      return order ? { ok: true, order: { ownerID: order.ownerID, isCorp: order.isCorp, state: order.state,
        source: order.source } } : { ok: false, reason: "missing" };
    },
    async listOpenSeedSells(regionID, typeID) {
      if (down()) return down();
      return { ok: true, rows: rowsOf((order) => order.regionID === regionID && order.typeID === typeID) };
    },
    async listOwnerOpenSeedSells(ownerID) {
      if (down()) return down();
      return { ok: true, rows: rowsOf((order) => order.ownerID === ownerID && order.isCorp) };
    },
  };
  return { vendor, orders, calls, world, add, open: () => rowsOf(() => true) };
}

function runnerOf(fake, targets, cfg = marketConfig(), extra = {}) {
  const logs = [];
  const errors = [];
  const timers = [];
  const runner = market.startMarket({
    vendor: fake.vendor, cfg, targets, issuerCorporationID: ISSUER,
    log: (line) => logs.push(line), logError: (line) => errors.push(line),
    setTimer: (fn, ms) => { timers.push(ms); return timers.length; }, clearTimer: () => {},
    ...extra,
  });
  return { runner, logs, errors, timers };
}

const WORLD_STORE = Object.freeze({ _processRole: "world", read: () => ({ success: false, data: null }), tableExists: () => false });

function marketDeps(fake, timers = []) {
  return {
    inspectMarket: () => ({ ok: true, reports: [] }),
    makeMarketVendor: () => ({ ok: true, reason: null, vendor: fake.vendor }),
    makeMarketRunner: (deps) => market.startMarket({ ...deps, setTimer: (fn, ms) => { timers.push(ms); return timers.length; },
      clearTimer: () => {} }),
  };
}

async function bootWith(runtime) {
  const bootstrap = { bootWorld: () => Promise.resolve("booted") };
  assert.deepStrictEqual(runtime.apply("bootstrap", bootstrap), { ok: true });
  assert.strictEqual(await bootstrap.bootWorld(), "booted");
  await new Promise((resolve) => setImmediate(resolve));
}

function addRow(fake, stationID, typeID, extra = {}) {
  return fake.add({ stationID, regionID: REGIONS[stationID], typeID, price: typeID === BP_B ? 50000000 : 5000000,
    volRemaining: 5, ...extra });
}

module.exports = function registerMarketTests(test) {
  test("MK1 market plan: empty book places every pair, a matching book is quiet, wrong price/excess/untargeted cancel, budget defers", () => {
    const targets = [target(AMARR, BP_A), target(JITA, BP_B, 50000000), target(JITA, BP_A)];
    const empty = marketPlan.planMarket({ targets, rows: [], maxActions: 20 });
    assert.deepStrictEqual(empty.actions.map((action) => [action.kind, action.stationID, action.typeID, action.price, action.quantity]),
      [["PLACE", JITA, BP_A, 5000000, 5], ["PLACE", JITA, BP_B, 50000000, 5], ["PLACE", AMARR, BP_A, 5000000, 5]]);
    assert.strictEqual(empty.deferred, 0);

    const matching = [row(11, JITA, BP_A), row(12, JITA, BP_B, 50000000.004), row(13, AMARR, BP_A)];
    assert.deepStrictEqual(marketPlan.planMarket({ targets, rows: matching, maxActions: 20 }), { actions: [], deferred: 0 });

    const messy = [row(11, JITA, BP_A), row(14, JITA, BP_A, 5000000, 3), row(10, JITA, BP_A, 5000000, 5),
      row(12, JITA, BP_B, 40000000), row(13, AMARR, BP_A), row(15, AMARR, BP_B), row(16, 60011866, BP_A)];
    const cleaned = marketPlan.planMarket({ targets, rows: messy, maxActions: 20 });
    assert.deepStrictEqual(cleaned.actions, [
      { kind: "PLACE", stationID: JITA, regionID: REGIONS[JITA], typeID: BP_B, price: 50000000, quantity: 5 },
      { kind: "CANCEL", orderID: "15", typeID: BP_B, reason: "untargeted" },
      { kind: "CANCEL", orderID: "16", typeID: BP_A, reason: "untargeted" },
      { kind: "CANCEL", orderID: "12", typeID: BP_B, reason: "price" },
      { kind: "CANCEL", orderID: "11", typeID: BP_A, reason: "excess" },
      { kind: "CANCEL", orderID: "14", typeID: BP_A, reason: "excess" },
    ]);

    const budget = marketPlan.planMarket({ targets, rows: messy, maxActions: 2 });
    assert.deepStrictEqual([budget.actions.map((action) => action.kind + (action.reason ? `:${action.reason}` : "")), budget.deferred],
      [["PLACE", "CANCEL:untargeted"], 4]);
  });

  test("MK2 market plan: a low row is refilled PLACE before CANCEL low; a cut between them heals on the next pass", () => {
    const targets = [target(JITA, BP_A), target(AMARR, BP_A)];
    const low = marketPlan.planMarket({ targets, rows: [row(21, JITA, BP_A, 5000000, 2), row(22, AMARR, BP_A)], maxActions: 20 });
    assert.deepStrictEqual(low.actions, [
      { kind: "PLACE", stationID: JITA, regionID: REGIONS[JITA], typeID: BP_A, price: 5000000, quantity: 5 },
      { kind: "CANCEL", orderID: "21", typeID: BP_A, reason: "low" },
    ]);

    const missing = [target(60011866, BP_B)];
    const cut = marketPlan.planMarket({ targets: [...targets, ...missing], rows: [row(21, JITA, BP_A, 5000000, 2), row(22, AMARR, BP_A)],
      maxActions: 2 });
    assert.deepStrictEqual([cut.actions.map((action) => `${action.kind}:${action.typeID}`), cut.deferred],
      [["PLACE:341002", "PLACE:341001"], 1]);

    const healed = marketPlan.planMarket({ targets, maxActions: 20,
      rows: [row(21, JITA, BP_A, 5000000, 2), row(30, JITA, BP_A, 5000000, 5), row(22, AMARR, BP_A)] });
    assert.deepStrictEqual(healed, { actions: [{ kind: "CANCEL", orderID: "21", typeID: BP_A, reason: "excess" }], deferred: 0 });
  });

  test("MK3 market runner: config, targets, restart without duplicates, unknown place healed, unavailable retried, foreign rows kept", async () => {
    const cfg = marketConfig();
    assert.deepStrictEqual({ ...cfg.market, problems: [...cfg.market.problems] },
      { enabled: true, quantity: 5, passSeconds: 120, maxActionsPerPass: 20, problems: [] });
    const bad = configModule.load(NO_DIR, { EVEJS_CUSTOMTYPES_SHOP_MARKET_QUANTITY: "0", EVEJS_CUSTOMTYPES_SHOP_ENABLED: "1" });
    assert.deepStrictEqual([bad.problems, bad.shopProblems, bad.shop.enabled, bad.shop.market.enabled], [[], [], true, false]);
    assert.match(bad.shop.market.problems[0], /EVEJS_CUSTOMTYPES_SHOP_MARKET_QUANTITY must be an integer 1-1000/u);
    const sharedBad = configModule.load(NO_DIR, { EVEJS_CUSTOMTYPES_SHOP_STATIONS: "x" }).shop.market;
    assert.deepStrictEqual([sharedBad.enabled, sharedBad.problems.length], [false, 1]);

    const catalog = shopCatalog.buildCatalog(rigPlan(), cfg);
    assert.deepStrictEqual(catalog.map((entry) => [entry.typeID, entry.marketGroupID]), [[BP_A, 1240], [BP_B, 1243], [BP_PLAIN, null]]);
    const built = marketPlan.buildMarketTargets(catalog, cfg, (stationID) => REGIONS[stationID] || null);
    assert.deepStrictEqual(built.targets.map((entry) => [entry.stationID, entry.typeID, entry.price]),
      [[JITA, BP_A, 5000000], [JITA, BP_B, 50000000], [AMARR, BP_A, 5000000], [AMARR, BP_B, 50000000]]);
    const copy = marketConfig({ EVEJS_CUSTOMTYPES_SHOP_BLUEPRINT_KIND: "copy" });
    assert.deepStrictEqual(marketPlan.buildMarketTargets(shopCatalog.buildCatalog(rigPlan(), copy), copy, () => 1),
      { ok: false, reason: "BLUEPRINT_COPY", targets: [], skippedStations: [] });

    const fake = makeFakeVendor();
    const first = runnerOf(fake, built.targets);
    assert.deepStrictEqual([first.runner.state(), first.timers, first.logs], ["STARTING", [120000],
      ["market: 2 types at 2 stations, quantity 5"]]);
    const placed = await first.runner.runPass();
    assert.deepStrictEqual([placed.placed, placed.cancelled, placed.open, first.runner.state()], [4, 0, 4, "RUNNING"]);
    assert.strictEqual(first.logs[1], "market: placed 4, cancelled 0, deferred 0, open 4");
    const quiet = await first.runner.runPass();
    assert.deepStrictEqual([quiet.placed, quiet.cancelled, quiet.open, first.logs.length], [0, 0, 4, 2]);

    const restarted = runnerOf(fake, built.targets);
    const again = await restarted.runner.runPass();
    assert.deepStrictEqual([again.placed, again.cancelled, again.open], [0, 0, 4]);

    const sold = fake.open().find((entry) => entry.stationID === JITA && entry.typeID === BP_A);
    fake.orders.get(sold.orderID).volRemaining = 0;
    fake.orders.get(sold.orderID).state = "filled";
    fake.world.placeOutcome = "unknown";
    const unsure = await restarted.runner.runPass();
    assert.deepStrictEqual([unsure.placed, unsure.ok], [0, true]);
    fake.world.placeOutcome = null;
    const extra = fake.add({ stationID: JITA, regionID: REGIONS[JITA], typeID: BP_A, price: 5000000, volRemaining: 5 });
    const excess = await restarted.runner.runPass();
    assert.deepStrictEqual([excess.placed, excess.cancelled], [0, 1]);
    assert.strictEqual(fake.orders.get(extra).state, "cancelled");

    fake.world.unavailable = true;
    const down = await restarted.runner.runPass();
    assert.deepStrictEqual([down.ok, down.reason, restarted.runner.state()], [false, "UNAVAILABLE", "RUNNING"]);
    fake.world.unavailable = false;

    const foreign = fake.add({ ownerID: 98000001, stationID: AMARR, regionID: REGIONS[AMARR], typeID: BP_B, price: 1,
      volRemaining: 5 });
    fake.calls.length = 0;
    const guarded = await restarted.runner.runPass();
    assert.deepStrictEqual([guarded.cancelled, fake.orders.get(foreign).state], [0, "open"]);
    assert.deepStrictEqual(fake.calls, [["read", foreign]]);
    assert.deepStrictEqual(restarted.errors, [
      `market: order at ${JITA}/${BP_A} outcome unknown - timed out; a duplicate is cancelled by a later pass`,
      "market: pass failed (UNAVAILABLE) - read: connection is not ready; retrying every 120 s",
      `market: order ${foreign} skipped - not a seed sell order of corporation ${ISSUER}`,
    ]);
    assert.ok(restarted.logs.includes("market: passes work again after 1 failed"), restarted.logs.join(" | "));
    assert.strictEqual(restarted.runner.stats().lastError, "read: connection is not ready");
    fake.calls.length = 0;
    await restarted.runner.runPass();
    assert.deepStrictEqual([fake.calls, restarted.errors.length], [[], 3]);

    const cleanup = runnerOf(fake, built.targets, cfg, { cleanupOnly: true });
    const swept = await cleanup.runner.runPass();
    assert.deepStrictEqual([swept.cancelled, swept.open, cleanup.runner.state()], [4, 0, "STOPPED"]);
    assert.ok(cleanup.logs.includes("market cleanup done, 0 orders left"));
    assert.deepStrictEqual(fake.open().map((entry) => entry.orderID), [foreign]);
  });

  test("MK4 market vendor + runner: PlaceOrder carries source seed; a daemon that stores player cancels the row and turns the mode off", async () => {
    const daemonOrders = new Map();
    const daemonCalls = [];
    let nextID = 500;
    const daemon = {
      async call(method, params) {
        daemonCalls.push([method, params]);
        if (method === "PlaceOrder") {
          nextID += 1;
          daemonOrders.set(String(nextID), { order_id: String(nextID), owner_id: params.owner_id, is_corp: params.is_corp,
            state: "open", source: "player", row: { order_id: String(nextID), station_id: params.station_id,
              type_id: params.type_id, price: params.price, vol_remaining: params.quantity, bid: false } });
          return { order_id: String(nextID) };
        }
        if (method === "GetOrder") return daemonOrders.get(params.order_id);
        if (method === "CancelOrder") {
          daemonOrders.get(params.order_id).state = "cancelled";
          return { order_id: params.order_id, state: "cancelled" };
        }
        if (method === "GetCorporationOrders") return [...daemonOrders.values()];
        if (method === "GetOrders") return { sells: [], buys: [] };
        throw new Error(`unexpected ${method}`);
      },
    };
    const world = {
      getStationByID: (stationID) => (stationID === JITA ? { stationID: JITA, solarSystemID: 30000142, constellationID: 20000020,
        regionID: 10000002, stationName: "Jita IV - Moon 4", security: 0.95 } : null),
    };
    const made = marketVendor.createMarketVendor({ requireModule: (relative) => (relative === marketVendor.MODULES.daemon
      ? { marketDaemonClient: daemon } : world) });
    assert.deepStrictEqual([made.ok, made.reason], [true, null]);
    assert.deepStrictEqual(marketVendor.createMarketVendor({ requireModule: () => ({}) }), { ok: false, reason: "NO_DAEMON_CLIENT" });
    assert.deepStrictEqual(made.vendor.station(JITA), { stationID: JITA, solarSystemID: 30000142, constellationID: 20000020,
      regionID: 10000002 });

    const logs = [];
    const errors = [];
    const runner = market.startMarket({ vendor: made.vendor, cfg: marketConfig(), targets: [target(JITA, BP_A), target(JITA, BP_B)],
      issuerCorporationID: ISSUER, log: (line) => logs.push(line), logError: (line) => errors.push(line),
      setTimer: () => 1, clearTimer: () => {} });
    const pass = await runner.runPass();
    const place = daemonCalls.find(([method]) => method === "PlaceOrder")[1];
    assert.deepStrictEqual(place, { owner_id: ISSUER, is_corp: true, station_id: JITA, station_metadata: { station_id: JITA,
      solar_system_id: 30000142, constellation_id: 20000020, region_id: 10000002, station_name: "Jita IV - Moon 4", security: 0.95 },
    type_id: BP_A, price: 5000000, quantity: 5, min_volume: 1, duration_days: 3650, range_value: -1, bid: false, source: "seed" });
    assert.deepStrictEqual([pass.placed, pass.reason, runner.state()], [0, "OFF", "OFF"]);
    assert.deepStrictEqual(daemonCalls.map(([method]) => method),
      ["GetCorporationOrders", "GetOrders", "GetOrders", "PlaceOrder", "GetOrder", "CancelOrder"]);
    assert.strictEqual(daemonOrders.get("501").state, "cancelled");
    assert.deepStrictEqual(errors, ["market mode off: the market daemon stored the order as player"]);
    daemonCalls.length = 0;
    const after = await runner.runPass();
    assert.deepStrictEqual([after.ok, after.reason, daemonCalls], [true, "OFF", []]);
    assert.strictEqual(runner.stats().state, "OFF");

    const unavailable = Object.assign(new Error("market daemon RPC connection is not ready"), { marketDaemonRequestSent: false });
    const rejected = Object.assign(new Error("bad price"), { code: "MARKET_DAEMON_RPC_REJECTED", marketDaemonOutcomeUnknown: false });
    assert.deepStrictEqual([marketVendor.isDaemonUnavailable(unavailable), marketVendor.isDaemonRejection(rejected),
      marketVendor.isDaemonRejection(unavailable)], [true, true, false]);
  });

  test("MK5 vendor facts: seed sell branch and delivery, station range, daemon expiry only for player rows", () => {
    const read = (relative) => fs.readFileSync(path.join(runtimeRoot, ...relative.split("/")), "utf8").replace(/\r\n/gu, "\n");
    const proxy = read("server/src/services/market/marketProxyService.js");
    assert.ok(proxy.includes("String(sellOrder && sellOrder.source || \"\").toLowerCase() === \"seed\";"), "seed sell branch");
    assert.ok(proxy.includes("function deliverSeedItemToCharacter("), "seed delivery");
    assert.ok(proxy.includes("function buildSeedSellFillSaga({"), "seed sell fill saga");
    assert.match(read("server/src/services/market/marketTopology.js"), /^const RANGE_STATION = -1;$/mu);
    assert.strictEqual(marketVendor.RANGE_STATION, -1);
    const probe = require(path.join(modDir, "lib", "viability.js")).inspectMarket(runtimeRoot);
    assert.deepStrictEqual(probe.reports.filter((report) => !report.ok), []);
    const stateFile = path.join(runtimeRoot, "externalservices", "market-server", "src", "state.rs");
    if (fs.existsSync(stateFile)) {
      const state = fs.readFileSync(stateFile, "utf8").replace(/\r\n/gu, "\n");
      assert.ok(state.includes("CREATE INDEX IF NOT EXISTS idx_market_orders_player_due\n"
        + "               ON market_orders (datetime(issued_at, '+' || duration_days || ' days'), order_id)\n"
        + "               WHERE source = 'player' AND state = 'open';"), "expiry index covers player rows only");
    }
  });

  test("MK6 market runner: sweep holds while actions are deferred; seed rows of a previous issuer are cancelled, character rows kept", async () => {
    const fake = makeFakeVendor();
    const orphan = addRow(fake, AMARR, BP_B);
    const one = marketConfig({ EVEJS_CUSTOMTYPES_SHOP_MARKET_MAX_ACTIONS_PER_PASS: "1" });
    const { runner } = runnerOf(fake, [target(JITA, BP_A)], one);
    const first = await runner.runPass();
    assert.deepStrictEqual([first.placed, first.cancelled, first.deferred, runner.state()], [1, 0, 1, "SWEEP"]);
    const second = await runner.runPass();
    assert.deepStrictEqual([second.placed, second.cancelled, second.deferred, runner.state()], [0, 1, 0, "RUNNING"]);
    assert.strictEqual(fake.orders.get(orphan).state, "cancelled");

    const previousIssuer = 1000125;
    const old = addRow(fake, JITA, BP_A, { ownerID: previousIssuer });
    const pilot = addRow(fake, JITA, BP_A, { ownerID: 90000001, isCorp: false });
    const restarted = runnerOf(fake, [target(JITA, BP_A)]);
    const swept = await restarted.runner.runPass();
    assert.deepStrictEqual([swept.placed, swept.cancelled, fake.orders.get(old).state, fake.orders.get(pilot).state],
      [0, 1, "cancelled", "open"]);
    assert.ok(restarted.logs.includes(`market: order ${old} of corporation ${previousIssuer} cancelled - a seed sell order `
      + "of a previous issuer"), restarted.logs.join(" | "));
    assert.deepStrictEqual(restarted.errors, [`market: order ${pilot} skipped - not a seed sell order of corporation ${ISSUER}`]);
  });

  test("MK7 market cleanup only: open rows of the issuer are cancelled within the budget, then STOPPED", async () => {
    const fake = makeFakeVendor();
    addRow(fake, JITA, BP_A);
    addRow(fake, AMARR, BP_B);
    const cfg = marketConfig({ EVEJS_CUSTOMTYPES_SHOP_MARKET_MAX_ACTIONS_PER_PASS: "1" });
    const cleanup = runnerOf(fake, [target(JITA, BP_A)], cfg, { cleanupOnly: true });
    assert.deepStrictEqual([cleanup.timers, cleanup.logs], [[0], []]);
    const first = await cleanup.runner.runPass();
    assert.deepStrictEqual([first.cancelled, first.deferred, first.open, cleanup.runner.state()], [1, 1, 1, "CLEANUP"]);
    const second = await cleanup.runner.runPass();
    assert.deepStrictEqual([second.cancelled, second.deferred, second.open, cleanup.runner.state()], [1, 0, 0, "STOPPED"]);
    assert.deepStrictEqual(fake.open(), []);
    assert.deepStrictEqual(cleanup.logs, ["market: placed 0, cancelled 1, deferred 1, open 1",
      "market cleanup done, 0 orders left", "market: placed 0, cancelled 1, deferred 0, open 0"]);
    fake.calls.length = 0;
    const after = await cleanup.runner.runPass();
    assert.deepStrictEqual([after.ok, after.reason, fake.calls], [true, "STOPPED", []]);
  });

  test("MK8 loader with ENABLED=0: the world process gets the market cleanup only, no types and no shop", async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ct-market-off-"));
    const fake = makeFakeVendor();
    const orderID = addRow(fake, JITA, BP_A);
    const logs = [];
    const errors = [];
    const timers = [];
    const before = Module._load;
    let installed;
    try {
      installed = loader.install({
        environment: { EVEJS_CUSTOMTYPES_ENABLED: "0", EVEJS_GAMESTORE_OWNER_ROLE: "world", EVEJS_DATA_ROOT: dataRoot },
        logFn: (line) => logs.push(line), logErrorFn: (line) => errors.push(line), ...marketDeps(fake, timers),
      });
    } finally {
      Module._load = before;
      delete globalThis[loader.INSTALL_FLAG];
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
    assert.deepStrictEqual([installed.active, installed.reason], [false, "disabled"]);
    const runtime = installed.marketCleanup.runtime;
    const reference = { readStaticTable: () => ({}), readStaticRows: () => [] };
    const original = reference.readStaticTable;
    assert.deepStrictEqual(runtime.apply("reference", reference), { ok: true });
    assert.strictEqual(reference.readStaticTable, original);
    assert.deepStrictEqual(runtime.apply("industry", { clearIndustryStaticCaches: () => assert.fail("industry touched") }),
      { ok: true });
    runtime.apply("store", WORLD_STORE);
    await bootWith(runtime);
    assert.deepStrictEqual([timers, runtime.state.shopRunner, runtime.state.plan, runtime.state.cleanupResult],
      [[0], null, null, null]);
    const pass = await runtime.state.marketRunner.runPass();
    assert.deepStrictEqual([pass.cancelled, runtime.state.marketRunner.state(), fake.orders.get(orderID).state],
      [1, "STOPPED", "cancelled"]);
    assert.deepStrictEqual(errors, []);
    assert.ok(logs.includes("market cleanup done, 0 orders left"), logs.join(" | "));
  });

  test("MK9 CLEANUP=1 with open market orders: no item is removed and one line says how many orders are still open", async () => {
    const runtimeWith = (fake) => {
      const logs = [];
      const errors = [];
      const removed = [];
      const runtime = loader._testing.createRuntime({
        config: { enabled: true, cleanup: true, shop: marketConfig({ EVEJS_CUSTOMTYPES_SHOP_MARKET_MAX_ACTIONS_PER_PASS: "1" }) },
        entries: [], environment: { EVEJS_GAMESTORE_OWNER_ROLE: "world" }, marketMode: "cleanup",
        logFn: (line) => logs.push(line), logErrorFn: (line) => errors.push(line), ...marketDeps(fake),
        makeShopVendor: () => ({ countOutstandingHolding: () => ({ ok: true, count: 0 }) }),
      });
      runtime.apply("store", WORLD_STORE);
      runtime.apply("items", { listItemsMatching: () => [], removeInventoryItem: (itemID) => {
        removed.push(itemID);
        return { success: true };
      } });
      return { runtime, logs, errors, removed };
    };
    const fake = makeFakeVendor();
    addRow(fake, JITA, BP_A);
    addRow(fake, AMARR, BP_B);
    const held = runtimeWith(fake);
    await bootWith(held.runtime);
    assert.strictEqual(held.runtime.state.cleanupResult, null);
    await held.runtime.state.marketRunner.runPass();
    assert.deepStrictEqual(held.runtime.state.cleanupResult, { ok: false, reason: "market-orders-open", count: 1 });
    assert.deepStrictEqual(held.errors, ["cleanup waits: 1 market orders still open - nothing removed; restart after the line "
      + "\"market cleanup done, 0 orders left\""]);
    await held.runtime.state.marketRunner.runPass();
    assert.deepStrictEqual([held.removed, held.runtime.state.marketRunner.state(), fake.open(), held.errors.length],
      [[], "STOPPED", [], 1]);

    const clear = runtimeWith(makeFakeVendor());
    await bootWith(clear.runtime);
    await clear.runtime.state.marketRunner.runPass();
    assert.deepStrictEqual(clear.runtime.state.cleanupResult, { ok: false, reason: "no-plan" });
  });

  test("MK10 shipped packs: every type sets overrides.marketGroupID explicitly", () => {
    const loaded = packLib.loadPackFiles(loader.DATA_DIR);
    assert.deepStrictEqual(loaded.problems, []);
    const missing = loaded.entries.flatMap((entry) => entry.pack.types
      .filter((type) => !type.overrides || !Object.prototype.hasOwnProperty.call(type.overrides, "marketGroupID"))
      .map((type) => `${entry.file}:${type.typeID}`));
    assert.deepStrictEqual(missing, []);
    const rigs = loaded.entries.find((entry) => entry.file === "hangar-fleet-rigs.json").pack.types;
    assert.deepStrictEqual(rigs.filter((type) => type.overrides.marketGroupID !== null).map((type) => type.typeID),
      [...Array.from({ length: 20 }, (_, index) => 341670 + index), 341694, 341695, 341696, 341697]);
  });
};
