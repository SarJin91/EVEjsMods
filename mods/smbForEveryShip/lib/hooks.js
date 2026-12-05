"use strict";

const Module = require("node:module");
const path = require("node:path");

const { ATTRIBUTE_HAS_SMB, ATTRIBUTE_SMB_CAPACITY } = require("./capacity");

const OVERLAY_MARK = Symbol.for("evejs.smbForEveryShip.overlayInstalled");
const GM_DOGMA_REQUEST_TOKEN = "gmDogmaOverrides";

function isActive(api) {
  return Boolean(api && api.smb) && !(typeof api.legacyYield === "function" && api.legacyYield());
}

/** @returns {boolean} true = replaced (or already replaced); throws when the export is missing. */
function installShipBaseAttributeOverlay(liveFittingExports, api) {
  if (!liveFittingExports || !api || !api.smb) return false;
  if (liveFittingExports[OVERLAY_MARK]) return true;
  const original = liveFittingExports.getShipBaseAttributeValue;
  if (typeof original !== "function") throw new Error("liveFittingState.getShipBaseAttributeValue missing");
  liveFittingExports.getShipBaseAttributeValue = api.smb.wrap(original);
  Object.defineProperty(liveFittingExports, OVERLAY_MARK, { value: true });
  return true;
}

/** The in-space refit provider keeps the vanilla answer unless fittingService is on. */
function installEjectRuntimeOverlay(ejectExports, api) {
  if (!ejectExports || !api || !api.smb) return false;
  if (ejectExports[OVERLAY_MARK]) return true;
  const original = ejectExports.isShipMaintenanceBaySource;
  if (typeof original !== "function") throw new Error("ejectRuntime.isShipMaintenanceBaySource missing");
  ejectExports.isShipMaintenanceBaySource = function isShipMaintenanceBaySource(item) {
    if (api.config.fittingService === true || !api.smb.hasVanilla()) {
      return original.apply(this, arguments);
    }
    return api.smb.isVanillaSmbSource(item);
  };
  Object.defineProperty(ejectExports, OVERLAY_MARK, { value: true });
  return true;
}

/** A view of gmDogmaOverrides whose getAttributeOverrides adds 907/908 as the ship's base attributes. */
function createGmDogmaView(realExports, api) {
  function getAttributeOverrides(item) {
    const base = realExports.getAttributeOverrides.apply(realExports, arguments);
    if (!isActive(api) || !item || typeof item !== "object") return base;
    let capacity = null;
    try {
      capacity = api.smb.capacityFor(item.typeID);
    } catch (_error) {
      capacity = null;
    }
    if (capacity == null || capacity <= 0) return base;
    return { [ATTRIBUTE_HAS_SMB]: 1, [ATTRIBUTE_SMB_CAPACITY]: capacity, ...base };
  }
  return Object.create(realExports, {
    getAttributeOverrides: { value: getAttributeOverrides, enumerable: true },
  });
}

/**
 * Runs onCompiled(key, module) right after a target file compiles, before require() returns its exports.
 * @param {{ targets: Map<string,string>, onCompiled:Function, canonicalize:Function, moduleApi?:object,
 *   onError?:Function }} options  targets: canonical filename -> key
 * @returns {{ restore():void }}
 */
function installCompileHook(options) {
  const moduleApi = options.moduleApi || Module;
  const targets = options.targets;
  const basenames = new Set([...targets.keys()].map((canonical) => path.basename(canonical).toLowerCase()));
  const previous = moduleApi.prototype._compile;
  function compileWithSmbForEveryShip(content, filename) {
    const result = previous.apply(this, arguments);
    try {
      if (typeof filename === "string" && basenames.has(path.basename(filename).toLowerCase())) {
        const key = targets.get(options.canonicalize(filename));
        if (key) options.onCompiled(key, this);
      }
    } catch (error) {
      if (typeof options.onError === "function") options.onError(error);
    }
    return result;
  }
  moduleApi.prototype._compile = compileWithSmbForEveryShip;
  return {
    compileWithSmbForEveryShip,
    restore() {
      if (moduleApi.prototype._compile === compileWithSmbForEveryShip) moduleApi.prototype._compile = previous;
    },
  };
}

/**
 * Gives liveFittingState (and only it) the gmDogmaOverrides view; every other parent gets the real module.
 * options.createView(realExports) replaces the global-mode view when given.
 * @returns {{ restore():void }}
 */
function installLoadHook(options) {
  const moduleApi = options.moduleApi || Module;
  const liveBase = path.basename(options.liveFittingCanonical).toLowerCase();
  const previous = moduleApi._load;
  let viewOf = null;
  let view = null;
  function loadWithSmbForEveryShip(request, parent, isMain) {
    const result = previous.apply(this, arguments);
    if (typeof request !== "string" || !request.includes(GM_DOGMA_REQUEST_TOKEN)) return result;
    try {
      if (!parent || typeof parent.filename !== "string") return result;
      if (path.basename(parent.filename).toLowerCase() !== liveBase) return result;
      if (options.canonicalize(parent.filename) !== options.liveFittingCanonical) return result;
      const resolved = moduleApi._resolveFilename(request, parent, isMain);
      if (options.canonicalize(resolved) !== options.gmDogmaCanonical) return result;
      if (!result || typeof result.getAttributeOverrides !== "function") return result;
      if (viewOf !== result) {
        view = typeof options.createView === "function" ? options.createView(result)
          : createGmDogmaView(result, options.api);
        viewOf = result;
      }
      return view;
    } catch (error) {
      if (typeof options.onError === "function") options.onError(error);
      return result;
    }
  }
  moduleApi._load = loadWithSmbForEveryShip;
  return {
    loadWithSmbForEveryShip,
    restore() {
      if (moduleApi._load === loadWithSmbForEveryShip) moduleApi._load = previous;
    },
  };
}

module.exports = {
  OVERLAY_MARK,
  createGmDogmaView,
  installCompileHook,
  installEjectRuntimeOverlay,
  installLoadHook,
  installShipBaseAttributeOverlay,
};
