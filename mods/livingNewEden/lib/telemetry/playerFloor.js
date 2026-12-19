"use strict";

const FLOOR_WINDOW_MS = 60000;
const FLOOR_MODES = Object.freeze(["OVERLOADED", "SHED"]);
const FLOOR_REFUSALS = Object.freeze(["FLOOR_BUDGET", "SPIKE", "UNPLAYABLE"]);

function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function createPlayerFloor(options) {
  const enabled = Boolean(options && options.enabled === true);
  const perMinute = finite(options && options.perMinute) && options.perMinute > 0 ? Math.floor(options.perMinute) : 0;
  const maxP95Ms = finite(options && options.maxP95Ms) && options.maxP95Ms > 0 ? options.maxP95Ms : Infinity;
  const grantedAt = [];
  let lastGrant = null;

  function prune(nowMs) {
    while (grantedAt.length > 0 && grantedAt[0] <= nowMs - FLOOR_WINDOW_MS) grantedAt.shift();
  }

  function admit(key, nowMs, state) {
    if (typeof key !== "string" || key.length === 0 || !finite(nowMs) || !state) {
      return { ok: false, reason: "BAD_ARGUMENT" };
    }
    if (!enabled || perMinute === 0) return { ok: false, reason: "DISABLED" };
    if (!FLOOR_MODES.includes(state.mode)) return { ok: false, reason: "NOT_NEEDED" };
    if (state.overlay !== null && state.overlay !== undefined) return { ok: false, reason: "SPIKE" };
    if (finite(state.p95Ms) && state.p95Ms >= maxP95Ms) return { ok: false, reason: "UNPLAYABLE" };
    prune(nowMs);
    if (grantedAt.length >= perMinute) return { ok: false, reason: "FLOOR_BUDGET" };
    grantedAt.push(nowMs);
    lastGrant = { key, atMs: nowMs };
    return { ok: true };
  }

  function status(nowMs) {
    if (finite(nowMs)) prune(nowMs);
    return { enabled: enabled && perMinute > 0, perMinute, usedLastMinute: grantedAt.length,
      lastGrant: lastGrant === null ? null : { ...lastGrant } };
  }

  return { admit, status };
}

module.exports = { createPlayerFloor, FLOOR_WINDOW_MS, FLOOR_REFUSALS };
