"use strict";

const assert = require("node:assert/strict");
const { createMarketOrders, loadIceMarket } = require("../../lib/adapter/marketOrders");
const { startIceBuyOrders } = require("../../lib/ice/buyOrderPump");
const { ORDER_DURATION_DAYS, planRegion } = require("../../lib/ice/buyOrders");
const { ICE_PRODUCTS } = require("../../lib/ice/products");
const { cfg } = require("../helpers");

const RANGE_STATION = -1;
const REGIONS = Object.freeze([10000002, 10000043]);
const WORMHOLE_REGION = 11000001;
const HEAVY_WATER = 16272;

function fakeWorld() {
  const systems = [];
  const stationsBySystem = new Map();
  let stationID = 60000001;
  REGIONS.forEach((regionID, regionIndex) => {
    for (let index = 0; index < 3; index += 1) {
      const solarSystemID = 30000001 + regionIndex * 10 + index;
      systems.push({ solarSystemID, regionID });
      stationsBySystem.set(solarSystemID, [{ stationID, corporationID: 1000035 + regionIndex, solarSystemID,
        constellationID: 20000001 + regionIndex, regionID, stationName: `Station ${stationID}`, security: 0.9 }]);
      stationID += 1;
    }
  });
  systems.push({ solarSystemID: 31000001, regionID: WORMHOLE_REGION });
  stationsBySystem.set(31000001, [{ stationID: 61000001, corporationID: 1000001, solarSystemID: 31000001,
    regionID: WORMHOLE_REGION, stationName: "J", security: -1 }]);
  stationsBySystem.get(30000001).push({ stationID: 61000002, corporationID: 98000001, solarSystemID: 30000001,
    regionID: REGIONS[0], stationName: "Player", security: 0.9 });
  return { getSolarSystems: () => systems, getStationsForSystem: (id) => stationsBySystem.get(id) || [] };
}

function orderRow(row) {
  return { order_id: row.order_id, price: row.price, vol_remaining: row.vol_remaining, type_id: row.type_id,
    min_volume: row.min_volume === undefined ? 1 : row.min_volume, bid: row.bid,
    duration_days: row.duration_days === undefined ? 90 : row.duration_days, station_id: row.station_id,
    region_id: row.region_id, source: row.source };
}

function fakeDaemon() {
  const orders = [];
  const placed = [];
  let nextID = 1;
  let down = false;
  const regionOf = (row) => row.region_id;
  const daemon = {
    async call(method, params) {
      if (down) {
        const err = new Error("market daemon rpc connection closed");
        err.marketDaemonRequestSent = false;
        throw err;
      }
      if (method === "GetOrders") {
        const rows = orders.filter((row) => row.state === "open" && regionOf(row) === params.region_id
          && row.type_id === params.type_id);
        return { buys: rows.filter((row) => row.bid).map(orderRow),
          sells: rows.filter((row) => !row.bid).map(orderRow) };
      }
      if (method === "GetOrder") {
        const row = orders.find((entry) => entry.order_id === params.order_id);
        if (!row) {
          const err = new Error(`order ${params.order_id} not found`);
          err.code = "MARKET_DAEMON_RPC_REJECTED";
          err.marketDaemonOutcomeUnknown = false;
          throw err;
        }
        return { order_id: row.order_id, owner_id: row.owner_id, is_corp: row.is_corp === true, state: row.state,
          source: row.source, last_state_change_at: null, row: orderRow(row) };
      }
      if (method === "PlaceOrder") {
        placed.push(params);
        return { order_id: daemon.add({ ...params, region_id: params.station_metadata.region_id,
          vol_remaining: params.quantity }) };
      }
      if (method === "CancelOrder") {
        orders.find((entry) => entry.order_id === params.order_id).state = "cancelled";
        return { state: "cancelled" };
      }
      throw new Error(`unexpected ${method}`);
    },
    add(row) {
      const order_id = String(nextID);
      nextID += 1;
      orders.push({ state: "open", source: "player", ...row, order_id });
      return order_id;
    },
    orders,
    placed,
    setDown(value) { down = value; },
  };
  return daemon;
}

