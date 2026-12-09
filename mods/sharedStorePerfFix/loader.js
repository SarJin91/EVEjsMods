"use strict";

const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { isMainThread } = require("node:worker_threads");
const { createLeaseGuard, mainThreadRenewalIsInert } = require("./lib/leaseGuard");
const { createMirrorSkip } = require("./lib/mirrorSkip");
const { createWriteTiming } = require("./lib/writeTiming");
const structureDelta = require("./lib/structureDelta");

const MOD_VERSION = "1.4.2";
const MOD_DIR = __dirname;
const RUNTIME_ROOT = path.resolve(MOD_DIR, "../..");
const LOG_PREFIX = "[sharedStorePerfFix]";
const INSTALL_FLAG = "__sharedStorePerfFixLoaderInstalled";
const API_SYMBOL = "evejs.sharedStorePerfFix";
const NO_INSTALL_ENV = "EVEJS_SSPF_NO_INSTALL";
const ROLE_ENV = "EVEJS_GAMESTORE_OWNER_ROLE";
const WRAPPED = Symbol.for("evejs.sharedStorePerfFix.wrapped");
// The scheduler and wallet owners run no game loop, so a longer lock wait cannot stall the simulation.
const OFF_LOOP_OWNER_ROLES = Object.freeze(["scheduler", "wallet"]);
const VENDOR_BUSY_TIMEOUT_MS = 5000;
const VENDOR_DEFAULT_LEASE_MS = 30000;
const VENDOR_MIN_RENEW_MS = 1000;
const LEASE_ENV = "EVEJS_PERSISTENCE_OWNER_LEASE_MS";
const DELTA_LEFT_ADVICE = "the EveJS structures trigger text is unavailable, so the incremental save trigger stays in the "
  + "database and saves structures like the EveJS version it was built from; to remove it stop the server and run "
  + "tools/plannerPin.js --delta-remove --runtime-root <that EveJS root> <gamestore.sqlite>, or restore a database backup";

const TARGET = "server/src/gameStore/sqliteStore.js";
const MIRROR_TARGET = "server/src/services/structure/structureState.js";
const VENDOR_FILES = Object.freeze({
  structureSchema: "server/src/gameStore/shared-schema/structureSchema.js",
  inventorySchema: "server/src/gameStore/shared-schema/inventorySchema.js",
  killmailSchema: "server/src/gameStore/shared-schema/killmailSchema.js",
  version: "server/src/gameStore/shared-schema/version.js",
  leasePolicy: "server/src/gameStore/persistenceLeasePolicy.js",
  gameStoreIndex: "server/src/gameStore/index.js",
  packageJson: "server/package.json",
});

const COUNTERS = Object.freeze({
  PINNED: "pinned",
  ALREADY_PINNED: "alreadyPinned",
  VENDOR_FIXED: "vendorFixed",
  DRIFT: "drift",
  BUSY: "busy",
  PLAN_NOT_FIXED: "planNotFixed",
  READ_ONLY: "readOnly",
  NOT_SHARED: "notShared",
  DISABLED: "disabled",
});

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function logWarn(message) {
  console.warn(`${LOG_PREFIX} ${message}`);
}

function logError(message, error = null) {
  console.error(`${LOG_PREFIX} ${message}`);
  if (error && error.stack) console.error(error.stack);
}

function canonicalize(filename) {
  const resolved = path.resolve(String(filename || ""));
  let canonical;
  try {
    canonical = (fs.realpathSync.native || fs.realpathSync)(resolved);
  } catch (_error) {
    canonical = resolved;
  }
  if (process.platform === "win32") return path.win32.normalize(canonical.replace(/\//gu, "\\")).toLowerCase();
  return path.posix.normalize(canonical.replace(/\\/gu, "/"));
}

function vendorPath(runtimeRoot, relative) {
  return path.resolve(runtimeRoot, ...relative.split("/"));
}

function readVendorVersion(runtimeRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(vendorPath(runtimeRoot, VENDOR_FILES.packageJson), "utf8"));
    return typeof parsed.version === "string" ? parsed.version : "unknown";
  } catch (_error) {
    return "unknown";
  }
}

function loadLeaseRenewalInert(runtimeRoot) {
  try {
    return mainThreadRenewalIsInert(fs.readFileSync(vendorPath(runtimeRoot, VENDOR_FILES.gameStoreIndex), "utf8"));
  } catch (_error) {
    return false;
  }
}

