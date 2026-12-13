"use strict";

const { ORBIT_TARGET, WING_DRONE_COMMAND } = require("./droneAccess");

const WRAPPED = Symbol.for("shipWing.droneHome");
const CONSUMER = "droneHome";
const METHOD = "unregisterDynamicEntity";
const SCENE_MODULE = "space/runtime/solarSystemScene";
const SCENE_EXPORT = "SolarSystemScene";
const DRONE_MODULE = "services/drone/droneRuntime";
const MIN_ORBIT_DISTANCE_M = 500;

function isObj(value) {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function sameId(a, b) {
  return a !== null && a !== undefined && b !== null && b !== undefined && Number(a) === Number(b);
}

function modeOf(entity) {
  return String((entity && entity.mode) || "").toUpperCase();
}

function positive(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function createDroneHomeHook(deps) {
  const { proto, drones, logError } = deps || {};
  const counters = { ordered: 0, errors: 0 };
  let saved = null;
  let wrapper = null;

  function failed(err) {
    counters.errors += 1;
    if (counters.errors === 1 && typeof logError === "function") {
      logError("drone home hook error - drones may fly on after a kill; later errors are only counted", err);
    }
  }

  // The game repeats the orbit order of an attacking drone every tick, so a waiting order counts as another one only
  // when the drone is not assigned to the leader.
  function mayOrder(scene, drone, leaderId) {
    const aim = drone.droneCommand === WING_DRONE_COMMAND ? drone[ORBIT_TARGET] : drone.targetID;
    return sameId(aim, leaderId) || !scene.hasQueuedMovementChange(drone);
  }

  // Read before the removal: afterwards the queue of every follower is never empty.
  function droneFollowers(scene, leader) {
    if (!isObj(leader) || leader.kind === "missile") return [];
    const ids = scene.droneEntityIDs;
    if (!(ids instanceof Set) || ids.size === 0) return [];
    const out = [];
    for (const id of ids) {
      const drone = scene.getEntityByID(id);
      if (drone && drone.isMoribund !== true && modeOf(drone) === "ORBIT"
        && sameId(drone.targetEntityID, leader.itemID) && mayOrder(scene, drone, leader.itemID)) {
        out.push(drone);
      }
    }
    return out;
  }

  function sendHome(scene, drone) {
    const controller = positive(drone.controllerID) ? scene.getEntityByID(drone.controllerID) : null;
    if (!controller || controller.isMoribund === true || modeOf(controller) === "WARP") return false;
    const bubble = scene.getGridBubbleIDForEntity(drone);
    if (bubble === null || bubble === undefined || bubble !== scene.getGridBubbleIDForEntity(controller)) return false;
    const profile = drones.resolveDroneMovementProfile(drone, controller) || {};
    const fraction = Number(profile.cruiseFraction);
    const rangeM = Math.max(MIN_ORBIT_DISTANCE_M, positive(drone.droneHomeOrbitDistance)
      || positive(drones.resolveDroneOrbitDistance(drone)));
    return scene.orbitShipEntity(drone, controller.itemID, rangeM, { broadcast: true,
      speedFraction: Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 1 }) === true;
  }

  function collect(scene, leader) {
    try {
      return droneFollowers(scene, leader);
    } catch (err) {
      failed(err);
      return [];
    }
  }

  function afterRemoval(scene, leader, followers) {
    // A removal inside Evolve is only a mark; the real one comes through here again.
    if (scene.dynamicEntities.get(leader.itemID) === leader) return;
    for (const drone of followers) {
      try {
        if (scene.getEntityByID(drone.itemID) === drone && sendHome(scene, drone)) counters.ordered += 1;
      } catch (err) {
        failed(err);
      }
    }
  }

  function install() {
    const ready = isObj(proto) && isObj(drones) && typeof drones.resolveDroneMovementProfile === "function"
      && typeof drones.resolveDroneOrbitDistance === "function"
      && [METHOD, "getEntityByID", "hasQueuedMovementChange", "getGridBubbleIDForEntity", "orbitShipEntity"]
        .every((name) => typeof proto[name] === "function");
    if (!ready) return { ok: false, reason: "DRONE_HOME_SEAM_UNAVAILABLE" };
    if (wrapper || proto[METHOD][WRAPPED] === true) return { ok: false, reason: "DRONE_HOME_ALREADY_INSTALLED" };
    const base = proto[METHOD];
    const descriptor = Object.getOwnPropertyDescriptor(proto, METHOD) || null;
    const made = function shipWingDroneHome(entity) {
      const followers = collect(this, entity);
      const result = base.apply(this, arguments);
      if (followers.length > 0) afterRemoval(this, entity, followers);
      return result;
    };
    for (const symbol of Object.getOwnPropertySymbols(base)) made[symbol] = base[symbol];
    made[WRAPPED] = true;
    try {
      Object.defineProperty(proto, METHOD, { value: made, writable: true, configurable: true,
        enumerable: descriptor ? descriptor.enumerable : false });
    } catch (_err) {
      return { ok: false, reason: "DRONE_HOME_INSTALL_FAILED" };
    }
    saved = descriptor;
    wrapper = made;
    return { ok: true };
  }

  function uninstall() {
    if (!wrapper || proto[METHOD] !== wrapper) return false;
    if (saved) Object.defineProperty(proto, METHOD, saved);
    else delete proto[METHOD];
    wrapper = null;
    saved = null;
    return true;
  }

  return Object.freeze({ install, uninstall, stats: () => ({ ...counters }) });
}

function installDroneHomeHookFromGame(gameAdapter, deps = {}) {
  if (!gameAdapter || typeof gameAdapter.isConsumerAvailable !== "function"
    || !gameAdapter.isConsumerAvailable(CONSUMER)) {
    return { ok: false, reason: `probe_${CONSUMER}_unavailable` };
  }
  const sceneModule = gameAdapter.requireGame(SCENE_MODULE);
  if (!sceneModule || !sceneModule.ok) return { ok: false, reason: "require_failed:scene" };
  const droneModule = gameAdapter.requireGame(DRONE_MODULE);
  if (!droneModule || !droneModule.ok) return { ok: false, reason: "require_failed:drones" };
  const cls = isObj(sceneModule.exports) ? sceneModule.exports[SCENE_EXPORT] : null;
  const hook = createDroneHomeHook({ proto: typeof cls === "function" ? cls.prototype : null,
    drones: droneModule.exports, logError: deps.logError });
  const installed = hook.install();
  return installed.ok ? { ok: true, hook } : { ok: false, reason: installed.reason };
}

module.exports = { WRAPPED, CONSUMER, METHOD, createDroneHomeHook, installDroneHomeHookFromGame };
