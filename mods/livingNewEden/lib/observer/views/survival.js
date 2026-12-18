"use strict";

const { reserveTotalsInTx } = require("../../economy/fuel/fuelRepository");
const { METRICS: FUEL_METRICS } = require("../../economy/fuel/fuelService");

const VIEW_ID = "survival";
const VIEW_ORDER = 3;
const STATE_ON = "ON";
const MAX_ERROR_MESSAGE_CHARS = 200;
const DIRECT_COUNTERS = [...Object.values(FUEL_METRICS), "survival.fuel.noMass", "survival.fuel.quoteRefused",
  "survival.fuel.noRepresentative", "freeCorps.fuelShort", "trade.empireMarketContract",
  "lossReplacement.blockedPayouts"];
const COUNTERS = Object.freeze([...new Set(DIRECT_COUNTERS)].map((name) => Object.freeze({ key: name, metric: name }))
  .concat([Object.freeze({ key: "corps.econ.fuelUnpaid", metric: "population.corps.econ.fuelUnpaid" })]));
const COUNTER_NAMES = Object.freeze(COUNTERS.map((c) => c.key));
const EMPTY_FUEL = Object.freeze({ factions: 0, units: 0, spent: 0, bought: 0, shortfall: 0 });

const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_ERROR_MESSAGE_CHARS);

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function rulesOf(survival, fuelSettings) {
  const view = call(() => survival.describe(), null);
  const on = (key) => Boolean(view && view[key] === true);
  return [
    { rule: "gateFuel", on: on("fuel"), fuelTypeIds: [...call(() => survival.fuelTypeIds(), [])],
      bayJumps: call(() => survival.bayJumps(), 0), isotopeUnitIsk: call(() => survival.isotopeUnitIsk(), null),
      costPermille: fuelSettings.costPermille === undefined ? null : fuelSettings.costPermille,
      pricePermille: fuelSettings.pricePermille === undefined ? null : fuelSettings.pricePermille },
    { rule: "empireMarket", on: on("market") },
    { rule: "insuranceBlock", on: on("insurance") },
    { rule: "gateToll", on: on("toll"), appliedToLne: false },
  ];
}

function fuelTotalsOf(store) {
  if (!store || typeof store.transaction !== "function") return { fuel: EMPTY_FUEL, fuelReason: "NO_STORE" };
  try {
    const r = store.transaction("observer.survival", (tx) => reserveTotalsInTx(tx));
    const out = r && r.ok === true && r.value ? r.value : r;
    if (!out || out.ok !== true) return { fuel: EMPTY_FUEL, fuelReason: (out && out.reason) || "TX_FAILED" };
    return { fuel: out.totals, fuelReason: null };
  } catch (err) {
    return { fuel: EMPTY_FUEL, fuelReason: "READ_FAILED", fuelError: messageOf(err) };
  }
}

function countersOf(telemetry) {
  if (!telemetry || typeof telemetry.counter !== "function") return null;
  const out = {};
  for (const { key, metric } of COUNTERS) out[key] = call(() => telemetry.counter(metric), 0) || 0;
  return out;
}

/**
 * @param {{getSurvival:()=>object|null, getStore:()=>object|null, getTelemetry:()=>object|null,
 *   config:object, clock:{now:()=>number}}} deps
 */
function buildSurvivalView(deps) {
  const settings = (deps.config && deps.config.survival) || {};
  const fuelSettings = settings.fuel || {};
  return {
    title: "Outlands survival rules",
    order: VIEW_ORDER,
    getData() {
      const survival = call(() => deps.getSurvival(), null);
      const counters = countersOf(call(() => deps.getTelemetry(), null));
      if (!survival) {
        return { available: true, generatedAt: deps.clock.now(), state: "OFF", reason: "UNAVAILABLE", rules: [],
          fuel: EMPTY_FUEL, fuelReason: "NO_SURVIVAL", counters };
      }
      const status = call(() => survival.status(), { state: "REFUSED", reason: "STATUS_FAILED" });
      const rules = rulesOf(survival, fuelSettings);
      const totals = status.state === STATE_ON ? fuelTotalsOf(call(() => deps.getStore(), null))
        : { fuel: EMPTY_FUEL, fuelReason: status.state };
      return { available: true, generatedAt: deps.clock.now(), state: status.state, reason: status.reason, rules,
        ...totals, counters };
    },
  };
}

module.exports = { VIEW_ID, VIEW_ORDER, COUNTER_NAMES, COUNTERS, buildSurvivalView };
