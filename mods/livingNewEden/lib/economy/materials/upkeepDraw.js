"use strict";

const UPKEEP_DRAW_REASON = "UPKEEP_DRAW";

const upkeepDrawKey = (factionId, bucket, stationId) => `upkeep:${factionId}:${bucket}:mat:${stationId}`;

const countOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function needOf(basket, ships, periods) {
  const n = countOf(ships) * countOf(periods);
  return basket.map((b) => ({ itemKey: b.itemKey, quantity: n * countOf(b.perShipPerPeriod) }))
    .filter((x) => x.quantity > 0);
}

function planUpkeepDraw({ basket, ships, periods, stations, maxStations }) {
  const need = needOf(Array.isArray(basket) ? basket : [], ships, periods);
  if (need.length === 0) return { need, draws: [], short: [] };
  const keys = need.map((x) => x.itemKey);
  const haveOf = (s, key) => countOf(s.stock instanceof Map ? s.stock.get(key) : undefined);
  const ranked = (Array.isArray(stations) ? stations : [])
    .map((s) => ({ s, total: keys.reduce((n, k) => n + haveOf(s, k), 0) }))
    .filter((x) => x.total > 0)
    .sort((a, b) => b.total - a.total || (a.s.stationId < b.s.stationId ? -1 : a.s.stationId > b.s.stationId ? 1 : 0))
    .slice(0, countOf(maxStations));
  const left = new Map(need.map((x) => [x.itemKey, x.quantity]));
  const draws = [];
  for (const { s } of ranked) {
    const deltas = [];
    for (const key of keys) {
      const take = Math.min(left.get(key), haveOf(s, key));
      if (take <= 0) continue;
      left.set(key, left.get(key) - take);
      deltas.push({ itemKey: key, quantity: take });
    }
    if (deltas.length > 0) draws.push({ stationId: s.stationId, deltas });
  }
  const short = keys.filter((k) => left.get(k) > 0).map((k) => ({ itemKey: k, missing: left.get(k) }));
  return { need, draws, short };
}

module.exports = { planUpkeepDraw, upkeepDrawKey, UPKEEP_DRAW_REASON };
