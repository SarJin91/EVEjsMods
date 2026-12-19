"use strict";

const S = require("./schema");
const catalog = require("../prices/catalog");

const PERMILLE = 1000;
const ROWS_PER_SETTLE = 3;
const ROWS_PER_STATION = 2;
const SYSTEM_PART_SCALE = 1000000;
const MIX = catalog.MINERAL_MIX;
const MINERAL = catalog.STOCK_KIND.MINERAL;
const MAX_ROWS_PER_BUY = ROWS_PER_SETTLE + ROWS_PER_STATION + MIX.parts.length + 1;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function systemMixOf(mineralsPerMillionM3) {
  if (!mineralsPerMillionM3 || typeof mineralsPerMillionM3 !== "object") return null;
  let sum = 0;
  const raw = [];
  for (const p of MIX.parts) {
    const v = mineralsPerMillionM3[p.itemKey];
    if (!Number.isSafeInteger(v) || v <= 0) continue;
    raw.push({ itemKey: p.itemKey, value: v });
    sum += v;
  }
  if (!(sum > 0) || !Number.isSafeInteger(sum)) return null;
  const parts = raw.map((r) => Object.freeze({ itemKey: r.itemKey,
    weight: Math.floor((r.value * SYSTEM_PART_SCALE) / sum) })).filter((p) => p.weight > 0)
    .sort((a, b) => b.weight - a.weight);
  if (parts.length === 0) return null;
  return Object.freeze({ parts: Object.freeze(parts), total: parts.reduce((s, p) => s + p.weight, 0) });
}

function splitMix(q, mix = MIX) {
  const out = new Array(mix.parts.length).fill(0);
  if (!(q > 0)) return out;
  if (!(mix.total > 0)) {
    out[0] = q;
    return out;
  }
  let rest = q;
  for (let i = 1; i < mix.parts.length; i += 1) {
    out[i] = Math.floor((q * mix.parts[i].weight) / mix.total);
    rest -= out[i];
  }
  out[0] = rest;
  return out;
}

function roomOf(station, added, want, maxQuantity, mix) {
  let q = want;
  for (let i = 0; i < mix.parts.length && q > 0; i += 1) {
    const w = mix.parts[i].weight;
    if (i > 0 && !(w > 0)) continue;
    const key = mix.parts[i].itemKey;
    const room = maxQuantity - (station.minerals.get(key) || 0) - (added.get(key) || 0);
    if (room >= want) continue;
    if (room <= 0) return 0;
    if (!(mix.total > 0)) q = Math.min(q, room);
    else if (i > 0) q = Math.min(q, Math.ceil(((room + 1) * mix.total) / w) - 1);
    else if (w > 0) q = Math.min(q, Math.max(0, Math.floor(((room - (mix.parts.length - 1)) * mix.total) / w)));
  }
  if (q <= 0) return 0;
  const parts = splitMix(q, mix);
  for (let i = 0; i < parts.length; i += 1) {
    const key = mix.parts[i].itemKey;
    if (parts[i] > maxQuantity - (station.minerals.get(key) || 0) - (added.get(key) || 0)) return 0;
  }
  return q;
}

function newItemsOf(station, added, mix) {
  let n = 0;
  for (let i = 0; i < mix.parts.length; i += 1) {
    const key = mix.parts[i].itemKey;
    if ((i === 0 || mix.parts[i].weight > 0) && !station.minerals.has(key) && !added.has(key)) n += 1;
  }
  return n;
}

function pickStation(list, addedOf, want, ctx, mix) {
  let best = null;
  for (const st of list) {
    const added = addedOf(st.stationId);
    if (st.items + newItemsOf(st, added, mix) > ctx.maxStockItems) continue;
    const room = roomOf(st, added, want, ctx.maxStockQuantity, mix);
    if (!(room > 0)) continue;
    let total = st.mineralTotal;
    for (const n of added.values()) total += n;
    if (best === null || total < best.total || (total === best.total && st.stationId < best.station.stationId)) {
      best = { station: st, added, room, total };
    }
  }
  return best;
}

function validOffer(o) {
  return o && isId(o.corpId) && isCount(o.regionId) && isCount(o.factionId) && isCount(o.minerals)
    && isId(o.unitIsk) && isCount(o.iskRoom);
}

function mixResolver(ctx) {
  if (typeof ctx.mixOf !== "function") return () => MIX;
  const cache = new Map();
  return (o) => {
    if (!isId(o.homeSystemId)) return MIX;
    const k = `${o.regionId}|${o.homeSystemId}`;
    if (!cache.has(k)) {
      const got = call(() => ctx.mixOf(o.regionId, o.homeSystemId), null);
      cache.set(k, got && got.ok === true ? systemMixOf(got.mineralsPerMillionM3) || MIX : MIX);
    }
    return cache.get(k);
  };
}

