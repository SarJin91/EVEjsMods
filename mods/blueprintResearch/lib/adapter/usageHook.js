"use strict";

const { KIND } = require("../core/usage");

const WRAPPED = Symbol.for("blueprintResearch.usageActivation");
const SCENE_MODULE = "space/runtime/solarSystemScene";
const SCENE_CLASS = "SolarSystemScene";
const METHODS = Object.freeze(["activateGenericModule", "activatePropulsionModule"]);
const REASON = Object.freeze({ NO_CHARACTER: "NO_CHARACTER", NOT_PILOT_SHIP: "NOT_PILOT_SHIP",
  NO_EFFECT: "NO_EFFECT", NO_TARGET: "NO_TARGET", PLAYER_TARGET: "PLAYER_TARGET", NOT_COMBAT: "NOT_COMBAT" });

function toId(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function isNpcEntity(entity) {
  const entityType = String((entity && entity.npcEntityType) || "").trim().toLowerCase();
  return Boolean(entity && (entity.nativeNpc === true || entity.nativeNpcOccupied === true))
    || entityType === "npc" || entityType === "concord";
}

function isShip(entity) {
  return Boolean(entity) && String(entity.kind || "").toLowerCase() === "ship";
}

function pilotOf(entity) {
  if (!isShip(entity) || isNpcEntity(entity)) return 0;
  const session = entity.session;
  return toId(entity.pilotCharacterID) || toId(entity.characterID)
    || toId(session && (session.characterID || session.charid));
}

function setMethod(proto, name, value) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor || descriptor.configurable) {
      Object.defineProperty(proto, name, { value, writable: true, configurable: true,
        enumerable: descriptor ? descriptor.enumerable : false });
    } else if (descriptor.writable) {
      proto[name] = value;
    } else {
      return false;
    }
  } catch (_err) {
    return false;
  }
  return proto[name] === value;
}

function reportError(onError, err) {
  try {
    if (typeof onError === "function") onError(err);
  } catch (_err) {
  }
}

function makeWrapper(previous, state) {
  const wrapper = function blueprintResearchActivation(session, moduleItem) {
    const result = previous.apply(this, arguments);
    if (state.active && result && result.success === true) {
      try {
        state.onActivated(this, session, result, moduleItem);
      } catch (err) {
        reportError(state.onError, err);
      }
    }
    return result;
  };
  for (const symbol of Object.getOwnPropertySymbols(previous)) {
    if (symbol !== WRAPPED) Object.defineProperty(wrapper, symbol, { value: previous[symbol], configurable: true });
  }
  Object.defineProperty(wrapper, WRAPPED, { value: state, configurable: true });
  return wrapper;
}

function wrapActivations(SceneClass, onActivated, onError) {
  const proto = typeof SceneClass === "function" ? SceneClass.prototype : null;
  if (!proto || METHODS.some((name) => typeof proto[name] !== "function")) {
    return { ok: false, reason: "SYMBOL_MISSING" };
  }
  if (METHODS.some((name) => proto[name][WRAPPED])) return { ok: false, reason: "ALREADY_WRAPPED" };
  if (typeof onActivated !== "function") return { ok: false, reason: "BAD_HANDLER" };
  const state = { active: true, onActivated, onError, methods: new Map() };
  for (const name of METHODS) {
    const previous = proto[name];
    const wrapper = makeWrapper(previous, state);
    if (!setMethod(proto, name, wrapper)) {
      for (const [done, entry] of state.methods) setMethod(proto, done, entry.previous);
      return { ok: false, reason: "WRAP_FAILED" };
    }
    state.methods.set(name, { previous, wrapper });
  }
  return { ok: true, state };
}

function unwrapActivations(SceneClass) {
  const proto = typeof SceneClass === "function" ? SceneClass.prototype : null;
  const result = { ok: true, restored: 0, kept: 0 };
  if (!proto) return result;
  for (const name of METHODS) {
    const current = proto[name];
    const state = typeof current === "function" ? current[WRAPPED] : null;
    if (!state || !(state.methods instanceof Map)) continue;
    state.active = false;
    const entry = state.methods.get(name);
    if (entry && current === entry.wrapper && setMethod(proto, name, entry.previous)) result.restored += 1;
    else result.kept += 1;
  }
  return result;
}

