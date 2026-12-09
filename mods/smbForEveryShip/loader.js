"use strict";

const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { isMainThread } = require("node:worker_threads");

const MOD_VERSION = "2.0.0";
const MOD_DIR = __dirname;
const RUNTIME_ROOT = path.resolve(MOD_DIR, "../..");
const LOG_PREFIX = "[smbForEveryShip]";
const INSTALL_SYMBOL = Symbol.for("evejs.smbForEveryShip.installed");
const API_SYMBOL = Symbol.for("evejs.smbForEveryShip");
const SOLO_API_SYMBOL = Symbol.for("evejs.soloProgressionBalance");

const TARGETS = Object.freeze({
  liveFittingState: "server/src/services/fitting/liveFittingState.js",
  ejectRuntime: "server/src/services/ship/ejectRuntime.js",
});
const RIG_TARGETS = Object.freeze({
  ...TARGETS,
  invBrokerService: "server/src/services/inventory/invBrokerService.js",
});
const GM_DOGMA_TARGET = "server/src/services/dogma/gmDogmaOverrides.js";
const BOOTSTRAP_TARGET = "server/bootstrap.js";
const BOOT_WRAPPED = Symbol.for("evejs.smbForEveryShip.bootWorldWrapped");
const NO_RIG_TYPES_LINE = "rig mode: no SMB rig type is loaded (customTypes pack hangar-fleet-rigs); no ship gets a "
  + "bay from a rig";
const ITEM_TYPE_REGISTRY = "server/src/services/inventory/itemTypeRegistry";
const ITEM_STORE = "server/src/services/inventory/itemStore";
const MACHO_ERRORS = "server/src/common/machoErrors";
const REMOVED_SETTINGS_NOTE = "global mode was removed in 2.0.0, a ship gets a bay only from an SMB rig";
const RIG_CLIENT_DATA_HINT = "client data: the client shows a bay only after its static data is patched: enable "
  + "'Custom Types client data' in the launcher; without the launcher keep \"enabled\": \"auto\" (or true) in "
  + "mods/customTypes/client/dogma-overlays.json, close the client and run "
  + "mods/customTypes/client/ApplyClientData.bat apply. The client then lists a small marker bay (1 m3 by default, "
  + "markerCapacityM3 in that file) on every ship without a bay of its own; the real size comes from the SMB rig on "
  + "the server, nothing fits without a rig, and Show Info shows the marker size";

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function logError(message, error = null) {
  const detail = error ? `: ${(error && error.message) || error}` : "";
  console.error(`${LOG_PREFIX} ${message}${detail}`);
}

