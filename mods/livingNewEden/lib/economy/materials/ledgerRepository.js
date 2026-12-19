"use strict";

const { toBind } = require("../../persistence/repository");
const { STATE_TABLE } = require("../market/schema");
const { STATIONS_TABLE_NAME, STOCK_TABLE_NAME, DESTROYED_STATION_STATE } = require("../../stations/schema");
const S = require("./schema");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const MAX_UNITS = 1e15;

const txMissing = (tx) => !tx || tx.inTransaction !== true;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0 && v <= MAX_UNITS;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;
const isText = (v, max) => typeof v === "string" && v.length >= 1 && v.length <= max;
const invalid = (detail) => ({ ok: false, reason: "MATERIALS_INVALID_INPUT", detail });
const cache = new WeakMap();

function stmts(db) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    readState: db.prepare(`SELECT value FROM ${STATE_TABLE} WHERE key = ?`),
    writeState: db.prepare(`INSERT INTO ${STATE_TABLE} (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    addFlow: db.prepare(`INSERT INTO ${S.FLOW_TABLE} (day, faction_id, item_kind, item_key, flow_class, in_units,
      out_units, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(day, faction_id, item_kind, item_key, flow_class) DO UPDATE SET
        in_units = min(in_units + excluded.in_units, 1000000000000000),
        out_units = min(out_units + excluded.out_units, 1000000000000000),
        updated_at = excluded.updated_at,
        version = version + 1`),
    flowsSince: db.prepare(`SELECT faction_id, item_kind, item_key, flow_class, sum(in_units) AS in_units,
      sum(out_units) AS out_units FROM ${S.FLOW_TABLE} WHERE day >= ? AND item_kind = ?
      GROUP BY faction_id, item_kind, item_key, flow_class ORDER BY faction_id, item_key, flow_class LIMIT ?`),
    firstDays: db.prepare(`SELECT faction_id, min(day) AS first_day FROM ${S.FLOW_TABLE} WHERE item_kind = ?
      GROUP BY faction_id ORDER BY faction_id LIMIT ?`),
    factionFlowsSince: db.prepare(`SELECT item_key, flow_class, sum(in_units) AS in_units,
      sum(out_units) AS out_units FROM ${S.FLOW_TABLE} WHERE day >= ? AND faction_id = ? AND item_kind = ?
      GROUP BY item_key, flow_class ORDER BY item_key, flow_class LIMIT ?`),
    stockByFaction: db.prepare(`SELECT st.owner_faction_id AS faction_id, k.item_key AS item_key,
      sum(k.quantity) AS quantity FROM ${STOCK_TABLE_NAME} k JOIN ${STATIONS_TABLE_NAME} st
      ON st.station_id = k.station_id WHERE k.item_kind = ? AND st.state <> '${DESTROYED_STATION_STATE}'
      GROUP BY st.owner_faction_id, k.item_key ORDER BY st.owner_faction_id, k.item_key LIMIT ?`),
    prune: db.prepare(`DELETE FROM ${S.FLOW_TABLE} WHERE (day, faction_id, item_kind, item_key, flow_class) IN (
      SELECT day, faction_id, item_kind, item_key, flow_class FROM ${S.FLOW_TABLE} WHERE day < ?
      ORDER BY day, faction_id, item_kind, item_key, flow_class LIMIT ?)`),
  };
  cache.set(db, s);
  return s;
}

function readCursorInTx(tx) {
  if (txMissing(tx)) return TX_REQUIRED;
  const row = stmts(tx).readState.get(S.CURSOR_KEY);
  return { ok: true, cursor: row ? Number(row.value) : null };
}

function writeCursorInTx(tx, cursor, at) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!Number.isSafeInteger(cursor) || cursor < 0 || !isCount(at)) return invalid("cursor/at");
  stmts(tx).writeState.run(S.CURSOR_KEY, toBind(cursor), toBind(at));
  return { ok: true };
}

function validFlow(f) {
  return Boolean(f) && isCount(f.day) && isCount(f.factionId) && isText(f.itemKind, S.MAX_ITEM_KIND_LENGTH)
    && isText(f.itemKey, S.MAX_ITEM_KEY_LENGTH) && typeof f.flowClass === "string" && f.flowClass !== ""
    && isCount(f.inUnits) && isCount(f.outUnits);
}

function addFlowsInTx(tx, flows, at) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!Array.isArray(flows) || !isCount(at)) return invalid("flows/at");
  if (!flows.every(validFlow)) return invalid("flow");
  const s = stmts(tx);
  for (const f of flows) {
    s.addFlow.run(toBind(f.day), toBind(f.factionId), f.itemKind, f.itemKey, f.flowClass, toBind(f.inUnits),
      toBind(f.outUnits), toBind(at));
  }
  return { ok: true, rows: flows.length };
}

function pruneBeforeInTx(tx, day, limit) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isCount(day) || !isLimit(limit)) return invalid("day/limit");
  return { ok: true, deleted: stmts(tx).prune.run(toBind(day), toBind(limit)).changes };
}

function listFlowsSinceInTx(tx, { sinceDay, itemKind, limit }) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isCount(sinceDay) || !isText(itemKind, S.MAX_ITEM_KIND_LENGTH) || !isLimit(limit)) {
    return invalid("sinceDay/itemKind/limit");
  }
  const rows = stmts(tx).flowsSince.all(toBind(sinceDay), itemKind, toBind(limit + 1));
  return { ok: true, truncated: rows.length > limit, rows: rows.slice(0, limit).map((r) => Object.freeze({
    factionId: Number(r.faction_id), itemKind: r.item_kind, itemKey: r.item_key, flowClass: r.flow_class,
    inUnits: Number(r.in_units), outUnits: Number(r.out_units) })) };
}

function firstDaysInTx(tx, { itemKind, limit }) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isText(itemKind, S.MAX_ITEM_KIND_LENGTH) || !isLimit(limit)) return invalid("itemKind/limit");
  const rows = stmts(tx).firstDays.all(itemKind, toBind(limit + 1));
  return { ok: true, truncated: rows.length > limit, rows: rows.slice(0, limit).map((r) => Object.freeze({
    factionId: Number(r.faction_id), firstDay: Number(r.first_day) })) };
}

function factionFlowsSinceInTx(tx, { factionId, sinceDay, itemKind, limit }) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isCount(factionId) || !isCount(sinceDay) || !isText(itemKind, S.MAX_ITEM_KIND_LENGTH) || !isLimit(limit)) {
    return invalid("factionId/sinceDay/itemKind/limit");
  }
  const rows = stmts(tx).factionFlowsSince.all(toBind(sinceDay), toBind(factionId), itemKind, toBind(limit + 1));
  return { ok: true, truncated: rows.length > limit, rows: rows.slice(0, limit).map((r) => Object.freeze({
    itemKey: r.item_key, flowClass: r.flow_class, inUnits: Number(r.in_units), outUnits: Number(r.out_units) })) };
}

function stockByFactionInTx(tx, { itemKind, limit }) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isText(itemKind, S.MAX_ITEM_KIND_LENGTH) || !isLimit(limit)) return invalid("itemKind/limit");
  const rows = stmts(tx).stockByFaction.all(itemKind, toBind(limit + 1));
  return { ok: true, truncated: rows.length > limit, rows: rows.slice(0, limit).map((r) => Object.freeze({
    factionId: Number(r.faction_id), itemKey: r.item_key, quantity: Number(r.quantity) })) };
}

module.exports = { readCursorInTx, writeCursorInTx, addFlowsInTx, pruneBeforeInTx, listFlowsSinceInTx,
  firstDaysInTx, factionFlowsSinceInTx, stockByFactionInTx };
