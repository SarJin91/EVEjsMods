"use strict";

const { pricedProducts } = require("./ice/products");
const { STATION_TYPE_IDS } = require("./stations/types");

const RULES_KEY = Symbol.for("evejs.outlands.rules.v1");
const API_VERSION = 1;
const NOT_READY = Object.freeze({ ok: false, reason: "NOT_READY" });
const OFF = Object.freeze({ ok: false, reason: "OFF" });
const INTERNAL = Object.freeze({ ok: false, reason: "INTERNAL" });

/**
 * @typedef {{ok:true, units:number, free:boolean}
 *   |{ok:false, reason:"NO_MASS"|"OFF"|"NOT_READY"|"INTERNAL"}} FuelQuote
 * @typedef {{
 *   apiVersion:number, ready:boolean,
 *   gateFuel:{on:boolean, typeIds:number[], tonnesPerUnit:number, minUnits:number, maxUnits:number,
 *     freeGroupIds:number[], bayOn:boolean, bayJumps:number, quoteForType:(typeID:number)=>FuelQuote},
 *   gateToll:{on:boolean},
 *   iceBuyPrice:(typeID:number)=>number,
 *   empireMarket:{on:boolean, isVisibleAt:(stationID:number, typeID:number)=>boolean},
 *   insuranceBlock:boolean, fullLoot:boolean,
 *   medicalClone:{on:boolean, needsCloneBay:boolean},
 *   repairCostMultiplier:number,
 *   industrySpeed:{applied:boolean, multiplier:number|null},
 *   stations:{on:boolean, typeIds:number[]},
 *   hangarLimits:boolean }} RulesSnapshot
 */

function isOk(result) {
  return Boolean(result) && result.ok === true;
}

function frozenIds(values) {
  return Object.freeze((Array.isArray(values) ? values : []).map(Number));
}

function numberOr(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function gateFuelRule(settings, runtime) {
  const travel = runtime && runtime.gateTravel;
  const on = isOk(travel) && travel.fuel === "on" && typeof travel.quoteForType === "function";
  const quoteForType = (typeID) => {
    if (!runtime) return NOT_READY;
    if (!on) return OFF;
    try {
      return Object.freeze({ ...travel.quoteForType(typeID) });
    } catch (_err) {
      return INTERNAL;
    }
  };
  return Object.freeze({
    on,
    typeIds: frozenIds(settings.gateFuelTypeIds),
    tonnesPerUnit: numberOr(settings.gateFuelTonnesPerUnit, 0),
    minUnits: numberOr(settings.gateFuelMinUnits, 0),
    maxUnits: numberOr(settings.gateFuelMaxUnits, 0),
    freeGroupIds: frozenIds(settings.gateFuelFreeGroupIds),
    bayOn: on && isOk(runtime.fuelBay),
    bayJumps: numberOr(settings.gateFuelBayJumps, 0),
    quoteForType,
  });
}

function iceBuyPriceOf(settings, runtime) {
  const orders = runtime && runtime.iceBuyOrders;
  const on = isOk(orders) && orders.mode === "maintain";
  return (typeID) => {
    if (!on) return 0;
    const id = Number(typeID);
    const priced = pricedProducts(settings).find((product) => product.typeID === id);
    return priced ? priced.price : 0;
  };
}

function empireMarketRule(runtime) {
  const market = runtime && runtime.empireMarket;
  const on = isOk(market) && typeof market.isVisibleAt === "function";
  const isVisibleAt = (stationID, typeID) => {
    if (!on) return true;
    try {
      return market.isVisibleAt(stationID, typeID) === true;
    } catch (_err) {
      return true;
    }
  };
  return Object.freeze({ on, isVisibleAt });
}

function industrySpeedRule(runtime) {
  const speed = runtime && runtime.industrySpeed;
  const applied = isOk(speed) && (speed.action === "set" || speed.action === "unchanged");
  return Object.freeze({ applied, multiplier: applied ? numberOr(speed.value, null) : null });
}

function repairCostMultiplierOf(settings, runtime) {
  if (!runtime || settings.repairCostEnabled !== true) return 1;
  const status = runtime.repairCost;
  if (!status || status.applied !== true) return 1;
  return numberOr(settings.repairCostMultiplier, 1);
}

/** @returns {RulesSnapshot} runtime null means Outlands has not started yet. */
function buildRulesSnapshot(settings, runtime) {
  const opts = settings && typeof settings === "object" ? settings : {};
  const live = runtime && runtime.ready === true ? runtime : null;
  const medical = live && live.medicalClone;
  return Object.freeze({
    apiVersion: API_VERSION,
    ready: live !== null,
    gateFuel: gateFuelRule(opts, live),
    gateToll: Object.freeze({ on: Boolean(live) && isOk(live.gateTravel) && live.gateTravel.toll === true }),
    iceBuyPrice: iceBuyPriceOf(opts, live),
    empireMarket: empireMarketRule(live),
    insuranceBlock: Boolean(live) && isOk(live.insuranceBlock),
    fullLoot: Boolean(live) && isOk(live.fullLoot),
    medicalClone: Object.freeze({ on: isOk(medical), needsCloneBay: isOk(medical) && medical.cloneBay === "on" }),
    repairCostMultiplier: repairCostMultiplierOf(opts, live),
    industrySpeed: industrySpeedRule(live),
    stations: Object.freeze({ on: Boolean(live) && isOk(live.stations), typeIds: frozenIds(STATION_TYPE_IDS) }),
    hangarLimits: Boolean(live) && isOk(live.hangar),
  });
}

/** @returns {{ok:boolean, reason:string|null}} */
function publishRules(globalObj, snapshotFn) {
  if (!globalObj || (typeof globalObj !== "object" && typeof globalObj !== "function")) {
    return { ok: false, reason: "NO_GLOBAL" };
  }
  if (typeof snapshotFn !== "function") return { ok: false, reason: "NO_SNAPSHOT" };
  const snapshot = () => {
    try {
      return snapshotFn();
    } catch (_err) {
      return buildRulesSnapshot(null, null);
    }
  };
  globalObj[RULES_KEY] = Object.freeze({ apiVersion: API_VERSION, snapshot });
  return { ok: true, reason: null };
}

function unpublishRules(globalObj) {
  if (globalObj && Object.prototype.hasOwnProperty.call(globalObj, RULES_KEY)) delete globalObj[RULES_KEY];
  return { ok: true, reason: null };
}

module.exports = { RULES_KEY, API_VERSION, buildRulesSnapshot, publishRules, unpublishRules };
