"use strict";

const { toBind } = require("../persistence/repository");
const { RUN_TABLE, RUN_STATES, RUN_OPEN_STATE, MAX_END_REASON_LENGTH } = require("./tradeRunSchema");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const CAS_CONFLICT = Object.freeze({ ok: false, reason: "CAS_CONFLICT" });
const EDGES = Object.freeze({ BOUGHT: Object.freeze(["DELIVERED", "LOST", "REFUNDED"]) });

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isText = (v) => typeof v === "string" && v.length >= 1 && v.length <= 96;
const txMissing = (tx) => !tx || typeof tx.prepare !== "function";
const invalid = (detail) => ({ ok: false, reason: "INVALID_INPUT", detail });
const num = (v) => (v === null || v === undefined ? null : Number(v));

const COLS = "run_id, venture_id, corp_id, item_kind, item_key, quantity, buy_station_id, buy_faction_id, "
  + "sell_station_id, sell_faction_id, buy_isk, sell_isk_quote, state, created_at, ended_at, end_reason, version";
const R_COLS = COLS.split(", ").map((c) => `r.${c}`).join(", ");

function rowOf(r) {
  if (!r) return null;
  return Object.freeze({ runId: r.run_id, ventureId: r.venture_id, corpId: num(r.corp_id), itemKind: r.item_kind,
    itemKey: r.item_key, quantity: num(r.quantity), buyStationId: r.buy_station_id, buyFactionId: num(r.buy_faction_id),
    sellStationId: r.sell_station_id, sellFactionId: num(r.sell_faction_id), buyIsk: num(r.buy_isk),
    sellIskQuote: num(r.sell_isk_quote), state: r.state, createdAt: num(r.created_at), endedAt: num(r.ended_at),
    endReason: r.end_reason, version: num(r.version) });
}

function isUnique(err) {
  return Boolean(err && /UNIQUE constraint failed|PRIMARYKEY|CONSTRAINT_UNIQUE/.test(`${err.code || ""} ${err.message}`));
}