/**
 * Plans the faction mineral buys of one flush; no I/O beyond the ctx callbacks.
 * @returns {{rows:number, stock:Array, debits:Array, flows:Array, patches:Map, stats:object}}
 */
function planBuys(offers, ctx) {
  const B = ctx.settings;
  const spent = new Map();
  const added = new Map();
  const flowMap = new Map();
  const patches = new Map();
  const settled = new Set(ctx.settled || []);
  const stats = { bought: 0, boughtIsk: 0, buyRefused: 0 };
  const stationCache = new Map();
  const mixFor = mixResolver(ctx);
  let rows = 0;
  let buys = 0;
  const stationsOf = (f, regionId) => {
    const k = `${f}|${regionId}`;
    if (!stationCache.has(k)) {
      const got = call(() => ctx.stationsOf(f, regionId), null);
      stationCache.set(k, Array.isArray(got) ? got : []);
    }
    return stationCache.get(k);
  };
  const addedOf = (stationId) => added.get(stationId) || new Map();
  const sorted = (Array.isArray(offers) ? offers.filter(validOffer) : []).sort((a, b) => a.corpId - b.corpId);
  for (const o of sorted) {
    if (buys >= B.maxBuysPerFlush) break;
    if (patches.has(o.corpId)) continue;
    const want = Math.min(o.minerals - B.keepMinerals, B.maxUnitsPerCorp, Math.floor(o.iskRoom / o.unitIsk));
    if (!(want > 0)) continue;
    const mix = mixFor(o);
    const budget = o.factionId > 0 ? call(() => ctx.budgetOf(o.factionId), 0) : 0;
    const left = (Number.isSafeInteger(budget) ? budget : 0) - (spent.get(o.factionId) || 0);
    const byIsk = Math.min(want, Math.floor(Math.max(0, left) / o.unitIsk));
    const pick = byIsk > 0 ? pickStation(stationsOf(o.factionId, o.regionId), addedOf, byIsk, ctx, mix) : null;
    const q = pick !== null ? Math.min(byIsk, pick.room) : 0;
    if (!(q > 0)) {
      stats.buyRefused += 1;
      continue;
    }
    const parts = splitMix(q, mix);
    const stationId = pick.station.stationId;
    const flowKey = `${o.regionId}|${o.factionId}`;
    let cost = 0;
    if (!settled.has(o.factionId)) cost += ROWS_PER_SETTLE;
    if (!added.has(stationId)) cost += ROWS_PER_STATION;
    for (let i = 0; i < parts.length; i += 1) if (parts[i] > 0 && !pick.added.has(mix.parts[i].itemKey)) cost += 1;
    if (!flowMap.has(flowKey)) cost += 1;
    if (rows + cost > ctx.rowBudget) break;
    rows += cost;
    buys += 1;
    settled.add(o.factionId);
    const isk = q * o.unitIsk;
    spent.set(o.factionId, (spent.get(o.factionId) || 0) + isk);
    const deltas = pick.added;
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i] > 0) deltas.set(mix.parts[i].itemKey, (deltas.get(mix.parts[i].itemKey) || 0) + parts[i]);
    }
    added.set(stationId, deltas);
    let flow = flowMap.get(flowKey);
    if (!flow) {
      flow = { regionId: o.regionId, factionId: o.factionId, commodity: S.BUY_COMMODITY, boughtUnits: 0, boughtIsk: 0 };
      flowMap.set(flowKey, flow);
    }
    flow.boughtUnits += q;
    flow.boughtIsk += isk;
    patches.set(o.corpId, Object.freeze({ mineralsDelta: -q, iskDelta: isk }));
    stats.bought += q;
    stats.boughtIsk += isk;
  }
  return {
    rows,
    stock: [...added].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([stationId, deltas]) => ({
      stationId, deltas: [...deltas].map(([itemKey, n]) => ({ itemKind: MINERAL, itemKey, delta: n })),
    })),
    debits: [...spent].sort((a, b) => a[0] - b[0]).map(([factionId, isk]) => ({ factionId, isk })),
    flows: [...flowMap.values()],
    patches,
    stats,
  };
}

function budgetOf(account, B) {
  if (!account || account.ok !== true || account.mode !== "ready" || account.seeded !== true) return 0;
  const balance = isCount(account.balanceIsk) ? account.balanceIsk : 0;
  const share = Math.floor((balance * B.maxBalanceSharePermille) / PERMILLE);
  const today = isCount(account.boughtTodayIsk) ? account.boughtTodayIsk : 0;
  return Math.max(0, Math.min(balance, share, B.maxDailyBuyIsk - today));
}

module.exports = { planBuys, splitMix, systemMixOf, budgetOf, MAX_ROWS_PER_BUY };
