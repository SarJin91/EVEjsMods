"use strict";

const { TRAFFIC_OPERATOR_KIND } = require("./data/liveProfiles");

const CRIMEWATCH_PATH = "services/security/crimewatchState";
const REGISTRY_PATH = "space/npc/npcRegistry";
const MARKER = Symbol.for("livingNewEden.civilianCrimewatch");
const NON_PLAYER_REASON = "NON_PLAYER_COMBAT";
const OFFENSE_REASON = "HIGHSEC_PLAYER_AGGRESSION";
const NOT_PLAYER_ATTACKER = "NON_PLAYER_ATTACKER";
const SAFETY_ERROR = "SafetyActivated";
const EVALUATE_EXPORT = "evaluateOffensiveAggression";
const RECORD_EXPORT = "recordHighSecCriminalAggression";
const CRIMEWATCH_FUNCTIONS = Object.freeze([EVALUATE_EXPORT, RECORD_EXPORT, "triggerHighSecCriminalOffense",
  "isHighSecuritySystem", "getSafetyLevel", "getCharacterSecurityStatus", "setCharacterSecurityStatus"]);
const COUNTER_NAMES = Object.freeze(["evaluated", "escalated", "safetyBlocked", "triggered", "triggerFailed",
  "notPlayerAttacker", "penaltyApplied", "penaltyFailed", "penaltyKeysEvicted", "errors"]);
const SKIP_GROUPS_EXPORT = "GROUPS_SKIP_CRIMINAL_FLAGS";
const DETAIL_MAX = 200;

const fit = (text) => {
  const s = String(text);
  return s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) : s;
};
const messageOf = (err) => fit((err && err.message) || err);
const kindOf = (obj) => String((obj && obj.operatorKind) || "").trim();
const isCount = (v, min) => Number.isSafeInteger(v) && v >= min;

function isProtectedCivilian(target, controllerOf) {
  if (!target || typeof target !== "object" || typeof controllerOf !== "function") return false;
  if (kindOf(target) !== TRAFFIC_OPERATOR_KIND) return false;
  const controller = controllerOf(target.itemID);
  return Boolean(controller) && kindOf(controller) === TRAFFIC_OPERATOR_KIND;
}

function escalateEvaluation(result, safetyLevel, noneLevel) {
  if (!result || !result.data || result.data.reason !== NON_PLAYER_REASON) return result;
  const success = safetyLevel <= noneLevel;
  return {
    ...result,
    success,
    errorMsg: success ? null : SAFETY_ERROR,
    data: { ...result.data, legal: false, consequence: "criminal", reason: OFFENSE_REASON,
      requiredSafetyLevel: noneLevel, safetyLevel },
  };
}

function normalizePolicy(policy) {
  if (!policy || typeof policy !== "object") return null;
  if (typeof policy.requireRedSafety !== "boolean") return null;
  if (!isCount(policy.secPenaltyMilli, 0) || !isCount(policy.penaltyWindowMs, 1)
    || !isCount(policy.maxPenaltyKeys, 1)) return null;
  if (policy.onTriggered !== undefined && typeof policy.onTriggered !== "function") return null;
  return Object.freeze({ requireRedSafety: policy.requireRedSafety, secPenaltyMilli: policy.secPenaltyMilli,
    penaltyWindowMs: policy.penaltyWindowMs, maxPenaltyKeys: policy.maxPenaltyKeys,
    onTriggered: policy.onTriggered || null });
}

function createSlot(crimewatch, registry, now) {
  return {
    policy: null,
    crimewatch,
    controllerOf: (entityId) => registry.getControllerByEntityID(entityId),
    now,
    counters: Object.fromEntries(COUNTER_NAMES.map((name) => [name, 0])),
    penaltyUntil: new Map(),
    log: null,
    triggerFailureLogged: false,
  };
}

function skipsCriminalFlags(slot, options) {
  const group = Math.trunc(Number(options && options.sourceModuleGroupID) || 0);
  return group > 0 && slot.crimewatch[SKIP_GROUPS_EXPORT].has(group);
}

