"use strict";

function distanceOf(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function pointOk(p) {
  return Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function grudgeTargetsOf(input) {
  const players = input && Array.isArray(input.players) ? input.players : null;
  const ownerIds = input && input.ownerIds instanceof Set ? input.ownerIds : null;
  const grudgesOf = input && typeof input.grudgesOf === "function" ? input.grudgesOf : null;
  const center = input && input.center;
  const meters = input && Number.isFinite(input.meters) ? input.meters : 0;
  const maxTargets = input && Number.isSafeInteger(input.maxTargets) ? input.maxTargets : 0;
  if (!players || !ownerIds || ownerIds.size === 0 || !grudgesOf || !pointOk(center) || maxTargets <= 0) return [];
  const out = [];
  const seen = new Set();
  for (const p of players) {
    if (!p || !Number.isSafeInteger(p.entityId) || p.entityId <= 0 || seen.has(p.entityId)) continue;
    if (p.capsule === true || p.cloaked === true || p.inWarp === true || !pointOk(p.position)) continue;
    if (!Number.isSafeInteger(p.characterId) || p.characterId <= 0) continue;
    const distance = distanceOf(p.position, center);
    if (distance > meters) continue;
    let list;
    try {
      list = grudgesOf(p.characterId);
    } catch (_err) {
      list = [];
    }
    let best = null;
    for (const g of Array.isArray(list) ? list : []) {
      if (!g || !ownerIds.has(g.ownerId) || !Number.isFinite(g.heat)) continue;
      if (best === null || g.heat > best.heat) best = g;
    }
    if (best === null) continue;
    seen.add(p.entityId);
    out.push({ aggressorId: p.entityId, characterId: p.characterId, ownerId: best.ownerId, heat: best.heat, distance });
  }
  out.sort((a, b) => b.heat - a.heat || a.distance - b.distance || a.characterId - b.characterId);
  return out.slice(0, maxTargets).map(({ aggressorId, characterId, ownerId, heat }) => ({ aggressorId, characterId,
    ownerId, heat }));
}

module.exports = { grudgeTargetsOf };
