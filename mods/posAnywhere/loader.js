"use strict";

const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { isMainThread } = require("node:worker_threads");

const MOD_VERSION = "1.0.1";
const MOD_DIR = __dirname;
const RUNTIME_ROOT = path.resolve(MOD_DIR, "../..");
const LOG_PREFIX = "[posAnywhere]";
const INSTALL_FLAG = "__posAnywhereLoaderInstalled";
const API_SYMBOL = "evejs.posAnywhere";
const NO_INSTALL_ENV = "EVEJS_POSANYWHERE_NO_INSTALL";
const WRAPPED = Symbol.for("evejs.posAnywhere.wrapped");
const VANILLA = "vanilla control tower placement";

const TARGETS = Object.freeze({
  itemStore: "server/src/services/inventory/itemStore.js",
  policy: "server/src/services/starbase/starbaseAnchoringPolicy.js",
});

const POLICY_SYMBOLS = Object.freeze([
  ["validateControlTowerPlacement", "function"],
  ["getDogmaAttribute", "function"],
  ["vectorDistance", "function"],
  ["ATTRIBUTE_SHIELD_RADIUS", "number"],
  ["CATEGORY_STARBASE", "number"],
  ["GROUP_CONTROL_TOWER", "number"],
]);

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function logError(message, error = null) {
  console.error(`${LOG_PREFIX} ${message}`);
  if (error && error.stack) console.error(error.stack);
}

