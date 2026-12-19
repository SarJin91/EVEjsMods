"use strict";

const SEED_WRAPPED = Symbol.for("blueprintResearch.seedDelivery");
const INDUSTRY_WRAPPED = Symbol.for("blueprintResearch.industryDelivery");
const CUSTODY_MODULE = "services/inventory/marketItemCustody";
const INDUSTRY_MODULE = "services/industry/industryRuntimeState";
const SEED_SYMBOL = "grantSeedItem";
const INDUSTRY_SYMBOLS = Object.freeze(["deliverIndustryJob", "deliverManufacturingJob"]);

function reportError(onError, err) {
  try {
    if (typeof onError === "function") onError(err);
  } catch (_err) {
  }
}

function wrapFunction(original, marker, after, onError) {
  const wrapper = function blueprintResearchNoPointsDelivery() {
    const result = original.apply(this, arguments);
    try {
      after(arguments, result);
    } catch (err) {
      reportError(onError, err);
    }
    return result;
  };
  for (const symbol of Object.getOwnPropertySymbols(original)) {
    if (symbol !== marker) wrapper[symbol] = original[symbol];
  }
  wrapper[marker] = true;
  return wrapper;
}

function wrapSeedDelivery(exportsObject, onDelivered, onError) {
  if (!exportsObject || typeof exportsObject[SEED_SYMBOL] !== "function") return { ok: false, reason: "SYMBOL_MISSING" };
  const original = exportsObject[SEED_SYMBOL];
  if (original[SEED_WRAPPED] === true) return { ok: false, reason: "ALREADY_WRAPPED" };
  exportsObject[SEED_SYMBOL] = wrapFunction(original, SEED_WRAPPED,
    (args, result) => onDelivered(args[0], result), onError);
  return { ok: true };
}

function wrapIndustryDelivery(exportsObject, onDelivered, onError) {
  if (!exportsObject || INDUSTRY_SYMBOLS.some((name) => typeof exportsObject[name] !== "function")) {
    return { ok: false, reason: "SYMBOL_MISSING" };
  }
  if (INDUSTRY_SYMBOLS.some((name) => exportsObject[name][INDUSTRY_WRAPPED] === true)) {
    return { ok: false, reason: "ALREADY_WRAPPED" };
  }
  for (const name of INDUSTRY_SYMBOLS) {
    exportsObject[name] = wrapFunction(exportsObject[name], INDUSTRY_WRAPPED,
      (args, result) => onDelivered(args[0], args[1], result), onError);
  }
  return { ok: true };
}

module.exports = { SEED_WRAPPED, INDUSTRY_WRAPPED, CUSTODY_MODULE, INDUSTRY_MODULE, SEED_SYMBOL, INDUSTRY_SYMBOLS,
  wrapSeedDelivery, wrapIndustryDelivery };
