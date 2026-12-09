"use strict";

const { slotPoint } = require("./formation");

const FALLBACK_REASONS = Object.freeze(["RETURNING", "DUNGEON", "DUNGEON_ROOM", "DUNGEON_PRIVATE", "TOO_FAR",
  "SCRAMBLED", "NO_PLAN", "ALIGN_STOPPED", "START_TIMEOUT", "REFUSED"]);
const REFUSED_CODES = Object.freeze(["WARP_DISTANCE_TOO_CLOSE", "WARP_DISRUPTED_BY_BUBBLE", "SHIP_NOT_FOUND"]);
const OTHER_CODE = "OTHER";
const SYNC_PHASES = Object.freeze(["ALIGN", "JOIN"]);

const ENTITY_WARP_IN_LEAD_TICKS = 5;
const DESTINY_TICK_MS = 1000;
const SYNC_HOLD_MIN_MS = (ENTITY_WARP_IN_LEAD_TICKS + 2) * DESTINY_TICK_MS;
const QUEUED_KEY_PREFIX = "queued:";

const WARP_COUNTER_NAMES = Object.freeze([
  "wingWarp.align", "wingWarp.release", "wingWarp.catchUp", "wingWarp.landed", "wingWarp.cancel",
  "wingWarp.expired", "wingWarp.wait", "wingWarp.budgetDeferred", "wingWarp.site.OPEN",
  "wingWarp.sync.together", "wingWarp.sync.snap", "wingWarp.sync.join", "wingWarp.sync.late",
  "wingWarp.sync.timeout", "wingWarp.sync.error", "wingWarp.sync.snapFailed", "wingWarp.sync.queued",
  "wingWarp.sync.queuedSkipped",
  ...FALLBACK_REASONS.map((reason) => `wingWarp.fallback.${reason}`),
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

function siteRefusal(host, cfg) {
  switch (host.site) {
    case "NONE":
      return null;
    case "OPEN":
      return cfg.wingWarpIntoSitesEnabled === true ? null : "DUNGEON";
    case "ROOM":
      return "DUNGEON_ROOM";
    case "PRIVATE":
      return "DUNGEON_PRIVATE";
    case "UNKNOWN":
      return "DUNGEON";
    default:
      return host.hasDestinationKeys === true ? "DUNGEON" : null;
  }
}

function joinRefusal(state, obs, cfg) {
  const host = obs.host;
  if (obs.recordState === "RETURNING") return "RETURNING";
  const site = siteRefusal(host, cfg);
  if (site) return site;
  if (!state && !(Number(obs.distanceM) <= cfg.wingWarpJoinRangeMeters)) return "TOO_FAR";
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
      && (next.syncMode === null || next.syncMode === undefined)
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
  const sync = obs.sync === true;
  const sameKey = Boolean(state && state.key === host.key);
  const syncing = sameKey && SYNC_PHASES.includes(state.phase);
  if (sync && syncing && host.inWarp === true) return syncHold(state, obs, cfg);
  if (sync && syncing && state.phase === "JOIN") return hold(state);
  if (host.aligning === true || (sync && host.inWarp === true)) {
    if (sameKey && state.phase === "ALIGN" && state.alignSent === true) return hold(state);
    if (!(obs.budgetLeft > 0)) return hold(state, "BUDGET");
    return { action: "ALIGN", next: { phase: "ALIGN", key: host.key, slot: { ...obs.slot }, alignSent: true,
      releasedAtMs: null, sawWarp: false, sawInWarp: false, catchUpSent: false, hostActivatedAtMs: null,
      joinAtStamp: null, syncMode: null } };
  }
  return release(state, obs);
}

function release(state, obs, extra = {}) {
  const host = obs.host;
  if (obs.scrambled === true) return fallback("SCRAMBLED");
  if (!(obs.budgetLeft > 0)) return hold(state, "BUDGET");
  return { action: "RELEASE", ...extra, next: { phase: "WARP", key: host.key, slot: { ...obs.slot },
    alignSent: Boolean(state && state.alignSent), releasedAtMs: obs.nowMs, sawWarp: false, sawInWarp: false,
    catchUpSent: false, hostActivatedAtMs: Number.isFinite(host.activatedAtMs) ? host.activatedAtMs : null,
    joinAtStamp: null, syncMode: null } };
}

function syncHold(state, obs, cfg) {
  if (obs.scrambled === true) return fallback("SCRAMBLED");
  if (state.syncFailed === true) return release(state, obs);
  const host = obs.host;
  const since = Number.isFinite(state.syncSinceMs) ? state.syncSinceMs : obs.nowMs;
  const elapsed = Number.isFinite(host.activatedAtMs) && Number.isFinite(obs.simNowMs)
    ? obs.simNowMs - host.activatedAtMs : obs.nowMs - since;
  if (elapsed >= Math.max(cfg.wingWarpStartTimeoutMs, SYNC_HOLD_MIN_MS)) {
    return release(state, obs, { syncTimeout: true });
  }
  return hold(state.syncSinceMs === since ? state : { ...state, syncSinceMs: since }, "SYNC");
}

function decideSync(state, obs) {
  const s = state || {};
  const o = obs || {};
  const wait = { action: "WAIT" };
  if (!Number.isSafeInteger(o.stamp)) return wait;
  if (s.phase === "JOIN") {
    if (!Number.isSafeInteger(s.joinAtStamp)) return { action: "LATE" };
    if (o.stamp < s.joinAtStamp) return wait;
    if (o.stamp === s.joinAtStamp && o.budgetLeft > 0) return { action: "JOIN", joinAtStamp: s.joinAtStamp };
    return { action: "LATE" };
  }
  if (s.phase !== "ALIGN") return wait;
  if (Number.isSafeInteger(o.hostStamp)) {
    const joinAtStamp = o.hostStamp + ENTITY_WARP_IN_LEAD_TICKS;
    if (o.stamp > joinAtStamp) return { action: "LATE" };
    if (o.stamp < joinAtStamp) return { action: "SCHEDULE_JOIN", joinAtStamp };
    return o.budgetLeft > 0 ? { action: "JOIN", joinAtStamp } : { action: "LATE" };
  }
  if (o.hostQueued === true || o.hostAligned !== true) return wait;
  return { action: "TOGETHER", snap: o.copyAligned !== true };
}

function decideQueued(state, obs, cfg) {
  const o = obs || {};
  if (state && (state.phase === "WARP" || state.syncFailed === true)) return { action: "SKIP", reason: "PHASE" };
  if (o.hostQueuedWarp !== true) return { action: "SKIP", reason: "NOT_QUEUED" };
  if (o.hostAligned !== true) return { action: "SKIP", reason: "HOST_ALIGNING" };
  const refused = joinRefusal(null, { ...o, host: o.host || {} }, cfg);
  if (refused) return { action: "SKIP", reason: refused };
  if (o.scrambled === true) return { action: "SKIP", reason: "SCRAMBLED" };
  if (!finiteVec(o.slot)) return { action: "SKIP", reason: "NO_PLAN" };
  return { action: "TOGETHER", snap: o.copyAligned !== true };
}

function queuedKey(orderKey) {
  return `${QUEUED_KEY_PREFIX}${orderKey}`;
}

function adoptOrderKey(state, host) {
  if (!state || typeof state.orderKey !== "string" || !host || !host.key || state.key === host.key) return state;
  return host.orderKey === state.orderKey ? { ...state, key: host.key, orderKey: null } : state;
}

module.exports = { WARP_COUNTER_NAMES, FALLBACK_REASONS, REFUSED_CODES, SYNC_PHASES, ENTITY_WARP_IN_LEAD_TICKS,
  SYNC_HOLD_MIN_MS, landingSlots, refusedCode, decide, decideSync, decideQueued, queuedKey, adoptOrderKey };
