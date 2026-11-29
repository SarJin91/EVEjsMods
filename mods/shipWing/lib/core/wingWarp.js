"use strict";

const { slotPoint } = require("./formation");

const FALLBACK_REASONS = Object.freeze(["RETURNING", "DUNGEON", "TOO_FAR", "SCRAMBLED", "NO_PLAN", "ALIGN_STOPPED",
  "START_TIMEOUT", "REFUSED"]);
const BUSY_CODES = Object.freeze(["TASK", "DRONES", "EWAR", "PROP"]);
const REFUSED_CODES = Object.freeze(["WARP_DISTANCE_TOO_CLOSE", "WARP_DISRUPTED_BY_BUBBLE", "SHIP_NOT_FOUND"]);
const OTHER_CODE = "OTHER";

const WARP_COUNTER_NAMES = Object.freeze([
  "wingWarp.align", "wingWarp.release", "wingWarp.catchUp", "wingWarp.landed", "wingWarp.cancel",
  "wingWarp.expired", "wingWarp.wait", "wingWarp.budgetDeferred",
  ...FALLBACK_REASONS.map((reason) => `wingWarp.fallback.${reason}`),
  ...BUSY_CODES.map((code) => `wingWarp.fallback.BUSY.${code}`),
  ...[...REFUSED_CODES, OTHER_CODE].map((code) => `wingWarp.refused.${code}`),
]);

const ZERO = Object.freeze({ x: 0, y: 0, z: 0 });

function finiteVec(v) {
  return v !== null && typeof v === "object" && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function landingSlots({ formation, order, count, maxRadius, hostPosition, targetPoint, cfg } = {}) {
  const out = new Map();
  if (!(order instanceof Map) || !finiteVec(targetPoint) || !finiteVec(hostPosition)) return out;
  const name = formation === "none" ? "sphere" : formation;
  const direction = { x: targetPoint.x - hostPosition.x, y: targetPoint.y - hostPosition.y,
    z: targetPoint.z - hostPosition.z };
  const host = { position: { ...targetPoint }, velocity: { ...ZERO }, direction };
  for (const [shipItemId, index] of order) {
    const point = slotPoint({ name, index, count, maxRadius, cfg, host });
    if (point) out.set(shipItemId, point);
  }
  return out;
}

function refusedCode(reason) {
  return REFUSED_CODES.includes(reason) ? reason : OTHER_CODE;
}

function fallback(reason) {
  return { action: "FALLBACK", reason, next: null };
}

function hold(next, reason) {
  return reason ? { action: "HOLD", reason, next } : { action: "HOLD", next };
}

function joinRefusal(state, obs, cfg) {
  const host = obs.host;
  if (obs.recordState === "RETURNING") return "RETURNING";
  if (host.dungeon === true) return "DUNGEON";
  if (!state && !(Number(obs.distanceM) <= cfg.wingWarpJoinRangeMeters)) return "TOO_FAR";
  if (typeof obs.blocker === "string" && obs.blocker !== "") return `BUSY.${obs.blocker}`;
  return null;
}

function decideWarp(state, obs, cfg) {
  const host = obs.host;
  const copy = obs.copy || {};
  if (obs.nowMs - state.releasedAtMs >= cfg.wingWarpMaxMs) return { action: "EXPIRE", next: null };
  if (copy.warpish === true) {
    const next = { ...state, sawWarp: true, sawInWarp: state.sawInWarp === true || copy.inWarp === true };
    if (!Number.isFinite(next.hostActivatedAtMs) && host.key === state.key && Number.isFinite(host.activatedAtMs)) {
      next.hostActivatedAtMs = host.activatedAtMs;
    }
    const due = copy.aligning === true && cfg.wingWarpCatchUpMs > 0 && next.catchUpSent !== true
      && Number.isFinite(obs.simNowMs) && Number.isFinite(next.hostActivatedAtMs)
      && obs.simNowMs - next.hostActivatedAtMs >= cfg.wingWarpCatchUpMs;
    if (!due) return hold(next);
    if (!(obs.budgetLeft > 0)) return hold(next, "BUDGET");
    return { action: "CATCH_UP", next: { ...next, catchUpSent: true } };
  }
  if (state.sawInWarp === true) return { action: "LANDED", next: { phase: "LANDED", key: state.key } };
  if (state.sawWarp === true) return fallback("ALIGN_STOPPED");
  if (obs.nowMs - state.releasedAtMs >= cfg.wingWarpStartTimeoutMs) return fallback("START_TIMEOUT");
  return hold(state);
}

function decide(stateIn, obs, cfg) {
  const host = obs.host || {};
  let state = stateIn || null;
  if (state && state.phase === "WARP") return decideWarp(state, { ...obs, host }, cfg);
  if (state && state.phase === "LANDED") {
    if (host.warpish !== true) return { action: "PASS", next: null };
    if (!host.key || host.key === state.key) return hold(state);
    state = null;
  }
  if (host.warpish !== true) return state ? { action: "CANCEL", next: null } : { action: "PASS", next: null };
  const refused = joinRefusal(state, { ...obs, host }, cfg);
  if (refused) return fallback(refused);
  if (!host.key) return host.aligning === true ? hold(state, "WAIT") : fallback("NO_PLAN");
  if (!finiteVec(obs.slot)) return fallback("NO_PLAN");
  if (host.aligning === true) {
    if (state && state.phase === "ALIGN" && state.key === host.key && state.alignSent === true) return hold(state);
    if (!(obs.budgetLeft > 0)) return hold(state, "BUDGET");
    return { action: "ALIGN", next: { phase: "ALIGN", key: host.key, slot: { ...obs.slot }, alignSent: true,
      releasedAtMs: null, sawWarp: false, sawInWarp: false, catchUpSent: false, hostActivatedAtMs: null } };
  }
  if (obs.scrambled === true) return fallback("SCRAMBLED");
  if (!(obs.budgetLeft > 0)) return hold(state, "BUDGET");
  return { action: "RELEASE", next: { phase: "WARP", key: host.key, slot: { ...obs.slot },
    alignSent: Boolean(state && state.alignSent), releasedAtMs: obs.nowMs, sawWarp: false, sawInWarp: false,
    catchUpSent: false, hostActivatedAtMs: Number.isFinite(host.activatedAtMs) ? host.activatedAtMs : null } };
}

module.exports = { WARP_COUNTER_NAMES, FALLBACK_REASONS, REFUSED_CODES, BUSY_CODES, landingSlots, refusedCode,
  decide };
