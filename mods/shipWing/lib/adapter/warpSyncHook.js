"use strict";

const WRAPPED = Symbol.for("shipWing.warpSync");
const METHOD = "gateAligningWarps";
const ORDER_METHOD = "warpToPoint";
const SCENE_MODULE = "space/runtime/solarSystemScene";
const SCENE_EXPORT = "SolarSystemScene";

function isObj(value) {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function finiteVec(v) {
  return isObj(v) && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function warpOrderKey(order) {
  if (!isObj(order) || !finiteVec(order.rawDestination)) return null;
  const stop = Number(order.stopDistance);
  const p = order.rawDestination;
  return `${Math.round(p.x)}:${Math.round(p.y)}:${Math.round(p.z)}:${Number.isFinite(stop) ? Math.round(stop) : 0}`;
}

function queuedOrderOf(session, result) {
  if (!isObj(result) || result.success !== true || result.queued !== true || !isObj(result.data)) return null;
  const request = result.data;
  const characterId = Number(isObj(session) ? session.characterID : NaN);
  const orderKey = warpOrderKey(request);
  if (!Number.isSafeInteger(characterId) || characterId <= 0 || !finiteVec(request.targetPoint) || !orderKey) {
    return null;
  }
  const speed = Number(request.warpSpeedAU);
  const instanceId = Number(request.destinationStaticInstanceID);
  return {
    characterId,
    orderKey,
    targetPoint: { x: request.targetPoint.x, y: request.targetPoint.y, z: request.targetPoint.z },
    rawDestination: { x: request.rawDestination.x, y: request.rawDestination.y, z: request.rawDestination.z },
    warpSpeedAU: Number.isFinite(speed) && speed > 0 ? speed : null,
    dungeonInstanceId: Number.isSafeInteger(instanceId) && instanceId > 0 ? instanceId : null,
    hasDestinationKeys: request.destinationStaticInstanceID != null || request.destinationDungeonSiteID != null
      || Boolean(request.destinationDungeonRoomKey),
  };
}

function createWarpSyncHook(deps) {
  const proto = deps && deps.proto;
  const wing = deps && deps.wing;
  let installed = false;
  const slots = [];

  function guarded(run) {
    try {
      run();
    } catch (err) {
      try {
        wing.noteWarpSyncError(err);
      } catch (_err) {
      }
    }
  }

  function afterGate(scene) {
    guarded(() => wing.onDestinyPreTick(scene));
  }

  function afterOrder(scene, args, result) {
    guarded(() => {
      const order = queuedOrderOf(args[0], result);
      if (order) wing.onPilotWarpQueued(scene, order);
    });
  }

  function wrapOne(name, after) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    const base = proto[name];
    const wrapper = function shipWingWarpSync() {
      const result = base.apply(this, arguments);
      after(this, arguments, result);
      return result;
    };
    for (const symbol of Object.getOwnPropertySymbols(base)) {
      if (symbol !== WRAPPED) wrapper[symbol] = base[symbol];
    }
    wrapper[WRAPPED] = true;
    try {
      if (!descriptor || descriptor.configurable) {
        Object.defineProperty(proto, name, { value: wrapper, writable: true, configurable: true,
          enumerable: descriptor ? descriptor.enumerable : false });
      } else if (descriptor.writable) {
        proto[name] = wrapper;
      } else {
        return false;
      }
    } catch (_err) {
      return false;
    }
    slots.push({ name, original: base, wrapper, saved: descriptor || null });
    return true;
  }

  function restore(slot) {
    if (proto[slot.name] !== slot.wrapper) return false;
    const current = Object.getOwnPropertyDescriptor(proto, slot.name);
    if (current && current.configurable) {
      if (slot.saved) Object.defineProperty(proto, slot.name, slot.saved);
      else delete proto[slot.name];
    } else {
      proto[slot.name] = slot.original;
    }
    return true;
  }

  function install() {
    if (!isObj(proto) || typeof proto[METHOD] !== "function" || typeof proto[ORDER_METHOD] !== "function" || !wing
      || typeof wing.onDestinyPreTick !== "function" || typeof wing.onPilotWarpQueued !== "function"
      || typeof wing.noteWarpSyncError !== "function") {
      return { ok: false, reason: "SYNC_SEAM_UNAVAILABLE" };
    }
    if (installed || proto[METHOD][WRAPPED] === true || proto[ORDER_METHOD][WRAPPED] === true) {
      return { ok: false, reason: "SYNC_ALREADY_INSTALLED" };
    }
    if (!wrapOne(METHOD, (scene) => afterGate(scene))) return { ok: false, reason: "SYNC_INSTALL_FAILED" };
    if (!wrapOne(ORDER_METHOD, afterOrder)) {
      restore(slots.pop());
      return { ok: false, reason: "SYNC_INSTALL_FAILED" };
    }
    installed = true;
    return { ok: true };
  }

  function uninstall() {
    if (!installed) return false;
    installed = false;
    let restored = true;
    while (slots.length > 0) restored = restore(slots.pop()) && restored;
    return restored;
  }

  return Object.freeze({ install, uninstall, isInstalled: () => installed });
}

function installWarpSyncHookFromGame(gameAdapter, deps) {
  if (!gameAdapter || typeof gameAdapter.isConsumerAvailable !== "function"
    || !gameAdapter.isConsumerAvailable("wingWarpSync")) {
    return { ok: false, reason: "probe_wingWarpSync_unavailable" };
  }
  const loaded = gameAdapter.requireGame(SCENE_MODULE);
  if (!loaded || !loaded.ok) return { ok: false, reason: `require_failed:${loaded && loaded.reason}` };
  const cls = isObj(loaded.exports) ? loaded.exports[SCENE_EXPORT] : null;
  const hook = createWarpSyncHook({ proto: typeof cls === "function" ? cls.prototype : null, wing: deps && deps.wing });
  const installed = hook.install();
  return installed.ok ? { ok: true, hook } : { ok: false, reason: installed.reason };
}

module.exports = { WRAPPED, METHOD, ORDER_METHOD, SCENE_MODULE, SCENE_EXPORT, warpOrderKey, queuedOrderOf,
  createWarpSyncHook, installWarpSyncHookFromGame };
