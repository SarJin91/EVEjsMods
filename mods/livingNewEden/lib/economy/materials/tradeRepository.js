"use strict";

const { toBind, stateListSql } = require("../../persistence/repository");
const { TRADE_TABLE, TRADE_STATES, TRADE_OPEN_STATES } = require("./schema");

const AGGREGATE = "material_trade";
const EVENT_AGREED = "MATERIAL_TRADE_AGREED";
const EVENT_TRANSITION = "MATERIAL_TRADE_TRANSITION";
const OPEN_LIT = stateListSql(TRADE_OPEN_STATES, TRADE_STATES);
const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const EDGES = Object.freeze({
  AGREED: Object.freeze(["SHIPPING", "CANCELLED"]),
  SHIPPING: Object.freeze(["SHIPPING", "DELIVERED", "LOST", "CANCELLED"]),
});
const MAX_LIST = 256;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isText = (v) => typeof v === "string" && v.length >= 1 && v.length <= 160;
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const invalid = (detail) => ({ ok: false, reason: "TRADE_INVALID_INPUT", detail });

const COLS = "trade_id, idempotency_key, buyer_faction_id, seller_faction_id, item_kind, item_key, quantity, "
  + "unit_price_milli, premium_permille, price_isk, source_station_id, dest_station_id, convoy_id, state, "
  + "delivered_units, settled_isk, created_at, ended_at, end_reason, version";

function rowOf(r) {
  if (!r) return null;
  return Object.freeze({ tradeId: r.trade_id, idempotencyKey: r.idempotency_key,
    buyerFactionId: Number(r.buyer_faction_id), sellerFactionId: Number(r.seller_faction_id),
    itemKind: r.item_kind, itemKey: r.item_key, quantity: Number(r.quantity),
    unitPriceMilli: Number(r.unit_price_milli), premiumPermille: Number(r.premium_permille),
    priceIsk: Number(r.price_isk), sourceStationId: r.source_station_id, destStationId: r.dest_station_id,
    convoyId: r.convoy_id === null ? null : r.convoy_id, state: r.state,
    deliveredUnits: Number(r.delivered_units), settledIsk: Number(r.settled_isk), createdAt: Number(r.created_at),
    endedAt: r.ended_at === null ? null : Number(r.ended_at), endReason: r.end_reason, version: Number(r.version) });
}

