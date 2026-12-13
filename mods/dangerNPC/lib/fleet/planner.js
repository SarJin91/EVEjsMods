"use strict";

const ENEMY_ROLE_RANK = Object.freeze({ logistics: 0, neut: 1, tackle: 2 });
const OTHER_ROLE_RANK = 3;
const PERMILLE = 1000;

function emptyState() {
  return { primaryId: 0, anchorId: 0, tackleHold: new Map(), logiTarget: new Map(), attack: new Map(), follow: new Map() };
}

function copyMap(value) {
  return value instanceof Map ? new Map(value) : new Map();
}

function cloneState(state) {
  const source = state && typeof state === "object" ? state : {};
  return {
    primaryId: Number.isSafeInteger(source.primaryId) ? source.primaryId : 0,
    anchorId: Number.isSafeInteger(source.anchorId) ? source.anchorId : 0,
    tackleHold: copyMap(source.tackleHold),
    logiTarget: copyMap(source.logiTarget),
    attack: copyMap(source.attack),
    follow: copyMap(source.follow),
  };
}

function surfaceDistance(a, b) {
  const dx = a.pos.x - b.pos.x;
  const dy = a.pos.y - b.pos.y;
  const dz = a.pos.z - b.pos.z;
  return Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - (a.radius || 0) - (b.radius || 0));
}

function validEntity(entity) {
  return entity && Number.isSafeInteger(entity.entityId) && entity.entityId > 0 && entity.pos
    && Number.isFinite(entity.pos.x) && Number.isFinite(entity.pos.y) && Number.isFinite(entity.pos.z);
}

function pickAnchor(members) {
  const alive = members.filter((member) => member.alive);
  const dps = alive.filter((member) => member.role === "dps");
  const pool = dps.length > 0 ? dps : alive;
  let anchor = null;
  for (const member of pool) if (!anchor || member.entityId < anchor.entityId) anchor = member;
  return anchor;
}

function enemyRank(enemy) {
  return Object.prototype.hasOwnProperty.call(ENEMY_ROLE_RANK, enemy.role) ? ENEMY_ROLE_RANK[enemy.role] : OTHER_ROLE_RANK;
}

/** Keeps the current primary while it lives and stays in range of the anchor; otherwise picks a new one. */
function pickPrimary(anchor, ships, previousId, maxRange) {
  if (!anchor) return 0;
  const previous = ships.find((enemy) => enemy.entityId === previousId);
  if (previous && surfaceDistance(anchor, previous) <= maxRange) return previous.entityId;
  const inRange = ships.filter((enemy) => surfaceDistance(anchor, enemy) <= maxRange);
  const pool = inRange.length > 0 ? inRange : ships;
  const ranked = pool.map((enemy) => ({ enemy, rank: enemyRank(enemy), distance: surfaceDistance(anchor, enemy) }))
    .sort((a, b) => a.rank - b.rank
      || a.enemy.hpRatio - b.enemy.hpRatio
      || a.distance - b.distance
      || a.enemy.entityId - b.enemy.entityId);
  return ranked.length > 0 ? ranked[0].enemy.entityId : 0;
}

/** Tackle keeps its own target while it lives and stays within the leash; otherwise it takes the primary. */
function holdTackle(tackle, ships, previousId, primaryId, leash) {
  const held = ships.find((enemy) => enemy.entityId === previousId);
  if (held && surfaceDistance(tackle, held) <= leash) return held.entityId;
  return primaryId;
}

function pickNeutTarget(neut, ships, primaryId, minCapPermille) {
  const primary = ships.find((enemy) => enemy.entityId === primaryId);
  if (primary && (primary.capRatio === null || primary.capRatio === undefined || primary.capRatio * PERMILLE >= minCapPermille)) {
    return primaryId;
  }
  const ranked = ships.filter((enemy) => Number.isFinite(enemy.capRatio))
    .map((enemy) => ({ enemy, distance: surfaceDistance(neut, enemy) }))
    .sort((a, b) => b.enemy.capRatio - a.enemy.capRatio || a.distance - b.distance || a.enemy.entityId - b.enemy.entityId);
  return ranked.length > 0 ? ranked[0].enemy.entityId : primaryId;
}

