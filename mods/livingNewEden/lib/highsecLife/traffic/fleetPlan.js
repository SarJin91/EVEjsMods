"use strict";

const FULL_TURN = Math.PI * 2;

function indexOf(rng, length) {
  return Math.min(length - 1, Math.max(0, Math.floor(rng() * length)));
}

function isPoint(p) {
  return Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function distanceSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return (dx * dx) + (dy * dy) + (dz * dz);
}

function pickWeighted(list, rng) {
  const total = list.reduce((sum, h) => sum + h.weight, 0);
  let roll = rng() * total;
  for (const h of list) {
    roll -= h.weight;
    if (roll < 0) return h;
  }
  return list[list.length - 1];
}

function usableHull(h) {
  return Boolean(h) && typeof h.profileId === "string" && h.profileId !== "" && Number.isFinite(h.weight)
    && h.weight > 0;
}

function baseListsOf(F) {
  return { bargeHulls: F.bargeHulls, boostHulls: F.boostHull === null ? [] : [F.boostHull] };
}

function compositionListsOf(F, band) {
  const base = baseListsOf(F);
  if (!F.bandHulls) return { ...base, fallback: false };
  const row = typeof band === "string" && Object.prototype.hasOwnProperty.call(F.bandHulls, band)
    ? F.bandHulls[band] : null;
  if (!row) return { ...base, fallback: true };
  return { bargeHulls: row.bargeHulls, boostHulls: row.boostHulls, fallback: false };
}

function pickBoost(keys, byKey, rng) {
  if (keys.length === 0) return { ok: true, boost: null };
  if (keys.length === 1) {
    const only = byKey.get(keys[0]) || null;
    return only ? { ok: true, boost: only } : { ok: false, reason: "NO_HULL" };
  }
  const pool = keys.map((key) => byKey.get(key)).filter(Boolean);
  if (pool.length === 0) return { ok: false, reason: "NO_HULL" };
  return { ok: true, boost: pickWeighted(pool, rng) };
}

function planComposition(input) {
  const F = input.F;
  const hulls = Array.isArray(input.hulls) ? input.hulls : [];
  const rng = input.rng;
  const room = Number.isFinite(input.room) ? input.room : 0;
  const lists = input.lists || baseListsOf(F);
  const byKey = new Map(hulls.filter(usableHull).map((h) => [h.key, h]));
  const picked = pickBoost(lists.boostHulls, byKey, rng);
  if (!picked.ok) return { ok: false, reason: picked.reason };
  const boost = picked.boost;
  const pool = lists.bargeHulls.map((key) => byKey.get(key)).filter(Boolean);
  if (pool.length === 0) return { ok: false, reason: "NO_HULL" };
  const span = Math.max(0, F.bargesMax - F.bargesMin);
  const wanted = Math.min(F.bargesMax, F.bargesMin + Math.floor(rng() * (span + 1)));
  const n = Math.min(wanted, room - (boost ? 1 : 0));
  if (n < F.bargesMin) return { ok: false, reason: "NO_ROOM" };
  const barges = [];
  for (let i = 0; i < n; i += 1) barges.push(pickWeighted(pool, rng));
  return { ok: true, boost, barges };
}

function slotPointsOf(center, count, spreadMeters) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    if (i === 0 || count < 2) {
      out.push(Object.freeze({ x: center.x, y: center.y, z: center.z }));
      continue;
    }
    const angle = (FULL_TURN * (i - 1)) / (count - 1);
    out.push(Object.freeze({ x: center.x + Math.cos(angle) * spreadMeters, y: center.y,
      z: center.z + Math.sin(angle) * spreadMeters }));
  }
  return out;
}

function pickRock(input) {
  const rocks = Array.isArray(input.rocks) ? input.rocks : [];
  const center = input.center;
  const claimed = input.claimed instanceof Set ? input.claimed : new Set();
  const rangeSq = input.rangeMeters * input.rangeMeters;
  const origin = isPoint(input.from) ? input.from : center;
  const inRange = rocks.filter((r) => r && Number.isSafeInteger(r.itemId) && isPoint(r.position)
    && distanceSq(r.position, center) <= rangeSq);
  if (inRange.length === 0) return null;
  const byNear = (a, b) => (distanceSq(a.position, origin) - distanceSq(b.position, origin)) || (a.itemId - b.itemId);
  const free = inRange.filter((r) => !claimed.has(r.itemId)).sort(byNear);
  if (free.length === 0) return inRange.sort(byNear)[0];
  const pool = free.slice(0, Math.max(1, input.nearest));
  return pool[indexOf(input.rng, pool.length)];
}

function planStages(input) {
  const H = input.H;
  const span = Math.max(0, H.beltStayMaxMs - H.beltStayMinMs);
  const stages = [];
  let left = input.totalMs;
  while (stages.length < H.maxBeltsPerSortie - 1) {
    const d = Math.min(H.beltStayMaxMs, H.beltStayMinMs + Math.floor(input.rng() * (span + 1)));
    if (d >= left || left - d < H.beltStayMinMs) break;
    stages.push(d);
    left -= d;
  }
  stages.push(left);
  return stages;
}

function pickNextBelt(input) {
  const exclude = input.exclude instanceof Set ? input.exclude : new Set();
  const pool = (Array.isArray(input.belts) ? input.belts : []).filter((b) => b && Number.isSafeInteger(b.itemId)
    && isPoint(b.position) && !exclude.has(b.itemId)).sort((a, b) => a.itemId - b.itemId);
  if (pool.length === 0) return { ok: false, reason: "NO_BELT" };
  const belt = pool[indexOf(input.rng, pool.length)];
  const angle = input.rng() * FULL_TURN;
  const r = input.T.minerAsteroidMeters;
  return { ok: true, belt, beltPoint: Object.freeze({ x: belt.position.x + Math.cos(angle) * r, y: belt.position.y,
    z: belt.position.z + Math.sin(angle) * r }) };
}

function haulerPointOf(beltPoint, spreadMeters) {
  return Object.freeze({ x: beltPoint.x + 2 * spreadMeters, y: beltPoint.y, z: beltPoint.z });
}

function nearestStation(stations, point) {
  let best = null;
  let bestSq = Infinity;
  for (const s of Array.isArray(stations) ? stations : []) {
    if (!s || !Number.isSafeInteger(s.itemId) || !isPoint(s.position)) continue;
    const d = distanceSq(s.position, point);
    if (d < bestSq || (d === bestSq && best !== null && s.itemId < best.itemId)) {
      best = s;
      bestSq = d;
    }
  }
  return best;
}

function nextBoostTarget(input) {
  const ids = Array.isArray(input.bargeIds) ? input.bargeIds : [];
  const live = input.liveBargeIds instanceof Set ? input.liveBargeIds : new Set();
  if (ids.length === 0) return null;
  const at = ids.indexOf(input.currentTargetId);
  for (let k = 1; k <= ids.length; k += 1) {
    const id = ids[(at + k + ids.length) % ids.length];
    if (live.has(id)) return id;
  }
  return null;
}

module.exports = { planComposition, compositionListsOf, slotPointsOf, pickRock, nextBoostTarget, pickWeighted, planStages, pickNextBelt,
  haulerPointOf, nearestStation };
