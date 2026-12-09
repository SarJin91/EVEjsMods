"use strict";

const { toBind } = require("../../persistence/repository");
const { GANGS_TABLE, EVENTS_TABLE, MAX_KEY_LENGTH, MAX_NAME_LENGTH } = require("./schema");
const { victimHullLabelOf } = require("./data");

const FEED_UNAVAILABLE = "FEED_UNAVAILABLE";
const NO_TABLE = "NO_TABLE";
const UNKNOWN_GANG_NAME = "Unknown gang";
const MAX_LIST_LIMIT = 5000;
const MAX_SCAN_LIMIT = 100000;
const KILLED = "VICTIM_KILLED";

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isLimit = (v, max) => Number.isSafeInteger(v) && v >= 1 && v <= max;
const invalid = (detail) => ({ ok: false, reason: "INVALID_ARGUMENT", detail });

function nameOf(v) {
  return typeof v === "string" && v.length >= 1 && v.length <= MAX_NAME_LENGTH ? v : UNKNOWN_GANG_NAME;
}

function toFeedRow(r) {
  return Object.freeze({ gankKey: String(r.gank_key), at: Number(r.at), systemId: Number(r.system_id), mode: r.mode,
    outcome: r.outcome, gangId: Number(r.gang_id), gangName: nameOf(r.name), victimTypeId: Number(r.victim_type_id),
    victimClass: r.victim_class, escorts: Number(r.escorts), gankers: Number(r.gankers),
    valueIsk: Number(r.value_isk) });
}

function topOf(counts) {
  let best = null;
  for (const [id, n] of counts) {
    if (n <= 0) continue;
    if (best === null || n > best.n || (n === best.n && id < best.id)) best = { id, n };
  }
  return best;
}

function createGankFeed() {
  const perDb = new WeakMap();

  function stmts(db) {
    const cached = perDb.get(db);
    if (cached) return cached;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)")
      .all(GANGS_TABLE, EVENTS_TABLE);
    if (tables.length < 2) return null;
    const s = {
      after: db.prepare(`SELECT e.gank_key, e.at, e.system_id, e.mode, e.outcome, e.gang_id, g.name,
        e.victim_type_id, e.victim_class, e.escorts, e.gankers, e.value_isk
        FROM ${EVENTS_TABLE} e LEFT JOIN ${GANGS_TABLE} g ON g.gang_id = e.gang_id
        WHERE (e.at, e.gank_key) > (?, ?) ORDER BY e.at, e.gank_key LIMIT ?`),
      window: db.prepare(`SELECT gang_id, system_id, outcome, value_isk FROM ${EVENTS_TABLE}
        WHERE at >= ? AND at < ? ORDER BY at, gank_key LIMIT ?`),
      gangName: db.prepare(`SELECT name FROM ${GANGS_TABLE} WHERE gang_id = ?`),
    };
    perDb.set(db, s);
    return s;
  }

  function listEventsAfterInTx(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isTime(o.afterAt)) return invalid("afterAt");
    if (typeof o.afterKey !== "string" || o.afterKey.length > MAX_KEY_LENGTH) return invalid("afterKey");
    if (!isLimit(o.limit, MAX_LIST_LIMIT)) return invalid("limit");
    const s = stmts(tx);
    if (!s) return { ok: false, reason: NO_TABLE };
    const rows = s.after.all(toBind(o.afterAt), o.afterKey, toBind(o.limit)).map(toFeedRow);
    return { ok: true, rows };
  }

  function summarizeInTx(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isTime(o.fromAt)) return invalid("fromAt");
    if (!isTime(o.toAt) || o.toAt < o.fromAt) return invalid("toAt");
    if (!isLimit(o.scanLimit, MAX_SCAN_LIMIT)) return invalid("scanLimit");
    const s = stmts(tx);
    if (!s) return { ok: false, reason: NO_TABLE };
    const rows = s.window.all(toBind(o.fromAt), toBind(o.toAt), toBind(o.scanLimit + 1));
    const truncated = rows.length > o.scanLimit;
    let kills = 0;
    let valueIsk = 0;
    const byGang = new Map();
    const bySystem = new Map();
    for (const r of truncated ? rows.slice(0, o.scanLimit) : rows) {
      if (r.outcome !== KILLED) continue;
      const gangId = Number(r.gang_id);
      const systemId = Number(r.system_id);
      kills += 1;
      valueIsk = Math.min(Number.MAX_SAFE_INTEGER, valueIsk + Number(r.value_isk));
      byGang.set(gangId, (byGang.get(gangId) || 0) + 1);
      bySystem.set(systemId, (bySystem.get(systemId) || 0) + 1);
    }
    const gang = topOf(byGang);
    const system = topOf(bySystem);
    let topGang = null;
    if (gang !== null) {
      const row = s.gangName.get(toBind(gang.id));
      topGang = Object.freeze({ gangId: gang.id, name: nameOf(row ? row.name : null), kills: gang.n });
    }
    const systems = [...bySystem].sort((x, y) => (y[1] - x[1]) || (x[0] - y[0])).slice(0, o.scanLimit)
      .map(([systemId, n]) => Object.freeze({ systemId, kills: n }));
    return { ok: true, kills, ganks: truncated ? o.scanLimit : rows.length, valueIsk, topGang,
      topSystemId: system === null ? null : system.id, truncated, bySystem: Object.freeze(systems) };
  }

  return Object.freeze({ available: true, listEventsAfterInTx, summarizeInTx, hullName: victimHullLabelOf });
}

function createUnavailableGankFeed(reason) {
  const refusal = Object.freeze({ ok: false, reason: String(reason || FEED_UNAVAILABLE) });
  return Object.freeze({ available: false, listEventsAfterInTx: () => refusal, summarizeInTx: () => refusal,
    hullName: victimHullLabelOf });
}

module.exports = { createGankFeed, createUnavailableGankFeed, FEED_UNAVAILABLE, NO_TABLE, UNKNOWN_GANG_NAME };
