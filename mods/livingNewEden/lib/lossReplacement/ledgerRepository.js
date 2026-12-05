"use strict";

const { LOSS_DAYS_TABLE, LEDGER_FIELDS, MAX_ISK, MAX_ACTOR_LENGTH, MAX_HULL_LENGTH } = require("./schema");

const KEY_FIELDS = Object.freeze(["day", "actor", "regionId", "hull"]);
const VALUE_KEYS = Object.freeze(LEDGER_FIELDS.map((f) => f[0]));
const COLUMNS = Object.freeze(LEDGER_FIELDS.map((f) => f[1]));
const MAX_LIST = 1000;

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const invalid = (detail) => ({ ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail });
const txMissing = (tx) => !tx || typeof tx.prepare !== "function";
const isText = (v, max) => typeof v === "string" && v.length >= 1 && v.length <= max;

function normalizeRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return invalid("row");
  for (const key of Object.keys(row)) {
    if (!KEY_FIELDS.includes(key) && !VALUE_KEYS.includes(key)) return invalid(`row.${key}`);
  }
  if (!isAmount(row.day)) return invalid("row.day");
  if (!isText(row.actor, MAX_ACTOR_LENGTH)) return invalid("row.actor");
  if (!isAmount(row.regionId)) return invalid("row.regionId");
  if (!isText(row.hull, MAX_HULL_LENGTH)) return invalid("row.hull");
  const out = { day: row.day, actor: row.actor, regionId: row.regionId, hull: row.hull };
  for (const key of VALUE_KEYS) {
    const v = row[key] === undefined ? 0 : row[key];
    if (!isAmount(v)) return invalid(`row.${key}`);
    out[key] = Math.min(v, MAX_ISK);
  }
  return { ok: true, row: out };
}

function rowKey(row) {
  return `${row.day}|${row.actor}|${row.regionId}|${row.hull}`;
}

function mergeInto(target, row) {
  for (const key of VALUE_KEYS) target[key] = Math.min(target[key] + row[key], MAX_ISK);
}

const perDb = new WeakMap();
function stmts(db) {
  let s = perDb.get(db);
  if (s) return s;
  const T = LOSS_DAYS_TABLE;
  const sets = COLUMNS.map((c) => `${c} = min(${c} + excluded.${c}, ${MAX_ISK})`).join(", ");
  s = {
    upsert: db.prepare(`INSERT INTO ${T} (day, actor, region_id, hull, ${COLUMNS.join(", ")}, updated_at, version)
      VALUES (?, ?, ?, ?, ${COLUMNS.map(() => "?").join(", ")}, ?, 1)
      ON CONFLICT(day, actor, region_id, hull) DO UPDATE SET ${sets},
        updated_at = max(updated_at, excluded.updated_at), version = version + 1`),
    prune: db.prepare(`DELETE FROM ${T} WHERE rowid IN (SELECT rowid FROM ${T} WHERE day < ? ORDER BY day LIMIT ?)`),
    list: db.prepare(`SELECT day, actor, region_id, hull, ${COLUMNS.join(", ")} FROM ${T}
      WHERE day >= ? AND (? IS NULL OR actor = ?) AND (? IS NULL OR region_id = ?)
      ORDER BY day DESC, actor, region_id, hull LIMIT ?`),
  };
  perDb.set(db, s);
  return s;
}

function addRowsInTx(tx, rows, at) {
  if (txMissing(tx)) return invalid("tx");
  if (!Array.isArray(rows)) return invalid("rows");
  if (!isAmount(at)) return invalid("at");
  const merged = new Map();
  for (const raw of rows) {
    const n = normalizeRow(raw);
    if (!n.ok) return n;
    const key = rowKey(n.row);
    const seen = merged.get(key);
    if (seen) mergeInto(seen, n.row);
    else merged.set(key, n.row);
  }
  if (merged.size === 0) return { ok: true, rows: 0 };
  const s = stmts(tx);
  for (const r of merged.values()) {
    s.upsert.run(r.day, r.actor, r.regionId, r.hull, ...VALUE_KEYS.map((k) => r[k]), at);
  }
  return { ok: true, rows: merged.size };
}

function pruneBeforeInTx(tx, beforeDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!Number.isSafeInteger(beforeDay)) return invalid("beforeDay");
  if (!Number.isSafeInteger(limit) || limit < 1) return invalid("limit");
  if (beforeDay <= 0) return { ok: true, deleted: 0 };
  const info = stmts(tx).prune.run(beforeDay, limit);
  return { ok: true, deleted: Number(info.changes) };
}

function toLedgerRow(row) {
  const out = { day: Number(row.day), actor: row.actor, regionId: Number(row.region_id), hull: row.hull };
  LEDGER_FIELDS.forEach(([key, column]) => {
    out[key] = Number(row[column]);
  });
  return Object.freeze(out);
}

function listDaysInTx(tx, query) {
  if (txMissing(tx)) return invalid("tx");
  const q = query && typeof query === "object" ? query : {};
  const fromDay = q.fromDay === undefined ? 0 : q.fromDay;
  if (!isAmount(fromDay)) return invalid("fromDay");
  const actor = q.actor === undefined || q.actor === null ? null : q.actor;
  if (actor !== null && !isText(actor, MAX_ACTOR_LENGTH)) return invalid("actor");
  const regionId = q.regionId === undefined || q.regionId === null ? null : q.regionId;
  if (regionId !== null && !isAmount(regionId)) return invalid("regionId");
  const limit = q.limit === undefined ? MAX_LIST : q.limit;
  if (!Number.isSafeInteger(limit) || limit < 1) return invalid("limit");
  const rows = stmts(tx).list.all(fromDay, actor, actor, regionId, regionId, Math.min(limit, MAX_LIST));
  return { ok: true, rows: rows.map(toLedgerRow) };
}

module.exports = { addRowsInTx, pruneBeforeInTx, listDaysInTx, normalizeRow, rowKey, mergeInto, VALUE_KEYS };
