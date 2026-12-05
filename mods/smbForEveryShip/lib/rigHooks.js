"use strict";

const { ATTRIBUTE_HAS_SMB, ATTRIBUTE_SMB_CAPACITY, SMB_ATTRIBUTE_NAMES } = require("./capacity");
const { SHIP_HANGAR_FLAG, isRigFlag } = require("./rigCapacity");

const RIG_MARK = Symbol.for("evejs.smbForEveryShip.rigHooksInstalled");
const CAPACITY_EPSILON = 0.0001;

function toInt(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : fallback;
}

const sourceFromLocationArg = (findItemById) => (session, sourceLocationID) => findItemById(toInt(sourceLocationID, 0));
// scoopShipIntoActiveShipMaintenanceBay reads the host ship from session._space.shipID.
const sourceFromActiveShip = (findItemById) => (session) =>
  findItemById(toInt(session && session._space && session._space.shipID, 0));

const EJECT_SOURCES = Object.freeze({
  storeActiveShipInMaintenanceContainer: sourceFromLocationArg,
  boardStoredShipFromMaintenanceContainer: sourceFromLocationArg,
  launchShipFromMaintenanceContainer: sourceFromLocationArg,
  launchShipOrContainerFromWreckOrContainer: sourceFromLocationArg,
  scoopShipIntoActiveShipMaintenanceBay: sourceFromActiveShip,
});
const EJECT_EXPORTS = Object.freeze(Object.keys(EJECT_SOURCES));
const BROKER_METHODS = Object.freeze(["_calculateCapacity", "_getShipInventoryRecord", "_getBoundContext",
  "_validateDestroyFittingHostAccess", "Handle_DestroyFitting"]);
const UNFIT_PREDICATE = "_isRigHeldBySlot";
const RIG_METHODS =Object.freeze(["capacityForShip", "capacityWithout", "hasRig", "typeCapacity", "usedVolume",
  "isSmbRigType", "itemVersion"]);

function cubicMetres(value) {
  return Number((Number(value) || 0).toFixed(2));
}

function withCapacity(keyVal, capacity) {
  const entries = keyVal && keyVal.args && Array.isArray(keyVal.args.entries) ? keyVal.args.entries : null;
  if (!entries) return keyVal;
  return {
    ...keyVal,
    args: {
      ...keyVal.args,
      entries: entries.map((entry) => (Array.isArray(entry) && entry[0] === "capacity"
        ? ["capacity", Number(capacity)]
        : entry)),
    },
  };
}

/**
 * Shared state of the rig seams. Every wrapper falls back to the original when the runtime is disabled.
 * @param {{ rig:object, findItemById:(itemID:number)=>object|null,
 *   throwUserError:(key:string, args:object)=>never, log?:(message:string)=>void }} deps
 */
