"use strict";

const { INDEX_TABLE, DAYS_TABLE, NEWS_TABLE, NEWS_KINDS, MAX_PERMILLE } = require("./schema");
const { MAX_COMMODITY_LENGTH } = require("./catalog");

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;
const isPermille = (v) => Number.isSafeInteger(v) && v >= 1 && v <= MAX_PERMILLE;
const isCommodityText = (v) => typeof v === "string" && v.length >= 1 && v.length <= MAX_COMMODITY_LENGTH;
const invalid = (detail) => ({ ok: false, reason: "PRICES_INVALID_INPUT", detail });
const txMissing = (tx) => !tx || typeof tx.prepare !== "function";

const INDEX_COLUMNS = "region_id, commodity, index_permille, target_permille, supply_permille, demand_permille, "
  + "war_permille, pass_bucket, updated_at, version";
const NEWS_COLUMNS = "fact_key, region_id, commodity, day, kind, from_permille, to_permille, delta_permille, at";
const MAX_FACT_KEY = 120;

const perDb = new WeakMap();
function stmts(db) {
  let s = perDb.get(db);
  if (s) return s;
  const I = INDEX_TABLE;
  const D = DAYS_TABLE;
  const N = NEWS_TABLE;
  s = {
    one: db.prepare(`SELECT ${INDEX_COLUMNS} FROM ${I} WHERE region_id = ? AND commodity = ?`),
    newsLast: db.prepare(`SELECT MAX(day) AS day FROM ${N} WHERE region_id = ? AND commodity = ?`),
    newsHas: db.prepare(`SELECT 1 AS hit FROM ${N} WHERE fact_key = ?`),
    newsInsert: db.prepare(`INSERT INTO ${N} (${NEWS_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (fact_key) DO NOTHING`),
    newsAfter: db.prepare(`SELECT seq, ${NEWS_COLUMNS} FROM ${N} WHERE seq > ? AND at >= ? ORDER BY seq LIMIT ?`),
    newsRecent: db.prepare(`SELECT seq, ${NEWS_COLUMNS} FROM ${N} ORDER BY seq DESC LIMIT ?`),
    newsPrune: db.prepare(`DELETE FROM ${N} WHERE seq IN (SELECT seq FROM ${N} WHERE day < ? ORDER BY seq LIMIT ?)`),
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
      updated_at = excluded.updated_at, version = ${D}.version + 1
      RETURNING open_permille, close_permille`),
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
  const row = stmts(tx).day.get(move.day, move.regionId, move.commodity, move.from, move.to,
    Math.min(move.from, move.to), Math.max(move.from, move.to), at);
  return { ok: true, open: row.open_permille, close: row.close_permille };
}

const toNewsRow = (r) => Object.freeze({ seq: r.seq, factKey: r.fact_key, regionId: r.region_id,
  commodity: r.commodity, day: r.day, kind: r.kind, fromPermille: r.from_permille, toPermille: r.to_permille,
  deltaPermille: r.delta_permille, at: r.at });

function indexRowInTx(tx, regionId, commodity) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(regionId)) return invalid("regionId");
  if (!isCommodityText(commodity)) return invalid("commodity");
  const r = stmts(tx).one.get(regionId, commodity);
  return { ok: true, row: r ? toIndexRow(r) : null };
}

function newsLastDayInTx(tx, regionId, commodity) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(regionId)) return invalid("regionId");
  if (!isCommodityText(commodity)) return invalid("commodity");
  const r = stmts(tx).newsLast.get(regionId, commodity);
  return { ok: true, day: r && Number.isSafeInteger(r.day) ? r.day : null };
}

function newsExistsInTx(tx, factKey) {
  if (txMissing(tx)) return invalid("tx");
  if (typeof factKey !== "string" || factKey.length < 1 || factKey.length > MAX_FACT_KEY) return invalid("factKey");
  return { ok: true, exists: stmts(tx).newsHas.get(factKey) !== undefined };
}

function insertNewsInTx(tx, fact) {
  if (txMissing(tx)) return invalid("tx");
  const f = fact || {};
  if (typeof f.factKey !== "string" || f.factKey.length < 1 || f.factKey.length > MAX_FACT_KEY) {
    return invalid("factKey");
  }
  if (!isAmount(f.regionId) || !isCommodityText(f.commodity) || !isAmount(f.day) || !NEWS_KINDS.includes(f.kind)) {
    return invalid("fact");
  }
  if (!isPermille(f.fromPermille) || !isPermille(f.toPermille) || !Number.isSafeInteger(f.deltaPermille)
    || !isAmount(f.at)) {
    return invalid("fact.permille");
  }
  const info = stmts(tx).newsInsert.run(f.factKey, f.regionId, f.commodity, f.day, f.kind, f.fromPermille,
    f.toPermille, f.deltaPermille, f.at);
  return { ok: true, inserted: Number(info.changes) === 1 };
}

function newsAfterInTx(tx, afterSeq, minAt, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isAmount(afterSeq) || !isAmount(minAt)) return invalid("afterSeq/minAt");
  if (!isLimit(limit)) return invalid("limit");
  return { ok: true, rows: stmts(tx).newsAfter.all(afterSeq, minAt, limit).map(toNewsRow) };
}

function recentNewsInTx(tx, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!isLimit(limit)) return invalid("limit");
  return { ok: true, rows: stmts(tx).newsRecent.all(limit).map(toNewsRow) };
}

function pruneNewsInTx(tx, beforeDay, limit) {
  if (txMissing(tx)) return invalid("tx");
  if (!Number.isSafeInteger(beforeDay)) return invalid("beforeDay");
  if (!isLimit(limit)) return invalid("limit");
  return { ok: true, deleted: Number(stmts(tx).newsPrune.run(beforeDay, limit).changes) || 0 };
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
  moversInTx, indexRowInTx, newsLastDayInTx, newsExistsInTx, insertNewsInTx, newsAfterInTx, recentNewsInTx, pruneNewsInTx };
