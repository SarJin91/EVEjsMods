"use strict";

const { TABLE, BINDING_STATE, REASON_MAX } = require("./schema");

const COLS = "binding_id, kind, pop_id, pop_founded_at, state, evejs_id, reason, drained, created_at, updated_at, "
  + "version";

const cache = new WeakMap();

function stmts(tx) {
  let s = cache.get(tx);
  if (s) return s;
  s = {
    live: tx.prepare(`SELECT ${COLS} FROM ${TABLE} WHERE state IN ('PENDING', 'LINKED') ORDER BY binding_id`),
    refused: tx.prepare(`SELECT ${COLS} FROM ${TABLE} WHERE state = 'REFUSED' ORDER BY binding_id`),
    liveOf: tx.prepare(`SELECT ${COLS} FROM ${TABLE} WHERE state IN ('PENDING', 'LINKED') AND kind = ? `
      + "AND pop_id = ?"),
    insert: tx.prepare(`INSERT INTO ${TABLE} (kind, pop_id, pop_founded_at, state, evejs_id, reason, drained, `
      + "created_at, updated_at, version) VALUES (?, ?, ?, 'PENDING', NULL, NULL, 0, ?, ?, 1)"),
    setState: tx.prepare(`UPDATE ${TABLE} SET state = ?, evejs_id = COALESCE(?, evejs_id), reason = ?, `
      + "updated_at = ?, version = version + 1 WHERE binding_id = ? AND version = ?"),
    reuse: tx.prepare(`SELECT ${COLS} FROM ${TABLE} WHERE state = 'RELEASED' AND drained = 0 `
      + "ORDER BY binding_id LIMIT ?"),
    drain: tx.prepare(`UPDATE ${TABLE} SET drained = 1, updated_at = ?, version = version + 1 `
      + "WHERE binding_id = ? AND state = 'RELEASED' AND drained = 0"),
    purge: tx.prepare(`DELETE FROM ${TABLE} WHERE binding_id IN (SELECT binding_id FROM ${TABLE} `
      + "WHERE ((state = 'RELEASED' AND drained = 1) OR state = 'REFUSED') AND updated_at < ? "
      + "ORDER BY binding_id LIMIT ?)"),
  };
  cache.set(tx, s);
  return s;
}

const int = (v) => Math.floor(Number(v) || 0);

function rowOf(r) {
  return { bindingId: int(r.binding_id), kind: String(r.kind), popId: int(r.pop_id),
    popFoundedAt: int(r.pop_founded_at), state: String(r.state), evejsId: r.evejs_id === null ? 0 : int(r.evejs_id),
    reason: r.reason === null ? null : String(r.reason), drained: int(r.drained) === 1, createdAt: int(r.created_at),
    updatedAt: int(r.updated_at), version: int(r.version) };
}

const reasonOf = (reason) => (typeof reason === "string" && reason !== "" ? reason.slice(0, REASON_MAX) : null);

function loadInTx(tx) {
  const s = stmts(tx);
  return { live: s.live.all().map(rowOf), refused: s.refused.all().map(rowOf) };
}

function insertPendingInTx(tx, kind, popId, popFoundedAt, at) {
  const s = stmts(tx);
  if (s.liveOf.get(kind, popId)) return null;
  s.insert.run(kind, popId, popFoundedAt, at, at);
  return rowOf(s.liveOf.get(kind, popId));
}

function setStateInTx(tx, row, state, fields, at) {
  const f = fields || {};
  const evejsId = Number.isSafeInteger(f.evejsId) && f.evejsId > 0 ? f.evejsId : null;
  const reason = state === BINDING_STATE.LINKED ? null : reasonOf(f.reason);
  const info = stmts(tx).setState.run(state, evejsId, reason, at, row.bindingId, row.version);
  if (info.changes !== 1) return null;
  return { ...row, state, evejsId: evejsId !== null ? evejsId : row.evejsId, reason, updatedAt: at,
    version: row.version + 1 };
}

function reuseRowsInTx(tx, limit) {
  return stmts(tx).reuse.all(limit).map(rowOf);
}

function drainInTx(tx, bindingId, at) {
  return stmts(tx).drain.run(at, bindingId).changes;
}

function purgeInTx(tx, before, limit) {
  return stmts(tx).purge.run(before, limit).changes;
}

module.exports = { loadInTx, insertPendingInTx, setStateInTx, reuseRowsInTx, drainInTx, purgeInTx };
