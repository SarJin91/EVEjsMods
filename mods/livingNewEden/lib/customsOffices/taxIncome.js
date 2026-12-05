"use strict";

const policy = require("./policy");

const CREDIT_KEY_PREFIX = "cxtax:";
const ROWS_PER_CREDIT = 3;
const TREASURY_OFF = "TREASURY_OFF";

const NOTE_REASON = Object.freeze({
  NOT_LNE_OWNER: "NOT_LNE_OWNER",
  ZERO_TAX: "ZERO_TAX",
  QUEUE_FULL: "QUEUE_FULL",
  INVALID: "INVALID",
});

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const D = (name) => policy.configDefaultOf(`income.${name}`);
const R = (name) => policy.configRangeOf(`income.${name}`);

function normalizeIncomeConfig(raw) {
  const src = raw && typeof raw === "object" && raw.income && typeof raw.income === "object" ? raw.income : {};
  return Object.freeze({
    enabled: policy.boolOr(src.enabled, D("enabled")),
    share: policy.numberOr(src.share, D("share"), R("share")),
    flushMs: policy.intOr(src.flushMs, D("flushMs"), R("flushMs")),
    maxPerFlush: policy.intOr(src.maxPerFlush, D("maxPerFlush"), R("maxPerFlush")),
    maxQueue: policy.intOr(src.maxQueue, D("maxQueue"), R("maxQueue")),
  });
}

const creditKeyOf = (operationId) => `${CREDIT_KEY_PREFIX}${operationId}`;

function validSettled(t) {
  return Boolean(t) && typeof t === "object" && typeof t.operationId === "string" && t.operationId !== ""
    && isId(t.characterId) && isId(t.ownerCorporationId) && typeof t.iskPaid === "number"
    && Number.isFinite(t.iskPaid) && t.iskPaid >= 0;
}

function createTaxIncome(deps) {
  const d = deps || {};
  const cfg = d.cfg && typeof d.cfg.share === "number" && typeof d.cfg.maxQueue === "number" ? d.cfg
    : normalizeIncomeConfig({ income: d.cfg });
  const factionOfCorporation = typeof d.factionOfCorporation === "function" ? d.factionOfCorporation : () => null;
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const telemetry = d.telemetry || null;

  const queue = [];
  const iskByFaction = new Map();
  const stats = { queued: 0, credited: 0, duplicates: 0, dropped: 0, treasuryOff: 0, notLneOwner: 0, zeroTax: 0,
    invalid: 0, iskCredited: 0 };

  const metric = (name, value) => {
    try {
      if (telemetry && typeof telemetry.count === "function") telemetry.count(name, value);
    } catch (_err) {
    }
  };

  function factionOf(corporationId) {
    try {
      const id = factionOfCorporation(corporationId);
      return isId(id) ? id : null;
    } catch (_err) {
      return null;
    }
  }

  function noteSettled(t) {
    if (!validSettled(t)) {
      stats.invalid += 1;
      return { ok: true, queued: false, reason: NOTE_REASON.INVALID };
    }
    const factionId = factionOf(t.ownerCorporationId);
    if (factionId === null) {
      stats.notLneOwner += 1;
      metric("customsOffices.income.notLneOwner", 1);
      return { ok: true, queued: false, reason: NOTE_REASON.NOT_LNE_OWNER };
    }
    const isk = Math.floor(t.iskPaid * cfg.share);
    if (!(isk >= 1)) {
      stats.zeroTax += 1;
      return { ok: true, queued: false, reason: NOTE_REASON.ZERO_TAX };
    }
    if (queue.length >= cfg.maxQueue) {
      stats.dropped += 1;
      metric("customsOffices.income.dropped", 1);
      return { ok: true, queued: false, reason: NOTE_REASON.QUEUE_FULL };
    }
    queue.push(Object.freeze({ key: creditKeyOf(t.operationId), factionId, isk, at: now(),
      operationId: t.operationId }));
    stats.queued += 1;
    metric("customsOffices.income.queued", 1);
    return { ok: true, queued: true };
  }

  function batchSize(rowLimit) {
    const byRows = Number.isSafeInteger(rowLimit) && rowLimit > 0 ? Math.max(1, Math.floor(rowLimit / ROWS_PER_CREDIT))
      : cfg.maxPerFlush;
    return Math.min(cfg.maxPerFlush, byRows, queue.length);
  }

  function flushInTx(tx, treasury, rowLimit) {
    if (!tx) return { ok: false, reason: "TX_REQUIRED" };
    const credit = treasury && typeof treasury.creditIncomeInTx === "function"
      ? (spec, key) => treasury.creditIncomeInTx(tx, spec, key) : () => ({ ok: false, reason: TREASURY_OFF });
    const out = { ok: true, credited: 0, duplicates: 0, dropped: 0, treasuryOff: 0, taken: 0, isk: [] };
    const n = batchSize(rowLimit);
    for (let i = 0; i < n; i += 1) {
      const e = queue[i];
      const r = credit({ factionId: e.factionId, isk: e.isk, at: e.at }, e.key);
      if (r && r.ok === true) {
        if (r.duplicate === true) {
          out.duplicates += 1;
        } else {
          out.credited += 1;
          out.isk.push([e.factionId, e.isk]);
        }
      } else if (r && r.reason === TREASURY_OFF) {
        out.treasuryOff += 1;
      } else {
        out.dropped += 1;
      }
      out.taken += 1;
    }
    return out;
  }

  function markFlushed(r) {
    if (!r || r.ok !== true || !Number.isSafeInteger(r.taken) || r.taken <= 0) return;
    queue.splice(0, Math.min(r.taken, queue.length));
    let isk = 0;
    for (const [factionId, amount] of r.isk) {
      iskByFaction.set(factionId, (iskByFaction.get(factionId) || 0) + amount);
      isk += amount;
    }
    stats.credited += r.credited;
    stats.duplicates += r.duplicates;
    stats.dropped += r.dropped;
    stats.treasuryOff += r.treasuryOff;
    stats.iskCredited += isk;
    if (r.credited > 0) metric("customsOffices.income.credited", r.credited);
    if (r.duplicates > 0) metric("customsOffices.income.duplicate", r.duplicates);
    if (r.dropped > 0) metric("customsOffices.income.dropped", r.dropped);
    if (r.treasuryOff > 0) metric("customsOffices.income.treasuryOff", r.treasuryOff);
    if (isk > 0) metric("customsOffices.income.isk", isk);
  }

  function getStatus() {
    return Object.freeze({
      share: cfg.share,
      flushMs: cfg.flushMs,
      maxPerFlush: cfg.maxPerFlush,
      maxQueue: cfg.maxQueue,
      pending: queue.length,
      ...stats,
      iskByFaction: Object.freeze([...iskByFaction.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .map(([factionId, isk]) => Object.freeze({ factionId, isk }))),
    });
  }

  return Object.freeze({ noteSettled, flushInTx, markFlushed, getStatus, pending: () => queue.length,
    batchSize });
}

module.exports = { createTaxIncome, normalizeIncomeConfig, creditKeyOf, CREDIT_KEY_PREFIX, ROWS_PER_CREDIT,
  NOTE_REASON };
