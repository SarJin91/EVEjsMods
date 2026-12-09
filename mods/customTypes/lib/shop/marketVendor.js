"use strict";

const { SEED_ORDER_ID_MIN } = require("./marketPlan");
const { serverModuleRequire } = require("./vendor");

const MODULES = Object.freeze({
  daemon: "services/market/marketDaemonClient",
  world: "space/worldData",
});

const SEED_SOURCE = "seed";
const RANGE_STATION = -1;
const DURATION_DAYS = 3650;
const MIN_VOLUME = 1;

const DAEMON_RPC_REJECTED = "MARKET_DAEMON_RPC_REJECTED";
const DAEMON_UNAVAILABLE_PHRASES = Object.freeze([
  "market daemon rpc connect timeout",
  "market daemon rpc socket closed before connect",
  "market daemon rpc connection is not ready",
  "market daemon rpc connection closed",
  "market daemon rpc request timed out",
  "econnrefused",
  "econnreset",
  "enetunreach",
  "ehostunreach",
]);

function errorText(error) {
  return String(error && error.message ? error.message : error || "").slice(0, 300);
}

function isDaemonOutcomeUnknown(error) {
  return Boolean(error && error.marketDaemonOutcomeUnknown === true);
}

function isDaemonRejection(error) {
  return Boolean(error && error.code === DAEMON_RPC_REJECTED && error.marketDaemonOutcomeUnknown === false);
}

function isDaemonUnavailable(error) {
  if (isDaemonOutcomeUnknown(error)) return true;
  if (error && error.marketDaemonRequestSent === false) return true;
  const message = errorText(error).toLowerCase();
  return DAEMON_UNAVAILABLE_PHRASES.some((phrase) => message.includes(phrase));
}

function orderIDOf(value) {
  if (value === undefined || value === null) return null;
  try {
    const big = BigInt(String(value).trim());
    return big > 0n ? big.toString() : null;
  } catch (_error) {
    return null;
  }
}

function stationMetadataFrom(station, stationID) {
  if (!station || typeof station !== "object") return undefined;
  if (Number(station.stationID) !== Number(stationID) || station.isStructure) return undefined;
  return {
    station_id: Number(station.stationID), solar_system_id: Number(station.solarSystemID),
    constellation_id: Number(station.constellationID), region_id: Number(station.regionID),
    station_name: String(station.stationName || ""), security: Number(station.security || 0),
  };
}

function readFailure(error) {
  return { ok: false, reason: isDaemonUnavailable(error) ? "unavailable" : "failed", detail: errorText(error) };
}

function marketRowOf(row) {
  const orderID = orderIDOf(row && row.order_id);
  if (orderID === null || BigInt(orderID) >= SEED_ORDER_ID_MIN) return null;
  return {
    orderID,
    stationID: Number(row.station_id),
    typeID: Number(row.type_id),
    price: Number(row.price),
    volRemaining: Number(row.vol_remaining),
  };
}

function isSeedSell(row) {
  return Boolean(row) && row.bid !== true && String(row.source || "").toLowerCase() === SEED_SOURCE;
}