function createRigRuntime(deps) {
  const { rig, findItemById, throwUserError } = deps;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const sources = [];
  const reported = new Set();
  let disabledReason = null;

  function logOnce(key, message) {
    if (reported.has(key)) return;
    reported.add(key);
    log(message);
  }

  function report(seam, error) {
    logOnce(seam, `rig ${seam} failed, vanilla value used: ${(error && error.message) || error}`);
  }

  function disable(reason) {
    if (disabledReason === null) disabledReason = String(reason || "disabled");
  }

  function currentSource() {
    return sources.length > 0 ? sources[sources.length - 1] : null;
  }

  function runWithSource(source, operation) {
    sources.push(source || null);
    try {
      return operation();
    } finally {
      sources.pop();
    }
  }

  function wrapShipBaseAttribute(original) {
    if (typeof original !== "function") throw new TypeError("getShipBaseAttributeValue must be a function");
    return function getShipBaseAttributeValue(shipTypeID, ...names) {
      const source = currentSource();
      if (disabledReason === null && source && names.length === 1 && SMB_ATTRIBUTE_NAMES.has(names[0])
        && toInt(source.typeID, 0) === toInt(shipTypeID, -1)) {
        let capacity = null;
        try {
          capacity = rig.capacityForShip(source);
        } catch (error) {
          report("attribute", error);
          capacity = null;
        }
        if (capacity != null && capacity > 0) return names[0] === "hasShipMaintenanceBay" ? 1 : capacity;
      }
      return original.apply(this, arguments);
    };
  }

  function wrapEjectExport(name, original) {
    const resolveSource = EJECT_SOURCES[name](findItemById);
    return function rigSourceContext() {
      if (disabledReason !== null) return original.apply(this, arguments);
      let source = null;
      try {
        source = resolveSource.apply(null, arguments) || null;
      } catch (error) {
        report("source", error);
        source = null;
      }
      return runWithSource(source, () => original.apply(this, arguments));
    };
  }

  function wrapCalculateCapacity(original) {
    return function _calculateCapacity(session, boundContext, requestedFlag) {
      const result = original.apply(this, arguments);
      if (disabledReason !== null) return result;
      try {
        const flag = requestedFlag === null || requestedFlag === undefined
          ? (boundContext && boundContext.flagID !== null && boundContext.flagID !== undefined
            ? Number(boundContext.flagID)
            : null)
          : Number(requestedFlag);
        if (flag !== SHIP_HANGAR_FLAG) return result;
        const ship = this._getShipInventoryRecord(session, boundContext);
        if (!ship) return result;
        const capacity = rig.capacityForShip(ship);
        return capacity == null ? result : withCapacity(result, capacity);
      } catch (error) {
        report("capacity", error);
        return result;
      }
    };
  }

  function isFittedSmbRig(item) {
    return Boolean(item) && isRigFlag(item.flagID) && rig.isSmbRigType(item.typeID);
  }

  /** @returns {{used:number, capacityAfter:number}|null} */
  function overflowWithout(item) {
    const ship = findItemById(toInt(item.locationID, 0));
    if (!ship) return null;
    const without = rig.capacityWithout(ship, toInt(item.itemID, 0));
    const capacityAfter = without == null ? rig.typeCapacity(ship) : without;
    const used = rig.usedVolume(ship);
    return used > capacityAfter + CAPACITY_EPSILON ? { used, capacityAfter } : null;
  }

  function overflowNotify(action, overflow) {
    return `That rig cannot be ${action} while the ship maintenance bay is this full. The bay ` +
      `holds ${cubicMetres(overflow.used)} m3 and the ship would be left with room for ` +
      `${cubicMetres(overflow.capacityAfter)} m3. Move some ships out first.`;
  }

  /** @returns {{used:number, capacityAfter:number}|null} null also when the caller may not destroy the rig */
  function destroyOverflow(broker, args, session) {
    const itemID = toInt(Array.isArray(args) && args.length > 0 ? args[0] : 0, 0);
    if (itemID <= 0) return null;
    const item = findItemById(itemID);
    if (!isFittedSmbRig(item)) return null;
    const access = broker._validateDestroyFittingHostAccess(session, broker._getBoundContext(session), item);
    if (!access || access.success !== true) return null;
    return overflowWithout(item);
  }

  function wrapDestroyFitting(original) {
    return function Handle_DestroyFitting(args, session) {
      if (disabledReason !== null) return original.apply(this, arguments);
      let overflow = null;
      try {
        overflow = destroyOverflow(this, args, session);
      } catch (error) {
        report("destroy", error);
        overflow = null;
      }
      if (overflow) throwUserError("CustomNotify", { notify: overflowNotify("destroyed", overflow) });
      return original.apply(this, arguments);
    };
  }

  // Add, MultiAdd and trade call this predicate after their access checks, so it is the refusal point for
  // a strategic cruiser rig the vendor would let leave its slot.
  function wrapRigHeldBySlot(original) {
    return function _isRigHeldBySlot(item) {
      const held = original.apply(this, arguments);
      if (held || disabledReason !== null || !isFittedSmbRig(item)) return held;
      let overflow = null;
      try {
        overflow = overflowWithout(item);
      } catch (error) {
        report("unfit", error);
        overflow = null;
      }
      if (overflow) throwUserError("CustomNotify", { notify: overflowNotify("removed", overflow) });
      return held;
    };
  }

  /** A view of gmDogmaOverrides whose getAttributeOverrides adds 907/908 from the ship's SMB rig. */
  function createGmDogmaView(realExports) {
    const cache = new Map();
    let cacheVersion = null;

    function rigCapacityOf(item) {
      const itemID = toInt(item.itemID, 0);
      if (itemID <= 0) return rig.capacityForShip(item);
      const version = rig.itemVersion();
      if (version !== cacheVersion) {
        cache.clear();
        cacheVersion = version;
      }
      if (cache.has(itemID)) return cache.get(itemID);
      const capacity = rig.capacityForShip(item);
      cache.set(itemID, capacity);
      return capacity;
    }

    function getAttributeOverrides(item) {
      const base = realExports.getAttributeOverrides.apply(realExports, arguments);
      if (disabledReason !== null || !item || typeof item !== "object") return base;
      let capacity = null;
      try {
        capacity = rigCapacityOf(item);
      } catch (error) {
        report("dogma view", error);
        capacity = null;
      }
      if (capacity == null || capacity <= 0) return base;
      return { [ATTRIBUTE_HAS_SMB]: 1, [ATTRIBUTE_SMB_CAPACITY]: capacity, ...base };
    }

    return Object.create(realExports, {
      getAttributeOverrides: { value: getAttributeOverrides, enumerable: true },
    });
  }

  return Object.freeze({
    createGmDogmaView,
    currentSource,
    disable,
    disabledReason: () => disabledReason,
    logOnce,
    runWithSource,
    wrapCalculateCapacity,
    wrapDestroyFitting,
    wrapEjectExport,
    wrapRigHeldBySlot,
    wrapShipBaseAttribute,
  });
}

