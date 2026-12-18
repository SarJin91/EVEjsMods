"use strict";

const { CHANNEL_MARKET, chooseChannel, unitPriceCents, brokerFeeIsk, proceedsDelta } = require("./marketChannel");
const { CONTRACT_STATES } = require("./schema");

const CS = CONTRACT_STATES;
const ESCROW_ACTIVE = "active";
const CHECK = "freeCorps.contracts.check";
const SCAN = "freeCorps.contracts.marketScan";
const ORPHAN_PAGE_FACTOR = 4;
const DAY_MS = 86400000;
const SEAM_TIMEOUT = "SEAM_TIMEOUT";
const SKIP_COUNTERS = Object.freeze({ OFF: "ctMarketSkipOff", SEAM: "ctMarketSkipSeam",
  DURATION: "ctMarketSkipDuration", SHARE: "ctMarketSkipShare", GOODS: "ctMarketSkipGoods", LOT: "ctMarketSkipLot",
  CORP_CAP: "ctMarketSkipCorpCap", STATION_CAP: "ctMarketSkipStationCap", NO_ISK: "ctMarketSkipNoIsk",
  HUB: "fcMarketHubContract", EMPIRE_MARKET: "fcMarketEmpireContract" });

const isOrderId = (v) => typeof v === "string" && /^[1-9][0-9]{0,19}$/.test(v);
const resultIdOf = (orderId) => {
  const n = Number(orderId);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
};