function inHighsecCivilianCase(slot, scene, target, result) {
  if (!result || result.success !== true || !result.data || result.data.reason !== NON_PLAYER_REASON) return false;
  if (!isProtectedCivilian(target, slot.controllerOf)) return false;
  return slot.crimewatch.isHighSecuritySystem(scene && scene.system) === true;
}

function noteTriggerFailure(slot, detail) {
  slot.counters.triggerFailed += 1;
  if (slot.triggerFailureLogged || typeof slot.log !== "function") return;
  slot.triggerFailureLogged = true;
  try {
    slot.log(`highsecLife: concord trigger failed - ${fit(detail)}`);
  } catch (_err) {
  }
}

function applyPenalty(slot, policy, charId, target, scene, attacker, nowMs) {
  if (policy.secPenaltyMilli <= 0) return;
  const key = `${charId}:${target.itemID}`;
  const until = slot.penaltyUntil.get(key);
  if (until !== undefined && until > nowMs) return;
  try {
    const cw = slot.crimewatch;
    const cur = Number(cw.getCharacterSecurityStatus(charId));
    if (!Number.isFinite(cur)) {
      slot.counters.penaltyFailed += 1;
      return;
    }
    const next = (Math.round(cur * 1000) - policy.secPenaltyMilli) / 1000;
    const set = cw.setCharacterSecurityStatus(charId, next,
      { scene, entity: attacker, session: (attacker && attacker.session) || null, now: nowMs });
    if (!set || set.success !== true) {
      slot.counters.penaltyFailed += 1;
      return;
    }
  } catch (_err) {
    slot.counters.penaltyFailed += 1;
    return;
  }
  slot.counters.penaltyApplied += 1;
  slot.penaltyUntil.delete(key);
  while (slot.penaltyUntil.size >= policy.maxPenaltyKeys) {
    slot.penaltyUntil.delete(slot.penaltyUntil.keys().next().value);
    slot.counters.penaltyKeysEvicted += 1;
  }
  slot.penaltyUntil.set(key, nowMs + policy.penaltyWindowMs);
}

function makeRecordWrapper(original, slot) {
  const wrapper = function recordHighSecCriminalAggression(scene, attacker, target, now, options) {
    const result = original.apply(this, arguments);
    const policy = slot.policy;
    if (policy === null) return result;
    try {
      if (!inHighsecCivilianCase(slot, scene, target, result)) return result;
      if (skipsCriminalFlags(slot, options)) return result;
      const nowMs = Number.isFinite(now) ? Math.trunc(now) : slot.now();
      let r;
      try {
        r = slot.crimewatch.triggerHighSecCriminalOffense(scene, attacker,
          { now: nowMs, targetEntity: target, reason: OFFENSE_REASON });
      } catch (err) {
        noteTriggerFailure(slot, messageOf(err));
        return result;
      }
      if (!r || r.success !== true || !r.data || r.data.applied !== true) {
        if (r && r.success === true && r.data && r.data.reason === NOT_PLAYER_ATTACKER) {
          slot.counters.notPlayerAttacker += 1;
        } else {
          noteTriggerFailure(slot, (r && (r.errorMsg || (r.data && r.data.reason))) || "NO_RESULT");
        }
        return result;
      }
      slot.counters.triggered += 1;
      if (policy.onTriggered) {
        try {
          policy.onTriggered();
        } catch (_err) {
        }
      }
      if (Number.isSafeInteger(r.data.characterID) && r.data.characterID > 0) {
        applyPenalty(slot, policy, r.data.characterID, target, scene, attacker, nowMs);
      }
      return r;
    } catch (_err) {
      slot.counters.errors += 1;
      return result;
    }
  };
  Object.defineProperty(wrapper, MARKER, { value: slot });
  return wrapper;
}

function makeEvaluateWrapper(original, slot) {
  const wrapper = function evaluateOffensiveAggression(scene, attacker, target) {
    const result = original.apply(this, arguments);
    const policy = slot.policy;
    if (policy === null || policy.requireRedSafety !== true) return result;
    try {
      if (!inHighsecCivilianCase(slot, scene, target, result)) return result;
      const charId = result.data.attackerCharacterID;
      if (!charId) return result;
      slot.counters.evaluated += 1;
      const cw = slot.crimewatch;
      const out = escalateEvaluation(result, cw.getSafetyLevel(charId), cw.SAFETY_LEVEL_NONE);
      slot.counters.escalated += 1;
      if (out.success !== true) slot.counters.safetyBlocked += 1;
      return out;
    } catch (_err) {
      slot.counters.errors += 1;
      return result;
    }
  };
  Object.defineProperty(wrapper, MARKER, { value: slot });
  return wrapper;
}

