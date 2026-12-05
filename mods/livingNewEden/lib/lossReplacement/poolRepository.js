"use strict";

const { POOLS_TABLE, MAX_ISK, MAX_POOL_LENGTH } = require("./schema");

const DELTA_KEYS = Object.freeze(["premiums", "burned", "payouts", "unpaid"]);

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const invalid = (detail) => ({ ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail });
const isPoolName = (v) => typeof v === "string" && v.length >= 1 && v.length <= MAX_POOL_LENGTH;
const txMissing = (tx) => !tx || typeof tx.prepare !== "function";

const perDb = new WeakMap();
function stmts(db) {
  let s = perDb.get(db);
  if (s) return s;
  s = {
    byPool: db.prepare(`SELECT pool, balance, premiums_total, burned_total, payouts_total, unpaid_total, version
      FROM ${POOLS_TABLE} WHERE pool = ?`),
    insert: db.prepare(`INSERT INTO ${POOLS_TABLE} (pool, balance, premiums_total, burned_total, payouts_total,
      unpaid_total, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`),
    update: db.prepare(`UPDATE ${POOLS_TABLE} SET balance = ?, premiums_total = ?, burned_total = ?,
      payouts_total = ?, unpaid_total = ?, updated_at = ?, version = version + 1 WHERE pool = ? AND version = ?`),
  };
  perDb.set(db, s);
  return s;
}

function toPool(row) {
  return Object.freeze({ pool: row.pool, balance: Number(row.balance), premiums: Number(row.premiums_total),
    burned: Number(row.burned_total), payouts: Number(row.payouts_total), unpaid: Number(row.unpaid_total),
    version: Number(row.version) });
}

function readPoolInTx(tx, pool) {
  if (txMissing(tx)) return invalid("tx");
  if (!isPoolName(pool)) return invalid("pool");
  const row = stmts(tx).byPool.get(pool);
  return { ok: true, pool: row ? toPool(row) : null };
}

function checkDelta(delta) {
  if (!delta || typeof delta !== "object" || Array.isArray(delta)) return invalid("delta");
  for (const key of Object.keys(delta)) {
    if (!DELTA_KEYS.includes(key)) return invalid(`delta.${key}`);
  }
  const out = {};
  for (const key of DELTA_KEYS) {
    const v = delta[key] === undefined ? 0 : delta[key];
    if (!isAmount(v)) return invalid(`delta.${key}`);
    out[key] = v;
  }
  return { ok: true, delta: out };
}

function applyPoolDeltaInTx(tx, pool, delta, at, expectedVersion) {
  if (txMissing(tx)) return invalid("tx");
  if (!isPoolName(pool)) return invalid("pool");
  const checked = checkDelta(delta);
  if (!checked.ok) return checked;
  if (!isAmount(at)) return invalid("at");
  if (expectedVersion !== null && expectedVersion !== undefined && !isAmount(expectedVersion)) {
    return invalid("expectedVersion");
  }
  const d = checked.delta;
  const s = stmts(tx);
  const row = s.byPool.get(pool);
  const cur = row ? toPool(row) : { balance: 0, premiums: 0, burned: 0, payouts: 0, unpaid: 0, version: 0 };
  if (expectedVersion !== null && expectedVersion !== undefined && expectedVersion !== cur.version) {
    return { ok: false, reason: "VERSION_CONFLICT", detail: `expected ${expectedVersion}, actual ${cur.version}` };
  }
  const premiums = cur.premiums + d.premiums;
  const burned = cur.burned + d.burned;
  const payouts = cur.payouts + d.payouts;
  const unpaid = cur.unpaid + d.unpaid;
  if ([premiums, burned, payouts, unpaid].some((v) => v > MAX_ISK)) {
    return { ok: false, reason: "POOL_OVERFLOW", detail: pool };
  }
  const balance = premiums - burned - payouts;
  if (balance < 0) return { ok: false, reason: "POOL_SHORT", detail: `${pool} balance ${cur.balance}` };
  if (!row) {
    s.insert.run(pool, balance, premiums, burned, payouts, unpaid, at);
    return { ok: true, balance, version: 1 };
  }
  const info = s.update.run(balance, premiums, burned, payouts, unpaid, at, pool, cur.version);
  if (Number(info.changes) !== 1) {
    return { ok: false, reason: "VERSION_CONFLICT", detail: `expected ${cur.version}` };
  }
  return { ok: true, balance, version: cur.version + 1 };
}

module.exports = { readPoolInTx, applyPoolDeltaInTx, DELTA_KEYS };