function classifyTarget(scene, effectState, cfg) {
  const targetId = toId(effectState.targetID);
  if (targetId === 0) return { ok: true, kind: KIND.LOCAL };
  const target = typeof scene.getEntityByID === "function" ? scene.getEntityByID(targetId) : null;
  if (!target) return { ok: false, reason: REASON.NO_TARGET };
  if (isNpcEntity(target)) return { ok: true, kind: KIND.OFFENSIVE };
  if (isShip(target)) {
    return cfg && cfg.usageCountPlayerTargets === true ? { ok: true, kind: KIND.OFFENSIVE }
      : { ok: false, reason: REASON.PLAYER_TARGET };
  }
  if (effectState.weaponFamily || effectState.hostileModuleEffect === true
    || effectState.jammerModuleEffect === true) {
    return { ok: false, reason: REASON.NOT_COMBAT };
  }
  return { ok: true, kind: KIND.UTILITY };
}

function buildActivationFact(scene, session, result, cfg, moduleItem) {
  const characterId = toId(session && (session.characterID || session.charid));
  if (characterId === 0) return { ok: false, reason: REASON.NO_CHARACTER };
  const data = result && result.data;
  const entity = data && data.entity;
  if (!isShip(entity) || isNpcEntity(entity) || entity.session !== session || toId(entity.itemID) === 0) {
    return { ok: false, reason: REASON.NOT_PILOT_SHIP };
  }
  const effects = entity.activeModuleEffects instanceof Map ? entity.activeModuleEffects : null;
  const effectState = (data.effectState && typeof data.effectState === "object" ? data.effectState : null)
    || (effects && moduleItem ? effects.get(toId(moduleItem.itemID)) : null);
  if (!effectState || toId(effectState.moduleID) === 0) return { ok: false, reason: REASON.NO_EFFECT };
  const classified = classifyTarget(scene, effectState, cfg);
  if (!classified.ok) return classified;
  const shipId = toId(entity.itemID);
  const moduleId = toId(effectState.moduleID);
  const probe = () => {
    const live = entity.activeModuleEffects;
    const alive = scene.getEntityByID(shipId) === entity && live instanceof Map
      && live.get(moduleId) === effectState && pilotOf(entity) === characterId;
    return { alive, startedAtMs: Number(effectState.startedAtMs), durationMs: Number(effectState.durationMs) };
  };
  const bank = Array.isArray(effectState.bankModuleIDs) ? effectState.bankModuleIDs.length : 0;
  return { ok: true, fact: { characterId, shipId, shipTypeId: toId(entity.typeID), moduleId,
    typeId: toId(effectState.typeID), chargeTypeId: toId(effectState.chargeTypeID), bankSize: Math.max(1, bank),
    kind: classified.kind, startedAtMs: Number(effectState.startedAtMs), durationMs: Number(effectState.durationMs),
    probe } };
}

function installUsageFromGame(adapter, handlers) {
  const loaded = adapter.requireGame(SCENE_MODULE);
  if (!loaded || !loaded.ok) return { ok: false, reason: (loaded && loaded.reason) || "SCENE_MISSING" };
  const SceneClass = loaded.exports && loaded.exports[SCENE_CLASS];
  const wrapped = wrapActivations(SceneClass, (scene, session, result, moduleItem) => {
    const built = buildActivationFact(scene, session, result, handlers.cfg, moduleItem);
    if (built.ok) handlers.onFact(built.fact);
    else handlers.onSkip(built.reason);
  }, handlers.onError);
  if (!wrapped.ok) return wrapped;
  return { ok: true, unwrap: () => {
    wrapped.state.active = false;
    return unwrapActivations(SceneClass);
  } };
}

module.exports = { WRAPPED, SCENE_MODULE, SCENE_CLASS, METHODS, REASON, isNpcEntity, pilotOf, wrapActivations,
  unwrapActivations, buildActivationFact, installUsageFromGame };
