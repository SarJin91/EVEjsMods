"use strict";

const { WORK_CLASS } = require("./schema");
const { createAbortSentinel } = require("../persistence/store");

const ABORT = createAbortSentinel("killboard.ganks.refused");
const GANK_DEFAULTS = Object.freeze({ maxGankRowsPerPass: 200, gankOverlapMs: 900000, gankRetentionMs: 7776000000,
  gankPruneMaxRows: 64 });
const GANK_RULES = Object.freeze([["maxGankRowsPerPass", 1, 2000], ["gankOverlapMs", 0, 86400000],
  ["gankRetentionMs", 86400000, 31536000000], ["gankPruneMaxRows", 1, 1000]]);
const FEED_UNAVAILABLE = "FEED_UNAVAILABLE";
const START = Object.freeze({ atMs: 0, keyText: "" });

const keyAfter = (a, b) => a.atMs > b.atMs || (a.atMs === b.atMs && a.keyText > b.keyText);
const keyOf = (row) => ({ atMs: row.at, keyText: row.gankKey });

function messageOf(err) {
  return String((err && err.message) || err).slice(0, 200);
}

function gankSettingsOf(k) {
  const src = k && typeof k === "object" ? k : {};
  const out = { ganksEnabled: src.ganksEnabled === true };
  for (const [key, min, max] of GANK_RULES) {
    const v = src[key] === undefined ? GANK_DEFAULTS[key] : src[key];
    if (!Number.isSafeInteger(v) || v < min || v > max) {
      return { ok: false, reason: "KILLBOARD_INVALID_SETTINGS", detail: `killboard.${key}: integer ${min}..${max}` };
    }
    out[key] = v;
  }
  return { ok: true, settings: Object.freeze(out) };
}

class PassAbort extends Error {
  constructor(result) {
    super(String(result && result.reason));
    this.result = result;
  }
}

