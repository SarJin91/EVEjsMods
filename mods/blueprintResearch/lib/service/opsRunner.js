"use strict";

const { dayKeyOf } = require("../core/usage");
const { characterOf } = require("./probeService");

const RATE_KEYS_MAX = 4096;
const DEFAULT_MODE = "analysis";
const CUSTODY_PREFIX = Object.freeze({ analysis: "blueprintResearch:analysis:", lab: "blueprintResearch:lab:" });

function opKeyOfCustodyKey(custodyKey) {
  const key = String(custodyKey || "");
  for (const prefix of Object.values(CUSTODY_PREFIX)) {
    if (key.startsWith(prefix) && key.length > prefix.length) return key.slice(prefix.length);
  }
  return null;
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isFailure(value) {
  return value !== null && typeof value === "object" && value.ok === false;
}

function stationOf(session) {
  const id = Number(session && (session.stationid || session.stationID));
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function idsOf(itemIds) {
  if (!Array.isArray(itemIds) || itemIds.some((id) => !positiveInt(id))) return null;
  return [...new Set(itemIds)];
}

function createOpsCounters() {
  return { quotes: 0, executed: 0, itemsDestroyed: 0, points: 0, noPointsUsed: 0, aborted: 0, stale: 0,
    recovered: 0, ambiguous: 0, stockClamped: 0, rateLimited: 0, errors: 0 };
}

function createGate({ cfg, now, counters, enabled }) {
  const lastCallAt = new Map();

  function throttle(characterId, method) {
    const key = `${characterId}:${method}`;
    const at = now();
    const last = lastCallAt.get(key);
    if (last !== undefined && at - last < cfg.rpcMinIntervalMs) {
      counters.rateLimited += 1;
      return { ok: false, reason: "RATE_LIMITED", retryMs: cfg.rpcMinIntervalMs - (at - last) };
    }
    lastCallAt.delete(key);
    lastCallAt.set(key, at);
    while (lastCallAt.size > RATE_KEYS_MAX) lastCallAt.delete(lastCallAt.keys().next().value);
    return null;
  }

  return function gate(session, method) {
    if (!enabled()) return { refused: { ok: false, reason: "DISABLED" } };
    const characterId = characterOf(session);
    if (!characterId) return { refused: { ok: false, reason: "NO_CHARACTER" } };
    const stationId = stationOf(session);
    if (!stationId) return { refused: { ok: false, reason: "NOT_DOCKED" } };
    if (method) {
      const limited = throttle(characterId, method);
      if (limited) return { refused: limited };
    }
    return { characterId, stationId };
  };
}

function createOpsRunner(deps) {
  const { store, items, cfg } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const log = deps.log || null;
  const flow = deps.flow || null;
  const fallback = createOpsCounters();
  const countersOf = typeof deps.countersOf === "function" ? deps.countersOf : () => fallback;

  function logLine(line, always = false) {
    try {
      if (log && (always || cfg.log === true)) log.log(line);
    } catch (_err) {
    }
  }

  function modeOf(op) {
    return op && op.mode ? op.mode : DEFAULT_MODE;
  }

  function flowAfter(done) {
    if (!flow || !(done.gain > 0)) return;
    flow.afterGrant(done.characterId, [{ productTypeId: done.productTypeId, add: done.gain }], done.mode || DEFAULT_MODE);
  }

  function finish(op) {
    return store.finishAnalysisOp(op.opKey, dayKeyOf(now()));
  }

  function countDone(counters, done) {
    counters.points += done.gain;
    counters.noPointsUsed += done.noPointsUsed || 0;
    if (done.stockClamped) counters.stockClamped += 1;
    flowAfter(done);
  }

  function syncClient(session, changes, mode) {
    if (changes.length === 0 || typeof items.syncToSession !== "function") return;
    const synced = items.syncToSession(session, changes);
    if (!synced.ok) {
      countersOf(mode).errors += 1;
      logLine(`${mode} client sync failed reason=${synced.reason} - the client view stays stale until it refreshes`,
        true);
    }
  }

  let retireFailureLogged = false;
  let pruned = false;
  function noteReceiptCleanup(result) {
    if (!result || result.ok || result.unavailable || retireFailureLogged) return;
    retireFailureLogged = true;
    logLine(`custody receipts not retired - ${result.reason}`, true);
  }

  function retire(custodyKeys) {
    if (custodyKeys.length === 0 || typeof items.retireReceipts !== "function") return;
    noteReceiptCleanup(items.retireReceipts(custodyKeys));
  }

  function isClosedOpKey(custodyKey) {
    const opKey = opKeyOfCustodyKey(custodyKey);
    if (opKey === null) return false;
    const op = store.getAnalysisOp(opKey);
    return Boolean(op) && !isFailure(op) && op.custodyKey === custodyKey && op.state !== "PENDING";
  }

  function pruneClosedReceipts() {
    if (typeof items.pruneReceipts !== "function") return;
    noteReceiptCleanup(items.pruneReceipts(isClosedOpKey));
  }

  function settle(op, outcome, tally) {
    const mode = modeOf(op);
    const counters = countersOf(mode);
    if (outcome.ok) {
      const done = finish(op);
      if (!done.ok) {
        counters.errors += 1;
        tally.pending += 1;
        logLine(`${mode} error op=${op.opKey} reason=${done.reason} - item destroyed, points wait for restart`, true);
        return false;
      }
      if (done.changed) {
        tally.done += 1;
        tally.points += done.gain;
        counters.itemsDestroyed += op.quantity;
        countDone(counters, done);
      }
      return true;
    }
    if (outcome.ambiguous) {
      counters.ambiguous += 1;
      tally.pending += 1;
      logLine(`${mode} ambiguous op=${op.opKey} reason=${outcome.reason} - kept pending until restart`, true);
      return false;
    }
    const aborted = store.abortAnalysisOp(op.opKey, outcome.reason);
    if (!aborted.ok) counters.errors += 1;
    counters.aborted += 1;
    tally.aborted += 1;
    return aborted.ok === true;
  }

  function execute(session, opened, ops) {
    const tally = { done: 0, aborted: 0, pending: 0, points: 0 };
    const changes = [];
    const closed = [];
    for (const op of ops) {
      const outcome = items.destroyToVoid({ owner: opened.characterId, station: opened.stationId, itemId: op.itemId,
        quantity: op.quantity, idempotencyKey: op.custodyKey });
      if (outcome.ok && Array.isArray(outcome.changes)) changes.push(...outcome.changes);
      if (settle(op, outcome, tally)) closed.push(op.custodyKey);
    }
    syncClient(session, changes, ops.length > 0 ? modeOf(ops[0]) : DEFAULT_MODE);
    retire(closed);
    return tally;
  }

  function recoverAtStart() {
    const tally = { done: 0, aborted: 0, ambiguous: 0, first: null };
    const pending = store.listPendingAnalysisOps(cfg.analysisRecoverMax);
    if (isFailure(pending)) {
      countersOf(DEFAULT_MODE).errors += 1;
      logLine(`analysis recovery failed - ${pending.reason}`, true);
      return { ok: false, reason: pending.reason };
    }
    const flag = items.hangarFlag();
    const closed = [];
    for (const op of pending) {
      const counters = countersOf(modeOf(op));
      const receipt = items.committedReceipt(op.custodyKey);
      if (receipt.ok && receipt.committed) {
        const done = finish(op);
        if (done.ok && done.changed) {
          tally.done += 1;
          counters.recovered += 1;
          countDone(counters, done);
        } else if (!done.ok) {
          counters.errors += 1;
        }
        if (done.ok) closed.push(op.custodyKey);
        continue;
      }
      if (receipt.ok) {
        const found = items.findHangarItem(op.itemId);
        const item = found.ok ? found.item : null;
        if (item && item.ownerId === op.characterId && item.flagId === flag && item.quantity >= op.quantity) {
          const aborted = store.abortAnalysisOp(op.opKey, "NOT_DESTROYED");
          if (aborted.ok && aborted.changed) {
            tally.aborted += 1;
            counters.aborted += 1;
          } else if (!aborted.ok) {
            counters.errors += 1;
          }
          if (aborted.ok) closed.push(op.custodyKey);
          continue;
        }
      }
      tally.ambiguous += 1;
      counters.ambiguous += 1;
      if (tally.first === null) tally.first = op.opKey;
      if (!store.deferAnalysisOp(op.opKey).ok) counters.errors += 1;
    }
    retire(closed);
    if (!pruned) {
      pruned = true;
      pruneClosedReceipts();
    }
    if (pending.length > 0) {
      logLine(`analysis recovery done=${tally.done} aborted=${tally.aborted} ambiguous=${tally.ambiguous}`
        + `${tally.first ? ` first=${tally.first}` : ""}`, true);
    }
    return { ok: true, done: tally.done, aborted: tally.aborted, ambiguous: tally.ambiguous };
  }

  return Object.freeze({ execute, recoverAtStart });
}

function guardedWith(counters) {
  return (fn) => (...args) => {
    try {
      return fn(...args);
    } catch (_err) {
      counters.errors += 1;
      return { ok: false, reason: "INTERNAL" };
    }
  };
}

function rowsOf(fields, rows) {
  return rows.map((row) => fields.map((field) => (row[field] === undefined ? null : row[field])));
}

module.exports = { CUSTODY_PREFIX, opKeyOfCustodyKey, positiveInt, isFailure, stationOf, idsOf, createOpsCounters,
  createGate, createOpsRunner, guardedWith, rowsOf };
