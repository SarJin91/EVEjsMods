"use strict";

const { toBind } = require("../../persistence/repository");
const S = require("./schema");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const FLOW_FIELDS = Object.freeze(["soldUnits", "soldIsk", "taxIsk", "shortUnits", "importIsk", "boughtUnits",
  "boughtIsk", "feeIsk"]);

const txMissing = (tx) => !tx || tx.inTransaction !== true;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0 && v <= S.MAX_ISK;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;
const invalid = (detail) => ({ ok: false, reason: "MARKET_INVALID_INPUT", detail });
const cache = new WeakMap();

function stmts(db) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    readState: db.prepare(`SELECT value FROM ${S.STATE_TABLE} WHERE key = ?`),
    writeState: db.prepare(`INSERT INTO ${S.STATE_TABLE} (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    addFlow: db.prepare(`INSERT INTO ${S.FLOW_TABLE} (day, region_id, faction_id, commodity, sold_units, sold_isk,
      tax_isk, short_units, import_isk, bought_units, bought_isk, fee_isk, updated_at, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(day, region_id, faction_id, commodity) DO UPDATE SET
        sold_units = min(sold_units + excluded.sold_units, 1000000000000000),
        sold_isk = min(sold_isk + excluded.sold_isk, 1000000000000000),
        tax_isk = min(tax_isk + excluded.tax_isk, 1000000000000000),
        short_units = min(short_units + excluded.short_units, 1000000000000000),
        import_isk = min(import_isk + excluded.import_isk, 1000000000000000),
        bought_units = min(bought_units + excluded.bought_units, 1000000000000000),
        bought_isk = min(bought_isk + excluded.bought_isk, 1000000000000000),
        fee_isk = min(fee_isk + excluded.fee_isk, 1000000000000000),
        updated_at = excluded.updated_at,
        version = version + 1`),
    listDay: db.prepare(`SELECT * FROM ${S.FLOW_TABLE} WHERE day = ?
      ORDER BY region_id, faction_id, commodity LIMIT ?`),
    flowDays: db.prepare(`SELECT day, commodity, sum(sold_units) AS sold_units, sum(sold_isk) AS sold_isk,
      sum(tax_isk) AS tax_isk, sum(short_units) AS short_units, sum(import_isk) AS import_isk,
      sum(bought_units) AS bought_units, sum(bought_isk) AS bought_isk, sum(fee_isk) AS fee_isk
      FROM ${S.FLOW_TABLE} WHERE day >= ? GROUP BY day, commodity ORDER BY day DESC, commodity LIMIT ?`),
    prune: db.prepare(`DELETE FROM ${S.FLOW_TABLE} WHERE (day, region_id, faction_id, commodity) IN (
      SELECT day, region_id, faction_id, commodity FROM ${S.FLOW_TABLE} WHERE day < ?
      ORDER BY day, region_id, faction_id, commodity LIMIT ?)`),
  };
  cache.set(db, s);
  return s;
}

const toFlow = (row) => Object.freeze({ day: row.day, regionId: row.region_id, factionId: row.faction_id,
  commodity: row.commodity, soldUnits: row.sold_units, soldIsk: row.sold_isk, taxIsk: row.tax_isk,
  shortUnits: row.short_units, importIsk: row.import_isk, boughtUnits: row.bought_units, boughtIsk: row.bought_isk,
  feeIsk: row.fee_isk, updatedAt: row.updated_at, version: row.version });

function readSeqInTx(tx) {
  if (txMissing(tx)) return TX_REQUIRED;
  const row = stmts(tx).readState.get(S.SEQ_KEY);
  return { ok: true, seq: row ? Number(row.value) : 0 };
}

function writeSeqInTx(tx, seq, at) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isCount(seq) || !isCount(at)) return invalid("seq/at");
  stmts(tx).writeState.run(S.SEQ_KEY, toBind(seq), toBind(at));
  return { ok: true };
}

function validFlow(f) {
  return f && isCount(f.day) && isCount(f.regionId) && isCount(f.factionId) && typeof f.commodity === "string"
    && f.commodity.length >= 1 && f.commodity.length <= S.MAX_COMMODITY_LENGTH
    && FLOW_FIELDS.every((k) => f[k] === undefined || isCount(f[k]));
}

function addFlowsInTx(tx, flows, at) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!Array.isArray(flows) || !isCount(at)) return invalid("flows/at");
  if (!flows.every(validFlow)) return invalid("flow");
  const s = stmts(tx);
  const n = (v) => toBind(v || 0);
  for (const f of flows) {
    s.addFlow.run(toBind(f.day), toBind(f.regionId), toBind(f.factionId), f.commodity, n(f.soldUnits), n(f.soldIsk),
      n(f.taxIsk), n(f.shortUnits), n(f.importIsk), n(f.boughtUnits), n(f.boughtIsk), n(f.feeIsk), toBind(at));
  }
  return { ok: true, rows: flows.length };
}

function listDayInTx(tx, day, limit) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isCount(day) || !isLimit(limit)) return invalid("day/limit");
  return { ok: true, flows: stmts(tx).listDay.all(toBind(day), toBind(limit)).map(toFlow) };
}

function flowDaysInTx(tx, fromDay, limit) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isCount(fromDay) || !isLimit(limit)) return invalid("fromDay/limit");
  const num = (v) => Number(v) || 0;
  const rows = stmts(tx).flowDays.all(toBind(fromDay), toBind(limit)).map((r) => Object.freeze({ day: num(r.day),
    commodity: r.commodity, soldUnits: num(r.sold_units), soldIsk: num(r.sold_isk), taxIsk: num(r.tax_isk),
    shortUnits: num(r.short_units), importIsk: num(r.import_isk), boughtUnits: num(r.bought_units),
    boughtIsk: num(r.bought_isk), feeIsk: num(r.fee_isk) }));
  return { ok: true, rows };
}

function pruneInTx(tx, beforeDay, limit) {
  if (txMissing(tx)) return TX_REQUIRED;
  if (!isCount(beforeDay) || !isLimit(limit)) return invalid("beforeDay/limit");
  const info = stmts(tx).prune.run(toBind(beforeDay), toBind(limit));
  return { ok: true, deleted: Number(info.changes) };
}

module.exports = { readSeqInTx, writeSeqInTx, addFlowsInTx, listDayInTx, flowDaysInTx, pruneInTx, FLOW_FIELDS };
