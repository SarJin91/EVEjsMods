"use strict";

const { performance } = require("node:perf_hooks");
const { EVENT_STATION_STOCK_CHANGED, STATION_AGGREGATE } = require("../../stations/schema");
const { classOfReason, FLOW_CLASS } = require("./reasonClass");
const R = require("./ledgerRepository");
const S = require("./schema");

const MINERAL_KIND = "mineral";
const MAX_DETAIL = 120;
const CURSOR_ROWS = 1;
const FLOW_CLASS_COUNT = Object.keys(FLOW_CLASS).length;
const PERCENT = 100;
const MS_PER_SECOND = 1000;

class Abort {
  constructor(result) {
    this.result = result;
  }
}

const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const validDelta = (d) => Boolean(d) && typeof d.itemKind === "string" && typeof d.itemKey === "string"
  && Number.isSafeInteger(d.delta) && d.delta !== 0;

function createLedger(deps) {
  const store = deps.store;
  const journal = deps.journal;
  const s = deps.settings;
  const getStationRepository = typeof deps.getStationRepository === "function" ? deps.getStationRepository
    : () => null;
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const elapsedNow = typeof deps.elapsedNow === "function" ? deps.elapsedNow : () => performance.now();
  const counters = { passes: 0, catchUpPasses: 0, applied: 0, unclassified: 0, orphans: 0, pruned: 0, errors: 0,
    lagWarnings: 0 };
  const lagWarnMs = Number.isSafeInteger(s.retentionMinAgeMs) && Number.isSafeInteger(s.lagWarnPercent)
    ? Math.floor((s.retentionMinAgeMs * s.lagWarnPercent) / PERCENT) : null;
  let cursor = null;
  let head = null;
  let lagAgeMs = null;
  let lagWarned = false;
  let lastError = null;
  let stopped = false;

  function metric(name, n) {
    if (n <= 0 || !telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(name, n);
    } catch (_err) {
    }
  }

  function gauge(name, value) {
    if (!telemetry || typeof telemetry.gauge !== "function") return;
    try {
      telemetry.gauge(name, value);
    } catch (_err) {
    }
  }

  function noteLag(now, r) {
    if (!r.truncated) lagAgeMs = 0;
    else if (Number.isSafeInteger(r.unreadAt)) lagAgeMs = Math.max(0, now - r.unreadAt);
    gauge("materials.ledger.lag", Math.max(0, r.headId - r.cursor));
    if (lagAgeMs !== null) gauge("materials.ledger.lagAgeMs", lagAgeMs);
    if (lagWarnMs === null || lagAgeMs === null) return;
    if (lagAgeMs < lagWarnMs) {
      lagWarned = false;
      return;
    }
    if (lagWarned) return;
    lagWarned = true;
    counters.lagWarnings += 1;
    const lagS = Math.round(lagAgeMs / MS_PER_SECOND);
    const retentionS = Math.round(s.retentionMinAgeMs / MS_PER_SECOND);
    logger.log(`materials: ledger lag ${lagS}s behind the journal, journal retention starts at ${retentionS}s `
      + `(cursor ${r.cursor}, head ${r.headId})`);
  }

  function rowCap() {
    const cap = store.limits && Number.isSafeInteger(store.limits.maxRowsPerTransaction)
      ? store.limits.maxRowsPerTransaction : s.maxEntriesPerPass + CURSOR_ROWS;
    return Math.max(1, cap);
  }

  function tx(name, fn) {
    const r = store.transaction(name, (db) => {
      const out = fn(db);
      if (!out || out.ok !== true) throw new Abort(out || { ok: false, reason: "NO_RESULT" });
      return out;
    });
    if (r && r.ok) return r.value;
    if (r && r.error instanceof Abort) return r.error.result;
    return { ok: false, reason: r ? String(r.reason || "TX_FAILED") : "TX_FAILED",
      ...(r && r.error ? { detail: messageOf(r.error) } : {}) };
  }

  function ownerOf(db, repo, owners, stationId) {
    if (owners.has(stationId)) return owners.get(stationId);
    const got = repo.getStation(db, stationId);
    const owner = got && got.ok === true && got.record && isId(got.record.ownerFactionId)
      ? got.record.ownerFactionId : null;
    owners.set(stationId, owner);
    return owner;
  }

  function passInTx(db, repo, now) {
    const c = R.readCursorInTx(db);
    if (!c.ok) return c;
    const h = journal.headId(db);
    if (!h.ok) return h;
    if (c.cursor === null || c.cursor > h.headId) {
      const w = R.writeCursorInTx(db, h.headId, now);
      if (!w.ok) return w;
      return { ok: true, init: true, headId: h.headId, cursor: h.headId, scanned: 0, applied: 0, unclassified: 0,
        orphans: 0, truncated: false };
    }
    const budget = Math.max(1, rowCap() - CURSOR_ROWS);
    const listed = journal.listAfter(db, { afterId: c.cursor, uptoId: Math.min(h.headId, c.cursor + s.scanWindow),
      aggregateTypes: [STATION_AGGREGATE], limit: Math.max(1, Math.min(s.maxEntriesPerPass, budget)) });
    if (!listed.ok) return listed;
    const owners = new Map();
    const flows = new Map();
    let next = listed.scannedUpTo;
    let applied = 0;
    let unclassified = 0;
    let orphans = 0;
    let scanned = 0;
    let cut = false;
    const last = listed.entries[listed.entries.length - 1];
    let unreadAt = last && Number.isSafeInteger(last.createdAt) ? last.createdAt : null;
    for (const e of listed.entries) {
      if (e.eventType !== EVENT_STATION_STOCK_CHANGED) {
        scanned += 1;
        continue;
      }
      const p = e.payload || {};
      const owner = typeof p.stationId === "string" ? ownerOf(db, repo, owners, p.stationId) : null;
      if (owner === null || !Number.isSafeInteger(e.createdAt) || e.createdAt < 0) {
        orphans += 1;
        scanned += 1;
        continue;
      }
      const cls = classOfReason(p.reason);
      const day = S.dayOf(e.createdAt);
      const deltas = (Array.isArray(p.deltas) ? p.deltas : []).filter(validDelta);
      const keyOf = (d) => `${day}|${owner}|${d.itemKind}|${d.itemKey}|${cls.flowClass}`;
      const fresh = new Set(deltas.map(keyOf).filter((k) => !flows.has(k)));
      if (flows.size === 0 && fresh.size > budget) {
        orphans += 1;
        scanned += 1;
        continue;
      }
      if (flows.size + fresh.size > budget) {
        next = e.journalId - 1;
        unreadAt = e.createdAt;
        cut = true;
        break;
      }
      for (const d of deltas) {
        const key = keyOf(d);
        let f = flows.get(key);
        if (!f) {
          f = { day, factionId: owner, itemKind: d.itemKind, itemKey: d.itemKey, flowClass: cls.flowClass,
            inUnits: 0, outUnits: 0 };
          flows.set(key, f);
        }
        if (d.delta > 0) f.inUnits += d.delta;
        else f.outUnits -= d.delta;
      }
      if (!cls.known) unclassified += 1;
      applied += 1;
      scanned += 1;
    }
    if (flows.size > 0) {
      const added = R.addFlowsInTx(db, [...flows.values()], now);
      if (!added.ok) return added;
    }
    if (next !== c.cursor) {
      const w = R.writeCursorInTx(db, next, now);
      if (!w.ok) return w;
    }
    return { ok: true, init: false, headId: h.headId, cursor: next, scanned, applied, unclassified, orphans,
      truncated: cut || next < h.headId, unreadAt };
  }

  function prune(now) {
    const cutoff = S.dayOf(now) - s.retentionDays;
    if (cutoff <= 0) return { ok: true, deleted: 0 };
    return tx("materials.ledger.prune", (db) => R.pruneBeforeInTx(db, cutoff,
      Math.max(1, Math.min(s.maxEntriesPerPass, rowCap()))));
  }

  function runLedgerPass(now) {
    if (stopped) return { ok: false, reason: "MATERIALS_STOPPED" };
    if (!Number.isSafeInteger(now) || now < 0) return { ok: false, reason: "INVALID_INPUT", detail: "now" };
    const repo = getStationRepository();
    if (!repo || typeof repo.getStation !== "function") return { ok: false, reason: "STATIONS_UNAVAILABLE" };
    const startedAt = elapsedNow();
    const maxPasses = Math.max(1, s.catchUpPasses || 1);
    let passes = 0;
    let scanned = 0;
    let applied = 0;
    let r;
    for (;;) {
      try {
        r = tx("materials.ledger", (db) => passInTx(db, repo, now));
      } catch (err) {
        r = { ok: false, reason: "LEDGER_THREW", detail: messageOf(err) };
      }
      counters.passes += 1;
      if (passes > 0) counters.catchUpPasses += 1;
      passes += 1;
      if (!r.ok) {
        counters.errors += 1;
        lastError = r.reason;
        logger.log(`materials: ledger pass failed - ${r.reason}${r.detail ? ` ${r.detail}` : ""}`);
        return { ok: false, reason: r.reason, passes };
      }
      lastError = null;
      cursor = r.cursor;
      head = r.headId;
      scanned += r.scanned;
      applied += r.applied;
      counters.applied += r.applied;
      counters.unclassified += r.unclassified;
      counters.orphans += r.orphans;
      metric("materials.ledger.applied", r.applied);
      metric("materials.ledger.unclassified", r.unclassified);
      if (!r.truncated || r.init || passes >= maxPasses || stopped) break;
      if (!Number.isFinite(s.catchUpBudgetMs) || elapsedNow() - startedAt >= s.catchUpBudgetMs) break;
    }
    metric("materials.ledger.catchUpPasses", passes - 1);
    noteLag(now, r);
    let pruned = 0;
    try {
      const p = prune(now);
      if (p.ok) pruned = p.deleted;
      else logger.log(`materials: ledger prune failed - ${p.reason}`);
    } catch (err) {
      logger.log(`materials: ledger prune failed - ${messageOf(err)}`);
    }
    counters.pruned += pruned;
    return { ok: true, scanned, applied, cursor: r.cursor, truncated: r.truncated, passes,
      ...(r.init ? { init: true } : {}), pruned };
  }

  function readView(now) {
    if (stopped) return { ok: false, reason: "MATERIALS_STOPPED" };
    const sinceDay = Math.max(0, S.dayOf(now) - s.windowDays + 1);
    return tx("materials.ledger.view", (db) => {
      const flows = R.listFlowsSinceInTx(db, { sinceDay, itemKind: MINERAL_KIND,
        limit: s.viewMaxRows * FLOW_CLASS_COUNT });
      if (!flows.ok) return flows;
      const stock = R.stockByFactionInTx(db, { itemKind: MINERAL_KIND, limit: s.viewMaxRows });
      if (!stock.ok) return stock;
      return { ok: true, sinceDay, flows: flows.rows, stock: stock.rows,
        truncated: flows.truncated || stock.truncated };
    });
  }

  function readProfileInputs(now, extraFactionIds) {
    if (stopped) return { ok: false, reason: "MATERIALS_STOPPED" };
    if (!Number.isSafeInteger(now) || now < 0) return { ok: false, reason: "INVALID_INPUT", detail: "now" };
    const today = S.dayOf(now);
    const sinceDay = Math.max(0, today - s.windowDays + 1);
    const limit = s.viewMaxRows * FLOW_CLASS_COUNT;
    return tx("materials.profile.read", (db) => {
      const first = R.firstDaysInTx(db, { itemKind: MINERAL_KIND, limit });
      if (!first.ok) return first;
      const stock = R.stockByFactionInTx(db, { itemKind: MINERAL_KIND, limit });
      if (!stock.ok) return stock;
      const factions = new Map();
      const entry = (factionId) => {
        if (!factions.has(factionId)) factions.set(factionId, { firstDay: null, flows: [], stock: [] });
        return factions.get(factionId);
      };
      for (const r of first.rows) entry(r.factionId).firstDay = r.firstDay;
      for (const r of stock.rows) entry(r.factionId).stock.push(r);
      for (const id of Array.isArray(extraFactionIds) ? extraFactionIds : []) if (isId(id)) entry(id);
      let truncated = first.truncated || stock.truncated;
      for (const [factionId, f] of [...factions.entries()].sort((a, b) => a[0] - b[0])) {
        if (f.firstDay === null) continue;
        const flows = R.factionFlowsSinceInTx(db, { factionId, sinceDay, itemKind: MINERAL_KIND, limit });
        if (!flows.ok) return flows;
        f.flows = flows.rows;
        truncated = truncated || flows.truncated;
      }
      return { ok: true, today, sinceDay, factions, truncated };
    });
  }

  function getStatus() {
    return Object.freeze({ cursor, head, lag: cursor !== null && head !== null ? Math.max(0, head - cursor) : null,
      lagAgeMs, lagWarnMs, lastError, counters: Object.freeze({ ...counters }) });
  }

  function viewCacheKey() {
    return `ml${counters.passes}|${cursor === null ? "-" : cursor}`;
  }

  return Object.freeze({ runLedgerPass, readView, readProfileInputs, getStatus, viewCacheKey,
    stop() { stopped = true; } });
}

module.exports = { createLedger, MINERAL_KIND };
