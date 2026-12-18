"use strict";

const { premiumOf, splitPremium, payoutOf, insuranceBlockedBy } = require("../../lossReplacement/insuranceRules");
const { DAY_MS, MAX_ISK, POOL } = require("../../lossReplacement/schema");

const END_REASON = Object.freeze({ NONE: 0, BANKRUPT: 1 });
const PENDING_KEYS = Object.freeze(["premiums", "burned", "payouts", "unpaid"]);
const FLAG_KEYS = Object.freeze(["insuranceEnabled", "noFreeHulls", "bankruptcyEnabled"]);
const INT_RANGES = Object.freeze({ popPremiumPermillePerDay: [0, 1000], insuranceGraceMs: [0, 31536000000],
  bankruptFloorIsk: [0, MAX_ISK], bankruptAfterReviews: [1, 1000], reequipPerPass: [0, 1000] });
const INSURANCE_RANGES = Object.freeze({ payoutPermille: [0, 1000], burnPermille: [0, 1000], poolCapIsk: [0, MAX_ISK] });
const WALLET_RANGES = Object.freeze({ pilotIncomePermille: [0, 1000], pilotMineIncomePermille: [0, 1000],
  pilotMaxIsk: [0, 1000000000000] });

const inRange = (v, [min, max]) => Number.isSafeInteger(v) && v >= min && v <= max;
const intOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function populationLossSettingsOf(config, getSurvival) {
  const L = config && config.lossReplacement;
  if (!L || L.enabled !== true) return null;
  const P = L.population;
  if (!P || typeof P !== "object" || !FLAG_KEYS.some((k) => P[k] === true)) return null;
  const I = L.insurance;
  if (!I || typeof I !== "object") return null;
  for (const [k, range] of Object.entries(INT_RANGES)) if (!inRange(P[k], range)) return null;
  for (const [k, range] of Object.entries(INSURANCE_RANGES)) if (!inRange(I[k], range)) return null;
  return Object.freeze({ ...Object.fromEntries(FLAG_KEYS.map((k) => [k, P[k] === true])),
    ...Object.fromEntries(Object.keys(INT_RANGES).map((k) => [k, P[k]])),
    insurance: Object.freeze(Object.fromEntries(Object.keys(INSURANCE_RANGES).map((k) => [k, I[k]]))),
    wallet: walletSettingsOf(P), bankruptNews: P.bankruptcyEnabled === true && P.bankruptNewsEnabled === true,
    ...(typeof getSurvival === "function" ? { insuranceBlocked: insuranceBlockedBy(getSurvival) } : {}) });
}

function walletSettingsOf(P) {
  if (P.walletEnabled !== true || P.noFreeHulls !== true) return null;
  for (const [k, range] of Object.entries(WALLET_RANGES)) if (!inRange(P[k], range)) return null;
  return Object.freeze({ incomePermille: P.pilotIncomePermille, mineIncomePermille: P.pilotMineIncomePermille,
    maxIsk: P.pilotMaxIsk });
}

function premiumDue(classCounts, costs, permillePerDay, reviewMs) {
  if (!inRange(permillePerDay, [0, 1000]) || !Number.isSafeInteger(reviewMs) || reviewMs <= 0) return 0;
  let value = 0n;
  for (let k = 0; k < costs.length && k < classCounts.length; k += 1) {
    value += BigInt(intOf(costs[k])) * BigInt(intOf(classCounts[k]));
  }
  const due = (value * BigInt(permillePerDay) * BigInt(reviewMs)) / (1000n * BigInt(DAY_MS));
  return due > BigInt(MAX_ISK) ? MAX_ISK : Number(due);
}

function payoutDue(hullCost, payoutPermille) {
  return premiumOf(intOf(hullCost), payoutPermille);
}

function bankruptcyStep(rec, periodUnpaid, settings) {
  if (rec.isk >= settings.bankruptFloorIsk) return { brokeReviews: 0, bankrupt: false };
  const brokeReviews = intOf(rec.brokeReviews) + (periodUnpaid > 0 ? 1 : 0);
  return { brokeReviews, bankrupt: brokeReviews >= settings.bankruptAfterReviews };
}

function emptyPending() {
  return { premiums: 0, burned: 0, payouts: 0, unpaid: 0 };
}

function createPoolState(insurance) {
  let committed = 0;
  let pendingPayouts = 0;
  let pendingKept = 0;

  function charge(pending, premium) {
    const split = splitPremium({ premium, burnPermille: insurance.burnPermille,
      balance: Math.max(0, committed + pendingKept - pendingPayouts), capIsk: insurance.poolCapIsk });
    pending.premiums += premium;
    pending.burned += split.burned;
    pendingKept += split.toPool;
    return split;
  }

  function pay(pending, dueIsk, roomIsk) {
    const r = payoutOf({ dueIsk, coverLeftIsk: dueIsk, availableIsk: Math.max(0, committed - pendingPayouts),
      roomIsk });
    pending.payouts += r.paid;
    pending.unpaid += r.unpaid;
    pendingPayouts += r.paid;
    return r;
  }

  function deltaOf(rows) {
    const d = emptyPending();
    for (const row of rows) {
      const p = row && row.insPending;
      if (!p) continue;
      for (const k of PENDING_KEYS) d[k] += p[k];
    }
    return d;
  }

  function settle(snapshot) {
    pendingPayouts = Math.max(0, pendingPayouts - snapshot.payouts);
    pendingKept = Math.max(0, pendingKept - (snapshot.premiums - snapshot.burned));
  }

  return Object.freeze({ charge, pay, deltaOf, settle,
    setCommitted: (balance) => {
      committed = intOf(balance);
    },
    reset: () => {
      pendingPayouts = 0;
      pendingKept = 0;
    },
    status: () => Object.freeze({ committed, pendingPayouts, pendingKept,
      available: Math.max(0, committed - pendingPayouts) }) });
}

const isZero = (d) => PENDING_KEYS.every((k) => d[k] === 0);

module.exports = { END_REASON, PENDING_KEYS, FLAG_KEYS, POOL_NAME: POOL.POPULATION, populationLossSettingsOf,
  premiumDue, payoutDue, bankruptcyStep, emptyPending, createPoolState, isZero };
