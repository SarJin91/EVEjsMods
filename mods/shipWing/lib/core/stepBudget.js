"use strict";

function createStepBudget(opts = {}) {
  const hrNow = typeof opts.hrNow === "function" ? opts.hrNow : () => Number(process.hrtime.bigint()) / 1e6;
  const stepMs = Number(opts.stepMs);
  const deadlineAt = Number(opts.deadlineAt);
  const startedAt = hrNow();
  let calls = 0;
  let deferred = 0;
  let opened = false;
  let granted = false;

  function spent() {
    const now = hrNow();
    if (Number.isFinite(stepMs) && now - startedAt >= stepMs) return true;
    return Number.isFinite(deadlineAt) && now >= deadlineAt;
  }

  function admit() {
    if (!granted && (calls > 0 || opened) && spent()) {
      deferred += 1;
      return false;
    }
    granted = true;
    return true;
  }

  function take() {
    if (!admit()) return false;
    granted = false;
    calls += 1;
    return true;
  }

  return {
    spent,
    take,
    admit,
    open() {
      opened = true;
      granted = false;
    },
    get calls() {
      return calls;
    },
    get deferred() {
      return deferred;
    },
  };
}

function budgetOf(ctx) {
  const budget = ctx && ctx.budget;
  return budget && typeof budget.take === "function" && typeof budget.spent === "function" ? budget : null;
}

function takeStep(ctx) {
  const budget = budgetOf(ctx);
  return budget === null || budget.take() !== false;
}

// A read the next takeStep depends on: refused like a take, but the take after it still passes however long it ran.
function admitStep(ctx) {
  const budget = budgetOf(ctx);
  return budget === null || typeof budget.admit !== "function" || budget.admit() !== false;
}

function stepSpent(ctx) {
  const budget = budgetOf(ctx);
  return budget !== null && budget.spent() === true;
}

function openStep(ctx) {
  const budget = budgetOf(ctx);
  if (budget !== null && typeof budget.open === "function") budget.open();
}

function stepDeferred(ctx) {
  const budget = budgetOf(ctx);
  const n = budget === null ? 0 : Number(budget.deferred);
  return Number.isFinite(n) ? n : 0;
}

module.exports = { createStepBudget, takeStep, admitStep, stepSpent, openStep, stepDeferred };
