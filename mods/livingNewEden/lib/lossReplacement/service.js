"use strict";

const { DAY_MS } = require("./schema");
const { addRowsInTx, pruneBeforeInTx, normalizeRow } = require("./ledgerRepository");
const { createLedgerBuffer } = require("./ledgerBuffer");

const COUNTER_NAMES = Object.freeze(["fleetLosses", "fleetLossShips", "fleetReplenished", "unvalued",
  "bufferDropped", "ledgerRows", "pruned", "passFailed", "capsuleers.premiums", "capsuleers.payouts",
  "capsuleers.payoutUnpaid", "capsuleers.policies", "capsuleers.policiesClosed", "capsuleers.uninsuredBuys",
  "capsuleers.policiesPruned", "blockedPayouts"]);

const PASS_FAILED = Object.freeze({ reason: "LOSS_REPLACEMENT_PASS_FAILED" });

function createLossReplacementService(deps) {
  const { store, settings: S, clock, telemetry } = deps;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  let prunePolicies = typeof deps.prunePolicies === "function" ? deps.prunePolicies : null;
  const buffer = createLedgerBuffer({ maxRows: S.maxBufferRows });
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  const txRows = store.limits && Number.isSafeInteger(store.limits.maxRowsPerTransaction)
    && store.limits.maxRowsPerTransaction > 0 ? store.limits.maxRowsPerTransaction : S.maxBufferRows + S.pruneBatch;
  let state = "running";
  let stopReason = null;
  let lastPass = null;

  const bump = (name, n = 1) => {
    if (!Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += n;
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(`lossReplacement.${name}`, n);
    } catch (_err) {
    }
  };

  function observePass(ms) {
    if (!telemetry || typeof telemetry.observe !== "function") return;
    try {
      telemetry.observe("lossReplacement.passMs", ms);
    } catch (_err) {
    }
  }

  function noteLedger(row) {
    if (state !== "running") return { ok: false, reason: "LOSS_REPLACEMENT_STOPPED" };
    const n = normalizeRow(row);
    if (!n.ok) return n;
    if (!buffer.note(n.row)) {
      bump("bufferDropped", 1);
      return { ok: false, reason: "LOSS_REPLACEMENT_BUFFER_FULL" };
    }
    return { ok: true };
  }

  function runPass() {
    if (state !== "running") return { ok: false, reason: "LOSS_REPLACEMENT_STOPPED" };
    const t0 = nowMs();
    const at = clock.now();
    if (!Number.isSafeInteger(at) || at < 0) return { ok: false, reason: "LOSS_REPLACEMENT_PASS_FAILED", detail: "clock" };
    const all = buffer.drain();
    const writeRows = all.slice(0, txRows);
    const rest = all.slice(txRows);
    if (rest.length > 0) buffer.putBack(rest);
    const beforeDay = Math.floor(at / DAY_MS) - S.retentionDays;
    let pruned = 0;
    let written = 0;
    let policiesPruned = 0;
    const tx = store.transaction("lossReplacement.flush", (db) => {
      if (writeRows.length > 0) {
        const r = addRowsInTx(db, writeRows, at);
        if (!r.ok) throw PASS_FAILED;
        written = r.rows;
      }
      const pruneLimit = Math.min(S.pruneBatch, txRows - written);
      if (pruneLimit > 0 && nowMs() - t0 < S.maxPassMs) {
        const p = pruneBeforeInTx(db, beforeDay, pruneLimit);
        if (!p.ok) throw PASS_FAILED;
        pruned = p.deleted;
      }
      const policyLimit = Math.min(S.pruneBatch, txRows - written - pruned);
      if (prunePolicies && policyLimit > 0 && nowMs() - t0 < S.maxPassMs) {
        const pp = prunePolicies(db, at - S.retentionDays * DAY_MS, policyLimit);
        if (!pp || pp.ok !== true) throw PASS_FAILED;
        policiesPruned = pp.deleted;
      }
      return true;
    });
    const ms = Math.max(0, nowMs() - t0);
    observePass(ms);
    if (!tx || tx.ok !== true) {
      buffer.putBack(writeRows);
      bump("passFailed", 1);
      lastPass = Object.freeze({ rows: 0, pruned: 0, ms, at });
      return { ok: false, reason: "LOSS_REPLACEMENT_PASS_FAILED", detail: String((tx && tx.reason) || "tx") };
    }
    if (written > 0) bump("ledgerRows", written);
    if (pruned > 0) bump("pruned", pruned);
    if (policiesPruned > 0) bump("capsuleers.policiesPruned", policiesPruned);
    lastPass = Object.freeze({ rows: written, pruned, ms, at });
    return prunePolicies ? { ok: true, rows: written, pruned, policiesPruned } : { ok: true, rows: written, pruned };
  }

  function setPolicyPruner(fn) {
    prunePolicies = typeof fn === "function" ? fn : null;
  }

  function getStatus(extra) {
    return Object.freeze({ state, ...(stopReason ? { reason: stopReason } : {}), bufferRows: buffer.size(),
      bufferDropped: buffer.dropped(), lastPass, ...(extra || {}),
      counters: Object.freeze({ ...counters }) });
  }

  function stop(reason) {
    if (state !== "running") return;
    state = "off";
    stopReason = String(reason || "stopped");
  }

  return Object.freeze({ noteLedger, runPass, getStatus, bump, stop, setPolicyPruner });
}

module.exports = { createLossReplacementService, COUNTER_NAMES };
