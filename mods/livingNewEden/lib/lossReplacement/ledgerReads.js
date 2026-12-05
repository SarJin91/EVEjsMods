"use strict";

const { LOSS_DAYS_TABLE, LEDGER_FIELDS, MAX_ACTOR_LENGTH, ALL_HULLS } = require("./schema");

const SUMS = LEDGER_FIELDS.map(([key, column]) => `sum(${column}) AS ${column}`).join(", ");
const DEMAND_FIELDS = Object.freeze(["lost", "replaced", "downgraded", "rookie", "unpaid", "spentIsk"]);
const DEMAND_SUMS = LEDGER_FIELDS.filter(([key]) => DEMAND_FIELDS.includes(key))
  .map(([, column]) => `sum(${column}) AS ${column}`).join(", ");

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;
const invalid = (detail) => ({ ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail });
const txMissing = (tx) => !tx || typeof tx.prepare !== "function";

const perDb = new WeakMap();
function stmts(db) {
  let s = perDb.get(db);
  if (s) return s;
  const T = LOSS_DAYS_TABLE;
  s = {
    days: db.prepare(`SELECT day, actor, ${SUMS} FROM ${T} WHERE day >= ?
      GROUP BY day, actor ORDER BY day DESC, actor LIMIT ?`),
    regions: db.prepare(`SELECT region_id, ${SUMS} FROM ${T} WHERE day >= ?
      GROUP BY region_id ORDER BY sum(lost_isk) DESC, region_id LIMIT ?`),
    actor: db.prepare(`SELECT ${SUMS}, count(DISTINCT day) AS days FROM ${T} WHERE day >= ? AND actor = ?`),
    demand: db.prepare(`SELECT actor, region_id, hull, ${DEMAND_SUMS} FROM ${T}
      WHERE day >= ? AND (? IS NULL OR region_id = ?) AND hull <> ?
      GROUP BY actor, region_id, hull ORDER BY actor, region_id, hull LIMIT ?`),
    regionLoss: db.prepare(`SELECT region_id, sum(lost) AS lost, sum(lost_isk) AS lost_isk FROM ${T}
      WHERE day >= ? AND hull <> ? GROUP BY region_id ORDER BY region_id LIMIT ?`),
  };
  perDb.set(db, s);
  return s;
}

function sumsOf(row, fields) {
  const out = {};
  for (const [key, column] of LEDGER_FIELDS) {
    if (fields && !fields.includes(key)) continue;
    out[key] = Number(row[column]) || 0;
  }
  return out;
}

function dayTotalsInTx(tx, fromDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(fromDay)) return invalid("fromDay");
  if (!isLimit(limit)) return invalid("limit");
  const rows = stmts(tx).days.all(fromDay, limit)
    .map((r) => Object.freeze({ day: Number(r.day), actor: r.actor, ...sumsOf(r) }));
  return { ok: true, rows };
}

function topRegionsInTx(tx, fromDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(fromDay)) return invalid("fromDay");
  if (!isLimit(limit)) return invalid("limit");
  const rows = stmts(tx).regions.all(fromDay, limit)
    .map((r) => Object.freeze({ regionId: Number(r.region_id), ...sumsOf(r) }));
  return { ok: true, rows };
}

function actorTotalsInTx(tx, fromDay, actor) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(fromDay)) return invalid("fromDay");
  if (typeof actor !== "string" || actor.length < 1 || actor.length > MAX_ACTOR_LENGTH) return invalid("actor");
  const r = stmts(tx).actor.get(fromDay, actor);
  return { ok: true, totals: Object.freeze({ days: Number(r && r.days) || 0, ...sumsOf(r || {}) }) };
}

/**
 * Replacement demand per actor, region and hull; rows never contain the aggregate hull.
 * @returns {{ok:true, rows:Array<object>, truncated:boolean}|{ok:false, reason:string, detail:string}}
 */
function demandInTx(tx, fromDay, regionId, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(fromDay)) return invalid("fromDay");
  if (regionId !== null && !isAmount(regionId)) return invalid("regionId");
  if (!isLimit(limit)) return invalid("limit");
  const raw = stmts(tx).demand.all(fromDay, regionId, regionId, ALL_HULLS, limit + 1);
  const rows = raw.slice(0, limit).map((r) => Object.freeze({ actor: r.actor, regionId: Number(r.region_id),
    hull: r.hull, ...sumsOf(r, DEMAND_FIELDS) }));
  return { ok: true, rows, truncated: raw.length > limit };
}

/**
 * Hulls and ISK lost per region over every actor; rows never contain the aggregate hull.
 * @returns {{ok:true, rows:Array<{regionId:number, lost:number, lostIsk:number}>, truncated:boolean}
 *   |{ok:false, reason:string, detail:string}}
 */
function regionLossInTx(tx, fromDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(fromDay)) return invalid("fromDay");
  if (!isLimit(limit)) return invalid("limit");
  const raw = stmts(tx).regionLoss.all(fromDay, ALL_HULLS, limit + 1);
  const rows = raw.slice(0, limit).map((r) => Object.freeze({ regionId: Number(r.region_id),
    lost: Number(r.lost) || 0, lostIsk: Number(r.lost_isk) || 0 }));
  return { ok: true, rows, truncated: raw.length > limit };
}

module.exports = { dayTotalsInTx, topRegionsInTx, actorTotalsInTx, demandInTx, regionLossInTx, DEMAND_FIELDS };