function createMarketVendor(deps = {}) {
  const requireModule = deps.requireModule || serverModuleRequire(deps.runtimeRoot);
  let daemon;
  let world;
  try {
    const loaded = requireModule(MODULES.daemon);
    daemon = loaded && loaded.marketDaemonClient;
  } catch (_error) {
    daemon = null;
  }
  if (!daemon || typeof daemon.call !== "function") return { ok: false, reason: "NO_DAEMON_CLIENT" };
  try {
    world = requireModule(MODULES.world);
  } catch (_error) {
    world = null;
  }
  if (!world || typeof world.getStationByID !== "function") return { ok: false, reason: "NO_WORLD_DATA" };

  function stationRow(stationID) {
    try {
      const row = world.getStationByID(Number(stationID));
      return row && row.isStructure !== true && Number(row.stationID) === Number(stationID) ? row : null;
    } catch (_error) {
      return null;
    }
  }

  function station(stationID) {
    const row = stationRow(stationID);
    if (!row) return null;
    return { stationID: Number(row.stationID), solarSystemID: Number(row.solarSystemID),
      constellationID: Number(row.constellationID), regionID: Number(row.regionID) };
  }

  async function placeSell({ ownerID, stationID, typeID, price, quantity }) {
    const metadata = stationMetadataFrom(stationRow(stationID), stationID);
    if (!metadata) return { ok: false, reason: "rejected", detail: `station ${stationID} unknown` };
    let result;
    try {
      result = await daemon.call("PlaceOrder", {
        owner_id: ownerID,
        is_corp: true,
        station_id: stationID,
        station_metadata: metadata,
        type_id: typeID,
        price,
        quantity,
        min_volume: MIN_VOLUME,
        duration_days: DURATION_DAYS,
        range_value: RANGE_STATION,
        bid: false,
        source: SEED_SOURCE,
      });
    } catch (error) {
      const detail = errorText(error);
      if (isDaemonRejection(error)) return { ok: false, reason: "rejected", detail };
      if (isDaemonOutcomeUnknown(error)) return { ok: false, reason: "unknown", detail };
      if (isDaemonUnavailable(error)) return { ok: false, reason: "unavailable", detail };
      return { ok: false, reason: "unknown", detail };
    }
    const orderID = orderIDOf(result && typeof result === "object" ? result.order_id : undefined);
    if (orderID === null) return { ok: false, reason: "unknown", detail: "no order id" };
    return { ok: true, orderID };
  }

  async function cancel(orderID) {
    try {
      const result = await daemon.call("CancelOrder", { order_id: String(orderID) });
      return { ok: true, state: String((result && result.state) || "") };
    } catch (error) {
      if (errorText(error) === `order ${orderID} not found`) return { ok: true, state: "missing" };
      return readFailure(error);
    }
  }

  async function readOrder(orderID) {
    let result;
    try {
      result = await daemon.call("GetOrder", { order_id: String(orderID) });
    } catch (error) {
      if (errorText(error) === `order ${orderID} not found`) return { ok: false, reason: "missing" };
      return readFailure(error);
    }
    if (!result || typeof result !== "object") return { ok: false, reason: "failed", detail: "empty response" };
    return {
      ok: true,
      order: {
        ownerID: Number(result.owner_id),
        isCorp: result.is_corp === true,
        state: String(result.state || "").toLowerCase(),
        source: String(result.source || "").toLowerCase(),
      },
    };
  }

  async function listOpenSeedSells(regionID, typeID) {
    let book;
    try {
      book = await daemon.call("GetOrders", { region_id: regionID, type_id: typeID });
    } catch (error) {
      return readFailure(error);
    }
    const rows = [];
    for (const row of (book && Array.isArray(book.sells) ? book.sells : [])) {
      if (!isSeedSell(row) || Number(row.type_id) !== Number(typeID)) continue;
      const mapped = marketRowOf(row);
      if (mapped) rows.push(mapped);
    }
    return { ok: true, rows };
  }

  async function listOwnerOpenSeedSells(ownerID) {
    let result;
    try {
      result = await daemon.call("GetCorporationOrders", { owner_id: ownerID, is_corp: true });
    } catch (error) {
      return readFailure(error);
    }
    const rows = [];
    for (const order of (Array.isArray(result) ? result : [])) {
      if (!order || String(order.state || "").toLowerCase() !== "open") continue;
      const row = order.row && typeof order.row === "object" ? order.row : null;
      if (!row || !isSeedSell({ bid: row.bid, source: order.source })) continue;
      const mapped = marketRowOf({ ...row, order_id: order.order_id ?? row.order_id });
      if (mapped) rows.push(mapped);
    }
    return { ok: true, rows };
  }

  return {
    ok: true,
    reason: null,
    vendor: { station, placeSell, cancel, readOrder, listOpenSeedSells, listOwnerOpenSeedSells },
  };
}

module.exports = {
  DURATION_DAYS,
  MODULES,
  RANGE_STATION,
  createMarketVendor,
  isDaemonOutcomeUnknown,
  isDaemonRejection,
  isDaemonUnavailable,
  stationMetadataFrom,
};
