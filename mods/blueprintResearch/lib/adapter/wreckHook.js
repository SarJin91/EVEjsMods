"use strict";

const WRAPPED = Symbol.for("blueprintResearch.wreck");
const SYMBOL = "destroyNativeNpcEntityWithWreck";

function safely(fn, onError, ...args) {
  if (typeof fn !== "function") return null;
  try {
    return fn(...args);
  } catch (err) {
    try {
      if (typeof onError === "function") onError(err);
    } catch (_err) {
    }
    return null;
  }
}

function wrapDestroy(exportsObject, handlers) {
  if (!exportsObject || typeof exportsObject[SYMBOL] !== "function") return { ok: false, reason: "SYMBOL_MISSING" };
  if (!handlers || typeof handlers.before !== "function" || typeof handlers.after !== "function") {
    return { ok: false, reason: "BAD_HANDLERS" };
  }
  const original = exportsObject[SYMBOL];
  if (original[WRAPPED] === true) return { ok: false, reason: "ALREADY_WRAPPED" };
  const { before, after, end, onError } = handlers;
  const wrapper = function blueprintResearchDestroyNpcWithWreck(systemID, shipEntity, options) {
    const ctx = safely(before, onError, systemID, shipEntity, options || {});
    let result;
    try {
      result = original.apply(this, arguments);
    } finally {
      if (ctx) safely(end, onError, ctx);
    }
    if (ctx) safely(after, onError, ctx, result);
    return result;
  };
  for (const symbol of Object.getOwnPropertySymbols(original)) {
    if (symbol !== WRAPPED) wrapper[symbol] = original[symbol];
  }
  wrapper[WRAPPED] = true;
  exportsObject[SYMBOL] = wrapper;
  return { ok: true };
}

module.exports = { WRAPPED, wrapDestroy };
