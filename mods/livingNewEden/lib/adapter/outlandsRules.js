"use strict";

const RULES_KEY = Symbol.for("evejs.outlands.rules.v1");
const API_VERSION = 1;
const DETAIL_MAX_CHARS = 200;
const QUOTE_INVALID = Object.freeze({ ok: false, reason: "INVALID" });

function messageOf(err) {
  return String((err && err.message) || err);
}

function refuse(reason, detail) {
  if (detail === undefined || detail === null || detail === "") return { ok: false, reason };
  return { ok: false, reason, detail: String(detail).slice(0, DETAIL_MAX_CHARS) };
}

function objectOr(value) {
  return value && typeof value === "object" ? value : {};
}

function idsOf(values) {
  return Object.freeze((Array.isArray(values) ? values : []).filter((v) => Number.isSafeInteger(v) && v > 0));
}

function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function quoteOf(fn) {
  if (typeof fn !== "function") return () => QUOTE_INVALID;
  return (typeId) => {
    try {
      const quote = fn(typeId);
      if (!quote || typeof quote !== "object") return QUOTE_INVALID;
      if (quote.ok === true) {
        const units = finiteOr(quote.units, null);
        if (units === null || units < 0) return QUOTE_INVALID;
        return Object.freeze({ ok: true, units, free: quote.free === true });
      }
      return Object.freeze({ ok: false, reason: typeof quote.reason === "string" ? quote.reason : "INVALID" });
    } catch (_err) {
      return QUOTE_INVALID;
    }
  };
}

function visibleOf(fn) {
  if (typeof fn !== "function") return () => true;
  return (stationId, typeId) => {
    try {
      return fn(stationId, typeId) !== false;
    } catch (_err) {
      return true;
    }
  };
}

function iceBuyPriceOf(fn) {
  if (typeof fn !== "function") return () => 0;
  return (typeId) => {
    try {
      const price = fn(typeId);
      return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : 0;
    } catch (_err) {
      return 0;
    }
  };
}

function normalize(snapshot) {
  const fuel = objectOr(snapshot.gateFuel);
  const market = objectOr(snapshot.empireMarket);
  const fuelOn = fuel.on === true;
  return Object.freeze({
    gateFuel: Object.freeze({
      on: fuelOn,
      typeIds: idsOf(fuel.typeIds),
      tonnesPerUnit: finiteOr(fuel.tonnesPerUnit, 0),
      minUnits: finiteOr(fuel.minUnits, 0),
      maxUnits: finiteOr(fuel.maxUnits, 0),
      freeGroupIds: idsOf(fuel.freeGroupIds),
      bayOn: fuelOn && fuel.bayOn === true,
      bayJumps: finiteOr(fuel.bayJumps, 0),
      quoteForType: quoteOf(fuel.quoteForType),
    }),
    gateToll: Object.freeze({ on: objectOr(snapshot.gateToll).on === true }),
    iceBuyPrice: iceBuyPriceOf(snapshot.iceBuyPrice),
    empireMarket: Object.freeze({ on: market.on === true, isVisibleAt: visibleOf(market.isVisibleAt) }),
    insuranceBlock: snapshot.insuranceBlock === true,
  });
}

/**
 * Outlands publishes the key from its preload, so a snapshot read before its start is NOT_READY.
 * @returns {{ok:true, rules:object}|{ok:false, reason:"ABSENT"|"API_VERSION"|"INVALID"|"NOT_READY", detail?:string}}
 */
function readOutlandsRulesFrom(globalObj = globalThis) {
  const holder = globalObj && (typeof globalObj === "object" || typeof globalObj === "function") ? globalObj : null;
  if (holder === null) return refuse("ABSENT");
  const contract = holder[RULES_KEY];
  if (contract === undefined) return refuse("ABSENT");
  if (!contract || typeof contract !== "object") return refuse("INVALID", "contract");
  if (contract.apiVersion !== API_VERSION) return refuse("API_VERSION", contract.apiVersion);
  if (typeof contract.snapshot !== "function") return refuse("INVALID", "snapshot");
  let snapshot;
  try {
    snapshot = contract.snapshot();
  } catch (err) {
    return refuse("INVALID", messageOf(err));
  }
  if (!snapshot || typeof snapshot !== "object") return refuse("INVALID", "snapshot");
  if (snapshot.apiVersion !== undefined && snapshot.apiVersion !== API_VERSION) {
    return refuse("API_VERSION", snapshot.apiVersion);
  }
  if (snapshot.ready !== true) return refuse("NOT_READY");
  try {
    return { ok: true, rules: normalize(snapshot) };
  } catch (err) {
    return refuse("INVALID", messageOf(err));
  }
}

module.exports = { RULES_KEY, readOutlandsRulesFrom };
