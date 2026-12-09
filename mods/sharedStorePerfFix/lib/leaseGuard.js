"use strict";

const { isMainThread } = require("node:worker_threads");

const GUARDED = Symbol.for("evejs.sharedStorePerfFix.leaseGuard");
const STALE_CODE = "PERSISTENCE_OWNER_STALE";
const PRODUCTION_ROLES = Object.freeze(new Set(["world", "scheduler", "wallet"]));
const DEFAULT_LOG_EVERY_MS = 60000;

function isBusy(error) {
  return Boolean(error) && typeof error.code === "string" && error.code.startsWith("SQLITE_BUSY");
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function mainThreadRenewalIsInert(gameStoreSource) {
  const source = typeof gameStoreSource === "string" ? gameStoreSource : "";
  return /if\s*\(\s*productionOwner\s*\)\s*return\s+requirePersistenceOwnerFence\s*\(\s*\)/u.test(source)
    && /productionOwner\s*\?\s*monitorPersistenceOwnerLease\b/u.test(source);
}

function createLeaseGuard({
  config,
  nowFn = Date.now,
  warnFn = () => {},
  logErrorFn = () => {},
  productionRoles = PRODUCTION_ROLES,
  logEveryMs = DEFAULT_LOG_EVERY_MS,
  mainThread = isMainThread,
  version = "",
  obsolete = false,
} = {}) {
  const stats = { skipped: 0, covered: 0, rethrown: 0, passed: 0, drift: 0, obsolete: false };
  const log = { lastAt: null, covered: 0 };

  function reportCovered(role, durable) {
    log.covered += 1;
    const now = nowFn();
    if (log.lastAt !== null && now - log.lastAt < logEveryMs) return;
    const validMs = Math.max(0, durable.leaseExpiresAt - now);
    warnFn(`v${version} owner lease renewal for ${role} hit a database lock; `
      + `the stored lease is valid for ${validMs}ms more (covered=${log.covered} since last line)`);
    log.lastAt = now;
    log.covered = 0;
  }

  function guard(exports, original) {
    const guarded = function renewPersistenceOwner(ownerFence, options) {
      const role = ownerFence && typeof ownerFence === "object" ? ownerFence.ownerRole : undefined;
      if (!productionRoles.has(role)) {
        stats.passed += 1;
        return original.apply(this, arguments);
      }
      const renewOptions = options && typeof options === "object" ? options : {};
      const leaseMs = positiveInteger(renewOptions.leaseMs) || positiveInteger(exports.DEFAULT_PERSISTENCE_OWNER_LEASE_MS);
      if (leaseMs && config.leaseSkipPermille > 0 && renewOptions.checkpointOnCommit !== true) {
        let durable = null;
        try {
          durable = exports.assertPersistenceOwner(ownerFence);
        } catch (error) {
          if (error && error.code === STALE_CODE) {
            stats.rethrown += 1;
            throw error;
          }
        }
        const floorMs = Math.floor((leaseMs * config.leaseSkipPermille) / 1000);
        if (durable && Number.isSafeInteger(durable.leaseExpiresAt) && durable.leaseExpiresAt - nowFn() >= floorMs) {
          stats.skipped += 1;
          return durable;
        }
      }
      try {
        return original.apply(this, arguments);
      } catch (error) {
        if (!isBusy(error)) throw error;
        let durable;
        try {
          durable = exports.assertPersistenceOwner(ownerFence);
        } catch (_readError) {
          stats.rethrown += 1;
          throw error;
        }
        if (durable && Number.isSafeInteger(durable.leaseExpiresAt) && durable.leaseExpiresAt > nowFn()) {
          stats.covered += 1;
          reportCovered(role, durable);
          return durable;
        }
        stats.rethrown += 1;
        throw error;
      }
    };
    Object.defineProperty(guarded, GUARDED, { value: true });
    return guarded;
  }

  function wrapExports(exports) {
    if (config.leaseGuard !== true) return { ok: false, reason: "disabled" };
    if (!mainThread) return { ok: false, reason: "worker" };
    if (obsolete) {
      stats.obsolete = true;
      return { ok: false, reason: "obsolete" };
    }
    if (!exports || typeof exports.renewPersistenceOwner !== "function" || typeof exports.assertPersistenceOwner !== "function") {
      stats.drift += 1;
      logErrorFn("DRIFT sqliteStore.renewPersistenceOwner or assertPersistenceOwner - owner lease renewal stays as vanilla");
      return { ok: false, reason: "drift" };
    }
    if (exports.renewPersistenceOwner[GUARDED]) return { ok: true };
    exports.renewPersistenceOwner = guard(exports, exports.renewPersistenceOwner);
    return { ok: true };
  }

  return { stats, wrapExports };
}

module.exports = { GUARDED, PRODUCTION_ROLES, createLeaseGuard, isBusy, mainThreadRenewalIsInert };
