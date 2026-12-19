"use strict";

const R = require("./resolve");

const AGGREGATE_TYPE = "npc_payer";
const EVENT_DEBIT = "PAYER_DEBIT";
const EVENT_CREDIT = "PAYER_CREDIT";
const EVENT_REFUND = "PAYER_REFUND";
const CORP_ACTIVE = "ACTIVE";
const TREASURY_OFF = Object.freeze({ ok: false, reason: "TREASURY_OFF" });

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isKey = (v) => typeof v === "string" && v !== "";
const refuse = (reason, extra) => ({ ok: false, reason, ...(extra || {}) });

function getterOf(fn) {
  return typeof fn === "function" ? () => {
    try {
      return fn() || null;
    } catch (_err) {
      return null;
    }
  } : () => null;
}

function capsuleerWallet(getCorps) {
  function activeCorp(tx, slot) {
    const corps = getCorps();
    if (!corps || typeof corps.getCorp !== "function") return refuse("PAYER_SOURCE_OFF");
    const g = corps.getCorp(tx, slot);
    if (!g || g.ok !== true) return g || refuse("PAYER_READ_FAILED");
    if (!g.corp || g.corp.state !== CORP_ACTIVE) return refuse("PAYER_GONE");
    return { ok: true, corps, corp: g.corp };
  }
  return Object.freeze({
    balance(tx, slot) {
      const a = activeCorp(tx, slot);
      if (!a.ok) return a.reason === "PAYER_GONE" ? { ok: true, balance: 0 } : a;
      return { ok: true, balance: a.corp.iskBalance };
    },
    debit(tx, slot, isk, at) {
      const a = activeCorp(tx, slot);
      if (!a.ok) return a;
      if (a.corp.iskBalance < isk) return refuse("NO_FUNDS");
      const d = a.corps.debitPremium(tx, { slot, expectedVersion: a.corp.version, amount: isk, at });
      return d && d.ok === true ? { ok: true } : d || refuse("PAYER_DEBIT_FAILED");
    },
    credit(tx, slot, isk, at) {
      const a = activeCorp(tx, slot);
      if (!a.ok) return a;
      const c = a.corps.credit(tx, { slot, expectedVersion: a.corp.version, amount: isk,
        maxBalance: Number.MAX_SAFE_INTEGER, at });
      return c && c.ok === true ? { ok: true } : c || refuse("PAYER_CREDIT_FAILED");
    },
  });
}

function freeCorpWallet(getRepo) {
  function repoOf() {
    const repo = getRepo();
    return repo && typeof repo.getInTx === "function" ? repo : null;
  }
  return Object.freeze({
    balance(tx, corpId) {
      const repo = repoOf();
      if (repo === null) return refuse("PAYER_SOURCE_OFF");
      const g = repo.getInTx(tx, corpId);
      if (!g || g.ok !== true) return g || refuse("PAYER_READ_FAILED");
      return { ok: true, balance: g.row ? Math.max(0, g.row.isk) : 0 };
    },
    debit(tx, corpId, isk, at) {
      const repo = repoOf();
      if (repo === null) return refuse("PAYER_SOURCE_OFF");
      const d = repo.debitIskInTx(tx, { corpId, isk, at });
      if (d && d.ok === true) return { ok: true };
      if (d && d.reason === "INSUFFICIENT") return refuse("NO_FUNDS");
      if (d && d.reason === "NOT_FOUND") return refuse("PAYER_GONE");
      return d || refuse("PAYER_DEBIT_FAILED");
    },
    credit(tx, corpId, isk, at) {
      const repo = repoOf();
      if (repo === null) return refuse("PAYER_SOURCE_OFF");
      const c = repo.refundIskInTx(tx, { corpId, isk, at });
      if (c && c.ok === true) return { ok: true };
      return c && c.reason === "NOT_FOUND" ? refuse("PAYER_GONE") : c || refuse("PAYER_CREDIT_FAILED");
    },
  });
}

