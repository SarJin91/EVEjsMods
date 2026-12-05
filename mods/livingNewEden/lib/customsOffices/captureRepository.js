"use strict";

const { toBind } = require("../persistence/repository");
const { WRITE_OP } = require("./capture");
const { NO_OWNER_ID, NO_OWNER_TEXT } = require("./schema");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const MAX_TEXT_LENGTH = 32;

const cache = new WeakMap();

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isVersion = (v) => Number.isSafeInteger(v) && v >= 1;
const isText = (v) => typeof v === "string" && v.length >= 1 && v.length <= MAX_TEXT_LENGTH;
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const invalid = (detail) => ({ ok: false, reason: "CAPTURE_INVALID_INPUT", detail });
const num = (v) => (v === null || v === undefined ? null : Number(v));

function stmts(db) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    list: db.prepare("SELECT * FROM customs_system_owners ORDER BY system_id"),
    insert: db.prepare(`INSERT INTO customs_system_owners (system_id, shown_corporation_id, shown_faction_id,
      shown_alliance_id, shown_kind, shown_source, pending_corporation_id, pending_faction_id, pending_alliance_id,
      pending_kind, pending_source, pending_since, switch_at, version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT(system_id) DO NOTHING`),
    update: db.prepare(`UPDATE customs_system_owners SET shown_corporation_id = ?, shown_faction_id = ?,
      shown_alliance_id = ?, shown_kind = ?, shown_source = ?, pending_corporation_id = ?, pending_faction_id = ?,
      pending_alliance_id = ?, pending_kind = ?, pending_source = ?, pending_since = ?, switch_at = ?,
      version = version + 1, updated_at = ? WHERE system_id = ? AND version = ?`),
    remove: db.prepare("DELETE FROM customs_system_owners WHERE system_id = ? AND version = ?"),
  };
  cache.set(db, s);
  return s;
}

function refFrom(corporationId, factionId, allianceId, kind, source) {
  return Object.freeze({ corporationId, factionId, allianceId: allianceId || 0, ownerKind: kind, source });
}

function toCaptureRow(r) {
  const shownCorp = num(r.shown_corporation_id);
  const switchAt = num(r.switch_at);
  const pendingCorp = num(r.pending_corporation_id);
  const shown = shownCorp === NO_OWNER_ID ? null : refFrom(shownCorp, num(r.shown_faction_id),
    num(r.shown_alliance_id), r.shown_kind, r.shown_source);
  const pending = switchAt !== null && pendingCorp !== NO_OWNER_ID ? refFrom(pendingCorp, num(r.pending_faction_id),
    num(r.pending_alliance_id), r.pending_kind, r.pending_source) : null;
  return Object.freeze({ systemId: num(r.system_id), shown, pending, pendingSince: num(r.pending_since), switchAt,
    version: num(r.version), updatedAt: num(r.updated_at) });
}

function validRef(ref) {
  return ref && isId(ref.corporationId) && Number.isSafeInteger(ref.factionId) && ref.factionId >= 0
    && Number.isSafeInteger(ref.allianceId || 0) && (ref.allianceId || 0) >= 0
    && isText(ref.ownerKind) && isText(ref.source);
}

function checkWrite(w) {
  if (!w || typeof w !== "object") return "write";
  const row = w.row;
  if (!row || !isId(row.systemId)) return "row.systemId";
  if (w.expectedVersion !== null && !isVersion(w.expectedVersion)) return "expectedVersion";
  if (w.op === WRITE_OP.DELETE) return w.expectedVersion === null ? "expectedVersion" : null;
  if (w.op !== WRITE_OP.UPSERT) return "op";
  if (row.shown !== null && !validRef(row.shown)) return "row.shown";
  if (row.switchAt === null) {
    if (row.shown === null) return "row.shown";
    return row.pending === null ? null : "row.pending";
  }
  if (!isTime(row.switchAt) || !isTime(row.pendingSince)) return "row.switchAt";
  if (row.pending !== null && !validRef(row.pending)) return "row.pending";
  if (row.pending === null && row.shown === null) return "row.pending";
  return null;
}

function shownParams(shown) {
  if (!shown) return [NO_OWNER_ID, NO_OWNER_ID, NO_OWNER_ID, NO_OWNER_TEXT, NO_OWNER_TEXT];
  return [shown.corporationId, shown.factionId, shown.allianceId || 0, shown.ownerKind, shown.source];
}

function pendingParams(row) {
  if (row.switchAt === null) return [null, null, null, null, null, null, null];
  const p = row.pending;
  const ref = p ? [p.corporationId, p.factionId, p.allianceId || 0, p.ownerKind, p.source]
    : [NO_OWNER_ID, NO_OWNER_ID, NO_OWNER_ID, NO_OWNER_TEXT, NO_OWNER_TEXT];
  return [...ref, row.pendingSince, row.switchAt];
}

function listInTx(tx) {
  if (txMissing(tx)) return TX_REQUIRED;
  const rows = new Map();
  for (const r of stmts(tx).list.all()) {
    const row = toCaptureRow(r);
    rows.set(row.systemId, row);
  }
  return { ok: true, rows };
}

function applyWritesInTx(tx, writes, now) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!Array.isArray(writes)) return invalid("writes");
  if (!isTime(now)) return invalid("now");
  for (const w of writes) {
    const problem = checkWrite(w);
    if (problem) return invalid(problem);
  }
  const s = stmts(tx);
  let applied = 0;
  let conflicts = 0;
  for (const w of writes) {
    const id = toBind(w.row.systemId);
    let info;
    if (w.op === WRITE_OP.DELETE) {
      info = s.remove.run(id, toBind(w.expectedVersion));
    } else {
      const values = [...shownParams(w.row.shown), ...pendingParams(w.row)].map(toBind);
      info = w.expectedVersion === null ? s.insert.run(id, ...values, toBind(now))
        : s.update.run(...values, toBind(now), id, toBind(w.expectedVersion));
    }
    if (Number(info.changes) === 1) applied += 1;
    else conflicts += 1;
  }
  return { ok: true, applied, conflicts };
}

module.exports = { listInTx, applyWritesInTx, toCaptureRow };
