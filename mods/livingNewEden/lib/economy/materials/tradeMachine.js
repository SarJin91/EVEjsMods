"use strict";

const { createTradeRepository } = require("./tradeRepository");

const SAVEPOINT_ABORT = Symbol("material-trade-savepoint-abort");
const SHIP_KEY_RE = /^mtrade:(.+):ship$/;
const TREASURY_READY = "ready";
const END_DELIVERED = "DELIVERED";
const END_RETURNED = "RETURNED";
const END_LOST = "LOST";
const END_ABORTED = "ABORTED";
const FINAL_STATE_OF = Object.freeze({ [END_DELIVERED]: "DELIVERED", [END_RETURNED]: "CANCELLED", [END_LOST]: "LOST",
  [END_ABORTED]: "CANCELLED" });
const TREASURY_OFF = Object.freeze({ ok: false, reason: "TREASURY_OFF" });

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isText = (v) => typeof v === "string" && v.length >= 1;

const tradeIdOf = (buyer, seller, itemKey, bucket) => `${buyer}.${seller}.${itemKey}.${bucket}`;
const agreementKeyOf = (buyer, seller, itemKey, bucket) => `mtrade:${buyer}:${seller}:${itemKey}:${bucket}`;
const shipKeyOf = (tradeId) => `mtrade:${tradeId}:ship`;

function tradeIdOfShipKey(key) {
  const m = typeof key === "string" ? SHIP_KEY_RE.exec(key) : null;
  return m ? m[1] : null;
}