function createLedgerPort(deps) {
  const d = deps || {};
  const journal = d.journal;
  const getTreasury = getterOf(d.getTreasury);
  const wallets = Object.freeze({
    [R.KIND_CAPSULEER]: capsuleerWallet(getterOf(d.getCapsuleerCorps)),
    [R.KIND_FREE_CORP]: freeCorpWallet(getterOf(d.getFreeCorps)),
  });

  function treasuryWith(method) {
    const t = getTreasury();
    return t && typeof t[method] === "function" ? t : null;
  }

  function walletOf(payer) {
    return Object.prototype.hasOwnProperty.call(wallets, payer.kind) ? wallets[payer.kind] : null;
  }

  function payerRefusal(payer) {
    if (!payer || !R.KINDS.includes(payer.kind)) return refuse("PAYER_UNKNOWN");
    if (payer.kind === R.KIND_NONE) return refuse("PAYER_NONE");
    if (!isId(payer.id)) return refuse("PAYER_UNKNOWN");
    return null;
  }

  function moveRefusal(payer, move, keys) {
    const bad = payerRefusal(payer);
    if (bad) return bad;
    const m = move || {};
    if (!isId(m.isk) || !isTime(m.at) || !isKey(m.flow) || !keys.every(isKey)) return refuse("PAYER_INVALID_INPUT");
    return null;
  }

  function applyOnWallet(tx, payer, move, key, eventType, apply) {
    const w = walletOf(payer);
    if (w === null) return refuse("PAYER_UNSUPPORTED", { kind: payer.kind });
    if (!journal || typeof journal.applyOnce !== "function") return refuse("PAYER_JOURNAL_OFF");
    const r = journal.applyOnce(tx, { key, aggregate: { type: AGGREGATE_TYPE, id: `${payer.kind}:${payer.id}` },
      eventType, payload: { kind: payer.kind, id: payer.id, isk: move.isk, flow: move.flow } },
    (db) => apply(w, db));
    if (r && r.ok === true) return { ok: true, duplicate: r.duplicate === true };
    if (r && r.reason === "APPLY_REFUSED" && r.refusal) return r.refusal;
    return r || refuse("PAYER_APPLY_FAILED");
  }

  function debitInTx(tx, payer, move, key) {
    const bad = moveRefusal(payer, move, [key]);
    if (bad) return bad;
    if (payer.kind === R.KIND_FACTION) {
      const t = treasuryWith("settleMarketInTx");
      if (t === null) return TREASURY_OFF;
      const r = t.settleMarketInTx(tx, { factionId: payer.id, salesIsk: 0, buysIsk: move.isk, at: move.at }, key);
      if (!r || r.ok !== true) return r || refuse("TREASURY_SETTLE_FAILED");
      return { ok: true, paidIsk: move.isk, duplicate: r.duplicate === true };
    }
    const r = applyOnWallet(tx, payer, move, key, EVENT_DEBIT, (w, db) => w.debit(db, payer.id, move.isk, move.at));
    return r.ok === true ? { ok: true, paidIsk: move.isk, duplicate: r.duplicate } : r;
  }

  function creditInTx(tx, payer, move, key) {
    const bad = moveRefusal(payer, move, [key]);
    if (bad) return bad;
    if (payer.kind === R.KIND_FACTION) {
      const t = treasuryWith("settleMarketInTx");
      if (t === null) return TREASURY_OFF;
      const r = t.settleMarketInTx(tx, { factionId: payer.id, salesIsk: move.isk, buysIsk: 0, at: move.at }, key);
      if (!r || r.ok !== true) return r || refuse("TREASURY_SETTLE_FAILED");
      return { ok: true, duplicate: r.duplicate === true };
    }
    return applyOnWallet(tx, payer, move, key, EVENT_CREDIT, (w, db) => w.credit(db, payer.id, move.isk, move.at));
  }

  function refundInTx(tx, payer, move, chargeKey, refundKey) {
    const bad = moveRefusal(payer, move, [chargeKey, refundKey]);
    if (bad) return bad;
    if (payer.kind === R.KIND_FACTION) {
      const t = treasuryWith("refundMarketBuyInTx");
      if (t === null) return TREASURY_OFF;
      const r = t.refundMarketBuyInTx(tx, { factionId: payer.id, isk: move.isk, at: move.at }, chargeKey, refundKey);
      if (!r || r.ok !== true) return r || refuse("TREASURY_SETTLE_FAILED");
      return { ok: true, duplicate: r.duplicate === true };
    }
    if (!journal || typeof journal.findByKey !== "function") return refuse("PAYER_JOURNAL_OFF");
    const charge = journal.findByKey(tx, chargeKey);
    if (!charge || charge.ok !== true) return charge || refuse("PAYER_JOURNAL_UNREADABLE");
    if (charge.found !== true) return { ok: true, duplicate: false, refundedIsk: 0 };
    return applyOnWallet(tx, payer, move, refundKey, EVENT_REFUND, (w, db) => w.credit(db, payer.id, move.isk,
      move.at));
  }

  function readInTx(tx, payer, at) {
    const bad = payerRefusal(payer);
    if (bad) return bad;
    if (payer.kind === R.KIND_FACTION) {
      const t = treasuryWith("readMarketAccountInDb");
      if (t === null) return { ok: true, mode: "off", balance: 0 };
      const r = t.readMarketAccountInDb(tx, payer.id, at);
      if (!r || r.ok !== true) return r || refuse("TREASURY_READ_FAILED");
      if (r.mode !== "ready" || r.seeded !== true) return { ok: true, mode: "off", balance: 0 };
      return { ok: true, mode: "ready", balance: Math.max(0, r.balanceIsk) };
    }
    const w = walletOf(payer);
    if (w === null) return refuse("PAYER_UNSUPPORTED", { kind: payer.kind });
    const b = w.balance(tx, payer.id);
    return b && b.ok === true ? { ok: true, mode: "ready", balance: b.balance } : b || refuse("PAYER_READ_FAILED");
  }

  function readChargeInDb(db, payer, key) {
    const bad = payerRefusal(payer);
    if (bad) return bad;
    if (!isKey(key)) return refuse("PAYER_INVALID_INPUT");
    if (payer.kind === R.KIND_FACTION) {
      const t = treasuryWith("readMarketSettledInDb");
      if (t === null) return TREASURY_OFF;
      const r = t.readMarketSettledInDb(db, key);
      if (!r || r.ok !== true) return r || refuse("TREASURY_JOURNAL_UNREADABLE");
      return r.mode === "ready" ? { ok: true, mode: "ready", found: r.found === true } : { ok: true, mode: "off",
        found: false };
    }
    if (walletOf(payer) === null) return refuse("PAYER_UNSUPPORTED", { kind: payer.kind });
    if (!journal || typeof journal.findByKey !== "function") return refuse("PAYER_JOURNAL_OFF");
    const f = journal.findByKey(db, key);
    if (!f || f.ok !== true) return f || refuse("PAYER_JOURNAL_UNREADABLE");
    return { ok: true, mode: "ready", found: f.found === true };
  }

  return Object.freeze({ debitInTx, creditInTx, refundInTx, readInTx, readChargeInDb });
}

module.exports = { createLedgerPort, AGGREGATE_TYPE };
