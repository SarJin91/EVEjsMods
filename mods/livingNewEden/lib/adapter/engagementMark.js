"use strict";

const ENGAGED = Symbol.for("livingNewEden.fitEngagement");
const CHASE_SIGNATURE = Symbol.for("livingNewEden.chaseSignature");
const CHASE_MODE_KEY = "_npcSdeChaseVelocityMode";
const PERMILLE = 1000;
const DISTANCE_KEYS = Object.freeze(["movementMode", "orbitDistanceMeters", "followRangeMeters", "useChasePropulsion",
  "syntheticChasePropulsionTier", "chasePropulsionActivateDistanceMeters", "chasePropulsionDeactivateDistanceMeters",
  "useSdeChaseVelocity", "cruiseSpeedMetersPerSecond", "chaseMaxVelocityMetersPerSecond", "chaseMaxDistanceMeters"]);

const isObj = (v) => Boolean(v) && typeof v === "object";

const isEngaged = (controller) => isObj(controller) && controller[ENGAGED] === true;

function isEngagedEntity(npc, entityId) {
  return typeof npc.getControllerByEntityID === "function" && isEngaged(npc.getControllerByEntityID(entityId));
}

function withoutDistanceKeys(overrides) {
  const out = { ...overrides };
  for (const key of DISTANCE_KEYS) delete out[key];
  return out;
}

/**
 * Writes fighting distances and speeds into the controller's base profile, where later overrides keep them.
 * @param {object} controller  NPC controller
 * @param {{orbitMeters:number, slowdownMeters:number, cruiseSpeed:number, chaseSpeed:number}} plan
 * @returns {{ok:true}|{ok:false, reason:"NO_CONTROLLER"|"CONTROLLER_READ_ONLY"}}
 */
function applyPlan(controller, plan) {
  if (!isObj(controller) || !isObj(controller.behaviorProfile)) return { ok: false, reason: "NO_CONTROLLER" };
  if (Object.isFrozen(controller)) return { ok: false, reason: "CONTROLLER_READ_ONLY" };
  controller.behaviorProfile = {
    ...controller.behaviorProfile,
    movementMode: "orbit",
    orbitDistanceMeters: plan.orbitMeters,
    followRangeMeters: plan.orbitMeters,
    useChasePropulsion: false,
    useSdeChaseVelocity: plan.chaseSpeed > plan.cruiseSpeed,
    cruiseSpeedMetersPerSecond: plan.cruiseSpeed,
    chaseMaxVelocityMetersPerSecond: plan.chaseSpeed,
    chaseMaxDistanceMeters: plan.slowdownMeters,
    chaseMaxDelayMs: 0,
    chaseMaxDelayChance: 0,
    chaseMaxDurationMs: 0,
  };
  if (isObj(controller.behaviorOverrides)) {
    controller.behaviorOverrides = withoutDistanceKeys(controller.behaviorOverrides);
  }
  controller[ENGAGED] = true;
  return { ok: true };
}

/**
 * Makes the entity's signature radius grow by a factor while the NPC loop has it in chase mode.
 * The base keeps every value the game writes, so recalculated attributes (webs, painters) stay correct.
 * @param {object} entity  live ship entity of the scene
 * @param {number} permille  signature in chase mode as a share of the base, 1000 = unchanged
 * @returns {{ok:true, installed:boolean}|{ok:false, reason:"NO_ENTITY"|"ENTITY_READ_ONLY"|"SIGNATURE_LOCKED"}}
 */
function applyChaseSignature(entity, permille) {
  if (!isObj(entity)) return { ok: false, reason: "NO_ENTITY" };
  const state = entity[CHASE_SIGNATURE];
  if (isObj(state)) {
    state.permille = permille;
    return { ok: true, installed: false };
  }
  if (!Object.isExtensible(entity)) return { ok: false, reason: "ENTITY_READ_ONLY" };
  const own = Object.getOwnPropertyDescriptor(entity, "signatureRadius");
  if (own && (own.configurable !== true || own.get || own.set)) return { ok: false, reason: "SIGNATURE_LOCKED" };
  const next = { base: own ? own.value : entity.signatureRadius, permille };
  const chasing = () => entity[CHASE_MODE_KEY] === "chase";
  const read = () => (chasing() && typeof next.base === "number" ? (next.base * next.permille) / PERMILLE : next.base);
  Object.defineProperty(entity, CHASE_SIGNATURE, { value: next, configurable: true });
  Object.defineProperty(entity, "signatureRadius", {
    enumerable: true,
    configurable: true,
    get: read,
    set(value) {
      // Game code that copies the current value back must not raise the base.
      if (chasing() && value !== next.base && value === read()) return;
      next.base = value;
    },
  });
  return { ok: true, installed: true };
}

module.exports = {
  ENGAGED, CHASE_SIGNATURE, DISTANCE_KEYS, isEngaged, isEngagedEntity, withoutDistanceKeys, applyPlan,
  applyChaseSignature,
};