function createCivilianCrimewatch(deps) {
  const requireGame = deps && typeof deps.requireGame === "function" ? deps.requireGame : null;
  const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;
  const now = deps && typeof deps.now === "function" ? deps.now : () => Date.now();
  let slot = null;

  function load(rel) {
    if (!requireGame) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "no requireGame" };
    const loaded = requireGame(rel);
    if (!loaded || loaded.ok !== true || !loaded.exports) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: fit(`${rel}: ${(loaded && loaded.reason) || "unknown"}`) };
    }
    return { ok: true, exports: loaded.exports };
  }

  function ensureInstalled() {
    if (slot !== null) return { ok: true };
    const cw = load(CRIMEWATCH_PATH);
    if (!cw.ok) return cw;
    const reg = load(REGISTRY_PATH);
    if (!reg.ok) return reg;
    const crimewatch = cw.exports;
    const missing = CRIMEWATCH_FUNCTIONS.filter((name) => typeof crimewatch[name] !== "function");
    if (typeof crimewatch.SAFETY_LEVEL_NONE !== "number") missing.push("SAFETY_LEVEL_NONE");
    const skip = crimewatch[SKIP_GROUPS_EXPORT];
    if (!skip || typeof skip !== "object" || typeof skip.has !== "function") missing.push(SKIP_GROUPS_EXPORT);
    if (typeof reg.exports.getControllerByEntityID !== "function") missing.push("getControllerByEntityID");
    if (missing.length > 0) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: fit(missing.join(",")) };
    const existing = crimewatch[EVALUATE_EXPORT][MARKER] || crimewatch[RECORD_EXPORT][MARKER];
    if (existing && typeof existing === "object") {
      slot = existing;
      return { ok: true };
    }
    const fresh = createSlot(crimewatch, reg.exports, now);
    const evaluate = makeEvaluateWrapper(crimewatch[EVALUATE_EXPORT], fresh);
    const record = makeRecordWrapper(crimewatch[RECORD_EXPORT], fresh);
    const before = { evaluate: crimewatch[EVALUATE_EXPORT], record: crimewatch[RECORD_EXPORT] };
    try {
      crimewatch[EVALUATE_EXPORT] = evaluate;
      crimewatch[RECORD_EXPORT] = record;
    } catch (_err) {
    }
    if (crimewatch[EVALUATE_EXPORT] !== evaluate || crimewatch[RECORD_EXPORT] !== record) {
      try {
        crimewatch[EVALUATE_EXPORT] = before.evaluate;
        crimewatch[RECORD_EXPORT] = before.record;
      } catch (_err) {
      }
      return { ok: false, reason: "WRAP_FAILED", detail: "exports not writable" };
    }
    slot = fresh;
    return { ok: true };
  }

  function setPolicy(policy) {
    try {
      if (policy === null) {
        if (slot !== null) slot.policy = null;
        return { ok: true, installed: slot !== null };
      }
      const normalized = normalizePolicy(policy);
      if (normalized === null) return { ok: false, reason: "INVALID_POLICY" };
      const ready = ensureInstalled();
      if (!ready.ok) return ready;
      if (logger) slot.log = (line) => logger.log(line);
      slot.policy = normalized;
      return { ok: true, installed: true };
    } catch (err) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(err) };
    }
  }

  function getStats() {
    const counters = Object.fromEntries(COUNTER_NAMES.map((name) => [name, slot ? slot.counters[name] : 0]));
    return { installed: slot !== null, active: slot !== null && slot.policy !== null,
      counters: Object.freeze(counters) };
  }

  return { setPolicy, getStats };
}

module.exports = {
  CRIMEWATCH_PATH,
  REGISTRY_PATH,
  MARKER,
  COUNTER_NAMES,
  OFFENSE_REASON,
  isProtectedCivilian,
  escalateEvaluation,
  createCivilianCrimewatch,
};
