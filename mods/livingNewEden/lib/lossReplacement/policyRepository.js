"use strict";

const { POLICIES_TABLE, POLICY_STATE, MAX_POOL_LENGTH } = require("./schema");

const MAX_FLEET_ID_LENGTH = 64;

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const invalid = (detail) => ({ ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail });
const txMissing = (tx) => !tx || typeof tx.prepare !== "function";
const isText = (v, max) => typeof v === "string" && v.length >= 1 && v.length <= max;

const perDb = new WeakMap();
function stmts(db) {
  let s = perDb.get(db);
  if (s) return s;
  const T = POLICIES_TABLE;
  const CLOSED = POLICY_STATE.CLOSED;
  s = {
    insert: db.prepare(`INSERT INTO ${T} (fleet_id, pool, holder_id, ships, cover_isk, premium_isk, paid_isk, state,
      created_at, closed_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, 0, '${POLICY_STATE.ACTIVE}', ?, 0, ?, 1)`),
    byFleet: db.prepare(`SELECT fleet_id, pool, holder_id, ships, cover_isk, premium_isk, paid_isk, state, created_at,
      closed_at, version FROM ${T} WHERE fleet_id = ?`),
    pay: db.prepare(`UPDATE ${T} SET paid_isk = ?, state = ?, closed_at = ?, updated_at = ?, version = version + 1
      WHERE fleet_id = ? AND version = ? AND state = '${POLICY_STATE.ACTIVE}'`),
    closedSinceLast: db.prepare(`SELECT EXISTS (SELECT 1 FROM ${T} WHERE pool = ? AND holder_id = ?
      AND state = '${CLOSED}' AND closed_at >= (SELECT coalesce(max(created_at), 0) FROM ${T}
        WHERE pool = ? AND holder_id = ?)) AS hit`),
    prune: db.prepare(`DELETE FROM ${T} WHERE rowid IN (SELECT rowid FROM ${T} WHERE state = '${CLOSED}'
      AND closed_at < ? ORDER BY closed_at LIMIT ?)`),
  };
  perDb.set(db, s);
  return s;
}

function toPolicy(row) {
  return Object.freeze({ fleetId: row.fleet_id, pool: row.pool, holderId: Number(row.holder_id),
    ships: Number(row.ships), coverIsk: Number(row.cover_isk), premiumIsk: Number(row.premium_isk),
    paidIsk: Number(row.paid_isk), state: row.state, createdAt: Number(row.created_at),
    closedAt: Number(row.closed_at), version: Number(row.version) });
}

function createPolicyInTx(tx, spec) {
  if (txMissing(tx)) return invalid("tx");
  const p = spec || {};
  if (!isText(p.fleetId, MAX_FLEET_ID_LENGTH)) return invalid("fleetId");
  if (!isText(p.pool, MAX_POOL_LENGTH)) return invalid("pool");
  if (!isId(p.holderId)) return invalid("holderId");
  if (!isId(p.ships)) return invalid("ships");
  for (const key of ["coverIsk", "premiumIsk", "at"]) {
    if (!isAmount(p[key])) return invalid(key);
  }
  const s = stmts(tx);
  s.insert.run(p.fleetId, p.pool, p.holderId, p.ships, p.coverIsk, p.premiumIsk, p.at, p.at);
  return { ok: true, policy: toPolicy(s.byFleet.get(p.fleetId)) };
}

function getPolicyInTx(tx, fleetId) {
  if (txMissing(tx)) return invalid("tx");
  if (!isText(fleetId, MAX_FLEET_ID_LENGTH)) return invalid("fleetId");
  const row = stmts(tx).byFleet.get(fleetId);
  return { ok: true, policy: row ? toPolicy(row) : null };
}

function payPolicyInTx(tx, change) {
  if (txMissing(tx)) return invalid("tx");
  const c = change || {};
  if (!isText(c.fleetId, MAX_FLEET_ID_LENGTH)) return invalid("fleetId");
  if (!isId(c.expectedVersion)) return invalid("expectedVersion");
  if (!isAmount(c.paidIsk) || !isAmount(c.at)) return invalid("paidIsk/at");
  if (typeof c.close !== "boolean") return invalid("close");
  const s = stmts(tx);
  const info = s.pay.run(c.paidIsk, c.close ? POLICY_STATE.CLOSED : POLICY_STATE.ACTIVE, c.close ? c.at : 0, c.at,
    c.fleetId, c.expectedVersion);
  if (Number(info.changes) !== 1) return { ok: false, reason: "VERSION_CONFLICT", detail: c.fleetId };
  return { ok: true, policy: toPolicy(s.byFleet.get(c.fleetId)) };
}

function closedSinceLastPolicyInTx(tx, pool, holderId) {
  if (txMissing(tx)) return invalid("tx");
  if (!isText(pool, MAX_POOL_LENGTH)) return invalid("pool");
  if (!isId(holderId)) return invalid("holderId");
  const row = stmts(tx).closedSinceLast.get(pool, holderId, pool, holderId);
  return { ok: true, closed: Boolean(row && Number(row.hit) === 1) };
}

function pruneClosedInTx(tx, beforeAt, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!Number.isSafeInteger(beforeAt)) return invalid("beforeAt");
  if (!isId(limit)) return invalid("limit");
  if (beforeAt <= 0) return { ok: true, deleted: 0 };
  const info = stmts(tx).prune.run(beforeAt, limit);
  return { ok: true, deleted: Number(info.changes) };
}

module.exports = { createPolicyInTx, getPolicyInTx, payPolicyInTx, closedSinceLastPolicyInTx, pruneClosedInTx };