function createTradeRunRepository() {
  const cache = new WeakMap();
  function stmts(db) {
    let s = cache.get(db);
    if (s) return s;
    s = {
      insert: db.prepare(`INSERT INTO ${RUN_TABLE} (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, `
        + `'${RUN_OPEN_STATE}', ?, NULL, NULL, 1)`),
      byVenture: db.prepare(`SELECT ${COLS} FROM ${RUN_TABLE} WHERE venture_id = ?`),
      countOpen: db.prepare(`SELECT COUNT(*) AS n FROM ${RUN_TABLE} WHERE state = '${RUN_OPEN_STATE}'`),
      update: db.prepare(`UPDATE ${RUN_TABLE} SET state = ?, ended_at = ?, end_reason = ?, version = version + 1 `
        + "WHERE run_id = ? AND version = ? AND state = ?"),
      view: db.prepare(`SELECT r.run_id, r.corp_id, r.item_key, r.quantity, r.buy_station_id, r.buy_faction_id, `
        + "r.sell_station_id, r.sell_faction_id, r.buy_isk, r.sell_isk_quote, r.created_at, v.step, v.steps_total, "
        + `v.step_due_at FROM ${RUN_TABLE} r LEFT JOIN world_free_corp_ventures v ON v.venture_id = r.venture_id `
        + `WHERE r.state = '${RUN_OPEN_STATE}' ORDER BY r.created_at, r.run_id LIMIT ?`),
      counts: db.prepare(`SELECT state, COUNT(*) AS n FROM ${RUN_TABLE} GROUP BY state ORDER BY state`),
      prune: db.prepare(`DELETE FROM ${RUN_TABLE} WHERE run_id IN (SELECT run_id FROM ${RUN_TABLE} `
        + `WHERE state <> '${RUN_OPEN_STATE}' AND ended_at < ? ORDER BY ended_at, run_id LIMIT ?)`),
      orphans: db.prepare(`SELECT ${R_COLS}, v.state AS venture_state FROM ${RUN_TABLE} r `
        + "LEFT JOIN world_free_corp_ventures v ON v.venture_id = r.venture_id "
        + `WHERE r.state = '${RUN_OPEN_STATE}' AND (v.venture_id IS NULL OR v.open = 0) `
        + "ORDER BY r.created_at, r.run_id LIMIT ?"),
    };
    cache.set(db, s);
    return s;
  }

  function insertInTx(tx, run, at) {
    if (txMissing(tx)) return TX_REQUIRED;
    const r = run || {};
    if (!isText(r.runId) || !isText(r.ventureId) || !isId(r.corpId) || !isText(r.itemKind) || !isText(r.itemKey)
      || !isId(r.quantity) || !isText(r.buyStationId) || !isId(r.buyFactionId) || !isText(r.sellStationId)
      || !isId(r.sellFactionId) || r.buyFactionId === r.sellFactionId || !isCount(r.buyIsk)
      || !isCount(r.sellIskQuote) || !isTime(at)) {
      return invalid("run");
    }
    try {
      stmts(tx).insert.run(r.runId, r.ventureId, toBind(r.corpId), r.itemKind, r.itemKey, toBind(r.quantity),
        r.buyStationId, toBind(r.buyFactionId), r.sellStationId, toBind(r.sellFactionId), toBind(r.buyIsk),
        toBind(r.sellIskQuote), toBind(at));
    } catch (err) {
      if (isUnique(err)) return { ok: false, reason: "DUPLICATE" };
      throw err;
    }
    return { ok: true, runId: r.runId };
  }

  function getByVentureInTx(tx, ventureId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(ventureId)) return invalid("ventureId");
    return { ok: true, run: rowOf(stmts(tx).byVenture.get(ventureId)) };
  }

  function countOpenInTx(tx) {
    if (txMissing(tx)) return TX_REQUIRED;
    return { ok: true, count: num(stmts(tx).countOpen.get().n) };
  }

  function transitionInTx(tx, { run, to, at, endReason } = {}) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!run || !isText(run.runId) || !isId(run.version) || !isTime(at)) return invalid("transition");
    const allowed = EDGES[run.state];
    if (!allowed || !allowed.includes(to) || !RUN_STATES.includes(to)) {
      return { ok: false, reason: "RUN_TRANSITION_INVALID", detail: `${run.state}->${to}` };
    }
    const reason = typeof endReason === "string" && endReason !== "" ? endReason.slice(0, MAX_END_REASON_LENGTH) : to;
    const info = stmts(tx).update.run(to, toBind(at), reason, run.runId, toBind(run.version), run.state);
    return info.changes === 1 ? { ok: true } : CAS_CONFLICT;
  }

  function listOpenForViewInTx(tx, { limit } = {}) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(limit)) return invalid("limit");
    const rows = stmts(tx).view.all(toBind(limit + 1)).map((r) => Object.freeze({ runId: r.run_id,
      corpId: num(r.corp_id), itemKey: r.item_key, quantity: num(r.quantity), buyStationId: r.buy_station_id,
      buyFactionId: num(r.buy_faction_id), sellStationId: r.sell_station_id, sellFactionId: num(r.sell_faction_id),
      buyIsk: num(r.buy_isk), sellIskQuote: num(r.sell_isk_quote), createdAt: num(r.created_at), step: num(r.step),
      stepsTotal: num(r.steps_total), stepDueAt: num(r.step_due_at) }));
    const truncated = rows.length > limit;
    return { ok: true, rows: truncated ? rows.slice(0, limit) : rows, truncated };
  }

  function countsForViewInTx(tx) {
    if (txMissing(tx)) return TX_REQUIRED;
    const out = {};
    for (const r of stmts(tx).counts.all()) out[r.state] = num(r.n);
    return { ok: true, byState: out };
  }

  function pruneClosedInTx(tx, { before, limit } = {}) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isTime(before) || !isId(limit)) return invalid("before/limit");
    const info = stmts(tx).prune.run(toBind(before), toBind(limit));
    return { ok: true, deleted: Number(info.changes) };
  }

  /** Open runs whose venture is closed or gone; `ventureState` is null for a missing venture. */
  function listOrphansInTx(tx, { limit } = {}) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(limit)) return invalid("limit");
    const rows = stmts(tx).orphans.all(toBind(limit))
      .map((r) => Object.freeze({ run: rowOf(r), ventureState: r.venture_state || null }));
    return { ok: true, rows };
  }

  return Object.freeze({ insertInTx, getByVentureInTx, countOpenInTx, transitionInTx, listOpenForViewInTx,
    countsForViewInTx, pruneClosedInTx, listOrphansInTx });
}

module.exports = { createTradeRunRepository };
