"use strict";

const { CAPSULEER_FACTION_ID } = require("../strategy/data/capsuleers");
const { ACTOR, POOL, POLICY_STATE, DAY_MS, MAX_ISK, ALL_HULLS } = require("./schema");
const { premiumOf, splitPremium, payoutOf, coverPerShip, insuranceBlockedBy } = require("./insuranceRules");
const { readPoolInTx, applyPoolDeltaInTx } = require("./poolRepository");
const { addRowsInTx } = require("./ledgerRepository");
const policies = require("./policyRepository");

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const invalid = (detail) => ({ ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail });

function shipsOf(composition) {
  let ships = 0;
  for (const e of Array.isArray(composition) ? composition : []) {
    if (e && isAmount(e.count)) ships += e.count;
  }
  return ships;
}

function quoteBuy(q, insurance, blocked) {
  if (blocked === true) return { insured: false, premium: 0, coverIsk: 0, why: "OUTLANDS" };
  const costIsk = q && isAmount(q.costIsk) ? q.costIsk : 0;
  const balance = q && isAmount(q.balance) ? q.balance : 0;
  const ships = q && isAmount(q.ships) ? q.ships : 0;
  const premium = premiumOf(costIsk, insurance.premiumPermille);
  const coverIsk = premiumOf(costIsk, insurance.payoutPermille);
  if (premium === 0 || coverIsk === 0 || ships === 0) return { insured: false, premium: 0, coverIsk: 0, why: "NO_COVER" };
  if (balance < costIsk + premium) return { insured: false, premium: 0, coverIsk: 0, why: "NO_FUNDS" };
  return { insured: true, premium, coverIsk };
}

