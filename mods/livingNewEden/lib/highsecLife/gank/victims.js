"use strict";

const { FREIGHTER_HOLD } = require("./data");

const PERMILLE = 1000;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function haulerHullsOf(civilianHulls) {
  return Array.isArray(civilianHulls) ? civilianHulls.filter((h) => h && isId(h.shipTypeId)) : [];
}

function cargoRowsByProfile(cargoRows) {
  const out = new Map();
  for (const row of Array.isArray(cargoRows) ? cargoRows : []) {
    if (row && typeof row.profileId === "string" && !out.has(row.profileId)) out.set(row.profileId, row);
  }
  return out;
}

function holdsOf(civilianHulls, cargoRows, profileIdOf) {
  const byProfile = cargoRowsByProfile(cargoRows);
  const holds = [];
  for (const h of haulerHullsOf(civilianHulls)) {
    let row = null;
    try {
      row = typeof profileIdOf === "function" ? byProfile.get(profileIdOf(h.key)) || null : null;
    } catch (_err) {
      row = null;
    }
    holds.push({ typeId: h.shipTypeId, holdM3: row ? row.holdM3 : 0, goods: row ? row.goods : [] });
  }
  for (const f of FREIGHTER_HOLD) holds.push({ typeId: f.typeId, holdM3: f.holdM3, goods: f.goods });
  return holds;
}

function valueTypeIdsOf(civilianHulls, cargoRows, profileIdOf) {
  const ids = new Set();
  for (const h of holdsOf(civilianHulls, cargoRows, profileIdOf)) {
    ids.add(h.typeId);
    for (const g of h.goods) if (isId(g.typeId)) ids.add(g.typeId);
  }
  return [...ids].sort((a, b) => a - b);
}

function priceOf(facts, typeId) {
  const f = facts && typeof facts.get === "function" ? facts.get(typeId) : null;
  return f && typeof f.basePrice === "number" && Number.isFinite(f.basePrice) && f.basePrice >= 0 ? f : null;
}

function cargoValue(facts, hold, missing) {
  if (!(typeof hold.holdM3 === "number" && hold.holdM3 > 0)) return 0;
  let iskPerM3 = 0;
  let weights = 0;
  for (const g of hold.goods) {
    const f = priceOf(facts, g.typeId);
    if (!f || !(typeof f.volume === "number" && f.volume > 0) || !isCount(g.weight)) {
      missing.add(g.typeId);
      continue;
    }
    iskPerM3 += g.weight * (f.basePrice / f.volume);
    weights += g.weight;
  }
  return weights > 0 ? Math.floor((hold.holdM3 * iskPerM3) / weights) : 0;
}

function buildValueTable(facts, civilianHulls, cargoRows, profileIdOf) {
  const table = new Map();
  const missing = new Set();
  for (const hold of holdsOf(civilianHulls, cargoRows, profileIdOf)) {
    if (table.has(hold.typeId)) continue;
    const hull = priceOf(facts, hold.typeId);
    if (!hull) missing.add(hold.typeId);
    const valueIsk = Math.floor(hull ? hull.basePrice : 0) + cargoValue(facts, hold, missing);
    table.set(hold.typeId, Object.freeze({ valueIsk: Number.isSafeInteger(valueIsk) ? valueIsk : 0 }));
  }
  return { ok: true, table, missing: [...missing].sort((a, b) => a - b) };
}

function victimWeight(candidate, valueIsk, W) {
  const value = isCount(valueIsk) ? valueIsk : 0;
  let weight = Math.max(1, Math.floor(value / W.valueUnitIsk)) * PERMILLE;
  if (isCount(candidate.escorts) && candidate.escorts > 0) {
    weight = Math.floor((weight * W.escortFactorPermille) / PERMILLE);
  }
  if (Number.isFinite(candidate.standing) && candidate.standing >= W.goodStandingMin) {
    weight = Math.floor((weight * W.standingFactorPermille) / PERMILLE);
  }
  return Number.isSafeInteger(weight) && weight > 0 ? weight : 0;
}

function pickVictim(candidates, table, W, rng) {
  const list = (Array.isArray(candidates) ? candidates : []).filter((c) => c && isId(c.pilotId))
    .slice().sort((a, b) => a.pilotId - b.pilotId);
  const scored = [];
  let total = 0;
  for (const c of list) {
    const row = table && typeof table.get === "function" ? table.get(c.shipTypeId) : null;
    const valueIsk = row && isCount(row.valueIsk) ? row.valueIsk : 0;
    const weight = victimWeight(c, valueIsk, W);
    if (weight <= 0) continue;
    total += weight;
    scored.push({ c, weight, valueIsk, upTo: total });
  }
  if (scored.length === 0 || !Number.isSafeInteger(total)) return { ok: false, reason: "NO_VICTIM" };
  const roll = rng.nextInt(0, total - 1);
  const hit = scored.find((s) => roll < s.upTo);
  return { ok: true, victim: hit.c, weight: hit.weight, valueIsk: hit.valueIsk };
}

module.exports = { buildValueTable, valueTypeIdsOf, victimWeight, pickVictim };
