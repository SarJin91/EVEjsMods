"use strict";

const { INDEX_TABLE, DAYS_TABLE, MAX_PERMILLE } = require("./schema");
const { MAX_COMMODITY_LENGTH } = require("./catalog");

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;
const isPermille = (v) => Number.isSafeInteger(v) && v >= 1 && v <= MAX_PERMILLE;
const isCommodityText = (v) => typeof v === "string" && v.length >= 1 && v.length <= MAX_COMMODITY_LENGTH;
const invalid = (detail) => ({ ok: false, reason: "PRICES_INVALID_INPUT", detail });
const txMissing = (tx) => !tx || typeof tx.prepare !== "function";

const INDEX_COLUMNS = "region_id, commodity, index_permille, target_permille, supply_permille, demand_permille, "
  + "war_permille, pass_bucket, updated_at, version";

const perDb = new WeakMap();
function stmts(db) {
  let s = perDb.get(db);
  if (s) return s;
  const I = INDEX_TABLE;
  const D = DAYS_TABLE;
  s = {
    all: db.prepare(`SELECT region_id, commodity, index_permille FROM ${I} ORDER BY region_id, commodity LIMIT ?`),
    region: db.prepare(`SELECT ${INDEX_COLUMNS} FROM ${I} WHERE region_id = ? ORDER BY commodity LIMIT ?`),
    upsert: db.prepare(`INSERT INTO ${I} (${INDEX_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT (region_id, commodity) DO UPDATE SET index_permille = excluded.index_permille,
      target_permille = excluded.target_permille, supply_permille = excluded.supply_permille,
      demand_permille = excluded.demand_permille, war_permille = excluded.war_permille,
      pass_bucket = excluded.pass_bucket, updated_at = excluded.updated_at, version = ${I}.version + 1`),
    day: db.prepare(`INSERT INTO ${D} (day, region_id, commodity, open_permille, close_permille, low_permille,
      high_permille, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT (day, region_id, commodity) DO UPDATE SET close_permille = excluded.close_permille,
      low_permille = min(${D}.low_permille, excluded.close_permille),
      high_permille = max(${D}.high_permille, excluded.close_permille),
      updated_at = excluded.updated_at, version = ${D}.version + 1`),
    prune: db.prepare(`DELETE FROM ${D} WHERE (day, region_id, commodity) IN
      (SELECT day, region_id, commodity FROM ${D} WHERE day < ? ORDER BY day LIMIT ?)`),
    history: db.prepare(`SELECT day, open_permille, close_permille, low_permille, high_permille FROM ${D}
      WHERE region_id = ? AND commodity = ? AND day >= ? ORDER BY day LIMIT ?`),
    movers: db.prepare(`SELECT region_id, commodity,
      (SELECT f.open_permille FROM ${D} f WHERE f.region_id = d.region_id AND f.commodity = d.commodity
        AND f.day >= ? ORDER BY f.day LIMIT 1) AS from_permille,
      (SELECT t.close_permille FROM ${D} t WHERE t.region_id = d.region_id AND t.commodity = d.commodity
        AND t.day >= ? ORDER BY t.day DESC LIMIT 1) AS to_permille
      FROM ${D} d WHERE d.day >= ? GROUP BY region_id, commodity
      ORDER BY abs(to_permille - from_permille) DESC, region_id, commodity LIMIT ?`),
  };
  perDb.set(db, s);
  return s;
}

const toIndexRow = (r) => Object.freeze({ regionId: r.region_id, commodity: r.commodity,
  indexPermille: r.index_permille, targetPermille: r.target_permille, supplyPermille: r.supply_permille,
  demandPermille: r.demand_permille, warPermille: r.war_permille, passBucket: r.pass_bucket,
  updatedAt: r.updated_at, version: r.version });

function listAllInTx(tx, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isLimit(limit)) return invalid("limit");
  const raw = stmts(tx).all.all(limit + 1);
  const rows = raw.slice(0, limit).map((r) => Object.freeze({ regionId: r.region_id, commodity: r.commodity,
    indexPermille: r.index_permille }));
  return { ok: true, rows, truncated: raw.length > limit };
}

function listRegionInTx(tx, regionId, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(regionId)) return invalid("regionId");
  if (!isLimit(limit)) return invalid("limit");
  return { ok: true, rows: stmts(tx).region.all(regionId, limit).map(toIndexRow) };
}

function upsertIndexInTx(tx, row, at) {
  if (txMissing(tx)) return invalid("tx");
  if (!row || !isAmount(row.regionId) || !isCommodityText(row.commodity)) return invalid("row");
  if (!isPermille(row.indexPermille) || !isPermille(row.targetPermille)) return invalid("row.permille");
  if (!Number.isSafeInteger(row.supplyPermille) || !isAmount(row.demandPermille) || !isAmount(row.warPermille)) {
    return invalid("row.signals");
  }
  if (!isAmount(row.passBucket) || !isAmount(at)) return invalid("row.passBucket");
  stmts(tx).upsert.run(row.regionId, row.commodity, row.indexPermille, row.targetPermille, row.supplyPermille,
    row.demandPermille, row.warPermille, row.passBucket, at);
  return { ok: true };
}

function upsertDayInTx(tx, move, at) {
  if (txMissing(tx)) return invalid("tx");
  if (!move || !isAmount(move.day) || !isAmount(move.regionId) || !isCommodityText(move.commodity)) {
    return invalid("move");
  }
  if (!isPermille(move.from) || !isPermille(move.to) || !isAmount(at)) return invalid("move.permille");
  stmts(tx).day.run(move.day, move.regionId, move.commodity, move.from, move.to, Math.min(move.from, move.to),
    Math.max(move.from, move.to), at);
  return { ok: true };
}

function pruneDaysInTx(tx, beforeDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!Number.isSafeInteger(beforeDay)) return invalid("beforeDay");
  if (!isLimit(limit)) return invalid("limit");
  return { ok: true, deleted: Number(stmts(tx).prune.run(beforeDay, limit).changes) || 0 };
}

function historyInTx(tx, regionId, commodity, fromDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(regionId)) return invalid("regionId");
  if (!isCommodityText(commodity)) return invalid("commodity");
  if (!isAmount(fromDay)) return invalid("fromDay");
  if (!isLimit(limit)) return invalid("limit");
  const rows = stmts(tx).history.all(regionId, commodity, fromDay, limit).map((r) => Object.freeze({ day: r.day,
    open: r.open_permille, close: r.close_permille, low: r.low_permille, high: r.high_permille }));
  return { ok: true, rows };
}

function moversInTx(tx, fromDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(fromDay)) return invalid("fromDay");
  if (!isLimit(limit)) return invalid("limit");
  const rows = stmts(tx).movers.all(fromDay, fromDay, fromDay, limit).map((r) => Object.freeze({
    regionId: r.region_id, commodity: r.commodity, fromPermille: r.from_permille, toPermille: r.to_permille,
    deltaPermille: r.to_permille - r.from_permille }));
  return { ok: true, rows };
}

module.exports = { listAllInTx, listRegionInTx, upsertIndexInTx, upsertDayInTx, pruneDaysInTx, historyInTx,
  moversInTx };
