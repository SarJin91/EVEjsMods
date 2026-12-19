"use strict";

const ORDER_DURATION_DAYS = 3650;
const PRICE_TOLERANCE = 0.005;
const MIN_VOLUME = 1;
const WORMHOLE_REGION_MIN = 11000000;
const NPC_CORPORATION_MIN = 1000000;
const NPC_CORPORATION_MAX = 2000000;

function num(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function isNpcCorporationID(corporationID) {
  const id = num(corporationID);
  return Number.isSafeInteger(id) && id >= NPC_CORPORATION_MIN && id < NPC_CORPORATION_MAX;
}

function isSeedRow(row) {
  return String((row && row.source) || "").trim().toLowerCase() === "seed";
}

function stationRecord(station) {
  if (!station || typeof station !== "object") return null;
  const record = {
    stationID: num(station.stationID),
    corporationID: num(station.corporationID),
    solarSystemID: num(station.solarSystemID),
    constellationID: num(station.constellationID),
    regionID: num(station.regionID),
    stationName: String(station.stationName || ""),
    security: num(station.security),
  };
  if (!(record.stationID > 0) || !(record.regionID > 0) || record.regionID >= WORMHOLE_REGION_MIN) return null;
  if (!isNpcCorporationID(record.corporationID)) return null;
  return Object.freeze(record);
}

function placeParams(station, typeID, price, quantity, rangeValue) {
  return {
    owner_id: station.corporationID,
    is_corp: true,
    station_id: station.stationID,
    station_metadata: {
      station_id: station.stationID,
      solar_system_id: station.solarSystemID,
      constellation_id: station.constellationID,
      region_id: station.regionID,
      station_name: station.stationName,
      security: station.security,
    },
    type_id: typeID,
    price,
    quantity,
    min_volume: MIN_VOLUME,
    duration_days: ORDER_DURATION_DAYS,
    range_value: rangeValue,
    bid: true,
    source: "player",
  };
}

function lowestSeededSell(sells, price) {
  let lowest = null;
  for (const row of Array.isArray(sells) ? sells : []) {
    if (!isSeedRow(row)) continue;
    const ask = num(row.price, Number.NaN);
    if (!Number.isFinite(ask) || ask > price) continue;
    if (lowest === null || ask < lowest) lowest = ask;
  }
  return lowest;
}

function planRegion(input) {
  const { typeID, price, refillBelow, quantity, rangeValue } = input || {};
  if (!(price > 0) || !(quantity > 0) || !(refillBelow >= 0) || !Number.isFinite(Number(rangeValue))) {
    return { ok: false, reason: "PLAN_INPUT_INVALID" };
  }
  const book = input.book && typeof input.book === "object" ? input.book : {};
  const seeded = lowestSeededSell(book.sells, price);
  if (seeded !== null) return { ok: false, reason: "SEEDED_SELL_BELOW_BID", detail: seeded };
  const heldAt = new Set();
  for (const row of Array.isArray(book.buys) ? book.buys : []) {
    if (!row || row.bid === false || num(row.type_id, typeID) !== typeID) continue;
    if (num(row.price) < price - PRICE_TOLERANCE || num(row.vol_remaining) < refillBelow) continue;
    heldAt.add(num(row.station_id));
  }
  const place = [];
  let held = 0;
  for (const station of Array.isArray(input.stations) ? input.stations : []) {
    if (heldAt.has(station.stationID)) held += 1;
    else place.push(placeParams(station, typeID, price, quantity, rangeValue));
  }
  return { ok: true, place, held };
}

function cleanupCandidates(buys, stationOwnerOf, typeID) {
  const ids = [];
  for (const row of Array.isArray(buys) ? buys : []) {
    if (!row || row.bid === false || isSeedRow(row) || num(row.type_id, typeID) !== typeID) continue;
    if (num(row.duration_days, ORDER_DURATION_DAYS) !== ORDER_DURATION_DAYS) continue;
    if (stationOwnerOf(num(row.station_id)) === null) continue;
    if (row.order_id === undefined || row.order_id === null || row.order_id === "") continue;
    ids.push(String(row.order_id));
  }
  return ids;
}

function planCleanup(input) {
  const { stationOwnerOf, typeIDs } = input || {};
  const cancel = [];
  for (const order of Array.isArray(input && input.orders) ? input.orders : []) {
    if (!order || order.state !== "open" || order.bid !== true) continue;
    if (!typeIDs.has(num(order.type_id)) || num(order.duration_days) !== ORDER_DURATION_DAYS) continue;
    const owner = stationOwnerOf(num(order.station_id));
    if (owner === null || num(order.owner_id) !== owner) continue;
    cancel.push(String(order.order_id));
  }
  return { cancel };
}

module.exports = { ORDER_DURATION_DAYS, WORMHOLE_REGION_MIN, isNpcCorporationID, stationRecord, planRegion,
  cleanupCandidates, planCleanup };
