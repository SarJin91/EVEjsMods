"use strict";

const S = require("./schema");

const MAX_BACKOFF_SHIFT = 30;

const STEPS = Object.freeze({
  [S.RESERVED]: Object.freeze({ ok: S.CHARGED, permanent: S.CANCELLED, exhausted: S.CANCELLED }),
  [S.CHARGED]: Object.freeze({ ok: S.DELIVERED, permanent: S.REFUNDING, exhausted: S.REFUNDING }),
  [S.DELIVERED]: Object.freeze({ ok: S.DONE, permanent: null, exhausted: null, stuck: "payoutStuck" }),
  [S.REFUNDING]: Object.freeze({ ok: S.CANCELLED, permanent: null, exhausted: null, stuck: "refundStuck" }),
});

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPositive = (v) => Number.isSafeInteger(v) && v >= 1;
const reasonOf = (r) => (typeof r.reason === "string" && r.reason !== ""
  ? r.reason.slice(0, S.MAX_REASON_LENGTH) : "STEP_FAILED");

function backoffAt(at, attempts, limits) {
  const shift = Math.min(attempts, limits.maxSaleAttempts - 1, MAX_BACKOFF_SHIFT);
  return Math.min(Number.MAX_SAFE_INTEGER, at + limits.retryBackoffMs * 2 ** shift);
}

function nextSale(sale, result, limits) {
  if (!sale || !S.SALE_STATES.includes(sale.state) || !isCount(sale.attempts)) {
    return { ok: false, reason: "SALE_INVALID" };
  }
  if (!limits || !isPositive(limits.maxSaleAttempts) || !isCount(limits.retryBackoffMs)) {
    return { ok: false, reason: "LIMITS_INVALID" };
  }
  const step = STEPS[sale.state];
  if (!step) return { ok: false, reason: "SALE_FINAL", state: sale.state };
  if (!result || typeof result.ok !== "boolean" || !isCount(result.at)) return { ok: false, reason: "RESULT_INVALID" };
  const at = result.at;
  if (result.ok) return { ok: true, to: step.ok, patch: { attempts: 0, nextStepAt: at, failReason: null } };
  const failReason = reasonOf(result);
  const attempts = sale.attempts + 1;
  if (step.stuck) {
    return { ok: true, to: sale.state, patch: { attempts, nextStepAt: backoffAt(at, sale.attempts, limits), failReason },
      stuck: attempts === limits.maxSaleAttempts ? step.stuck : null };
  }
  if (result.permanent === true) return { ok: true, to: step.permanent, patch: { attempts: 0, nextStepAt: at, failReason } };
  if (attempts >= limits.maxSaleAttempts) {
    return { ok: true, to: step.exhausted, patch: { attempts: 0, nextStepAt: at, failReason } };
  }
  return { ok: true, to: sale.state, patch: { attempts, nextStepAt: backoffAt(at, sale.attempts, limits), failReason } };
}

function createSaleMachine(limits) {
  const l = Object.freeze({ maxSaleAttempts: limits && limits.maxSaleAttempts,
    retryBackoffMs: limits && limits.retryBackoffMs });
  return Object.freeze({ next: (sale, result) => nextSale(sale, result, l) });
}

module.exports = { createSaleMachine, nextSale };