function missingSeam(deps) {
  const { invBrokerProto, gmDogmaView, rig } = deps;
  if (!rig || typeof rig !== "object") return "rig capacity missing";
  for (const name of RIG_METHODS) if (typeof rig[name] !== "function") return `rig.${name} missing`;
  if (typeof deps.findItemById !== "function") return "findItemById missing";
  if (typeof deps.throwUserError !== "function") return "throwUserError missing";
  if (!invBrokerProto) return "InvBrokerService prototype missing";
  for (const name of BROKER_METHODS) {
    if (typeof invBrokerProto[name] !== "function") return `InvBrokerService.prototype.${name} missing`;
  }
  if (gmDogmaView !== undefined && (!gmDogmaView || typeof gmDogmaView.getAttributeOverrides !== "function")) {
    return "gmDogmaOverrides.getAttributeOverrides missing";
  }
  if (Object.prototype.hasOwnProperty.call(invBrokerProto, RIG_MARK)) return "rig hooks already installed";
  return null;
}

/**
 * Wraps the five ejectRuntime exports in place, all or none. Call it when ejectRuntime compiles: shipService and
 * ejectService destructure these exports at load time.
 * @returns {{ ok:boolean, reason:string|null }}
 */
function installRigEjectExports(ejectExports, runtime) {
  if (!runtime || typeof runtime.wrapEjectExport !== "function") return { ok: false, reason: "rig runtime missing" };
  if (!ejectExports || typeof ejectExports !== "object") return { ok: false, reason: "ejectRuntime exports missing" };
  for (const name of EJECT_EXPORTS) {
    if (typeof ejectExports[name] !== "function") return { ok: false, reason: `ejectRuntime.${name} missing` };
  }
  if (ejectExports[RIG_MARK]) return { ok: false, reason: "rig hooks already installed" };
  const wrapped = EJECT_EXPORTS.map((name) => [name, runtime.wrapEjectExport(name, ejectExports[name])]);
  for (const [name, wrapper] of wrapped) ejectExports[name] = wrapper;
  Object.defineProperty(ejectExports, RIG_MARK, { value: true });
  return { ok: true, reason: null };
}

function replaceMethod(target, name, replacement) {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, {
    value: replacement,
    writable: true,
    configurable: true,
    enumerable: descriptor ? descriptor.enumerable === true : false,
  });
}

/**
 * Installs the InvBrokerService rig seams, both or none.
 * @param {{ invBrokerProto:object, rig:object, findItemById:(itemID:number)=>object|null,
 *   throwUserError:(key:string, args:object)=>never, log?:(message:string)=>void, runtime?:object,
 *   gmDogmaView?:object }} deps  gmDogmaView = the gmDogmaOverrides exports the returned view wraps
 * @returns {{ ok:boolean, reason:string|null, runtime?:object, view?:object|null,
 *   wrapShipBaseAttribute?:(original:Function)=>Function }}
 */
function installRigHooks(deps = {}) {
  const reason = missingSeam(deps);
  if (reason) return { ok: false, reason };
  const runtime = deps.runtime || createRigRuntime(deps);
  const { invBrokerProto } = deps;
  const view = deps.gmDogmaView === undefined ? null : runtime.createGmDogmaView(deps.gmDogmaView);
  const calculate = runtime.wrapCalculateCapacity(invBrokerProto._calculateCapacity);
  const destroy = runtime.wrapDestroyFitting(invBrokerProto.Handle_DestroyFitting);
  const heldBySlot = invBrokerProto[UNFIT_PREDICATE];
  replaceMethod(invBrokerProto, "_calculateCapacity", calculate);
  replaceMethod(invBrokerProto, "Handle_DestroyFitting", destroy);
  if (typeof heldBySlot === "function") {
    replaceMethod(invBrokerProto, UNFIT_PREDICATE, runtime.wrapRigHeldBySlot(heldBySlot));
  } else if (runtime.disabledReason() === null) {
    runtime.logOnce("unfit guard", `rig unfit guard off: InvBrokerService.prototype.${UNFIT_PREDICATE} missing; `
      + "a strategic cruiser can move its SMB rig off with ships in the bay");
  }
  Object.defineProperty(invBrokerProto, RIG_MARK, { value: true });
  return {
    ok: true,
    reason: null,
    runtime,
    view,
    wrapShipBaseAttribute: runtime.wrapShipBaseAttribute,
  };
}

module.exports = {
  BROKER_METHODS,
  EJECT_EXPORTS,
  RIG_MARK,
  createRigRuntime,
  installRigEjectExports,
  installRigHooks,
};
