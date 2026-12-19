"use strict";

const { stationRecord } = require("../ice/buyOrders");

const MARKET_CLIENT_MODULE = "services/market/marketDaemonClient";
const MARKET_TOPOLOGY_MODULE = "services/market/marketTopology";
const WORLD_DATA_MODULE = "space/worldData";
const REJECTED_CODE = "MARKET_DAEMON_RPC_REJECTED";

function messageOf(err) {
  return String((err && err.message) || err);
}

function failure(err) {
  const detail = messageOf(err);
  if (err && err.code === REJECTED_CODE && err.marketDaemonOutcomeUnknown === false) {
    return { ok: false, reason: "MARKET_REJECTED", detail, unknown: false };
  }
  return { ok: false, reason: "MARKET_UNAVAILABLE", detail, unknown: Boolean(err && err.marketDaemonOutcomeUnknown) };
}

function rowsOf(value) {
  return Array.isArray(value) ? value : [];
}

function orderRowOf(result) {
  const row = result.row && typeof result.row === "object" ? result.row : result;
  const pick = (name) => (result[name] !== undefined ? result[name] : row[name]);
  return {
    order_id: pick("order_id"),
    owner_id: Number(pick("owner_id")) || 0,
    station_id: Number(pick("station_id")) || 0,
    type_id: Number(pick("type_id")) || 0,
    duration_days: Number(pick("duration_days")) || 0,
    bid: Boolean(pick("bid")),
    state: String(pick("state") || "open").trim().toLowerCase(),
  };
}

function createMarketOrders(daemon) {
  async function invoke(method, params) {
    try {
      return { ok: true, value: await daemon.call(method, params) };
    } catch (err) {
      return failure(err);
    }
  }

  return Object.freeze({
    async getBook(regionID, typeID) {
      const got = await invoke("GetOrders", { region_id: regionID, type_id: typeID });
      if (!got.ok) return got;
      const book = got.value && typeof got.value === "object" ? got.value : {};
      return { ok: true, book: { buys: rowsOf(book.buys), sells: rowsOf(book.sells) } };
    },
    async getOrder(orderID) {
      const got = await invoke("GetOrder", { order_id: String(orderID) });
      if (!got.ok) return got;
      if (!got.value || typeof got.value !== "object") {
        return { ok: false, reason: "MARKET_UNAVAILABLE", detail: "empty_response", unknown: false };
      }
      return { ok: true, order: orderRowOf(got.value) };
    },
    async placeBuyOrder(params) {
      const got = await invoke("PlaceOrder", params);
      if (!got.ok) return got;
      const orderID = got.value && typeof got.value === "object" ? got.value.order_id : undefined;
      if (orderID === undefined || orderID === null) {
        return { ok: false, reason: "MARKET_UNAVAILABLE", detail: "no_order_id", unknown: true };
      }
      return { ok: true, orderID: String(orderID) };
    },
    async cancelOrder(orderID) {
      const got = await invoke("CancelOrder", { order_id: String(orderID) });
      return got.ok ? { ok: true } : got;
    },
  });
}

function listNpcStations(worldData) {
  const stations = [];
  for (const system of rowsOf(worldData.getSolarSystems())) {
    for (const station of rowsOf(worldData.getStationsForSystem(system && system.solarSystemID))) {
      const record = stationRecord(station);
      if (record) stations.push(record);
    }
  }
  return stations.sort((left, right) => left.stationID - right.stationID);
}

function loadIceMarket(requireGame) {
  try {
    const client = requireGame(MARKET_CLIENT_MODULE);
    const topology = requireGame(MARKET_TOPOLOGY_MODULE);
    const world = requireGame(WORLD_DATA_MODULE);
    for (const loaded of [client, topology, world]) {
      if (!loaded || loaded.ok !== true) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: (loaded && loaded.reason) || "load_failed" };
    }
    const daemon = client.exports.marketDaemonClient;
    if (!daemon || typeof daemon.call !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "marketDaemonClient" };
    const rangeValue = topology.exports.RANGE_STATION;
    if (!Number.isSafeInteger(rangeValue)) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "RANGE_STATION" };
    return { ok: true, market: createMarketOrders(daemon), stations: listNpcStations(world.exports), rangeValue };
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

module.exports = { MARKET_CLIENT_MODULE, MARKET_TOPOLOGY_MODULE, WORLD_DATA_MODULE, createMarketOrders, listNpcStations,
  loadIceMarket };