function canonicalize(filename, options = {}) {
  const platform = options.platform || process.platform;
  const resolved = path.resolve(String(filename || ""));
  const realpath = options.realpath || (fs.realpathSync.native || fs.realpathSync);
  let canonical;
  try {
    canonical = realpath(resolved);
  } catch (_error) {
    canonical = resolved;
  }
  if (platform === "win32") {
    return path.win32.normalize(canonical.replace(/\//gu, "\\")).toLowerCase();
  }
  return path.posix.normalize(canonical.replace(/\\/gu, "/"));
}

function targetFile(runtimeRoot, relative) {
  return path.resolve(runtimeRoot, ...relative.split("/"));
}

function buildTargetMap(runtimeRoot, targets = TARGETS) {
  const map = new Map();
  for (const [key, relative] of Object.entries(targets)) {
    map.set(canonicalize(targetFile(runtimeRoot, relative)), key);
  }
  return map;
}

function findCachedTargets(targetMap, moduleApi) {
  const basenames = new Set([...targetMap.keys()].map((canonical) => path.basename(canonical).toLowerCase()));
  return Object.keys(moduleApi._cache).filter((filename) => basenames.has(path.basename(filename).toLowerCase())
    && targetMap.has(canonicalize(filename)));
}

function describe(config) {
  const groups = config.excludedGroupIds.length > 0 ? config.excludedGroupIds.join(",") : "none";
  return `v${MOD_VERSION} active — excluded groups ${groups}, max ${config.maxCapacityM3}, `
    + `fitting service ${config.fittingService ? "on" : "off"}, SMB rigs: ${config.rigRatiosPermille.length} rig types`;
}

function createResolveType(runtimeRoot) {
  let registry = null;
  return (typeID) => {
    if (!registry) registry = require(path.join(runtimeRoot, ITEM_TYPE_REGISTRY));
    return registry.resolveItemByTypeID(typeID);
  };
}

/** Vendor functions of the rig mode, required on first use so that the preload never loads game code. */
function createRigVendor(runtimeRoot) {
  let itemStore = null;
  let machoErrors = null;
  const store = () => {
    if (!itemStore) itemStore = require(path.join(runtimeRoot, ITEM_STORE));
    return itemStore;
  };
  return Object.freeze({
    findItemById: (itemID) => store().findItemById(itemID),
    listContainerItems: (...args) => store().listContainerItems(...args),
    unitVolume: (item) => {
      const read = store().getInventoryItemUnitVolume;
      return typeof read === "function" ? read(item) : null;
    },
    itemVersion: () => store().getItemMutationVersion(),
    throwUserError: (key, values) => {
      if (!machoErrors) machoErrors = require(path.join(runtimeRoot, MACHO_ERRORS));
      return machoErrors.throwWrappedUserError(key, values);
    },
  });
}

function createRigState(config, deps) {
  const { createRigCapacity } = require("./lib/rigCapacity");
  const { createRigRuntime } = require("./lib/rigHooks");
  const vendor = deps.rigVendor;
  const ratiosByTypeId = new Map(config.rigRatiosPermille);
  let typeBayCapacity = () => 0;
  const capacity = createRigCapacity({
    ratiosByTypeId,
    smb: config,
    resolveType: deps.resolveType,
    listShipContents: (shipItemId) => vendor.listContainerItems(null, shipItemId),
    itemVersion: () => vendor.itemVersion(),
    typeBayCapacity: (typeID) => typeBayCapacity(typeID),
    unitVolume: (item) => vendor.unitVolume(item),
  });
  const runtime = createRigRuntime({
    rig: capacity,
    findItemById: (itemID) => vendor.findItemById(itemID),
    throwUserError: (key, values) => vendor.throwUserError(key, values),
    log: (message) => logError(message),
  });
  let typesChecked = false;
  return {
    capacity,
    runtime,
    checkRigTypesLoaded() {
      if (typesChecked) return;
      typesChecked = true;
      const loaded = config.rigRatiosPermille.some(([typeID]) => {
        try {
          return Boolean(deps.resolveType(typeID));
        } catch (_error) {
          return true;
        }
      });
      if (!loaded) log(NO_RIG_TYPES_LINE);
    },
    setTypeBayCapacity(reader) {
      typeBayCapacity = reader;
    },
    off(reason) {
      if (runtime.disabledReason() !== null) return;
      runtime.disable(reason);
      logError(`rig mode off: ${reason}; vanilla SMB`);
    },
  };
}

function createApi(config, deps) {
  const rig = createRigState(config, deps);
  let yielded = null;
  return Object.freeze({
    config,
    rig,
    rigVendor: deps.rigVendor,
    legacyYield() {
      if (yielded === null) {
        const solo = globalThis[SOLO_API_SYMBOL];
        yielded = Boolean(solo && solo.smb);
        if (yielded) log("soloProgressionBalance already provides SMB for every ship; this mod stays inactive");
      }
      return yielded;
    },
  });
}

function createTargetHandler(api) {
  const hooks = require("./lib/hooks");
  const verbose = api.config.verbose === true;

  function onRigCompiled(key, compiledModule) {
    const rig = api.rig;
    const { installRigEjectExports, installRigHooks } = require("./lib/rigHooks");
    if (key === "liveFittingState") {
      const exportsObject = compiledModule.exports;
      const original = exportsObject && exportsObject.getShipBaseAttributeValue;
      if (typeof original !== "function") {
        rig.off("liveFittingState.getShipBaseAttributeValue missing");
        return;
      }
      if (exportsObject[hooks.OVERLAY_MARK]) return;
      rig.setTypeBayCapacity((typeID) => original(typeID, "shipMaintenanceBayCapacity"));
      exportsObject.getShipBaseAttributeValue = rig.runtime.wrapShipBaseAttribute(original);
      Object.defineProperty(exportsObject, hooks.OVERLAY_MARK, { value: true });
      if (verbose) log("rig overlay applied: liveFittingState.getShipBaseAttributeValue");
      return;
    }
    if (key === "ejectRuntime") {
      const result = installRigEjectExports(compiledModule.exports, rig.runtime);
      if (!result.ok) rig.off(result.reason);
      else if (verbose) log("rig overlay applied: ejectRuntime source exports");
      return;
    }
    if (key === "invBrokerService") {
      const service = compiledModule.exports;
      const result = installRigHooks({
        invBrokerProto: typeof service === "function" ? service.prototype : null,
        rig: rig.capacity,
        runtime: rig.runtime,
        findItemById: (itemID) => api.rigVendor.findItemById(itemID),
        throwUserError: (messageKey, values) => api.rigVendor.throwUserError(messageKey, values),
      });
      if (!result.ok) rig.off(result.reason);
      else if (verbose) log("rig overlay applied: InvBrokerService capacity, destroy fitting and rig unfit");
    }
  }

  function onBootstrapCompiled(compiledModule) {
    const exportsObject = compiledModule.exports;
    const previous = exportsObject && exportsObject.bootWorld;
    if (typeof previous !== "function" || previous[BOOT_WRAPPED]) return;
    const check = () => {
      try {
        api.rig.checkRigTypesLoaded();
      } catch (error) {
        logError("rig type check failed", error);
      }
    };
    const wrapped = function bootWorld() {
      const result = previous.apply(this, arguments);
      if (result && typeof result.then === "function") result.then(check, () => {});
      else check();
      return result;
    };
    Object.defineProperty(wrapped, BOOT_WRAPPED, { value: true });
    exportsObject.bootWorld = wrapped;
  }

  return function onCompiled(key, compiledModule) {
    if (api.legacyYield()) return;
    if (key === "bootstrap") {
      onBootstrapCompiled(compiledModule);
      return;
    }
    try {
      onRigCompiled(key, compiledModule);
    } catch (error) {
      api.rig.off(`${key} hook failed: ${(error && error.message) || error}`);
    }
  };
}

/**
 * @returns {{active:boolean, reason?:"worker-thread"|"already-installed"|"disabled"|"invalid-config"|"target-cached"
 *   |"exception", config?:object}}
 */
function install(options = {}) {
  if (!isMainThread) return { active: false, reason: "worker-thread" };
  if (globalThis[INSTALL_SYMBOL]) return { active: false, reason: "already-installed" };

  const runtimeRoot = path.resolve(options.runtimeRoot || RUNTIME_ROOT);
  const modDir = options.modDir || MOD_DIR;
  const moduleApi = options.moduleApi || Module;
  const config = require("./config").load(modDir, options.environment || process.env);
  if (config.legacyKeysUsed.length > 0) {
    log(`legacy env keys used: ${config.legacyKeysUsed.join(", ")}; rename to EVEJS_SMB_*`);
  }
  if (config.removedKeysUsed.length > 0) {
    log(`removed settings ignored: ${config.removedKeysUsed.join(", ")}; ${REMOVED_SETTINGS_NOTE}`);
  }
  const enabledProblem = config.problems.some((problem) => problem.startsWith("enabled "));
  if (!config.enabled && !enabledProblem) {
    log("inert — mod disabled; vanilla EveJS behavior retained");
    return { active: false, reason: "disabled", config };
  }
  if (config.problems.length > 0) {
    logError(`invalid configuration, SMB not installed: ${config.problems.join("; ")}`);
    return { active: false, reason: "invalid-config", config };
  }

  const targets = buildTargetMap(runtimeRoot, RIG_TARGETS);
  const cached = findCachedTargets(targets, moduleApi);
  if (cached.length > 0) {
    logError(`target already loaded before the mod: ${cached.join(", ")}; vanilla SMB`);
    return { active: false, reason: "target-cached", config };
  }

  const compileTargets = new Map([...targets, [canonicalize(targetFile(runtimeRoot, BOOTSTRAP_TARGET)), "bootstrap"]]);
  const hooks = require("./lib/hooks");
  const api = createApi(config, {
    resolveType: options.resolveType || createResolveType(runtimeRoot),
    rigVendor: options.rigVendor || createRigVendor(runtimeRoot),
  });
  const createView = (realExports) => (api.legacyYield() ? realExports
    : api.rig.runtime.createGmDogmaView(realExports));
  const onError = (error) => logError("hook failed; vanilla SMB retained for this file", error);
  let compileHook = null;
  let loadHook = null;
  try {
    compileHook = hooks.installCompileHook({
      targets: compileTargets,
      onCompiled: createTargetHandler(api),
      canonicalize,
      moduleApi,
      onError,
    });
    loadHook = hooks.installLoadHook({
      liveFittingCanonical: canonicalize(targetFile(runtimeRoot, TARGETS.liveFittingState)),
      gmDogmaCanonical: canonicalize(targetFile(runtimeRoot, GM_DOGMA_TARGET)),
      createView,
      canonicalize,
      moduleApi,
      onError,
    });
  } catch (error) {
    if (loadHook) loadHook.restore();
    if (compileHook) compileHook.restore();
    throw error;
  }
  const state = Object.freeze({
    active: true,
    config,
    api,
    runtimeRoot,
    compileHook,
    loadHook,
    restore() {
      loadHook.restore();
      compileHook.restore();
      if (globalThis[API_SYMBOL] === api) delete globalThis[API_SYMBOL];
      if (globalThis[INSTALL_SYMBOL] === state) delete globalThis[INSTALL_SYMBOL];
    },
  });
  globalThis[API_SYMBOL] = api;
  globalThis[INSTALL_SYMBOL] = state;
  log(RIG_CLIENT_DATA_HINT);
  log(describe(config));
  return state;
}

let installResult = null;
try {
  installResult = install();
} catch (error) {
  logError("loader failed before activation; vanilla SMB", error);
  installResult = { active: false, reason: "exception", error };
}

module.exports = {
  API_SYMBOL,
  INSTALL_SYMBOL,
  MOD_DIR,
  MOD_VERSION,
  RIG_TARGETS,
  RUNTIME_ROOT,
  SOLO_API_SYMBOL,
  TARGETS,
  canonicalize,
  install,
  installResult,
  _testing: Object.freeze({ RIG_CLIENT_DATA_HINT, buildTargetMap, describe, findCachedTargets }),
};