function createGankProjector(deps) {
  const { store, repo, G, rowsCap } = deps;
  const count = typeof deps.count === "function" ? deps.count : () => {};
  const gauge = typeof deps.gauge === "function" ? deps.gauge : () => {};
  const isRunning = typeof deps.isRunning === "function" ? deps.isRunning : () => true;
  const pruneMax = Math.max(1, Math.min(G.gankPruneMaxRows, Math.floor(rowsCap / 2)));
  const readLimit = Math.max(1, Math.min(G.maxGankRowsPerPass, rowsCap - 1 - pruneMax));
  const status = { passes: 0, inserted: 0, scanned: 0, pruned: 0, invalid: 0, feedUnavailable: 0, lastAt: null,
    watermarkAt: null, lastError: null };
  let inPass = false;

  const safe = (fn, fallback) => {
    try {
      return fn();
    } catch (_err) {
      return fallback;
    }
  };

  function admitted() {
    const governor = safe(() => deps.getGovernor(), null);
    if (!governor || typeof governor.admits !== "function") return true;
    return safe(() => governor.admits(WORK_CLASS), true) !== false;
  }

  function page(db, feed, after, limit) {
    const r = feed.listEventsAfterInTx(db, { afterAt: after.atMs, afterKey: after.keyText, limit });
    if (!r || r.ok !== true || !Array.isArray(r.rows)) {
      throw new PassAbort({ ok: false, reason: String((r && r.reason) || FEED_UNAVAILABLE) });
    }
    return r.rows;
  }

  function scan(db, feed, cursor) {
    if (cursor === null) return page(db, feed, START, readLimit);
    const overlapStart = { atMs: Math.max(0, cursor.atMs - G.gankOverlapMs), keyText: "" };
    if (!keyAfter(cursor, overlapStart)) return page(db, feed, cursor, readLimit);
    const half = Math.max(1, Math.floor(readLimit / 2));
    const first = page(db, feed, overlapStart, half);
    if (first.length < half || readLimit - half <= 0) return first;
    const last = keyOf(first[first.length - 1]);
    const from = keyAfter(last, cursor) ? last : cursor;
    return [...first, ...page(db, feed, from, readLimit - half)];
  }

  function passInTx(db, feed, nowMs) {
    const cur = repo.readGankCursor(db);
    if (!cur.ok) throw new PassAbort(cur);
    const rows = scan(db, feed, cur.cursor);
    let mark = cur.cursor || START;
    let inserted = 0;
    let invalid = 0;
    for (const row of rows) {
      const r = repo.insertGankInTx(db, row, nowMs);
      if (r.ok && r.inserted) inserted += 1;
      else if (!r.ok) {
        if (r.reason !== "INVALID_ARGUMENT") throw new PassAbort(r);
        invalid += 1;
      }
      const k = keyOf(row);
      if (Number.isSafeInteger(k.atMs) && typeof k.keyText === "string" && keyAfter(k, mark)) mark = k;
    }
    if (cur.cursor === null || keyAfter(mark, cur.cursor)) {
      const w = repo.writeGankCursor(db, mark, nowMs);
      if (!w.ok) throw new PassAbort(w);
    }
    const p = repo.pruneGanksInTx(db, nowMs - G.gankRetentionMs, pruneMax);
    if (!p.ok) throw new PassAbort(p);
    return { ok: true, scanned: rows.length, inserted, invalid, pruned: p.deleted, mark };
  }

  function runPass(nowMs) {
    if (!isRunning()) return { ok: true, inserted: 0, scanned: 0, deferred: true, reason: "NOT_RUNNING" };
    if (inPass) return { ok: true, inserted: 0, scanned: 0, deferred: true, reason: "BUSY" };
    if (!admitted()) {
      count("killboard.gankDeferredGovernor");
      return { ok: true, inserted: 0, scanned: 0, deferred: true, reason: "GOVERNOR" };
    }
    const feed = safe(() => deps.getFeed(), null);
    if (!feed || typeof feed.listEventsAfterInTx !== "function") return unavailable(FEED_UNAVAILABLE);
    inPass = true;
    try {
      let refusal = null;
      const r = store.transaction("killboard.ganks.pass", (db) => {
        try {
          return passInTx(db, feed, nowMs);
        } catch (err) {
          if (!(err instanceof PassAbort)) throw err;
          refusal = err.result;
          throw ABORT;
        }
      });
      if (!r.ok) {
        if (refusal && (refusal.reason === "NO_TABLE" || refusal.reason === FEED_UNAVAILABLE)) {
          return unavailable(refusal.reason);
        }
        return fail(refusal ? String(refusal.reason) : String(r.reason),
          refusal ? refusal.detail : (r.error && r.error !== ABORT ? messageOf(r.error) : undefined));
      }
      const v = r.value;
      status.inserted += v.inserted;
      status.scanned += v.scanned;
      status.pruned += v.pruned;
      status.invalid += v.invalid;
      status.watermarkAt = v.mark.atMs;
      status.lastError = null;
      count("killboard.gankInserted", v.inserted);
      if (v.invalid > 0) count("killboard.gankInvalid", v.invalid);
      if (v.pruned > 0) count("killboard.gankPruned", v.pruned);
      if (v.mark.atMs > 0) gauge("killboard.gankCursorLagMs", Math.max(0, nowMs - v.mark.atMs));
      if (v.inserted > 0 || v.pruned > 0) safe(() => deps.onWrite(), null);
      return { ok: true, inserted: v.inserted, scanned: v.scanned };
    } catch (err) {
      return fail("PASS_FAILED", messageOf(err));
    } finally {
      inPass = false;
      status.passes += 1;
      status.lastAt = nowMs;
      count("killboard.gankPasses");
    }
  }

  function unavailable(reason) {
    status.feedUnavailable += 1;
    count("killboard.gankFeedUnavailable");
    return { ok: true, inserted: 0, scanned: 0, deferred: true, reason };
  }

  function fail(reason, detail) {
    status.lastError = detail === undefined ? reason : `${reason}: ${detail}`;
    count("killboard.gankPassErrors");
    return { ok: false, inserted: 0, scanned: 0, reason, ...(detail === undefined ? {} : { detail }) };
  }

  function getStatus() {
    return Object.freeze({ ...status });
  }

  return Object.freeze({ runPass, getStatus });
}

module.exports = { createGankProjector, gankSettingsOf, GANK_DEFAULTS, GANK_RULES };