function createCapsuleerInsurance(deps) {
  const { insurance, corps, maxIskBalance } = deps || {};
  if (!insurance || typeof insurance !== "object") throw new TypeError("createCapsuleerInsurance: insurance");
  if (!corps || typeof corps.getCorpByCorporationInTx !== "function" || typeof corps.debitPremium !== "function"
    || typeof corps.credit !== "function") {
    throw new TypeError("createCapsuleerInsurance: corps");
  }
  if (!isId(maxIskBalance)) throw new TypeError("createCapsuleerInsurance: maxIskBalance");
  const getGraph = typeof deps.getGraph === "function" ? deps.getGraph : () => null;
  const tally = typeof deps.bump === "function" ? deps.bump : () => {};
  const blocked = insuranceBlockedBy(deps.getSurvival);

  function regionOf(systemId) {
    try {
      const graph = getGraph();
      const sys = graph && typeof graph.getSystem === "function" ? graph.getSystem(systemId) : null;
      return sys && Number.isSafeInteger(sys.regionId) && sys.regionId > 0 ? sys.regionId : 0;
    } catch (_err) {
      return 0;
    }
  }

  function buyInTx(tx, spec) {
    const b = spec || {};
    const corp = b.corp;
    if (!corp || !isId(corp.corpSlot) || !isId(corp.corporationId) || !isId(corp.version)
      || !isAmount(corp.iskBalance)) {
      return invalid("corp");
    }
    if (typeof b.fleetId !== "string" || !isId(b.costIsk) || !isAmount(b.at)) return invalid("fleetId/costIsk/at");
    const composition = Array.isArray(b.composition) ? b.composition : [];
    const ships = shipsOf(composition);
    const quote = quoteBuy({ costIsk: b.costIsk, balance: corp.iskBalance + b.costIsk, ships }, insurance, blocked());
    const since = policies.closedSinceLastPolicyInTx(tx, POOL.CAPSULEERS, corp.corporationId);
    if (!since.ok) return since;
    const replaced = since.closed;
    let after = corp;
    let burned = 0;
    if (quote.insured) {
      const d = corps.debitPremium(tx, { slot: corp.corpSlot, expectedVersion: corp.version, amount: quote.premium,
        at: b.at });
      if (!d.ok) return d;
      after = d.corp;
      const created = policies.createPolicyInTx(tx, { fleetId: b.fleetId, pool: POOL.CAPSULEERS,
        holderId: corp.corporationId, ships, coverIsk: quote.coverIsk, premiumIsk: quote.premium, at: b.at });
      if (!created.ok) return created;
      const pr = readPoolInTx(tx, POOL.CAPSULEERS);
      if (!pr.ok) return pr;
      const split = splitPremium({ premium: quote.premium, burnPermille: insurance.burnPermille,
        balance: pr.pool ? pr.pool.balance : 0, capIsk: insurance.poolCapIsk });
      burned = split.burned;
      const pd = applyPoolDeltaInTx(tx, POOL.CAPSULEERS, { premiums: quote.premium, burned }, b.at,
        pr.pool ? pr.pool.version : 0);
      if (!pd.ok) return pd;
    }
    const base = { day: Math.floor(b.at / DAY_MS), actor: ACTOR.CAPSULEERS, regionId: regionOf(b.systemId) };
    const rows = [];
    if (quote.insured || replaced) {
      rows.push({ ...base, hull: ALL_HULLS, ...(quote.insured ? { premiums: quote.premium } : {}),
        ...(replaced ? { spentIsk: Math.min(b.costIsk, MAX_ISK) } : {}) });
    }
    if (replaced) {
      for (const e of composition) {
        if (e && typeof e.hullGroup === "string" && isId(e.count)) rows.push({ ...base, hull: e.hullGroup, replaced: e.count });
      }
    }
    if (rows.length > 0) {
      const w = addRowsInTx(tx, rows, b.at);
      if (!w.ok) return w;
    }
    return { ok: true, corp: after, insurance: Object.freeze({ insured: quote.insured, premium: quote.premium,
      burned, coverIsk: quote.coverIsk, replaced, ships }) };
  }

  function noteBuys(list) {
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || typeof r !== "object") continue;
      if (r.insured) {
        tally("capsuleers.policies", 1);
        if (r.premium > 0) tally("capsuleers.premiums", r.premium);
      } else tally("capsuleers.uninsuredBuys", 1);
    }
  }

  function onFleetLossInTx(tx, ev) {
    if (!ev || ev.factionId !== CAPSULEER_FACTION_ID) return { ok: true, skipped: true };
    if (typeof ev.fleetId !== "string" || !isAmount(ev.at) || !Array.isArray(ev.losses)) return invalid("event");
    const got = policies.getPolicyInTx(tx, ev.fleetId);
    if (!got.ok) return got;
    const pol = got.policy;
    if (!pol || pol.state !== POLICY_STATE.ACTIVE || pol.pool !== POOL.CAPSULEERS) return { ok: true, skipped: true };
    if (blocked()) {
      const closed = ev.destroyed === true;
      if (closed) {
        const pp = policies.payPolicyInTx(tx, { fleetId: pol.fleetId, expectedVersion: pol.version,
          paidIsk: pol.paidIsk, close: true, at: ev.at });
        if (!pp.ok) return pp;
        tally("capsuleers.policiesClosed", 1);
      }
      tally("blockedPayouts", 1);
      return { ok: true, paid: 0, unpaid: 0, closed, blocked: true };
    }
    const lost = shipsOf(ev.losses);
    const due = Math.min(lost * coverPerShip(pol.coverIsk, pol.ships), MAX_ISK);
    const pr = readPoolInTx(tx, POOL.CAPSULEERS);
    if (!pr.ok) return pr;
    let corp = null;
    if (ev.corporationId === pol.holderId) {
      const c = corps.getCorpByCorporationInTx(tx, pol.holderId);
      if (!c.ok) return c;
      corp = c.corp && c.corp.state === "ACTIVE" ? c.corp : null;
    }
    const room = corp && corp.iskBalance < maxIskBalance ? maxIskBalance - corp.iskBalance : 0;
    const { paid, unpaid } = payoutOf({ dueIsk: due, coverLeftIsk: pol.coverIsk - pol.paidIsk,
      availableIsk: pr.pool ? pr.pool.balance : 0, roomIsk: room });
    const close = ev.destroyed === true;
    if (paid > 0) {
      const cr = corps.credit(tx, { slot: corp.corpSlot, expectedVersion: corp.version, amount: paid,
        maxBalance: maxIskBalance, at: ev.at });
      if (!cr.ok) return cr;
    }
    if (paid > 0 || close) {
      const pp = policies.payPolicyInTx(tx, { fleetId: pol.fleetId, expectedVersion: pol.version,
        paidIsk: pol.paidIsk + paid, close, at: ev.at });
      if (!pp.ok) return pp;
    }
    if (paid > 0 || unpaid > 0) {
      const pd = applyPoolDeltaInTx(tx, POOL.CAPSULEERS, { payouts: paid, unpaid }, ev.at,
        pr.pool ? pr.pool.version : 0);
      if (!pd.ok) return pd;
    }
    if (paid > 0) {
      const w = addRowsInTx(tx, [{ day: Math.floor(ev.at / DAY_MS), actor: ACTOR.CAPSULEERS,
        regionId: regionOf(ev.systemId), hull: ALL_HULLS, payouts: paid }], ev.at);
      if (!w.ok) return w;
    }
    if (paid > 0) tally("capsuleers.payouts", paid);
    if (unpaid > 0) tally("capsuleers.payoutUnpaid", unpaid);
    if (close) tally("capsuleers.policiesClosed", 1);
    return { ok: true, paid, unpaid, closed: close };
  }

  function pruneInTx(tx, beforeAt, limit) {
    return policies.pruneClosedInTx(tx, beforeAt, limit);
  }

  return Object.freeze({ buyInTx, noteBuys, onFleetLossInTx, pruneInTx });
}

module.exports = { createCapsuleerInsurance, quoteBuy, shipsOf };
