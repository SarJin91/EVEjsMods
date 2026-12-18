"use strict";

const PERMILLE = 1000;

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPermille = (v) => Number.isSafeInteger(v) && v >= 0 && v <= PERMILLE;
const amountOr0 = (v) => (isAmount(v) ? v : 0);

function premiumOf(valueIsk, permille) {
  if (!isAmount(valueIsk) || !isPermille(permille)) return 0;
  const q = Math.floor(valueIsk / PERMILLE);
  const r = valueIsk % PERMILLE;
  return q * permille + Math.floor((r * permille) / PERMILLE);
}

function splitPremium(p) {
  const premium = p && isAmount(p.premium) ? p.premium : 0;
  if (premium === 0) return { toPool: 0, burned: 0 };
  const burnBase = premiumOf(premium, p.burnPermille);
  const kept = premium - burnBase;
  const balance = amountOr0(p.balance);
  const cap = amountOr0(p.capIsk);
  const room = cap > balance ? cap - balance : 0;
  const toPool = Math.min(kept, room);
  return { toPool, burned: premium - toPool };
}

function payoutOf(p) {
  const due = p && isAmount(p.dueIsk) ? p.dueIsk : 0;
  if (due === 0) return { paid: 0, unpaid: 0 };
  const paid = Math.min(due, amountOr0(p.coverLeftIsk), amountOr0(p.availableIsk), amountOr0(p.roomIsk));
  return { paid, unpaid: due - paid };
}

function coverPerShip(coverIsk, ships) {
  if (!isAmount(coverIsk) || !Number.isSafeInteger(ships) || ships < 1) return 0;
  return Math.floor(coverIsk / ships);
}

function checkPool(pool) {
  if (!pool || typeof pool !== "object") return { ok: false, reason: "POOL_INVARIANT" };
  const { balance, premiums, burned, payouts } = pool;
  if (![balance, premiums, burned, payouts].every(isAmount)) return { ok: false, reason: "POOL_INVARIANT" };
  if (balance !== premiums - burned - payouts) return { ok: false, reason: "POOL_INVARIANT" };
  return { ok: true };
}

function insuranceBlockedBy(getSurvival) {
  if (typeof getSurvival !== "function") return () => false;
  return () => {
    try {
      const survival = getSurvival();
      return Boolean(survival) && typeof survival.insuranceBlocked === "function" && survival.insuranceBlocked() === true;
    } catch (_err) {
      return false;
    }
  };
}

module.exports = { premiumOf, splitPremium, payoutOf, coverPerShip, checkPool, insuranceBlockedBy };
