"use strict";

const ENGAGED = Symbol.for("livingNewEden.fitEngagement");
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

module.exports = { ENGAGED, DISTANCE_KEYS, isEngaged, isEngagedEntity, withoutDistanceKeys, applyPlan };
