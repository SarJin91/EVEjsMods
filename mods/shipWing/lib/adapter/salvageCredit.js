"use strict";

const SALVAGE_CREDIT_MODES = Object.freeze(["deferred", "off", "vendor"]);
const SALVAGE_CREDIT_COUNTER_NAMES = Object.freeze([
  "salvage.credit.deferred", "salvage.credit.skipped", "salvage.credit.error", "salvage.credit.vendor.error",
]);
const SALVAGE_CREDIT_MODULES = Object.freeze({
  achievementState: "services/achievement/achievementState",
  achievementRuntime: "services/achievement/achievementRuntime",
});

function isObj(value) {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function toInt(value, fallback = 0) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function hasDeps(deps) {
  return isObj(deps) && typeof deps.recordContribution === "function"
    && typeof deps.salvagingMethodId === "string" && deps.salvagingMethodId.length > 0
    && typeof deps.buildLocationValues === "function";
}

function effectiveMode(mode, deps) {
  const wanted = SALVAGE_CREDIT_MODES.includes(mode) ? mode : "off";
  return wanted === "deferred" && !hasDeps(deps) ? "off" : wanted;
}

function systemIdOf(event) {
  if (!isObj(event)) return 0;
  return toInt(event.solarSystemID || event.systemID
    || (isObj(event.sourceEntity) && event.sourceEntity.systemID)
    || (isObj(event.scene) && event.scene.systemID), 0);
}

function createSalvageCredit(input) {
  const deps = input && input.deps;
  const mode = effectiveMode(input && input.mode, deps);
  const counters = Object.fromEntries(SALVAGE_CREDIT_COUNTER_NAMES.map((name) => [name, 0]));

  function bump(name) {
    counters[name] += 1;
  }

  function recordDeferred(event, ownerId) {
    const key = String(isObj(event) && event.targetID !== undefined && event.targetID !== null
      ? event.targetID : "").trim();
    if (ownerId <= 0 || !key) {
      bump("salvage.credit.skipped");
      return;
    }
    try {
      const out = deps.recordContribution(ownerId, deps.salvagingMethodId, {
        delta: 1,
        uniqueValueType: "salvage_wreck",
        valuesByType: { ...deps.buildLocationValues(systemIdOf(event)), salvage_wreck: [`wreck:${key}`] },
        deferSave: true,
      });
      bump(isObj(out) && out.success === true ? "salvage.credit.deferred" : "salvage.credit.error");
    } catch (_err) {
      bump("salvage.credit.error");
    }
  }

  function wrap(callbacks) {
    if (mode === "vendor") return callbacks;
    const cb = isObj(callbacks) ? callbacks : {};
    return {
      ...cb,
      onWreckSalvaged(event) {
        const ownerId = toInt(isObj(event) ? event.characterID : 0, 0);
        if (typeof cb.onWreckSalvaged === "function") {
          try {
            cb.onWreckSalvaged({ ...(isObj(event) ? event : {}), characterID: 0 });
          } catch (_err) {
            bump("salvage.credit.vendor.error");
          }
        }
        if (mode === "off") {
          bump("salvage.credit.skipped");
          return;
        }
        recordDeferred(event, ownerId);
      },
    };
  }

  return Object.freeze({
    mode,
    wrap,
    stats: () => ({ mode, counters: { ...counters } }),
  });
}

function salvageCreditFromGame(gameAdapter, input) {
  const mode = input && input.mode;
  if (mode !== "deferred") return { ok: true, credit: createSalvageCredit({ mode, deps: null }) };
  const refuse = (reason) => ({ ok: false, reason, credit: createSalvageCredit({ mode: "off", deps: null }) });
  if (!gameAdapter || typeof gameAdapter.isConsumerAvailable !== "function"
    || !gameAdapter.isConsumerAvailable("salvageCredit")) {
    return refuse("probe_salvageCredit_unavailable");
  }
  const game = {};
  for (const [key, rel] of Object.entries(SALVAGE_CREDIT_MODULES)) {
    const loaded = gameAdapter.requireGame(rel);
    if (!loaded || !loaded.ok || !isObj(loaded.exports)) {
      return refuse(`require_failed:${rel}:${loaded && loaded.reason}`);
    }
    game[key] = loaded.exports;
  }
  const methods = game.achievementRuntime.METHOD_IDS;
  if (!isObj(methods) || typeof methods.SALVAGING !== "string") return refuse("drift:METHOD_IDS.SALVAGING");
  const deps = {
    recordContribution: (...args) => game.achievementState.recordContribution(...args),
    salvagingMethodId: methods.SALVAGING,
    buildLocationValues: (...args) => game.achievementRuntime.buildLocationValues(...args),
  };
  return { ok: true, credit: createSalvageCredit({ mode, deps }) };
}

module.exports = {
  SALVAGE_CREDIT_MODES, SALVAGE_CREDIT_COUNTER_NAMES, SALVAGE_CREDIT_MODULES,
  createSalvageCredit, salvageCreditFromGame,
};
