"use strict";

const MARKER = Symbol.for("shipWing.assistance");
const CONSUMER = "assistance";
const MODULE_PATH = "services/security/crimewatchState";
const EXPORT_NAME = "evaluateRemoteAssistance";
const COUNTER_NAMES = Object.freeze(["logi.assist.own", "logi.assist.vendor"]);

function isFn(value) {
  return typeof value === "function";
}

function positiveInt(value) {
  const n = Math.trunc(Number(value) || 0);
  return n > 0 ? n : 0;
}

function pilotOf(entity, twin) {
  if (!entity || String(entity.npcEntityType || entity.entityType || "").trim() !== "") return 0;
  const session = entity.session;
  return positiveInt(session && (session.characterID || session.charID)) || positiveInt(entity.characterID)
    || (twin ? positiveInt(entity.ownerID) : 0);
}

function samePilot(source, target, isTwin) {
  const sourceTwin = Boolean(source) && isTwin(source) === true;
  const targetTwin = Boolean(target) && isTwin(target) === true;
  if (!sourceTwin && !targetTwin) return false;
  const pilot = pilotOf(source, sourceTwin);
  return pilot > 0 && pilot === pilotOf(target, targetTwin);
}

function wrapEvaluateRemoteAssistance(original, deps) {
  const { isTwin, count } = deps;
  return function shipWingEvaluateRemoteAssistance(_scene, source, target) {
    let own = false;
    try {
      own = samePilot(source, target, isTwin);
      count(own ? "logi.assist.own" : "logi.assist.vendor");
    } catch (_err) {
      own = false;
    }
    return own ? { success: true } : original.apply(this, arguments);
  };
}

function createAssistanceHook(deps) {
  const { runtime, isTwin } = deps;
  const counters = Object.fromEntries(COUNTER_NAMES.map((name) => [name, 0]));
  let base = null;
  let wrapper = null;

  function install() {
    if (wrapper) return { ok: false, reason: "ASSISTANCE_ALREADY_INSTALLED" };
    if (!runtime || !isFn(runtime[EXPORT_NAME]) || !isFn(isTwin)) {
      return { ok: false, reason: "ASSISTANCE_SEAM_UNAVAILABLE" };
    }
    const original = runtime[EXPORT_NAME];
    if (original[MARKER] === true) return { ok: false, reason: "ASSISTANCE_ALREADY_INSTALLED" };
    const wrapped = wrapEvaluateRemoteAssistance(original, {
      isTwin: (entity) => wrapper !== null && isTwin(entity),
      count: (name) => {
        counters[name] += 1;
      },
    });
    for (const symbol of Object.getOwnPropertySymbols(original)) wrapped[symbol] = original[symbol];
    wrapped[MARKER] = true;
    try {
      runtime[EXPORT_NAME] = wrapped;
    } catch (_err) {
      return { ok: false, reason: "ASSISTANCE_INSTALL_FAILED" };
    }
    if (runtime[EXPORT_NAME] !== wrapped) return { ok: false, reason: "ASSISTANCE_INSTALL_FAILED" };
    base = original;
    wrapper = wrapped;
    return { ok: true };
  }

  function uninstall() {
    if (wrapper && runtime[EXPORT_NAME] === wrapper) runtime[EXPORT_NAME] = base;
    wrapper = null;
  }

  return Object.freeze({ install, uninstall, stats: () => ({ counters: { ...counters } }) });
}

function installAssistanceHookFromGame(gameAdapter, deps) {
  if (!gameAdapter || !isFn(gameAdapter.isConsumerAvailable) || !gameAdapter.isConsumerAvailable(CONSUMER)) {
    return { ok: false, reason: `probe_${CONSUMER}_unavailable` };
  }
  const loaded = gameAdapter.requireGame(MODULE_PATH);
  if (!loaded || !loaded.ok) return { ok: false, reason: `require_failed:${loaded && loaded.reason}` };
  const hook = createAssistanceHook({ ...deps, runtime: loaded.exports });
  const installed = hook.install();
  return installed.ok ? { ok: true, hook } : { ok: false, reason: installed.reason };
}

module.exports = {
  MARKER, CONSUMER, MODULE_PATH, COUNTER_NAMES, wrapEvaluateRemoteAssistance, createAssistanceHook,
  installAssistanceHookFromGame,
};