function createMarketSteps(deps) {
  const { S, store, contracts, corps, outbox, bump, safe, safeAsync, must, throwCas, write, rescheduleTx,
    returnPlanOf, grantKeyOf, backoffMs, reasonOf, MODE, mode, SETTLE_CONFLICT, fees, ttlOf } = deps;
  const M = deps.market && typeof deps.market === "object" ? deps.market : null;
  const enabled = Boolean(M && M.marketOrdersEnabled === true);
  const calls = { left: 0 };
  let seam = null;
  let seamLast = null;
  let duration = null;
  let openTotal = null;
  let cursor = null;
  let nextScanAt = 0;
  const pendingVoids = new Map();

  const later = (c, now) => write(CHECK, rescheduleTx(c, now + S.pollMs, undefined, now));
  const backoff = (c, now) => {
    const attempts = c.close_attempts + 1;
    return write(CHECK, rescheduleTx(c, now + backoffMs(attempts, S), attempts, now));
  };

  function seamOk() {
    if (seam === null) {
      const s = typeof deps.marketSeams === "function" ? safe(() => deps.marketSeams(), null) : null;
      seam = Boolean(s && s.ok === true);
      seamLast = seam;
    }
    return seam;
  }

  function durationOk(a) {
    if (duration === null && M) {
      const d = safe(() => a.tradeMarketDurationAllowed(M.marketDurationDays), null);
      if (typeof d === "boolean") duration = d;
    }
    return duration === true;
  }

  function beginRun(a) {
    calls.left = M ? M.marketMaxCallsPerRun : 0;
    seam = null;
    if (enabled && mode === MODE.RUN) {
      seamOk();
      if (a) durationOk(a);
    }
  }

  function takeCalls(n) {
    if (calls.left < n) {
      bump("ctMarketCallsExhausted");
      return false;
    }
    calls.left -= n;
    return true;
  }

  function hubEligible(systemId) {
    const h = typeof deps.hubs === "function" ? deps.hubs() : null;
    const r = h && typeof h.marketEligible === "function" ? safe(() => h.marketEligible(systemId,
      M.marketHubMaxJumps), null) : null;
    return Boolean(r && r.ok === true && r.eligible === true);
  }

  function claimChannelInTx(tx, c, priced, out) {
    const n = must(contracts.countOpenMarketInTx(tx, { corpId: c.corp_id, stationId: c.station_id }), "market count");
    out.marketOpen = n.total;
    const corp = must(corps.getInTx(tx, c.corp_id), "corp").row;
    const hubOnly = M.marketHubOnly === true;
    const survival = typeof deps.survival === "function" ? safe(() => deps.survival(), null) : null;
    const visible = survival && typeof survival.marketVisibleAt === "function"
      ? { visibleOk: () => survival.marketVisibleAt(c.station_id, c.type_id) } : {};
    const pick = chooseChannel({ contractKey: c.contract_key, kind: c.kind, lotIsk: c.lot_isk,
      priceIsk: priced.priceIsk, quantity: priced.quantity,
      corpIsk: corp && Number.isSafeInteger(corp.isk) ? corp.isk : 0, openForCorp: n.forCorp,
      openAtStation: n.atStation, M, seamOk: seam === true, durationOk: duration === true,
      cleanup: mode === MODE.CLEANUP, ...visible,
      ...(hubOnly ? { hubOk: () => hubEligible(c.system_id) } : {}) });
    if (pick.channel === CHANNEL_MARKET) {
      out.marketOpen += 1;
      return CHANNEL_MARKET;
    }
    out.tallies.push(SKIP_COUNTERS[pick.reason]);
    return null;
  }

  const sellSpecOf = (c, unit) => ({ lotKey: c.contract_key, ownerId: c.issuer_character_id, stationId: c.station_id,
    typeId: c.type_id, quantity: c.quantity, priceCents: unit });
  const feeOf = (c) => {
    const unit = unitPriceCents(c.price_isk, c.quantity);
    return unit === null || !M ? null : brokerFeeIsk(unit, c.quantity, M.marketBrokerFeePermille);
  };

  async function issueCall(a, issue) {
    const { c } = issue;
    if (!M || !seamOk()) return { kind: "retry", error: "MARKET SEAM_UNAVAILABLE" };
    const unit = unitPriceCents(c.price_isk, c.quantity);
    const feeIsk = feeOf(c);
    if (unit === null || feeIsk === null) return { kind: "fail", error: "MARKET PRICE_INVALID" };
    const ceo = c.issuer_character_id;
    const g = safe(() => a.tradeGrantStock({ ownerKind: "character", ownerId: ceo, npcStationId: c.station_id,
      typeId: c.type_id, quantity: c.quantity, packaged: c.goods === "HULL", key: grantKeyOf(c) }), null);
    if (!g || g.ok !== true) {
      const permanent = Boolean(g && g.permanent === true && g.ambiguous !== true);
      return { kind: permanent ? "fail" : "retry", error: `GRANT ${reasonOf(g)}` };
    }
    if (!takeCalls(1)) return { kind: "retry", error: "MARKET CALLS_EXHAUSTED" };
    bump("ctIssueCalls");
    const r = await safeAsync(() => a.freeCorpMarketPlaceSell({ ...sellSpecOf(c, unit),
      durationDays: M.marketDurationDays, grantItemIds: g.itemIds }), null);
    const orderId = r && r.ok === true ? String(r.orderId) : null;
    if (isOrderId(orderId)) return { kind: "open", orderId, feeIsk, market: true };
    const permanent = Boolean(r && r.permanent === true && r.ambiguous !== true);
    return { kind: permanent ? "fail" : "retry", error: `MARKET ${reasonOf(r)}` };
  }

  function openInTx(tx, c, orderId, feeIsk, now, nextCheckAt) {
    throwCas(contracts.openMarketInTx(tx, { contractKey: c.contract_key, expectedVersion: c.version,
      vendorOrderId: orderId, now, expiresAt: now + ttlOf(), nextCheckAt }), SETTLE_CONFLICT, "open market");
    return fees.chargeInTx(tx, { corps, must }, c, feeIsk, now);
  }

  function settleOpenInTx(tx, issue, outcome, now) {
    const { ob, c } = issue;
    throwCas(outbox.completeInTx(tx, { key: ob.key, expectedVersion: ob.version, now,
      resultId: resultIdOf(outcome.orderId) }), SETTLE_CONFLICT, "complete");
    outcome.feeChargedIsk = openInTx(tx, c, outcome.orderId, outcome.feeIsk, now, now + S.pollMs);
    return "issued";
  }

  function feeTally(charged, feeIsk) {
    if (charged > 0) bump("ctMarketBrokerFeeIsk", charged);
    if (charged < (feeIsk || 0)) bump("ctMarketBrokerFeeShort");
  }

  function issued(outcome) {
    bump("ctMarketIssued");
    feeTally(outcome.feeChargedIsk || 0, outcome.feeIsk);
  }

  async function withdraw(a, c, orderId) {
    const d = safe(() => a.freeCorpMarketDetach({ orderId, lotKey: c.contract_key }), null);
    if (!d || d.ok !== true) return { ok: false, busy: Boolean(d && d.reason === "ESCROW_BUSY") };
    const x = await safeAsync(() => a.tradeMarketCancel(orderId), null);
    if (!x || x.ok !== true) return { ok: false, busy: false };
    return { ok: true, state: x.state };
  }

  function returnEscrow(a, c, orderId) {
    const r = safe(() => a.freeCorpMarketReturnEscrow({ lotKey: c.contract_key, orderId,
      ownerId: c.issuer_character_id, stationId: c.station_id, typeId: c.type_id }), null);
    return Boolean(r && r.ok === true);
  }

  async function abort(a, c, now) {
    if (!seamOk() || !takeCalls(1)) return later(c, now);
    const unit = unitPriceCents(c.price_isk, c.quantity);
    const f = unit === null ? null : await safeAsync(() => a.freeCorpMarketFindSell(sellSpecOf(c, unit)), null);
    if (!f || f.ok !== true) return later(c, now);
    if (f.found === "escrow" && f.escrowState === ESCROW_ACTIVE && isOrderId(f.orderId)) {
      const feeIsk = feeOf(c) || 0;
      let charged = 0;
      const ok = write(CHECK, (tx) => { charged = openInTx(tx, c, f.orderId, feeIsk, now, now); });
      if (ok) issued({ feeChargedIsk: charged, feeIsk });
      return ok;
    }
    if ((f.found === "escrow" || f.found === "daemon") && isOrderId(f.orderId)) {
      if (!takeCalls(1)) return later(c, now);
      const w = await withdraw(a, c, f.orderId);
      if (!w.ok || !returnEscrow(a, c, f.orderId)) return w.busy ? later(c, now) : backoff(c, now);
    }
    return releaseGrant(a, c, now, "ISSUE_FAILED", true);
  }

  function releaseGrant(a, c, now, reason, byReceipt) {
    const rc = safe(() => a.tradeGrantReceipt(grantKeyOf(c)), null);
    if (rc && rc.ok === true && rc.found === false) {
      const ok = write(CHECK, (tx) => throwCas(contracts.cancelInTx(tx, { contractKey: c.contract_key,
        expectedVersion: c.version, from: CS.ISSUING, endReason: reason, now }), SETTLE_CONFLICT, "cancel"));
      if (ok) {
        bump("ctCancelled");
        if (reason === SEAM_TIMEOUT) bump("ctMarketSeamTimeout");
      }
      return ok;
    }
    if ((rc && rc.ok === true) || (rc && rc.reason === "GRANT_RECEIPT_AMBIGUOUS")) {
      const ids = byReceipt && rc.ok === true && Array.isArray(rc.itemIds) && rc.itemIds.length > 0
        ? new Set(rc.itemIds) : null;
      return planReturn(a, c, reason, now, ids, c.quantity, c.sold_quantity);
    }
    return later(c, now);
  }

  function seamWaitDueAt(c) {
    const base = c.expires_at !== null ? c.expires_at : c.created_at + S.maxIssueAgeMs;
    const due = base + M.marketDurationDays * DAY_MS + M.marketSeamWaitGraceMs;
    return Number.isSafeInteger(due) ? due : null;
  }

  function seamWait(a, c, now, budget) {
    bump("ctMarketSeamWait");
    const due = M && Number.isSafeInteger(c.created_at) ? seamWaitDueAt(c) : null;
    if (due === null || now < due) return later(c, now);
    if (budget.returns <= 0) return false;
    budget.returns -= 1;
    if (c.state === CS.ISSUING) return releaseGrant(a, c, now, SEAM_TIMEOUT, false);
    return planReturn(a, c, SEAM_TIMEOUT, now, null, c.quantity - c.sold_quantity, c.sold_quantity);
  }

  function soldOf(order, c) {
    const entered = Number(order && order.volEntered);
    const remaining = Number(order && order.volRemaining);
    if (!Number.isSafeInteger(entered) || !Number.isSafeInteger(remaining) || remaining < 0) return c.sold_quantity;
    return Math.min(c.quantity, Math.max(c.sold_quantity, entered - remaining));
  }

  function proceedsOf(c, sold) {
    const unit = unitPriceCents(c.price_isk, c.quantity);
    if (unit === null || !M) return null;
    return proceedsDelta(unit, c.sold_quantity, sold, M.marketSalesTaxPermille);
  }

  function creditInTx(tx, c, p, now) {
    if (!(p.netIsk > 0)) return true;
    const cr = must(corps.creditIskInTx(tx, { corpId: c.corp_id, isk: p.netIsk, at: now }), "credit");
    return cr.open === true;
  }

  function proceedsTally(c, sold, p, openCorp) {
    if (sold > c.sold_quantity) bump("ctMarketSoldUnits", sold - c.sold_quantity);
    if (p.netIsk > 0) bump("ctMarketRevenueIsk", p.netIsk);
    if (p.taxIsk > 0) bump("ctMarketSalesTaxIsk", p.taxIsk);
    if (!openCorp) bump("ctMarketRevenueClosedCorp");
  }

  function settleSold(c, now) {
    const p = proceedsOf(c, c.quantity);
    if (p === null) return later(c, now);
    let openCorp = true;
    const ok = write("freeCorps.contracts.sold", (tx) => {
      throwCas(contracts.marketSoldInTx(tx, { contractKey: c.contract_key, expectedVersion: c.version,
        soldQuantity: c.quantity, revenueIsk: (c.revenue_isk || 0) + p.netIsk, now }), SETTLE_CONFLICT, "market sold");
      openCorp = creditInTx(tx, c, p, now);
    });
    if (ok) {
      bump("ctMarketSold");
      proceedsTally(c, c.quantity, p, openCorp);
    }
    return ok;
  }

  function progressInTx(tx, c, sold, p, now) {
    throwCas(contracts.marketProgressInTx(tx, { contractKey: c.contract_key, expectedVersion: c.version,
      soldQuantity: sold, revenueIsk: (c.revenue_isk || 0) + p.netIsk, now }), SETTLE_CONFLICT, "market progress");
    return creditInTx(tx, c, p, now);
  }

  function planReturn(a, c, reason, now, onlyIds, limitQty, sold) {
    const plan = returnPlanOf(a, c, onlyIds, limitQty);
    if (plan === null) return later(c, now);
    const p = sold > c.sold_quantity ? proceedsOf(c, sold) : null;
    if (sold > c.sold_quantity && p === null) return later(c, now);
    let openCorp = true;
    const ok = write(CHECK, (tx) => {
      let version = c.version;
      if (p !== null) {
        openCorp = progressInTx(tx, c, sold, p, now);
        version += 1;
      }
      throwCas(contracts.planReturnInTx(tx, { contractKey: c.contract_key, expectedVersion: version, from: c.state,
        plan, reason, now, nextCheckAt: now }), SETTLE_CONFLICT, "plan return");
    });
    if (ok) {
      bump("ctMarketReturned");
      if (reason === SEAM_TIMEOUT) bump("ctMarketSeamTimeout");
      if (p !== null) proceedsTally(c, sold, p, openCorp);
    }
    return ok;
  }

  async function close(a, c, now, budget, reason, soldSeen) {
    if (budget.deletes <= 0) return false;
    budget.deletes -= 1;
    if (!takeCalls(2)) return later(c, now);
    const orderId = c.vendor_order_id;
    const w = await withdraw(a, c, orderId);
    if (!w.ok) return w.busy ? later(c, now) : backoff(c, now);
    let sold = soldSeen;
    if (w.state !== "missing") {
      const r = await safeAsync(() => a.tradeMarketRead(orderId), null);
      if (!r || r.ok !== true) return later(c, now);
      if (!r.missing && r.order) sold = Math.max(sold, soldOf(r.order, c));
    }
    if (!returnEscrow(a, c, orderId)) return backoff(c, now);
    if (sold >= c.quantity) return settleSold(c, now);
    return planReturn(a, c, reason, now, null, c.quantity - sold, sold);
  }

  async function check(a, c, now, budget) {
    if (!seamOk() || !takeCalls(1)) return later(c, now);
    const r = await safeAsync(() => a.tradeMarketRead(c.vendor_order_id), null);
    bump("ctPolls");
    if (!r || r.ok !== true || (r.escrow && r.escrow.pendingFill)) return later(c, now);
    if (r.missing || !r.order) {
      bump("ctMarketMissing");
      return close(a, c, now, budget, "ORDER_MISSING", c.sold_quantity);
    }
    const o = r.order;
    if (o.state === "filled" || o.volRemaining === 0) return settleSold(c, now);
    const sold = soldOf(o, c);
    if (o.state !== "open") return close(a, c, now, budget, "CANCELLED_EXTERNALLY", sold);
    const expired = c.expires_at !== null && now >= c.expires_at;
    if (expired || mode === MODE.CLEANUP) return close(a, c, now, budget, expired ? "EXPIRED" : "DISABLED", sold);
    const next = Math.min(c.expires_at === null ? now + S.pollMs : c.expires_at, now + S.pollMs);
    if (sold <= c.sold_quantity) return write(CHECK, rescheduleTx(c, next, undefined, now));
    const p = proceedsOf(c, sold);
    if (p === null) return later(c, now);
    let openCorp = true;
    const ok = write(CHECK, (tx) => {
      openCorp = progressInTx(tx, c, sold, p, now);
      throwCas(contracts.rescheduleCheckInTx(tx, { contractKey: c.contract_key, expectedVersion: c.version + 1,
        state: CS.OPEN, nextCheckAt: next, closeAttempts: c.close_attempts, now }), SETTLE_CONFLICT, "reschedule");
    });
    if (ok) proceedsTally(c, sold, p, openCorp);
    return ok;
  }

  function rowsOf(keys) {
    const r = store.transaction(SCAN, (tx) => keys.map((k) => must(contracts.getInTx(tx, k), "contract get").row));
    return r && r.ok === true ? r.value : null;
  }

  function isOrphan(e, row) {
    if (!row || row.channel !== CHANNEL_MARKET) return true;
    if (row.state === CS.ISSUING) return false;
    if (row.state !== CS.OPEN) return true;
    return row.vendor_order_id !== e.orderId;
  }

  async function sweep(a, e) {
    if (!takeCalls(1)) return null;
    const lot = { contract_key: e.lotKey, issuer_character_id: e.ownerId, station_id: e.stationId, type_id: e.typeId };
    const w = await withdraw(a, lot, e.orderId);
    if (!w.ok) return false;
    const r = safe(() => a.freeCorpMarketReturnEscrow({ lotKey: e.lotKey, orderId: e.orderId, ownerId: e.ownerId,
      stationId: e.stationId, typeId: e.typeId }), null);
    if (!r || r.ok !== true) return false;
    settleOrphan(a, e, Array.isArray(r.stacks) ? r.stacks : [], 0);
    return true;
  }

  function voidOrphanStacks(a, e, stacks) {
    const left = [];
    for (const st of stacks) {
      const v = safe(() => a.tradeVoidStack({ ownerKind: "character", ownerId: e.ownerId, npcStationId: e.stationId,
        itemId: st.itemId, quantity: st.quantity, key: `${e.lotKey}:orphan:${e.orderId}:${st.itemId}` }), null);
      if (v && v.ok === true) continue;
      if (v && v.reason === "ITEM_MISSING" && v.permanent === true) continue;
      left.push(st);
    }
    return left;
  }

  function settleOrphan(a, e, stacks, attempts) {
    const left = voidOrphanStacks(a, e, stacks);
    if (left.length === 0) {
      pendingVoids.delete(e.orderId);
      bump("ctMarketOrphans");
      return;
    }
    const tried = attempts + 1;
    if (tried >= M.marketOrphanVoidMaxAttempts) {
      pendingVoids.delete(e.orderId);
      bump("ctMarketOrphanVoidDropped");
      return;
    }
    pendingVoids.set(e.orderId, { e, stacks: left, attempts: tried });
    bump("ctMarketOrphanVoidRetry");
  }

  function retryOrphanVoids(a, max) {
    let handled = 0;
    for (const p of [...pendingVoids.values()]) {
      if (handled >= max) break;
      settleOrphan(a, p.e, p.stacks, p.attempts);
      handled += 1;
    }
    return handled;
  }

  async function scanOrphans(a, now) {
    if (!enabled || mode !== MODE.RUN || M.marketMaxOrphansPerScan <= 0 || now < nextScanAt || !seamOk()) return;
    const max = M.marketMaxOrphansPerScan;
    let handled = retryOrphanVoids(a, max);
    if (pendingVoids.size >= max) {
      nextScanAt = now + M.marketOrphanScanMs;
      return;
    }
    const l = safe(() => a.freeCorpMarketListEscrows({ limit: max * ORPHAN_PAGE_FACTOR,
      afterOrderId: cursor === null ? undefined : cursor }), null);
    if (!l || l.ok !== true || !Array.isArray(l.escrows)) {
      nextScanAt = now + M.marketOrphanScanMs;
      return;
    }
    const rows = l.escrows.length > 0 ? rowsOf(l.escrows.map((e) => e.lotKey)) : [];
    if (rows === null) {
      nextScanAt = now + M.marketOrphanScanMs;
      return;
    }
    for (let i = 0; i < l.escrows.length; i += 1) {
      const e = l.escrows[i];
      if (!e.pendingFill && isOrphan(e, rows[i])) {
        if (handled >= max || pendingVoids.size >= max) {
          nextScanAt = now;
          return;
        }
        const done = await sweep(a, e);
        if (done === null) {
          nextScanAt = now;
          return;
        }
        handled += 1;
      }
      cursor = e.orderId;
    }
    if (l.truncated === true && isOrderId(l.lastOrderId)) {
      cursor = l.lastOrderId;
      nextScanAt = now;
      return;
    }
    cursor = null;
    nextScanAt = now + M.marketOrphanScanMs;
  }

  function noteOpen(total) {
    openTotal = total;
  }

  return Object.freeze({
    enabled,
    beginRun,
    seamOk,
    seamWait,
    claimChannelInTx,
    issueCall,
    settleOpenInTx,
    issued,
    abort,
    check,
    scanOrphans,
    noteOpen,
    status: () => Object.freeze({ seam: seamLast === false ? "UNAVAILABLE" : "OK", open: openTotal }),
  });
}

module.exports = { createMarketSteps };