function loadVendorFacts(runtimeRoot) {
  const version = require(vendorPath(runtimeRoot, VENDOR_FILES.version));
  const schema = require(vendorPath(runtimeRoot, VENDOR_FILES.structureSchema));
  if (!Number.isSafeInteger(version.APPLICATION_ID)) return { ok: false, detail: "version.APPLICATION_ID" };
  if (typeof schema.structuresSchema !== "function") return { ok: false, detail: "structureSchema.structuresSchema" };
  return {
    ok: true,
    applicationId: version.APPLICATION_ID,
    vendorSchemaSql: () => schema.structuresSchema(),
    dependencySql: () => [
      require(vendorPath(runtimeRoot, VENDOR_FILES.killmailSchema)).killmailSchema(),
      require(vendorPath(runtimeRoot, VENDOR_FILES.inventorySchema)).inventorySchema(),
    ],
    vendorVersion: readVendorVersion(runtimeRoot),
  };
}

function describeDelta(result) {
  const parts = [`v${MOD_VERSION} structures incremental save ${result.reason}`];
  if (result.restored) parts.push("vendor trigger restored");
  if (result.detail) parts.push(`(${result.detail})`);
  if (Number.isFinite(result.probeMs)) parts.push(`(probe ${result.probeMs}ms)`);
  return parts.join(" ");
}

function describe(result, vendorVersion) {
  const parts = [`v${MOD_VERSION}`, result.reason];
  if (result.table) parts.push(result.table);
  if (result.indexName) parts.push(`index=${result.indexName}`);
  if (result.pinRows) parts.push(`rows=${result.pinRows}`);
  parts.push(`vendor=${vendorVersion}`);
  if (result.probe) {
    const good = result.probe.total - result.probe.bad;
    parts.push(`probe=${good}/${result.probe.total} good`);
  }
  if (result.removed !== undefined) parts.push(`removed=${result.removed}`);
  if (result.detail) parts.push(`(${result.detail})`);
  parts.push(`${result.ms}ms`);
  return parts.join(" ");
}

function lockWaitMs(config, role, context) {
  const leaseMs = context.leaseMs;
  const base = Math.max(
    config.busyTimeoutMs > 0 ? config.busyTimeoutMs : 0,
    OFF_LOOP_OWNER_ROLES.includes(role) && config.ownerBusyTimeoutMs > 0 ? config.ownerBusyTimeoutMs : 0,
  );
  const renewMs = Math.max(VENDOR_MIN_RENEW_MS, Math.floor(leaseMs / 3));
  const clampMs = leaseMs - renewMs - config.leaseMarginMs;
  let wait = Math.min(base, clampMs);
  if (!context.mainThread) wait = Math.min(wait, config.workerBusyTimeoutMs);
  if (wait > VENDOR_BUSY_TIMEOUT_MS) return { waitMs: wait, clampMs, reason: "raised" };
  return { waitMs: 0, clampMs, reason: "vendor" };
}

function loadLeaseMs(runtimeRoot, environment = process.env) {
  const policy = require(vendorPath(runtimeRoot, VENDOR_FILES.leasePolicy));
  const leaseMs = policy.configuredLeaseMs(environment[LEASE_ENV]);
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) throw new Error(`configuredLeaseMs returned ${String(leaseMs)}`);
  return leaseMs;
}