function needOf(member, repFamily) {
  if (repFamily === "remoteShield") return Number.isFinite(member.shieldCharge) ? 1 - member.shieldCharge : 0;
  if (repFamily === "remoteArmor") return Number.isFinite(member.armorDamage) ? member.armorDamage : 0;
  return 0;
}

/** Most damaged own fleet member for the logi's rep family: need, then distance, then id. Never itself, never an enemy. */
function pickLogiTarget(logi, members, minNeedPermille) {
  const range = Number.isFinite(logi.repRangeMeters) ? logi.repRangeMeters : Infinity;
  const ranked = [];
  for (const member of members) {
    if (!member.alive || member.entityId === logi.entityId) continue;
    if (member.kind !== undefined && member.kind !== "ship") continue;
    const need = needOf(member, logi.repFamily);
    if (need * PERMILLE < minNeedPermille) continue;
    const distance = surfaceDistance(logi, member);
    if (distance > range) continue;
    ranked.push({ member, need, distance });
  }
  ranked.sort((a, b) => b.need - a.need || a.distance - b.distance || a.member.entityId - b.member.entityId);
  return ranked.length > 0 ? ranked[0].member.entityId : 0;
}

function badResult(state, note) {
  return { state: cloneState(state), attack: [], follow: [], reps: [], notes: [note] };
}

/**
 * Pure fleet planner: no clock, no RNG, the previous state is not mutated.
 * Lists in the result contain only changes against the previous state.
 */
function planFleet(view, state, params) {
  if (!view || !Array.isArray(view.members) || !Array.isArray(view.enemies) || !params || !params.roles) {
    return badResult(state, "BAD_INPUT");
  }
  const members = view.members.filter(validEntity);
  const ships = view.enemies.filter((enemy) => validEntity(enemy) && enemy.alive && enemy.kind === "ship");
  const previous = cloneState(state);
  const next = emptyState();
  const result = { state: next, attack: [], follow: [], reps: [], notes: [] };
  const roles = params.roles;

  const anchor = pickAnchor(members);
  if (!anchor) {
    result.notes.push("NO_ANCHOR");
    return result;
  }
  next.anchorId = anchor.entityId;
  next.primaryId = pickPrimary(anchor, ships, previous.primaryId, params.primaryMaxRangeMeters);
  if (next.primaryId !== previous.primaryId) result.notes.push(next.primaryId ? "PRIMARY_CHANGED" : "NO_PRIMARY");

  const orderAttack = (member, targetId) => {
    if (!targetId) return;
    next.attack.set(member.entityId, targetId);
    if (previous.attack.get(member.entityId) !== targetId) result.attack.push({ entityId: member.entityId, targetId });
  };

  const alive = members.filter((member) => member.alive).sort((a, b) => a.entityId - b.entityId);
  for (const member of alive) {
    if (member.hold === true && member.role !== "logistics") continue;
    if (member.role === "dps") {
      if (roles.focusFire) orderAttack(member, next.primaryId);
    } else if (member.role === "tackle") {
      if (!roles.tackle) continue;
      const targetId = holdTackle(member, ships, previous.tackleHold.get(member.entityId), next.primaryId, params.tackleLeashMeters);
      if (targetId) next.tackleHold.set(member.entityId, targetId);
      orderAttack(member, targetId);
    } else if (member.role === "neut") {
      if (!roles.neut) continue;
      orderAttack(member, pickNeutTarget(member, ships, next.primaryId, params.neutMinCapPermille));
    } else if (member.role === "logistics") {
      if (!roles.logistics) continue;
      const targetId = pickLogiTarget(member, members, params.logiMinNeedPermille);
      next.logiTarget.set(member.entityId, targetId);
      if (previous.logiTarget.get(member.entityId) !== targetId) result.reps.push({ entityId: member.entityId, targetId });
      if (member.hold !== true && member.entityId !== anchor.entityId) {
        next.follow.set(member.entityId, anchor.entityId);
        if (previous.follow.get(member.entityId) !== anchor.entityId) {
          result.follow.push({ entityId: member.entityId, targetId: anchor.entityId });
        }
      }
    }
  }
  return result;
}

module.exports = { planFleet, cloneState, pickPrimary, pickLogiTarget, pickNeutTarget, holdTackle, surfaceDistance, emptyState };