function isExportObject(value) {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function exportHas(value, property, expectedType) {
  if (!isExportObject(value)) return false;
  if (!Object.prototype.hasOwnProperty.call(value, property)) return false;
  return typeof value[property] === expectedType;
}

function canonicalize(filename) {
  const resolved = path.resolve(String(filename || ""));
  let canonical;
  try {
    canonical = (fs.realpathSync.native || fs.realpathSync)(resolved);
  } catch (_error) {
    canonical = resolved;
  }
  if (process.platform === "win32") {
    return path.win32.normalize(canonical.replace(/\//gu, "\\")).toLowerCase();
  }
  return path.posix.normalize(canonical.replace(/\\/gu, "/"));
}

function createRuntime({ runtimeRoot = RUNTIME_ROOT, config, inspect = null, logFn = log, logErrorFn = logError } = {}) {
  const placement = require("./lib/placement");
  const state = { inert: false, wrapped: false, probed: false, itemStore: null };
  const stats = { moonless: 0, moonReclaimed: 0, keptDropPosition: 0, spacingRefused: 0, errors: 0 };
  const probe = inspect || (() => require("./lib/viability").inspect(runtimeRoot));

  function drift(symbol) {
    state.inert = true;
    logErrorFn(`DRIFT ${symbol} - mod inert, ${VANILLA}`);
    return { ok: false, reason: "drift" };
  }

  function onEvent(event) {
    const where = `tower=${event.towerID} system=${event.systemID}`;
    if (event.kind === "moonless") {
      stats.moonless += 1;
      logFn(`moonless anchor ${where}`);
    } else if (event.kind === "moon-reclaimed") {
      stats.moonReclaimed += 1;
      logFn(`moon reclaimed ${where} moon=${event.moonID}`);
    } else if (event.kind === "kept-drop-position") {
      stats.keptDropPosition += 1;
    } else if (event.kind === "spacing-refused") {
      stats.spacingRefused += 1;
      logFn(`force fields overlap ${where} structure=${event.structureID} - refused`);
    } else if (event.kind === "error") {
      stats.errors += 1;
      if (stats.errors === 1) logErrorFn(`placement adjust failed ${where} - ${VANILLA}`, event.error);
    }
  }

  function applyItemStore(exports) {
    if (isExportObject(exports)) state.itemStore = exports;
    return exportHas(exports, "listSystemSpaceItems", "function") ? { ok: true } : { ok: false, reason: "pending" };
  }

  function applyPolicy(exports) {
    if (state.wrapped) return { ok: true };
    if (state.inert) return { ok: false, reason: "inert" };
    if (!isExportObject(exports)) return { ok: false, reason: "pending" };
    const missing = POLICY_SYMBOLS.find(([name, type]) => !exportHas(exports, name, type));
    if (missing) {
      if (Object.keys(exports).length === 0) return { ok: false, reason: "pending" };
      return drift(`starbaseAnchoringPolicy.${missing[0]}`);
    }
    if (!state.probed) {
      state.probed = true;
      const viable = probe();
      if (!viable.ok) {
        const details = viable.reports.filter((entry) => !entry.ok).map((entry) => `${entry.key}: ${entry.reason}`);
        return drift(`viability probe (${details.join("; ")})`);
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(exports, "validateControlTowerPlacement");
    if (Object.isFrozen(exports) || !descriptor || descriptor.writable !== true) {
      return drift("starbaseAnchoringPolicy.validateControlTowerPlacement (not writable)");
    }

    const previous = exports.validateControlTowerPlacement;
    if (previous[WRAPPED]) {
      state.wrapped = true;
      return { ok: true };
    }
    const wrapped = placement.createPlacementWrap({
      previous,
      itemStore: () => state.itemStore,
      vendor: exports,
      config,
      onEvent,
    });
    Object.defineProperty(wrapped, WRAPPED, { value: true });
    exports.validateControlTowerPlacement = wrapped;
    state.wrapped = true;
    logFn(`v${MOD_VERSION} active - wrapped starbaseAnchoringPolicy.validateControlTowerPlacement (probe ok)`);
    return { ok: true };
  }

  return { state, stats, applyItemStore, applyPolicy };
}

function createDisabledRuntime({ logFn = log, message }) {
  const state = { inert: false, logged: false };
  function applyPolicy() {
    if (!state.logged) {
      state.logged = true;
      logFn(message);
    }
    return { ok: true };
  }
  return { state, applyItemStore: () => ({ ok: true }), applyPolicy };
}

function createRequestMemo() {
  const byParent = new WeakMap();
  return {
    get(parent, request) {
      const byRequest = byParent.get(parent);
      return byRequest === undefined ? undefined : byRequest.get(request);
    },
    set(parent, request, value) {
      let byRequest = byParent.get(parent);
      if (byRequest === undefined) {
        byRequest = new Map();
        byParent.set(parent, byRequest);
      }
      byRequest.set(request, value);
    },
  };
}

function installModuleHook(runtime, runtimeRoot, logErrorFn = logError) {
  const targets = new Map(
    Object.entries(TARGETS).map(([kind, relative]) => [
      canonicalize(path.resolve(runtimeRoot, ...relative.split("/"))),
      kind,
    ]),
  );
  const pending = new Set(Object.keys(TARGETS));
  const identities = new Map();
  const memo = createRequestMemo();

  function apply(kind, exports) {
    const result = kind === "itemStore" ? runtime.applyItemStore(exports) : runtime.applyPolicy(exports);
    if (result.ok) pending.delete(kind);
  }

  function kindOf(filename) {
    if (!identities.has(filename)) identities.set(filename, targets.get(canonicalize(filename)) || null);
    return identities.get(filename);
  }

  const cached = Object.keys(Module._cache)
    .map((filename) => ({ filename, kind: kindOf(filename) }))
    .filter((entry) => entry.kind && Module._cache[entry.filename])
    .sort((left, right) => (left.kind === "itemStore" ? -1 : 0) - (right.kind === "itemStore" ? -1 : 0));
  for (const entry of cached) {
    try {
      apply(entry.kind, Module._cache[entry.filename].exports);
    } catch (error) {
      logErrorFn(`hook error on cached ${entry.kind} - ignored`, error);
    }
  }

  const previousLoad = Module._load;
  function hookedLoad(request, parent, isMain) {
    const exports = previousLoad.apply(this, arguments);
    if (pending.size === 0 || runtime.state.inert) return exports;
    try {
      if (typeof request !== "string") return exports;
      const memoOk = parent !== null && typeof parent === "object" && !isMain;
      if (memoOk && memo.get(parent, request) === null) return exports;
      if (Module.isBuiltin(request)) {
        if (memoOk) memo.set(parent, request, null);
        return exports;
      }
      const filename = Module._resolveFilename(request, parent, isMain);
      const kind = kindOf(filename);
      if (!kind) {
        if (memoOk) memo.set(parent, request, null);
        return exports;
      }
      if (pending.has(kind)) apply(kind, exports);
    } catch (error) {
      logErrorFn(`hook error on ${String(request)} - ignored`, error);
    }
    return exports;
  }
  Module._load = hookedLoad;
  return { hookedLoad, previousLoad, pending };
}

function install(options = {}) {
  if (!isMainThread) return { active: false, reason: "worker-thread" };
  if (globalThis[INSTALL_FLAG]) return { active: false, reason: "already-installed" };

  const runtimeRoot = path.resolve(options.runtimeRoot || RUNTIME_ROOT);
  const environment = options.environment || process.env;
  const modDir = options.modDir || MOD_DIR;
  const logFn = options.logFn || log;
  const logErrorFn = options.logErrorFn || logError;
  const config = require("./config").load(modDir, environment);
  if (config.problems.length > 0) {
    for (const problem of config.problems) logErrorFn(problem);
    logErrorFn(`invalid configuration - no hooks installed, ${VANILLA}`);
    return { active: false, reason: "invalid-config", config };
  }
  if (!config.enabled) {
    const disabledRuntime = createDisabledRuntime({ logFn, message: `disabled - ${VANILLA} (moon required)` });
    const hookState = installModuleHook(disabledRuntime, runtimeRoot, logErrorFn);
    return { active: false, reason: "disabled", config, hookState };
  }

  const runtime = createRuntime({ runtimeRoot, config, inspect: options.inspect || null, logFn, logErrorFn });
  const hookState = installModuleHook(runtime, runtimeRoot, logErrorFn);
  const api = Object.freeze({
    version: MOD_VERSION,
    config,
    stats: () => ({ ...runtime.stats, inert: runtime.state.inert, wrapped: runtime.state.wrapped }),
  });
  globalThis[Symbol.for(API_SYMBOL)] = api;
  const installState = Object.freeze({ active: true, api, config, runtimeRoot, runtime, hookState });
  globalThis[INSTALL_FLAG] = installState;
  return installState;
}

let installResult = null;
if (!process.env[NO_INSTALL_ENV]) {
  try {
    installResult = install();
  } catch (error) {
    logError(`loader failed before activation - ${VANILLA}`, error);
    installResult = { active: false, reason: "exception", error };
  }
}

module.exports = {
  API_SYMBOL,
  INSTALL_FLAG,
  MOD_DIR,
  MOD_VERSION,
  NO_INSTALL_ENV,
  RUNTIME_ROOT,
  TARGETS,
  WRAPPED,
  install,
  installResult,
  _testing: Object.freeze({ canonicalize, createDisabledRuntime, createRuntime, exportHas, installModuleHook }),
};
