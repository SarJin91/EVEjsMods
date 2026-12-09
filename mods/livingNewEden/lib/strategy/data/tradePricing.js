"use strict";

const PERMILLE = 1000;
const TYPE_PREFIX = "type:";
const GROUP_PREFIX = "group:";

const isIndex = (v) => Number.isSafeInteger(v) && v > 0;

function commodityOfItemKey(itemKey) {
  if (typeof itemKey !== "string") return null;
  if (itemKey.startsWith(TYPE_PREFIX)) {
    const id = Number(itemKey.slice(TYPE_PREFIX.length));
    return Number.isSafeInteger(id) && id > 0 ? `min:${id}` : null;
  }
  if (itemKey.startsWith(GROUP_PREFIX) && itemKey.length > GROUP_PREFIX.length) {
    return `hull:${itemKey.slice(GROUP_PREFIX.length)}`;
  }
  return null;
}

function pricedRef(refMilli, indexPermille) {
  if (!Number.isSafeInteger(refMilli) || !isIndex(indexPermille) || indexPermille === PERMILLE) return refMilli;
  return Math.round((refMilli * indexPermille) / PERMILLE);
}

function indexAt(trade, stationId, itemKey) {
  const pi = trade && trade.priceIndex;
  if (!pi || !pi.byRegion || !Array.isArray(trade.stations)) return PERMILLE;
  const s = trade.stations.find((x) => x.stationId === stationId);
  const m = s && Number.isSafeInteger(s.regionId) ? pi.byRegion[s.regionId] : null;
  const v = m && Object.prototype.hasOwnProperty.call(m, itemKey) ? m[itemKey] : PERMILLE;
  return isIndex(v) ? v : PERMILLE;
}

function pricedQuote(q, indexPermille, capMilli) {
  if (!q || q.ok !== true || !isIndex(indexPermille) || indexPermille === PERMILLE) return q;
  let unitMilli = Math.max(1, pricedRef(q.unitMilli, indexPermille));
  if (Number.isSafeInteger(capMilli) && capMilli > 0 && unitMilli > capMilli) unitMilli = capMilli;
  return Object.freeze({ ...q, unitMilli, refMilli: pricedRef(q.refMilli, indexPermille),
    capMilli: Number.isSafeInteger(q.capMilli) ? pricedRef(q.capMilli, indexPermille) : q.capMilli,
    indexPermille });
}

function quoteAt(trade, stationId, itemKey, quotes) {
  const q = quotes ? quotes[itemKey] : undefined;
  if (!trade || !trade.priceIndex) return q;
  return pricedQuote(q, indexAt(trade, stationId, itemKey), trade.priceIndex.capMilli);
}

const isPermille = (v) => Number.isSafeInteger(v) && v > 0 && v <= PERMILLE;

function marketFeeOf(isk, permille) {
  if (!Number.isSafeInteger(isk) || isk < 1 || !isPermille(permille)) return 0;
  const fee = Math.floor(isk / PERMILLE) * permille + Math.round(((isk % PERMILLE) * permille) / PERMILLE);
  return Math.min(isk, fee);
}

module.exports = { commodityOfItemKey, pricedRef, indexAt, pricedQuote, quoteAt, isPermille, marketFeeOf };
