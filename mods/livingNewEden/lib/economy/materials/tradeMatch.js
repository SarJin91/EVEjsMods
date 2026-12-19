"use strict";

const { shortagePremiumOf, premiumPriceOf } = require("../../strategy/data/shortageProfile");

const PERMILLE = 1000;
const STATUS_ORDER = Object.freeze({ CRITICAL: 0, SHORT: 1 });
const SURPLUS = "SURPLUS";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const none = (reason) => ({ ok: true, match: null, reason });

const pairKey = (buyer, seller, itemKey) => `${buyer}:${seller}:${itemKey}`;

function validParams(p) {
  return Boolean(p) && isCount(p.surplusDays) && isId(p.windowDays) && isId(p.minLotUnits) && isId(p.lotCapUnits)
    && isId(p.maxOpenPerFaction) && isCount(p.maxJumps) && isCount(p.premiumMaxPermille);
}

function deficitPerDay(row) {
  const use = isCount(row.usePerDay) ? row.usePerDay : 0;
  const gain = (isCount(row.minedPerDay) ? row.minedPerDay : 0) + (isCount(row.inPerDay) ? row.inPerDay : 0);
  return Math.max(0, use - gain);
}

function shortagesInOrder(shortages) {
  return shortages
    .filter((r) => r && typeof r.itemKey === "string" && Object.prototype.hasOwnProperty.call(STATUS_ORDER, r.status))
    .sort((a, b) => {
      const s = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      if (s !== 0) return s;
      const ca = Number.isFinite(a.coverPermille) ? a.coverPermille : -1;
      const cb = Number.isFinite(b.coverPermille) ? b.coverPermille : -1;
      if (ca !== cb) return ca - cb;
      return a.itemKey < b.itemKey ? -1 : (a.itemKey > b.itemKey ? 1 : 0);
    });
}

function sellableOf(seller, p) {
  const keep = (isCount(seller.usePerDay) ? seller.usePerDay : 0) * p.surplusDays;
  const spare = (isCount(seller.stock) ? seller.stock : 0) - keep;
  return Math.max(0, Math.min(spare, isCount(seller.stationStock) ? seller.stationStock : 0));
}

function bestSeller(buyerId, itemKey, sellers, open, p) {
  let best = null;
  for (const s of sellers) {
    if (!s || s.itemKey !== itemKey || s.status !== SURPLUS || !isId(s.factionId) || s.factionId === buyerId) continue;
    if (s.hostile === true || !isCount(s.jumps) || s.jumps > p.maxJumps || typeof s.stationId !== "string") continue;
    if ((open.sellerCounts.get(s.factionId) || 0) >= p.maxOpenPerFaction) continue;
    if (open.pairs.has(pairKey(buyerId, s.factionId, itemKey))) continue;
    const sellable = sellableOf(s, p);
    if (sellable < p.minLotUnits) continue;
    if (best === null || s.jumps < best.s.jumps || (s.jumps === best.s.jumps && (s.factionId < best.s.factionId
      || (s.factionId === best.s.factionId && s.stationId < best.s.stationId)))) {
      best = { s, sellable };
    }
  }
  return best;
}

function matchTrades(input) {
  const i = input || {};
  const p = i.params;
  if (!isId(i.buyerId) || !validParams(p) || !Array.isArray(i.shortages) || !Array.isArray(i.sellers)) {
    return { ok: false, reason: "TRADE_MATCH_INVALID_INPUT" };
  }
  if (typeof i.destStationId !== "string" || i.destStationId === "") return none("NO_DEST_STATION");
  const open = {
    buyerCount: isCount(i.open && i.open.buyerCount) ? i.open.buyerCount : 0,
    sellerCounts: new Map(Object.entries((i.open && i.open.sellerCounts) || {}).map(([k, v]) => [Number(k), v])),
    pairs: new Set((i.open && i.open.pairs) || []),
  };
  if (open.buyerCount >= p.maxOpenPerFaction) return none("BUYER_LIMIT");
  const budget = isCount(i.budgetIsk) ? i.budgetIsk : 0;
  const prices = i.prices || {};
  const ordered = shortagesInOrder(i.shortages);
  if (ordered.length === 0) return none("NO_SHORTAGE");
  const statuses = new Map(ordered.map((r) => [r.itemKey, r.status]));
  let reason = "NO_SELLER";
  for (const row of ordered) {
    const ref = prices[row.itemKey];
    if (!isId(ref)) continue;
    const want = deficitPerDay(row) * p.windowDays;
    if (want < p.minLotUnits) {
      reason = "DEFICIT_TOO_SMALL";
      continue;
    }
    const best = bestSeller(i.buyerId, row.itemKey, i.sellers, open, p);
    if (best === null) continue;
    const premiumPermille = shortagePremiumOf(statuses, row.itemKey, p.premiumMaxPermille);
    const unitPriceMilli = premiumPriceOf(ref, premiumPermille, null);
    const affordable = Math.floor((budget * PERMILLE) / unitPriceMilli);
    const quantity = Math.min(want, best.sellable, p.lotCapUnits, affordable);
    if (quantity < p.minLotUnits) {
      reason = "BUDGET";
      continue;
    }
    const priceIsk = Math.floor((quantity * unitPriceMilli) / PERMILLE);
    if (priceIsk < 1) continue;
    return { ok: true, reason: null, match: Object.freeze({ buyerFactionId: i.buyerId,
      sellerFactionId: best.s.factionId, itemKind: "mineral", itemKey: row.itemKey, status: row.status, quantity,
      unitPriceMilli, premiumPermille, priceIsk, sourceStationId: best.s.stationId, destStationId: i.destStationId,
      jumps: best.s.jumps }) };
  }
  return none(reason);
}

const byStationId = (a, b) => (a.stationId < b.stationId ? -1 : (a.stationId > b.stationId ? 1 : 0));

function nearestFirst(stations, dist) {
  return (stations || []).filter((s) => s && dist.has(s.systemId))
    .sort((a, b) => dist.get(a.systemId) - dist.get(b.systemId) || byStationId(a, b));
}

function pickSellers(candidates, dist, p) {
  const out = [];
  for (const c of candidates || []) {
    if (!c || !isId(c.factionId) || !isCount(c.asSeller) || c.asSeller >= p.maxOpenPerFaction) continue;
    const inReach = nearestFirst(c.stations, dist);
    if (inReach.length === 0) continue;
    out.push({ factionId: c.factionId, asSeller: c.asSeller, jumps: dist.get(inReach[0].systemId),
      stations: inReach.slice(0, p.maxSellerStations) });
  }
  return out.sort((a, b) => a.jumps - b.jumps || a.factionId - b.factionId).slice(0, p.maxSellers);
}

module.exports = { matchTrades, pairKey, pickSellers, nearestFirst };
