"use strict";

const { END_UNOBSERVED, END_ANCHOR_GONE } = require("./schema");

const MODE_GUARD = "GUARD";
const GUARD_PHASES = Object.freeze({ GUARD_ORBIT: "GUARD_ORBIT", ENGAGED: "ENGAGED" });
const X_AXIS = Object.freeze({ x: 1, y: 0, z: 0 });

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isPoint = (p) => Boolean(p) && isNum(p.x) && isNum(p.y) && isNum(p.z);
const orNull = (v) => (v === null || v === undefined ? null : v);

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function orbitMetersOf(anchor, marginMeters) {
  const radius = anchor && isNum(anchor.radiusMeters) && anchor.radiusMeters > 0 ? anchor.radiusMeters : 0;
  const margin = isNum(marginMeters) && marginMeters > 0 ? marginMeters : 0;
  return radius + margin;
}

function guardPoint(anchor, marginMeters) {
  if (!anchor || !isPoint(anchor.position)) return null;
  const p = anchor.position;
  const len = Math.hypot(p.x, p.y, p.z);
  const dir = len > 0 ? { x: p.x / len, y: p.y / len, z: p.z / len } : X_AXIS;
  const r = orbitMetersOf(anchor, marginMeters);
  return { x: p.x + (dir.x * r), y: p.y + (dir.y * r), z: p.z + (dir.z * r) };
}

function withinLeash(position, anchorPosition, leashMeters) {
  if (!isPoint(position) || !isPoint(anchorPosition)) return false;
  return distance(position, anchorPosition) <= leashMeters;
}

function beyondLeash(ships, anchorPosition, leashMeters) {
  if (!isPoint(anchorPosition) || !(isNum(leashMeters) && leashMeters > 0)) return [];
  return (Array.isArray(ships) ? ships : [])
    .filter((s) => s && !s.inWarp && isPoint(s.position) && distance(s.position, anchorPosition) > leashMeters)
    .map((s) => s.entityId).sort((a, b) => a - b);
}

/**
 * Characters that hit the anchor within windowMs: {totals, hitAt}. The game keeps damage totals per attacker and only
 * one time of the last hit, so a hit is a total that changed between two reads; the first read is the baseline.
 */
function anchorAttacks(state, read, now, windowMs) {
  const hitAt = new Map([...state.hitAt].filter(([, at]) => now - at < windowMs));
  if (!read || read.ok !== true) return { totals: state.totals, hitAt };
  const totals = new Map(read.attackers.map((a) => [a.characterId, a.damage]));
  const recent = isNum(read.lastHitAgoMs) && read.lastHitAgoMs < windowMs;
  if (state.totals !== null && recent) {
    for (const [characterId, damage] of totals) {
      if (state.totals.get(characterId) !== damage) hitAt.set(characterId, now - read.lastHitAgoMs);
    }
  }
  return { totals, hitAt };
}

function decideGuardStep(entry, facts, params) {
  const now = facts.now;
  const next = { phase: entry.phase, phaseSince: entry.phaseSince, absentSince: orNull(entry.absentSince),
    noTargetSince: orNull(entry.noTargetSince), actions: [], end: null };
  const end = (reason) => ({ ...next, actions: [], end: { reason } });

  if (facts.sceneLoaded !== true) return end("SCENE_GONE");
  const own = Array.isArray(facts.ownAlive) ? facts.ownAlive : [];
  if (own.length === 0 && entry.spawnConfirmed !== true) return end("SPAWN_NOT_VISIBLE");
  if (own.length === 0) return end("WIPED");
  if (facts.present === true) next.absentSince = null;
  else {
    const since = next.absentSince === null ? now : next.absentSince;
    next.absentSince = since;
    if (now - since >= params.exitGraceMs) return end(END_UNOBSERVED);
  }
  if (isNum(params.maxLiveMs) && params.maxLiveMs > 0 && now - entry.liveSince >= params.maxLiveMs) {
    return end("TIMEOUT");
  }
  const targets = Array.isArray(facts.hostilesOnGrid) ? facts.hostilesOnGrid : [];
  if (isNum(facts.anchorGoneSince)) {
    const limit = isNum(params.anchorGoneMaxMs) ? params.anchorGoneMaxMs : 0;
    if (targets.length === 0 || now - facts.anchorGoneSince >= limit) return end(END_ANCHOR_GONE);
  }
  const beyond = Array.isArray(facts.beyondLeash) ? facts.beyondLeash : [];
  const leash = beyond.length > 0 ? [{ type: "orbit", ids: [...beyond], leash: true }] : [];

  if (entry.phase === GUARD_PHASES.ENGAGED) {
    if (targets.length > 0) return { ...next, noTargetSince: null, actions: leash };
    const since = next.noTargetSince === null ? now : next.noTargetSince;
    if (now - since >= params.reacquireGraceMs) {
      return { ...next, phase: GUARD_PHASES.GUARD_ORBIT, phaseSince: now, noTargetSince: null,
        actions: [{ type: "orbit", ids: null, leash: false }] };
    }
    return { ...next, noTargetSince: since, actions: leash };
  }
  if (targets.length > 0) {
    return { ...next, phase: GUARD_PHASES.ENGAGED, phaseSince: now, noTargetSince: null,
      actions: [...leash, { type: "attack", targets: [...targets] }] };
  }
  return { ...next, actions: leash };
}

module.exports = { MODE_GUARD, GUARD_PHASES, orbitMetersOf, guardPoint, withinLeash, beyondLeash, anchorAttacks,
  decideGuardStep };
