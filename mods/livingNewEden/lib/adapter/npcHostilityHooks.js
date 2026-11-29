"use strict";

const WRAPPED_LOOP = Symbol.for("livingNewEden.npcHostilityDormancyLoop");
const WRAPPED_UPSERT = Symbol.for("livingNewEden.npcHostilityControllerUpsert");
const LOOP_METHOD = "dematerializeDormantCombatControllersForScene";
const UPSERT_METHOD = "upsertNativeController";
const ALLOW_FRIENDLY_KEY = "allowFriendlyNpcTargets";
const ORDER_MARKER = "lneHostility";

const stats = { sceneReleases: 0, stripped: 0, orders: 0, errors: 0 };

function toPositiveInt(value) {
  const n = Math.trunc(Number(value));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function sinkOf(getSink) {
  try {
    const sink = getSink();
    return sink && typeof sink === "object" ? sink : null;
  } catch (_err) {
    stats.errors += 1;
    return null;
  }
}

function copySymbols(from, to, own) {
  for (const s of Object.getOwnPropertySymbols(from)) {
    if (s !== own) to[s] = from[s];
  }
  to[own] = true;
}

function makeLoopWrapper(original, getSink) {
  const wrapper = function livingNewEdenHostilityDormancyLoop(scene) {
    if (scene && scene.sessions instanceof Map && scene.sessions.size === 0) {
      const systemId = toPositiveInt(scene.systemID);
      const sink = systemId > 0 ? sinkOf(getSink) : null;
      if (sink && typeof sink.releaseSystem === "function") {
        try {
          const done = sink.releaseSystem(systemId);
          if (done && done.released > 0) stats.sceneReleases += done.released;
        } catch (_err) {
          stats.errors += 1;
        }
      }
    }
    return original.apply(this, arguments);
  };
  Object.defineProperty(wrapper, "name", { value: `livingNewEden_${LOOP_METHOD}` });
  copySymbols(original, wrapper, WRAPPED_LOOP);
  return wrapper;
}

function withoutOwnOrder(record) {
  const order = record.manualOrder;
  if (!order || typeof order !== "object" || order[ORDER_MARKER] !== true) return null;
  const targetId = toPositiveInt(order.targetID);
  const clean = { ...record, manualOrder: null };
  if (targetId > 0 && toPositiveInt(record.preferredTargetID) === targetId) clean.preferredTargetID = 0;
  if (targetId > 0 && toPositiveInt(record.currentTargetID) === targetId) clean.currentTargetID = 0;
  stats.orders += 1;
  return clean;
}

function withoutOwnFlag(record, getSink) {
  const overrides = record.behaviorOverrides;
  if (!overrides || typeof overrides !== "object"
    || !Object.prototype.hasOwnProperty.call(overrides, ALLOW_FRIENDLY_KEY)) {
    return null;
  }
  const entityId = toPositiveInt(record.entityID);
  const sink = entityId > 0 ? sinkOf(getSink) : null;
  if (!sink || typeof sink.ownsFlag !== "function") return null;
  try {
    if (sink.ownsFlag(entityId) !== true) return null;
  } catch (_err) {
    stats.errors += 1;
    return null;
  }
  const rest = { ...overrides };
  delete rest[ALLOW_FRIENDLY_KEY];
  stats.stripped += 1;
  return { ...record, behaviorOverrides: rest };
}

function strippedRecord(record, getSink) {
  if (!record || typeof record !== "object") return null;
  const noOrder = withoutOwnOrder(record);
  const base = noOrder || record;
  return withoutOwnFlag(base, getSink) || noOrder;
}

function makeUpsertWrapper(original, getSink) {
  const wrapper = function livingNewEdenHostilityControllerUpsert(record) {
    const clean = strippedRecord(record, getSink);
    if (clean === null) return original.apply(this, arguments);
    const args = Array.prototype.slice.call(arguments);
    args[0] = clean;
    return original.apply(this, args);
  };
  Object.defineProperty(wrapper, "name", { value: `livingNewEden_${UPSERT_METHOD}` });
  copySymbols(original, wrapper, WRAPPED_UPSERT);
  return wrapper;
}

function installOn(exportsObject, method, marker, build) {
  if (!exportsObject || typeof exportsObject !== "object"
    || !Object.prototype.hasOwnProperty.call(exportsObject, method)
    || typeof exportsObject[method] !== "function") {
    return { ok: false, reason: "NOT_A_FUNCTION" };
  }
  const original = exportsObject[method];
  if (original[marker] === true) return { ok: true, alreadyInstalled: true };
  const wrapper = build(original);
  try {
    exportsObject[method] = wrapper;
  } catch (_err) {
    return { ok: false, reason: "NOT_WRITABLE" };
  }
  if (exportsObject[method] !== wrapper) return { ok: false, reason: "NOT_WRITABLE" };
  return { ok: true, alreadyInstalled: false };
}

function installDormancyRelease(dormancyExports, getSink) {
  if (typeof getSink !== "function") return { ok: false, reason: "NO_SINK" };
  return installOn(dormancyExports, LOOP_METHOD, WRAPPED_LOOP, (original) => makeLoopWrapper(original, getSink));
}

function installStoreFlagStrip(storeExports, getSink) {
  if (typeof getSink !== "function") return { ok: false, reason: "NO_SINK" };
  return installOn(storeExports, UPSERT_METHOD, WRAPPED_UPSERT, (original) => makeUpsertWrapper(original, getSink));
}

function hookStats() {
  return { ...stats };
}

module.exports = { installDormancyRelease, installStoreFlagStrip, hookStats, LOOP_METHOD, UPSERT_METHOD,
  WRAPPED_LOOP, WRAPPED_UPSERT };