function createRuntime({
  runtimeRoot = RUNTIME_ROOT,
  config,
  logFn = log,
  warnFn = logWarn,
  logErrorFn = logError,
  vendorFacts = null,
  applyPin = null,
  applyDelta = null,
  roleFn = () => String(process.env[ROLE_ENV] || "").trim(),
  mainThread = isMainThread,
  leaseMsFn = null,
  leaseGuard = null,
  leaseObsolete = false,
  writeTiming = null,
} = {}) {
  const stats = { inits: 0, errors: 0, lockWaitMs: 0, lockWait: { waitMs: 0, workerWaitMs: 0, leaseMs: 0, clampMs: 0 } };
  for (const name of Object.values(COUNTERS)) stats[name] = 0;
  stats.structureDelta = { state: null, installs: 0, restores: 0, probeFailed: 0, drift: 0, busy: 0, errors: 0, probeMs: null };
  const state = {
    inert: false,
    wrapped: false,
    facts: vendorFacts,
    logged: new Set(),
    settled: new WeakMap(),
    deltaSettled: new WeakMap(),
    cache: {},
    leaseMs: null,
    lockWaitLine: null,
  };
  const pin = applyPin || require("./lib/plannerPin").applyPlannerPin;
  const delta = applyDelta || structureDelta.applyStructureDelta;
  const guard = leaseGuard || createLeaseGuard({ config, warnFn, logErrorFn, mainThread, version: MOD_VERSION, obsolete: leaseObsolete });
  const timing = writeTiming || createWriteTiming({
    config,
    logFn: warnFn,
    logErrorFn,
    thread: mainThread ? "main" : "worker",
    roleFn,
    version: MOD_VERSION,
  });

  function currentLeaseMs() {
    if (state.leaseMs !== null) return state.leaseMs;
    try {
      state.leaseMs = leaseMsFn ? leaseMsFn() : loadLeaseMs(runtimeRoot);
      if (!Number.isSafeInteger(state.leaseMs) || state.leaseMs <= 0) throw new Error(`lease ${String(state.leaseMs)}`);
    } catch (error) {
      state.leaseMs = VENDOR_DEFAULT_LEASE_MS;
      logErrorFn(`DRIFT persistenceLeasePolicy.configuredLeaseMs (${String(error && error.message)}) - `
        + `lock wait bound uses the ${VENDOR_DEFAULT_LEASE_MS}ms default lease`);
    }
    return state.leaseMs;
  }

  function applyLockWait(db, role) {
    const leaseMs = currentLeaseMs();
    const own = lockWaitMs(config, role, { mainThread, leaseMs });
    if (own.waitMs > 0) db.pragma(`busy_timeout = ${own.waitMs}`);
    const worker = lockWaitMs(config, role, { mainThread: false, leaseMs });
    stats.lockWaitMs = own.waitMs;
    stats.lockWait = { waitMs: own.waitMs, workerWaitMs: worker.waitMs, leaseMs, clampMs: own.clampMs };
    if (!mainThread) return;
    const effective = (result) => result.waitMs || VENDOR_BUSY_TIMEOUT_MS;
    const line = `v${MOD_VERSION} lock wait ${effective(own)}ms for the ${role || "-"} owner connections `
      + `(worker ${effective(worker)}ms, lease ${leaseMs}ms)`;
    if ((own.reason === "raised" || worker.reason === "raised") && state.lockWaitLine !== line) {
      state.lockWaitLine = line;
      logFn(line);
    }
    const base = Math.max(config.busyTimeoutMs, OFF_LOOP_OWNER_ROLES.includes(role) ? config.ownerBusyTimeoutMs : 0);
    if (base > VENDOR_BUSY_TIMEOUT_MS && base > own.clampMs && !state.logged.has("LOCK_WAIT_CAPPED")) {
      state.logged.add("LOCK_WAIT_CAPPED");
      const capMs = Math.max(0, own.clampMs);
      logFn(own.waitMs > 0
        ? `v${MOD_VERSION} lock wait ${base}ms capped to ${own.waitMs}ms by the ${leaseMs}ms owner lease`
        : `v${MOD_VERSION} lock wait ${base}ms capped to ${capMs}ms by the ${leaseMs}ms owner lease; `
          + `the server default ${VENDOR_BUSY_TIMEOUT_MS}ms stays`);
    }
  }

  function drift(detail) {
    state.inert = true;
    stats.drift += 1;
    logErrorFn(`DRIFT ${detail} - mod inert, structures writes stay as vanilla`);
  }

  function facts() {
    if (!state.facts) {
      try {
        state.facts = loadVendorFacts(runtimeRoot);
      } catch (error) {
        state.facts = { ok: false, detail: `vendor schema modules (${String(error && error.message)})` };
      }
    }
    return state.facts;
  }

  function report(result) {
    const counter = COUNTERS[result.reason];
    if (counter) stats[counter] += 1;
    if (result.reason === "ALREADY_PINNED") return;
    const line = describe(result, state.facts ? state.facts.vendorVersion : "unknown");
    if (result.reason === "BUSY") {
      warnFn(`${line} - will retry on the next store open`);
      return;
    }
    if (state.logged.has(result.reason)) return;
    state.logged.add(result.reason);
    if (result.reason === "PLAN_NOT_FIXED") logErrorFn(`${line} - structures writes stay quadratic`);
    else if (result.reason === "DRIFT") logErrorFn(`${line} - structures writes stay as vanilla`);
    else logFn(line);
  }

  function afterInit(db, options) {
    stats.inits += 1;
    if (state.inert || !db || typeof db.prepare !== "function" || typeof db.pragma !== "function") return;
    const readOnly = Boolean(options && options.readOnly === true);
    if (!readOnly) applyLockWait(db, roleFn());
    const pinDone = state.settled.has(db);
    const deltaDone = typeof config.structureDelta !== "boolean" || state.deltaSettled.has(db);
    if (pinDone && deltaDone) return;
    const vendor = facts();
    if (!vendor.ok) {
      drift(vendor.detail);
      return;
    }
    if (!pinDone) {
      const result = pin(db, {
        enabled: config.enabled,
        readOnly,
        pinRows: config.pinRows,
        applicationId: vendor.applicationId,
        vendorSchemaSql: vendor.vendorSchemaSql,
        deltaTriggerSql: structureDelta.deltaTriggerFor,
        cache: state.cache,
      });
      report(result);
      if (result.reason !== "BUSY") state.settled.set(db, result.reason);
    }
    if (!deltaDone) runStructureDelta(db, readOnly, vendor);
  }

  function runStructureDelta(db, readOnly, vendor) {
    const counters = stats.structureDelta;
    let result;
    try {
      result = delta(db, {
        enabled: config.structureDelta,
        readOnly,
        applicationId: vendor.applicationId,
        vendorSchemaSql: vendor.vendorSchemaSql,
        dependencySql: vendor.dependencySql,
        cache: state.cache,
      });
    } catch (error) {
      counters.errors += 1;
      state.deltaSettled.set(db, "ERROR");
      if (counters.errors === 1) logErrorFn("structures incremental save check failed - structures writes stay as they are", error);
      return;
    }
    if (result.reason !== "BUSY") state.deltaSettled.set(db, result.reason);
    if (result.reason === "READ_ONLY" || result.reason === "NOT_SHARED") return;
    counters.state = result.reason;
    if (Number.isFinite(result.probeMs)) counters.probeMs = result.probeMs;
    if (result.reason === "INSTALLED") counters.installs += 1;
    if (result.reason === "RESTORED" || result.restored) counters.restores += 1;
    if (result.reason === "PROBE_FAILED") counters.probeFailed += 1;
    if (result.reason === "DRIFT") counters.drift += 1;
    const line = describeDelta(result);
    if (result.reason === "BUSY") {
      counters.busy += 1;
      warnFn(`${line} - will retry on the next store open`);
      return;
    }
    const key = `structureDelta:${result.reason}`;
    if (state.logged.has(key)) return;
    state.logged.add(key);
    if (result.reason === "DRIFT" && result.deltaLeft) logErrorFn(`${line} - ${DELTA_LEFT_ADVICE}`);
    else if (result.reason === "PROBE_FAILED" || result.reason === "DRIFT") logErrorFn(`${line} - structures writes stay as vanilla`);
    else if (mainThread) logFn(line);
  }

  function wrapInit(exports) {
    if (state.wrapped) return { ok: true };
    if (state.inert) return { ok: false, reason: "inert" };
    if (!exports || (typeof exports !== "object" && typeof exports !== "function")) return { ok: false, reason: "pending" };
    if (typeof exports.init !== "function") {
      if (Object.keys(exports).length === 0) return { ok: false, reason: "pending" };
      drift("sqliteStore.init");
      return { ok: false, reason: "drift" };
    }
    const previous = exports.init;
    if (previous[WRAPPED]) {
      state.wrapped = true;
      return { ok: true };
    }
    const wrapped = function init() {
      const db = timing.time("init", arguments, () => previous.apply(this, arguments));
      try {
        afterInit(db, arguments[1]);
      } catch (error) {
        stats.errors += 1;
        if (stats.errors === 1) logErrorFn("planner pin failed - structures writes stay as vanilla", error);
      }
      return db;
    };
    Object.defineProperty(wrapped, WRAPPED, { value: true });
    exports.init = wrapped;
    state.wrapped = true;
    try {
      timing.wrapExports(exports);
      if (mainThread) guard.wrapExports(exports);
    } catch (error) {
      stats.errors += 1;
      logErrorFn("write timing or lease guard wrap failed - those writes stay as vanilla", error);
    }
    return { ok: true };
  }

  return { state, stats, afterInit, wrapInit, leaseGuard: guard, writeTiming: timing };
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

function installModuleHook(runtime, runtimeRoot, logErrorFn = logError, mirror = null) {
  const targets = [{ file: canonicalize(vendorPath(runtimeRoot, TARGET)), owner: runtime, wrap: runtime.wrapInit }];
  if (mirror) targets.push({ file: canonicalize(vendorPath(runtimeRoot, MIRROR_TARGET)), owner: mirror, wrap: mirror.wrapExports });
  const identities = new Map();
  const targetOf = (filename) => {
    if (!identities.has(filename)) {
      const canonical = canonicalize(filename);
      identities.set(filename, targets.find((target) => target.file === canonical) || null);
    }
    return identities.get(filename);
  };
  const settled = (target) => target.owner.state.wrapped || target.owner.state.inert;

  for (const filename of Object.keys(Module._cache)) {
    const target = targetOf(filename);
    if (target && Module._cache[filename]) target.wrap(Module._cache[filename].exports);
  }

  const previousLoad = Module._load;
  const memo = createRequestMemo();
  function hookedLoad(request, parent, isMain) {
    const exports = previousLoad.apply(this, arguments);
    if (targets.every(settled)) return exports;
    try {
      if (typeof request !== "string" || Module.isBuiltin(request)) return exports;
      const memoOk = parent !== null && typeof parent === "object" && !isMain;
      if (memoOk && memo.get(parent, request) === null) return exports;
      const target = targetOf(Module._resolveFilename(request, parent, isMain));
      if (!target) {
        if (memoOk) memo.set(parent, request, null);
        return exports;
      }
      if (!settled(target)) target.wrap(exports);
    } catch (error) {
      logErrorFn(`hook error on ${String(request)} - ignored`, error);
    }
    return exports;
  }
  Module._load = hookedLoad;
  return { hookedLoad, previousLoad };
}

function install(options = {}) {
  if (globalThis[INSTALL_FLAG]) return { active: false, reason: "already-installed" };
  const runtimeRoot = path.resolve(options.runtimeRoot || RUNTIME_ROOT);
  const environment = options.environment || process.env;
  const logFn = options.logFn || log;
  const logErrorFn = options.logErrorFn || logError;
  const config = require("./config").load(options.modDir || MOD_DIR, environment, options.configOptions || {});
  if (config.problems.length > 0) {
    for (const problem of config.problems) logErrorFn(problem);
    logErrorFn("invalid configuration - no hooks installed, structures writes stay as vanilla");
    return { active: false, reason: "invalid-config", config };
  }
  if (!config.enabled) return { active: false, reason: "disabled", config };

  const leaseObsolete = config.leaseGuard === true && isMainThread
    && (typeof options.leaseObsolete === "boolean" ? options.leaseObsolete : loadLeaseRenewalInert(runtimeRoot));
  const runtime = createRuntime({
    leaseObsolete,
    runtimeRoot,
    config,
    logFn,
    warnFn: options.warnFn || logWarn,
    logErrorFn,
    vendorFacts: options.vendorFacts || null,
  });
  const mirror = config.mirrorSkip
    ? createMirrorSkip({ logErrorFn, publish: options.publishMirrorStats !== false })
    : null;
  const hookState = installModuleHook(runtime, runtimeRoot, logErrorFn, mirror);
  const api = Object.freeze({
    version: MOD_VERSION,
    config,
    stats: () => ({
      ...runtime.stats,
      lockWait: { ...runtime.stats.lockWait },
      structureDelta: { ...runtime.stats.structureDelta },
      lease: { ...runtime.leaseGuard.stats },
      writes: { ...runtime.writeTiming.stats },
      inert: runtime.state.inert,
      wrapped: runtime.state.wrapped,
      mirror: mirror ? {
        ...mirror.stats,
        passReasons: { ...mirror.stats.passReasons },
        inert: mirror.state.inert,
        wrapped: mirror.state.wrapped,
      } : null,
    }),
  });
  globalThis[Symbol.for(API_SYMBOL)] = api;
  if (isMainThread && options.quiet !== true) {
    const mirrorPart = mirror ? " and skips sovereignty mirror writes that change nothing" : "";
    logFn(`v${MOD_VERSION} active - pins the structures planner statistic after each game store open${mirrorPart}`);
  }
  if (leaseObsolete && options.quiet !== true) {
    logFn(`v${MOD_VERSION} lease guard: not needed on this EveJS version - the world, scheduler and wallet owners `
      + "renew their lease only in the persistence worker, so leaseGuard and leaseSkipPermille have no effect");
  }
  const installState = Object.freeze({ active: true, api, config, runtimeRoot, runtime, mirror, hookState });
  globalThis[INSTALL_FLAG] = installState;
  return installState;
}

let installResult = null;
if (!process.env[NO_INSTALL_ENV]) {
  try {
    installResult = install();
  } catch (error) {
    logError("loader failed before activation - structures writes stay as vanilla", error);
    installResult = { active: false, reason: "exception", error };
  }
}

module.exports = {
  API_SYMBOL,
  INSTALL_FLAG,
  MIRROR_TARGET,
  MOD_DIR,
  MOD_VERSION,
  NO_INSTALL_ENV,
  OFF_LOOP_OWNER_ROLES,
  ROLE_ENV,
  RUNTIME_ROOT,
  TARGET,
  WRAPPED,
  install,
  installResult,
  VENDOR_BUSY_TIMEOUT_MS,
  _testing: Object.freeze({ canonicalize, createRuntime, describe, installModuleHook, loadLeaseMs, loadLeaseRenewalInert, loadVendorFacts, lockWaitMs }),
};
