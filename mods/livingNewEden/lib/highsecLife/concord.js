"use strict";

const { CONCORD_STATE, CONCORD_COUNTER_NAMES, CONCORD_METRICS } = require("./schema");

const CONCORD_INT_MIN = Object.freeze({ secPenaltyMilli: 0, penaltyWindowMs: 1, maxPenaltyKeys: 1 });
const DETAIL_MAX = 200;

const fit = (text) => {
  const s = String(text);
  return s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) : s;
};
const messageOf = (err) => fit((err && err.message) || err);

function concordSettingsOf(config) {
  const H = config && config.highsecLife;
  const C = H && typeof H === "object" ? H.concord : null;
  if (!C || typeof C !== "object" || Array.isArray(C)) {
    return { ok: false, reason: "CONCORD_CONFIG", detail: "concord" };
  }
  for (const k of ["enabled", "requireRedSafety"]) {
    if (typeof C[k] !== "boolean") return { ok: false, reason: "CONCORD_CONFIG", detail: `concord.${k}` };
  }
  if (C.enabled !== true) return { ok: false, reason: "CONCORD_DISABLED" };
  for (const [k, min] of Object.entries(CONCORD_INT_MIN)) {
    if (!Number.isSafeInteger(C[k]) || C[k] < min) {
      return { ok: false, reason: "CONCORD_CONFIG", detail: `concord.${k}` };
    }
  }
  return { ok: true, settings: Object.freeze({ enabled: true, requireRedSafety: C.requireRedSafety,
    secPenaltyMilli: C.secPenaltyMilli, penaltyWindowMs: C.penaltyWindowMs, maxPenaltyKeys: C.maxPenaltyKeys }) };
}

function createCivilianConcord(deps) {
  const S = deps && deps.settings;
  if (!S || typeof S !== "object") return { ok: false, reason: "MISSING_DEPS", detail: "settings" };
  if (typeof deps.getCivilianCrimewatch !== "function") {
    return { ok: false, reason: "MISSING_DEPS", detail: "getCivilianCrimewatch" };
  }
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;
  let state = CONCORD_STATE.OFF;
  let error = null;
  let facade = null;

  function log(line) {
    if (!logger) return;
    try {
      logger.log(`highsecLife: concord ${line}`);
    } catch (_err) {
    }
  }

  function refuse(reason, detail) {
    error = detail ? `${reason}:${detail}` : reason;
    log(`off - ${error}`);
    return { ok: false, reason };
  }

  function onTriggered() {
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(CONCORD_METRICS.triggered, 1);
    } catch (_err) {
    }
  }

  function facadeOf() {
    let f = null;
    try {
      f = deps.getCivilianCrimewatch();
    } catch (_err) {
      f = null;
    }
    return f && typeof f.setPolicy === "function" && typeof f.getStats === "function" ? f : null;
  }

  function start() {
    if (state === CONCORD_STATE.RUNNING) return { ok: true };
    if (S.enabled !== true) return refuse("CONCORD_DISABLED");
    const f = facadeOf();
    if (f === null) return refuse("MISSING_DEPS", "civilianCrimewatch");
    let set;
    try {
      set = f.setPolicy({ requireRedSafety: S.requireRedSafety, secPenaltyMilli: S.secPenaltyMilli,
        penaltyWindowMs: S.penaltyWindowMs, maxPenaltyKeys: S.maxPenaltyKeys, onTriggered });
    } catch (err) {
      return refuse("POLICY_FAILED", messageOf(err));
    }
    if (!set || set.ok !== true) {
      return refuse((set && set.reason) || "POLICY_FAILED", set && set.detail ? fit(set.detail) : "");
    }
    facade = f;
    error = null;
    state = CONCORD_STATE.RUNNING;
    log(`running (red safety ${S.requireRedSafety}, penalty ${S.secPenaltyMilli})`);
    return { ok: true };
  }

  function stop() {
    if (state !== CONCORD_STATE.RUNNING) return;
    state = CONCORD_STATE.STOPPED;
    try {
      facade.setPolicy(null);
    } catch (_err) {
    }
  }

  function getStatus() {
    let stats = null;
    const f = facade || facadeOf();
    if (f !== null) {
      try {
        stats = f.getStats();
      } catch (_err) {
        stats = null;
      }
    }
    const counters = Object.fromEntries(CONCORD_COUNTER_NAMES.map((name) => [name,
      stats && stats.counters && Number.isSafeInteger(stats.counters[name]) ? stats.counters[name] : 0]));
    return { state, error, installed: Boolean(stats && stats.installed), active: Boolean(stats && stats.active),
      requireRedSafety: S.requireRedSafety, secPenaltyMilli: S.secPenaltyMilli, counters };
  }

  return { ok: true, concord: { start, stop, getStatus } };
}

module.exports = {
  concordSettingsOf,
  createCivilianConcord,
};
