"use strict";

const { performance } = require("node:perf_hooks");

const TIMED = Symbol.for("evejs.sharedStorePerfFix.timed");
const WINDOW_MS = 60000;

const TIMED_FUNCTIONS = Object.freeze([
  "journalDeferredBatches",
  "applyPersistenceOperation",
  "enqueuePersistenceOperation",
  "enqueuePersistenceOperations",
  "reconcilePersistenceOperation",
  "acknowledgeDeferredOperation",
  "acknowledgePersistenceOperation",
  "acknowledgeRecoveredPersistenceOperations",
  "recoverPersistenceOperations",
  "applyChanges",
  "replaceAll",
  "markMigrated",
  "ensureSqlTable",
  "acquirePersistenceOwner",
  "renewPersistenceOwner",
  "releasePersistenceOwner",
  "withPersistenceOwnerPublicationSync",
  "adoptLegacyPersistenceOperations",
]);

const TABLE_UPSERTS_DELETES = new Set(["enqueuePersistenceOperation", "applyChanges"]);
const BATCHES = new Set(["enqueuePersistenceOperations", "journalDeferredBatches"]);
const OPERATION_TABLE = new Set(["applyPersistenceOperation", "reconcilePersistenceOperation"]);
const TABLE_FIRST = new Set([
  "acknowledgeDeferredOperation",
  "replaceAll",
  "markMigrated",
  "ensureSqlTable",
]);

const NO_SHAPE = Object.freeze({ table: "-", rows: "-", bytes: "-" });

function countBatch(upserts, deletes) {
  const ups = Array.isArray(upserts) ? upserts : [];
  let bytes = 0;
  for (const entry of ups) bytes += Array.isArray(entry) ? String(entry[1]).length : 0;
  return { upserts: ups.length, deletes: Array.isArray(deletes) ? deletes.length : 0, bytes };
}

function batchesOf(fn, args) {
  if (TABLE_UPSERTS_DELETES.has(fn)) {
    if (typeof args[0] !== "string") return null;
    return [{ table: args[0], ...countBatch(args[1], args[2]) }];
  }
  if (BATCHES.has(fn)) {
    if (!Array.isArray(args[0])) return null;
    return args[0].map((batch) => ({
      table: batch && typeof batch.table === "string" ? batch.table : "-",
      ...countBatch(batch && batch.upserts, batch && batch.deletes),
    }));
  }
  return null;
}

function createWriteTiming({
  config,
  clockMs = () => performance.now(),
  nowFn = Date.now,
  logFn = () => {},
  logErrorFn = () => {},
  thread,
  roleFn = () => "",
  version = "",
} = {}) {
  const stats = { timed: 0, slow: 0, suppressed: 0, drift: 0 };
  const lastBatchByTable = new Map();
  const driftLogged = new Set();
  const limiter = { windowStart: null, lines: 0, pending: 0 };

  function remember(fn, args) {
    try {
      const batches = batchesOf(fn, args);
      if (!batches) return;
      for (const batch of batches) {
        if (batch.table !== "-") lastBatchByTable.set(batch.table, { upserts: batch.upserts, deletes: batch.deletes, bytes: batch.bytes });
      }
    } catch (_error) {
      // Unexpected argument shapes are not measured.
    }
  }

  function describeArgs(fn, args) {
    try {
      const batches = batchesOf(fn, args);
      if (batches) {
        const sum = batches.reduce((acc, batch) => ({
          upserts: acc.upserts + batch.upserts,
          deletes: acc.deletes + batch.deletes,
          bytes: acc.bytes + batch.bytes,
        }), { upserts: 0, deletes: 0, bytes: 0 });
        return {
          table: batches.map((batch) => batch.table).join(",") || "-",
          rows: `${sum.upserts}/${sum.deletes}`,
          bytes: String(sum.bytes),
        };
      }
      if (OPERATION_TABLE.has(fn)) {
        if (typeof args[1] !== "string") return NO_SHAPE;
        const last = lastBatchByTable.get(args[1]);
        if (!last) return { table: args[1], rows: "-", bytes: "-" };
        return { table: args[1], rows: `~${last.upserts}/${last.deletes}`, bytes: `~${last.bytes}` };
      }
      if (TABLE_FIRST.has(fn)) return typeof args[0] === "string" ? { table: args[0], rows: "-", bytes: "-" } : NO_SHAPE;
      return NO_SHAPE;
    } catch (_error) {
      return NO_SHAPE;
    }
  }

  function admit() {
    const now = clockMs();
    let suffix = "";
    if (limiter.windowStart === null || now - limiter.windowStart >= WINDOW_MS) {
      limiter.windowStart = now;
      limiter.lines = 0;
      if (limiter.pending > 0) suffix = ` suppressed=${limiter.pending}`;
    }
    if (limiter.lines >= config.slowWriteLogPerMinute) {
      limiter.pending += 1;
      stats.suppressed += 1;
      return null;
    }
    limiter.lines += 1;
    if (suffix) limiter.pending = 0;
    return suffix;
  }

  function reportSlow(fn, args, startWall, ms, outcome) {
    stats.slow += 1;
    const suffix = admit();
    if (suffix === null) return;
    const shape = describeArgs(fn, args);
    let role = "-";
    try {
      role = String(roleFn() || "-");
    } catch (_error) {
      role = "-";
    }
    logFn(`v${version} slow write fn=${fn} table=${shape.table} thread=${thread} role=${role} `
      + `start=${new Date(startWall).toISOString()} ms=${ms} rows=${shape.rows} bytes=${shape.bytes} outcome=${outcome}${suffix}`);
  }

  function time(fn, args, run) {
    if (!(config.slowWriteLogMs > 0)) return run();
    remember(fn, args);
    const startWall = nowFn();
    const t0 = clockMs();
    let outcome = "ok";
    try {
      return run();
    } catch (error) {
      outcome = String((error && (error.code || error.name)) || "error");
      throw error;
    } finally {
      const ms = Math.round(clockMs() - t0);
      stats.timed += 1;
      if (ms >= config.slowWriteLogMs) {
        try {
          reportSlow(fn, args, startWall, ms, outcome);
        } catch (_error) {
          // The log line never changes the result of the write.
        }
      }
    }
  }

  function wrapOne(exports, name) {
    const original = exports[name];
    if (original[TIMED]) return;
    const timed = function timedWrite() {
      return time(name, arguments, () => original.apply(this, arguments));
    };
    Object.defineProperty(timed, TIMED, { value: true });
    Object.defineProperty(timed, "name", { value: name });
    exports[name] = timed;
  }

  function wrapExports(exports) {
    if (!(config.slowWriteLogMs > 0)) return { ok: false, reason: "disabled", drift: [] };
    if (!exports || (typeof exports !== "object" && typeof exports !== "function")) return { ok: false, reason: "pending", drift: [] };
    const drift = [];
    for (const name of TIMED_FUNCTIONS) {
      if (typeof exports[name] !== "function") {
        drift.push(name);
        if (!driftLogged.has(name)) {
          driftLogged.add(name);
          stats.drift += 1;
          logErrorFn(`DRIFT sqliteStore.${name} - not timed`);
        }
        continue;
      }
      wrapOne(exports, name);
    }
    return { ok: true, drift };
  }

  return { stats, time, wrapExports };
}

module.exports = { TIMED, TIMED_FUNCTIONS, WINDOW_MS, createWriteTiming };