function capture() {
  const lines = [];
  return { lines, logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } };
}

const MANUAL_TIMERS = Object.freeze({ setTimeout: () => ({}), clearTimeout() {} });

function startPump(daemon, settings = {}, logger = capture().logger) {
  const loaded = loadIceMarket((rel) => ({
    "services/market/marketDaemonClient": { ok: true, exports: { marketDaemonClient: daemon } },
    "services/market/marketTopology": { ok: true, exports: { RANGE_STATION } },
    "space/worldData": { ok: true, exports: fakeWorld() },
  })[rel] || { ok: false, reason: "file_not_found" });
  assert.equal(loaded.ok, true);
  return startIceBuyOrders({ market: loaded.market, stations: loaded.stations, rangeValue: loaded.rangeValue,
    settings: cfg(settings), logger, timers: MANUAL_TIMERS });
}

async function runSweep(pump) {
  const sweeps = pump.stats().sweeps;
  let passes = 0;
  while (pump.stats().sweeps === sweeps && !pump.stats().done) {
    await pump.runPass();
    passes += 1;
    assert.ok(passes < 100, "sweep ends");
  }
  return passes;
}

module.exports = ({ test }) => {
  test("ice buy orders empty book gets one order per station and product", async () => {
    const daemon = fakeDaemon();
    const { lines, logger } = capture();
    const pump = startPump(daemon, {}, logger);
    assert.deepEqual([pump.ok, pump.mode, pump.types, pump.stations], [true, "maintain", 7, 6]);
    await runSweep(pump);
    assert.equal(daemon.placed.length, REGIONS.length * 3 * ICE_PRODUCTS.length);
    const first = daemon.placed.find((params) => params.type_id === HEAVY_WATER);
    assert.deepEqual(first, {
      owner_id: 1000035, is_corp: true, station_id: 60000001,
      station_metadata: { station_id: 60000001, solar_system_id: 30000001, constellation_id: 20000001,
        region_id: REGIONS[0], station_name: "Station 60000001", security: 0.9 },
      type_id: HEAVY_WATER, price: 110, quantity: 1000000, min_volume: 1, duration_days: ORDER_DURATION_DAYS,
      range_value: RANGE_STATION, bid: true, source: "player",
    });
    assert.ok(daemon.placed.every((params) => params.station_id < 61000000));
    assert.deepEqual(lines, ["ice buy orders: sweep placed=42 held=0 skipped=0 failed=0 cancelled=0"]);
  });

  test("ice buy orders restart places nothing new", async () => {
    const daemon = fakeDaemon();
    await runSweep(startPump(daemon));
    const before = daemon.placed.length;
    const { lines, logger } = capture();
    await runSweep(startPump(daemon, {}, logger));
    assert.equal(daemon.placed.length, before);
    assert.deepEqual(lines, ["ice buy orders: sweep placed=0 held=42 skipped=0 failed=0 cancelled=0"]);
  });

  test("ice buy orders refill a drained order and skip a region with cheap seeded sells", async () => {
    const daemon = fakeDaemon();
    await runSweep(startPump(daemon));
    const drained = daemon.orders.find((row) => row.type_id === HEAVY_WATER && row.station_id === 60000002);
    drained.vol_remaining = 99999;
    daemon.add({ region_id: REGIONS[1], station_id: 60000004, type_id: 16273, price: 80, vol_remaining: 10,
      bid: false, source: "seed" });
    daemon.orders.filter((row) => row.type_id === 16273 && row.region_id === REGIONS[1] && row.bid)
      .forEach((row) => { row.vol_remaining = 0; });
    const before = daemon.placed.length;
    const { lines, logger } = capture();
    await runSweep(startPump(daemon, {}, logger));
    assert.deepEqual(daemon.placed.slice(before).map((p) => [p.type_id, p.station_id]), [[HEAVY_WATER, 60000002]]);
    assert.deepEqual(lines, [
      `ice buy orders: Liquid Ozone skipped in region ${REGIONS[1]} - seeded sell 80 at or below bid 90`,
      "ice buy orders: sweep placed=1 held=38 skipped=1 failed=0 cancelled=0",
    ]);
    assert.deepEqual(planRegion({ typeID: 1, price: 0, refillBelow: 0, quantity: 1, rangeValue: -1 }),
      { ok: false, reason: "PLAN_INPUT_INVALID" });
  });

  test("ice buy orders budget continues from the cursor and retries when the market is down", async () => {
    const daemon = fakeDaemon();
    const { lines, logger } = capture();
    const pump = startPump(daemon, { iceBuyOrdersMaxPlacePerPass: 5 }, logger);
    await pump.runPass();
    assert.equal(daemon.placed.length, 5);
    daemon.setDown(true);
    await pump.runPass();
    assert.equal(daemon.placed.length, 5);
    assert.equal(pump.stats().sweep.failed, 1);
    daemon.setDown(false);
    const passes = await runSweep(pump);
    assert.equal(daemon.placed.length, 42);
    assert.equal(passes, 8);
    const keys = daemon.placed.map((p) => `${p.type_id}:${p.station_id}`);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(lines, ["ice buy orders: sweep placed=42 held=0 skipped=0 failed=1 cancelled=0"]);
  });

  test("ice buy orders price zero cancels earlier orders of that product", async () => {
    const daemon = fakeDaemon();
    await runSweep(startPump(daemon));
    const { lines, logger } = capture();
    const pump = startPump(daemon, { iceBuyPriceHeavyWater: 0 }, logger);
    assert.equal(pump.types, 6);
    await runSweep(pump);
    const cancelled = daemon.orders.filter((row) => row.state === "cancelled");
    assert.equal(cancelled.length, REGIONS.length * 3);
    assert.ok(cancelled.every((row) => row.type_id === HEAVY_WATER));
    assert.deepEqual(lines, ["ice buy orders: sweep placed=0 held=36 skipped=0 failed=0 cancelled=6"]);
  });

  test("ice buy orders cleanup cancels only own orders", async () => {
    const daemon = fakeDaemon();
    await runSweep(startPump(daemon));
    const own = daemon.orders.length;
    const lne = daemon.add({ region_id: REGIONS[0], station_id: 60000001, type_id: HEAVY_WATER, price: 120,
      vol_remaining: 5, bid: true, owner_id: 1000035, duration_days: 3 });
    const player = daemon.add({ region_id: REGIONS[0], station_id: 60000001, type_id: HEAVY_WATER, price: 120,
      vol_remaining: 5, bid: true, owner_id: 90000001, duration_days: ORDER_DURATION_DAYS });
    const air = daemon.add({ region_id: REGIONS[0], station_id: 60000001, type_id: 60771, price: 10,
      vol_remaining: 114, bid: true, owner_id: 1000035, duration_days: ORDER_DURATION_DAYS });
    const { lines, logger } = capture();
    const pump = startPump(daemon, { iceBuyOrdersEnabled: false, iceBuyOrdersMaxPlacePerPass: 10 }, logger);
    assert.equal(pump.mode, "cleanup");
    await runSweep(pump);
    await runSweep(pump);
    assert.equal(pump.stats().done, true);
    const cancelled = daemon.orders.filter((row) => row.state === "cancelled").map((row) => row.order_id);
    assert.equal(cancelled.length, own);
    for (const id of [lne, player, air]) assert.ok(!cancelled.includes(id));
    assert.deepEqual(lines, [`ice buy orders: cleanup done cancelled=${own}`]);
    assert.equal(daemon.placed.length, own);
  });

  test("ice buy orders off when a seam is missing", () => {
    const loaded = loadIceMarket((rel) => (rel === "space/worldData" ? { ok: true, exports: fakeWorld() }
      : { ok: false, reason: "file_not_found" }));
    assert.deepEqual(loaded, { ok: false, reason: "SEAM_UNAVAILABLE", detail: "file_not_found" });
    const market = createMarketOrders({ call: async () => { throw new Error("market daemon rpc request timed out"); } });
    return market.placeBuyOrder({}).then((result) => assert.equal(result.reason, "MARKET_UNAVAILABLE"));
  });
};