function cargoFits(cargo, t) {
  const items = cargo && Array.isArray(cargo.items) ? cargo.items : null;
  if (!items || items.length !== 1 || cargo.sourceStationId !== t.sourceStationId
    || cargo.destStationId !== t.destStationId) return false;
  const it = items[0];
  return Boolean(it) && it.itemKind === t.itemKind && it.itemKey === t.itemKey && isId(it.quantity)
    && it.quantity <= t.quantity;
}

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createTradeMachine(deps) {
  const repository = createTradeRepository({ journal: deps.journal });
  const savepoints = new WeakMap();

  function inSavepoint(tx, fn) {
    let run = savepoints.get(tx);
    if (!run) {
      run = tx.transaction((body, holder) => {
        const r = body();
        if (!r || r.ok !== true) {
          holder.refusal = r || { ok: false, reason: "TRADE_FAILED" };
          throw SAVEPOINT_ABORT;
        }
        return r;
      });
      savepoints.set(tx, run);
    }
    const holder = { refusal: null };
    try {
      return run(fn, holder);
    } catch (err) {
      if (err === SAVEPOINT_ABORT && tx.inTransaction === true) return holder.refusal;
      throw err;
    }
  }

  function treasuryNow() {
    const t = typeof deps.getTreasury === "function" ? call(deps.getTreasury, null) : null;
    return t && typeof t.settleMarketInTx === "function" && typeof t.readMarketAccountInDb === "function" ? t : null;
  }

  function readyTreasury(tx, factionId, at) {
    const t = treasuryNow();
    if (!t) return null;
    const a = call(() => t.readMarketAccountInDb(tx, factionId, at), null);
    return a && a.ok === true && a.mode === TREASURY_READY ? t : null;
  }

  function credit(tx, treasury, factionId, isk, at, key) {
    if (!(isk > 0)) return { ok: true };
    const r = treasury.settleMarketInTx(tx, { factionId, salesIsk: isk, buysIsk: 0, at }, key);
    if (!r || r.ok !== true) return { ...(r || { ok: false, reason: "TREASURY_SETTLE_FAILED" }), stage: key };
    if (r.duplicate) return { ok: false, reason: "NESTED_KEY_REUSED", detail: key };
    return { ok: true };
  }

  function agreeInTx(tx, spec) {
    if (!tx || tx.inTransaction !== true) return { ok: false, reason: "TX_REQUIRED" };
    const s = spec || {};
    if (!isId(s.buyerFactionId) || !isId(s.sellerFactionId) || !isText(s.itemKey) || !isId(s.quantity)
      || !isId(s.priceIsk) || !isTime(s.at) || !isCount(s.bucket) || !isId(s.maxOpenPerFaction)) {
      return { ok: false, reason: "TRADE_INVALID_INPUT", detail: "spec" };
    }
    const key = agreementKeyOf(s.buyerFactionId, s.sellerFactionId, s.itemKey, s.bucket);
    const tradeId = tradeIdOf(s.buyerFactionId, s.sellerFactionId, s.itemKey, s.bucket);
    const seen = repository.getByKey(tx, key);
    if (!seen.ok) return seen;
    if (seen.trade) return { ok: true, duplicate: true, tradeId: seen.trade.tradeId };
    const treasury = treasuryNow();
    if (!treasury) return { ok: false, reason: "TREASURY_OFF" };
    const acct = treasury.readMarketAccountInDb(tx, s.buyerFactionId, s.at);
    if (!acct || acct.ok !== true) return acct || { ok: false, reason: "TREASURY_READ_FAILED" };
    if (acct.mode !== TREASURY_READY) return { ok: false, reason: "TREASURY_OFF" };
    if (!(acct.balanceIsk >= s.priceIsk)) return { ok: false, reason: "TRADE_NO_FUNDS" };
    const sellerAcct = treasury.readMarketAccountInDb(tx, s.sellerFactionId, s.at);
    if (!sellerAcct || sellerAcct.ok !== true) return sellerAcct || { ok: false, reason: "TREASURY_READ_FAILED" };
    if (sellerAcct.seeded !== true) return { ok: false, reason: "TRADE_SELLER_NO_TREASURY" };
    const buyer = repository.countOpen(tx, s.buyerFactionId);
    if (!buyer.ok) return buyer;
    const seller = repository.countOpen(tx, s.sellerFactionId);
    if (!seller.ok) return seller;
    if (buyer.asBuyer >= s.maxOpenPerFaction || seller.asSeller >= s.maxOpenPerFaction) {
      return { ok: false, reason: "TRADE_OPEN_LIMIT" };
    }
    return inSavepoint(tx, () => {
      const ins = repository.insertTrade(tx, { tradeId, buyerFactionId: s.buyerFactionId,
        sellerFactionId: s.sellerFactionId, itemKind: s.itemKind || "mineral", itemKey: s.itemKey,
        quantity: s.quantity, unitPriceMilli: s.unitPriceMilli, premiumPermille: s.premiumPermille || 0,
        priceIsk: s.priceIsk, sourceStationId: s.sourceStationId, destStationId: s.destStationId, at: s.at }, key);
      if (!ins.ok) return ins;
      const payKey = `mtrade:${tradeId}:pay`;
      const pay = treasury.settleMarketInTx(tx, { factionId: s.buyerFactionId, salesIsk: 0, buysIsk: s.priceIsk,
        at: s.at }, payKey);
      if (!pay || pay.ok !== true) return { ...(pay || { ok: false, reason: "TREASURY_SETTLE_FAILED" }), stage: "pay" };
      if (pay.duplicate) return { ok: false, reason: "NESTED_KEY_REUSED", detail: payKey };
      return { ok: true, duplicate: false, tradeId, priceIsk: s.priceIsk };
    });
  }

  function shipInTx(tx, spec, dispatch) {
    if (!tx || tx.inTransaction !== true) return { ok: false, reason: "TX_REQUIRED" };
    if (!spec || !isText(spec.tradeId) || !isTime(spec.at) || typeof dispatch !== "function") {
      return { ok: false, reason: "TRADE_INVALID_INPUT", detail: "spec" };
    }
    const g = repository.getTrade(tx, spec.tradeId);
    if (!g.ok) return g;
    const t = g.trade;
    if (!t) return { ok: false, reason: "TRADE_NOT_FOUND" };
    if (t.state === "SHIPPING") return { ok: true, duplicate: true, tradeId: t.tradeId, convoyId: t.convoyId };
    if (t.state !== "AGREED") return { ok: false, reason: "TRADE_NOT_AGREED", state: t.state };
    if (t.sellerFactionId !== spec.sellerFactionId) return { ok: false, reason: "TRADE_NOT_SELLER" };
    if (t.version !== spec.expectedVersion) {
      return { ok: false, reason: "VERSION_CONFLICT", expectedVersion: spec.expectedVersion, actualVersion: t.version };
    }
    if (spec.cargo !== undefined && !cargoFits(spec.cargo, t)) return { ok: false, reason: "TRADE_CARGO_MISMATCH" };
    return inSavepoint(tx, () => {
      const d = dispatch(shipKeyOf(t.tradeId), t);
      if (!d || d.ok !== true) return d || { ok: false, reason: "DISPATCH_FAILED" };
      const m = repository.transition(tx, { tradeId: t.tradeId, expectedVersion: t.version, from: "AGREED",
        to: "SHIPPING", patch: { convoyId: d.convoyId } }, `mtrade:${t.tradeId}:shipping`);
      if (!m.ok) return m;
      return { ...d, ok: true, tradeId: t.tradeId };
    });
  }

  function closeInTx(tx, t, to, units, endReason, at) {
    const treasury = readyTreasury(tx, t.buyerFactionId, at);
    if (!treasury) return { ok: true, held: true };
    const sales = to === "DELIVERED" ? Math.floor((t.priceIsk * units) / t.quantity) : 0;
    const m = repository.transition(tx, { tradeId: t.tradeId, expectedVersion: t.version, from: t.state, to,
      patch: { deliveredUnits: units, settledIsk: sales, endedAt: t.endedAt === null ? at : t.endedAt, endReason } },
    `mtrade:${t.tradeId}:end`);
    if (!m.ok) return m;
    const paid = credit(tx, treasury, t.sellerFactionId, sales, at, `mtrade:${t.tradeId}:settle`);
    if (!paid.ok) return paid;
    const back = credit(tx, treasury, t.buyerFactionId, t.priceIsk - sales, at, `mtrade:${t.tradeId}:refund`);
    if (!back.ok) return back;
    return { ok: true, held: false, state: to, units, settledIsk: sales, refunded: t.priceIsk - sales };
  }

  function tradeOut(t, c, endReason) {
    return { tradeId: t.tradeId, state: c.state, units: c.units, itemKey: t.itemKey, buyerFactionId: t.buyerFactionId,
      sellerFactionId: t.sellerFactionId, priceIsk: t.priceIsk, settledIsk: c.settledIsk, refunded: c.refunded,
      endReason };
  }

  function finishInTx(tx, t, outcome, units, at) {
    const c = closeInTx(tx, t, FINAL_STATE_OF[outcome], units, outcome, at);
    if (!c.ok) return c;
    if (!c.held) return { ok: true, trade: tradeOut(t, c, outcome) };
    const h = repository.transition(tx, { tradeId: t.tradeId, expectedVersion: t.version, from: "SHIPPING",
      to: "SHIPPING", patch: { deliveredUnits: units, endedAt: at, endReason: outcome } }, `mtrade:${t.tradeId}:hold`);
    if (!h.ok) return h;
    return { ok: true, trade: tradeOut(t, { state: "UNPAID", units, settledIsk: 0, refunded: 0 }, outcome) };
  }

  const isHeld = (t) => t.state === "SHIPPING" && t.endedAt !== null;

  function settleHeldInTx(tx, spec) {
    if (!tx || tx.inTransaction !== true) return { ok: false, reason: "TX_REQUIRED" };
    if (!spec || !isText(spec.tradeId) || !isTime(spec.at)) {
      return { ok: false, reason: "TRADE_INVALID_INPUT", detail: "spec" };
    }
    const g = repository.getTrade(tx, spec.tradeId);
    if (!g.ok) return g;
    const t = g.trade;
    if (!t) return { ok: false, reason: "TRADE_NOT_FOUND" };
    if (!isHeld(t)) {
      return t.state === "AGREED" || t.state === "SHIPPING" ? { ok: false, reason: "TRADE_NOT_HELD", state: t.state }
        : { ok: true, duplicate: true, tradeId: t.tradeId };
    }
    const to = FINAL_STATE_OF[t.endReason];
    if (!to) return { ok: false, reason: "TRADE_INVALID_INPUT", detail: "endReason" };
    return inSavepoint(tx, () => {
      const c = closeInTx(tx, t, to, to === "DELIVERED" ? t.deliveredUnits : 0, t.endReason, spec.at);
      if (!c.ok) return c;
      if (c.held) return TREASURY_OFF;
      return { ok: true, duplicate: false, tradeId: t.tradeId, trade: tradeOut(t, c, t.endReason) };
    });
  }

  function cancelInTx(tx, spec) {
    if (!tx || tx.inTransaction !== true) return { ok: false, reason: "TX_REQUIRED" };
    if (!spec || !isText(spec.tradeId) || !isTime(spec.at) || !isText(spec.reason)) {
      return { ok: false, reason: "TRADE_INVALID_INPUT", detail: "spec" };
    }
    const g = repository.getTrade(tx, spec.tradeId);
    if (!g.ok) return g;
    const t = g.trade;
    if (!t) return { ok: false, reason: "TRADE_NOT_FOUND" };
    if (t.state === "CANCELLED") return { ok: true, duplicate: true, tradeId: t.tradeId };
    if (t.state !== "AGREED") return { ok: false, reason: "TRADE_NOT_AGREED", state: t.state };
    return inSavepoint(tx, () => {
      const c = closeInTx(tx, t, "CANCELLED", 0, spec.reason, spec.at);
      if (!c.ok) return c;
      if (c.held) return TREASURY_OFF;
      return { ok: true, duplicate: false, tradeId: t.tradeId, refunded: c.refunded };
    });
  }

  function buyerOfInTx(tx, ref) {
    const r = ref || {};
    const tradeId = isText(r.tradeId) ? r.tradeId : tradeIdOfShipKey(r.idempotencyKey);
    const g = tradeId ? repository.getTrade(tx, tradeId)
      : (isText(r.convoyId) ? repository.getByConvoy(tx, r.convoyId) : null);
    if (!g || g.ok !== true || !g.trade) return null;
    return g.trade.buyerFactionId;
  }

  function onConvoyDeliveredInTx(tx, spec) {
    return inSavepoint(tx, () => deliveredBody(tx, spec));
  }

  function deliveredBody(tx, spec) {
    const g = repository.getByConvoy(tx, spec.convoyId);
    if (!g.ok) return g;
    const t = g.trade;
    if (!t || t.state !== "SHIPPING" || isHeld(t)) return { ok: true, trade: null };
    if (spec.stationId !== t.destStationId || spec.toReceiver === false) {
      return finishInTx(tx, t, END_RETURNED, 0, spec.at);
    }
    const units = Math.min(t.quantity, isCount(spec.delivered) ? spec.delivered : 0);
    return finishInTx(tx, t, END_DELIVERED, units, spec.at);
  }

  function onConvoyEndedInTx(tx, spec) {
    return inSavepoint(tx, () => endedBody(tx, spec));
  }

  function endedBody(tx, spec) {
    const g = repository.getByConvoy(tx, spec.convoyId);
    if (!g.ok) return g;
    const t = g.trade;
    if (!t || t.state !== "SHIPPING" || isHeld(t)) return { ok: true, trade: null };
    return finishInTx(tx, t, spec.lost === true ? END_LOST : END_ABORTED, 0, spec.at);
  }

  function listOpenOfInTx(tx, factionId, limit) {
    return repository.listOpenOf(tx, factionId, limit);
  }

  return Object.freeze({ agreeInTx, shipInTx, cancelInTx, settleHeldInTx, buyerOfInTx, onConvoyDeliveredInTx,
    onConvoyEndedInTx, listOpenOfInTx, countOpenInTx: (tx, factionId) => repository.countOpen(tx, factionId),
    getTradeInTx: (tx, tradeId) => repository.getTrade(tx, tradeId),
    listRecentInTx: (tx, limit) => repository.listRecent(tx, limit) });
}

module.exports = { createTradeMachine, tradeIdOf, agreementKeyOf, shipKeyOf, tradeIdOfShipKey };