function createTradeRepository(deps) {
  const journal = deps.journal;
  const perDb = new WeakMap();

  function stmts(db) {
    let s = perDb.get(db);
    if (!s) {
      s = {
        insert: db.prepare(`INSERT INTO ${TRADE_TABLE} (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, `
          + "'AGREED', 0, 0, ?, NULL, NULL, 1)"),
        byId: db.prepare(`SELECT ${COLS} FROM ${TRADE_TABLE} WHERE trade_id = ?`),
        byKey: db.prepare(`SELECT ${COLS} FROM ${TRADE_TABLE} WHERE idempotency_key = ?`),
        byConvoy: db.prepare(`SELECT ${COLS} FROM ${TRADE_TABLE} WHERE convoy_id = ?`),
        openOf: db.prepare(`SELECT ${COLS} FROM ${TRADE_TABLE} WHERE state IN ${OPEN_LIT}
          AND (buyer_faction_id = ? OR seller_faction_id = ?) ORDER BY created_at, trade_id LIMIT ?`),
        recent: db.prepare(`SELECT ${COLS} FROM ${TRADE_TABLE} ORDER BY rowid DESC LIMIT ?`),
        countBuyer: db.prepare(`SELECT COUNT(*) AS n FROM ${TRADE_TABLE} WHERE buyer_faction_id = ?
          AND state IN ${OPEN_LIT}`),
        countSeller: db.prepare(`SELECT COUNT(*) AS n FROM ${TRADE_TABLE} WHERE seller_faction_id = ?
          AND state IN ${OPEN_LIT}`),
        openPair: db.prepare(`SELECT trade_id FROM ${TRADE_TABLE} WHERE buyer_faction_id = ?
          AND seller_faction_id = ? AND item_key = ? AND state IN ${OPEN_LIT}`),
        update: db.prepare(`UPDATE ${TRADE_TABLE} SET state = ?, convoy_id = COALESCE(?, convoy_id),
          delivered_units = COALESCE(?, delivered_units), settled_isk = COALESCE(?, settled_isk),
          ended_at = COALESCE(?, ended_at), end_reason = COALESCE(?, end_reason), version = version + 1
          WHERE trade_id = ? AND version = ?`),
      };
      perDb.set(db, s);
    }
    return s;
  }

  function getTrade(tx, tradeId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(tradeId)) return invalid("tradeId");
    return { ok: true, trade: rowOf(stmts(tx).byId.get(tradeId)) };
  }

  function getByKey(tx, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(key)) return invalid("key");
    return { ok: true, trade: rowOf(stmts(tx).byKey.get(key)) };
  }

  function getByConvoy(tx, convoyId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(convoyId)) return invalid("convoyId");
    return { ok: true, trade: rowOf(stmts(tx).byConvoy.get(convoyId)) };
  }

  function listOpenOf(tx, factionId, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(factionId) || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST) {
      return invalid("listOpenOf");
    }
    const f = toBind(factionId);
    return { ok: true, trades: stmts(tx).openOf.all(f, f, limit).map(rowOf) };
  }

  function listRecent(tx, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST) return invalid("listRecent");
    return { ok: true, trades: stmts(tx).recent.all(limit).map(rowOf) };
  }

  function countOpen(tx, factionId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(factionId)) return invalid("factionId");
    const s = stmts(tx);
    return { ok: true, asBuyer: Number(s.countBuyer.get(toBind(factionId)).n),
      asSeller: Number(s.countSeller.get(toBind(factionId)).n) };
  }

  function insertTrade(tx, spec, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!spec || !isText(spec.tradeId) || !isText(key) || !isId(spec.buyerFactionId) || !isId(spec.sellerFactionId)
      || spec.buyerFactionId === spec.sellerFactionId || !isText(spec.itemKind) || !isText(spec.itemKey)
      || !isId(spec.quantity) || !isId(spec.unitPriceMilli) || !isCount(spec.premiumPermille)
      || !isCount(spec.priceIsk) || !isText(spec.sourceStationId) || !isText(spec.destStationId)
      || !isTime(spec.at)) {
      return invalid("spec");
    }
    const r = journal.applyOnce(tx, { key, aggregate: { type: AGGREGATE, id: spec.tradeId }, eventType: EVENT_AGREED,
      payload: { tradeId: spec.tradeId, buyerFactionId: spec.buyerFactionId, sellerFactionId: spec.sellerFactionId,
        itemKey: spec.itemKey, quantity: spec.quantity, priceIsk: spec.priceIsk } }, (db) => {
      const s = stmts(db);
      if (s.openPair.get(toBind(spec.buyerFactionId), toBind(spec.sellerFactionId), spec.itemKey)) {
        return { ok: false, reason: "TRADE_PAIR_OPEN" };
      }
      s.insert.run(spec.tradeId, key, toBind(spec.buyerFactionId), toBind(spec.sellerFactionId), spec.itemKind,
        spec.itemKey, toBind(spec.quantity), toBind(spec.unitPriceMilli), toBind(spec.premiumPermille),
        toBind(spec.priceIsk), spec.sourceStationId, spec.destStationId, toBind(spec.at));
      return { ok: true };
    });
    if (!r.ok) return r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r;
    return { ok: true, duplicate: r.duplicate === true };
  }

  function transition(tx, change, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!change || !isText(change.tradeId) || !isText(key) || !Number.isSafeInteger(change.expectedVersion)) {
      return invalid("change");
    }
    const allowed = EDGES[change.from];
    if (!allowed || !allowed.includes(change.to)) return { ok: false, reason: "TRADE_TRANSITION_INVALID",
      detail: `${change.from}->${change.to}` };
    const p = change.patch || {};
    if ((p.convoyId !== undefined && !isText(p.convoyId)) || (p.deliveredUnits !== undefined && !isCount(p.deliveredUnits))
      || (p.settledIsk !== undefined && !isCount(p.settledIsk)) || (p.endedAt !== undefined && !isTime(p.endedAt))
      || (p.endReason !== undefined && !(typeof p.endReason === "string" && p.endReason.length >= 1
        && p.endReason.length <= 32))) {
      return invalid("patch");
    }
    const r = journal.applyOnce(tx, { key, aggregate: { type: AGGREGATE, id: change.tradeId },
      eventType: EVENT_TRANSITION, payload: { tradeId: change.tradeId, from: change.from, to: change.to } }, (db) => {
      const s = stmts(db);
      const cur = rowOf(s.byId.get(change.tradeId));
      if (!cur || cur.state !== change.from || cur.version !== change.expectedVersion) {
        return { ok: false, reason: "VERSION_CONFLICT", tradeId: change.tradeId };
      }
      s.update.run(change.to, p.convoyId === undefined ? null : p.convoyId,
        p.deliveredUnits === undefined ? null : toBind(p.deliveredUnits),
        p.settledIsk === undefined ? null : toBind(p.settledIsk), p.endedAt === undefined ? null : toBind(p.endedAt),
        p.endReason === undefined ? null : p.endReason, change.tradeId, toBind(change.expectedVersion));
      return { ok: true };
    });
    if (!r.ok) return r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r;
    return { ok: true, duplicate: r.duplicate === true };
  }

  return Object.freeze({ getTrade, getByKey, getByConvoy, listOpenOf, listRecent, countOpen, insertTrade,
    transition });
}

module.exports = { createTradeRepository, TRADE_AGGREGATE: AGGREGATE, TRADE_LIST_MAX: MAX_LIST };
