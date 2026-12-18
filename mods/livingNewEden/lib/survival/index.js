"use strict";

const { GROUPS } = require("../economy/data/hullRecipes");
const { RACES, FACTION_RACE } = require("../economy/data/hullTradeTypes");

const STATES = Object.freeze({ ON: "ON", OFF: "OFF", ABSENT: "ABSENT", NOT_READY: "NOT_READY", REFUSED: "REFUSED" });
const COUNTER_NAMES = Object.freeze(["ON", "OFF", "ABSENT", "NOT_READY", "REFUSED"]);
const PERMILLE = 1000;
const NO_IDS = Object.freeze([]);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function isTypeId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function representativeOf(group, factionId) {
  if (typeof group !== "string") return null;
  if (hasOwn(GROUPS, group) && isTypeId(GROUPS[group].representativeTypeId)) return GROUPS[group].representativeTypeId;
  const race = hasOwn(FACTION_RACE, String(factionId)) ? String(FACTION_RACE[String(factionId)]) : null;
  if (race !== null && hasOwn(RACES, race) && hasOwn(RACES[race], group) && isTypeId(RACES[race][group])) {
    return RACES[race][group];
  }
  for (const types of Object.values(RACES)) {
    if (hasOwn(types, group) && isTypeId(types[group])) return types[group];
  }
  return null;
}

function typeIdOf(entry, factionId) {
  if (entry && isTypeId(entry.typeId)) return entry.typeId;
  return representativeOf(entry && entry.hullGroup, factionId);
}

function signatureOf(state, rules) {
  if (rules === null) return state;
  const fuel = rules.gateFuel;
  return [state, fuel.on, fuel.typeIds.join(","), fuel.tonnesPerUnit, fuel.minUnits, fuel.maxUnits,
    fuel.freeGroupIds.join(","), fuel.bayOn, fuel.bayJumps, rules.gateToll.on, rules.empireMarket.on,
    rules.insuranceBlock].join("|");
}

function stateOfRead(read) {
  if (read && read.ok === true && read.rules) return { state: STATES.ON, reason: null };
  const reason = read && typeof read.reason === "string" ? read.reason : "INVALID";
  if (reason === "ABSENT") return { state: STATES.ABSENT, reason };
  if (reason === "NOT_READY") return { state: STATES.NOT_READY, reason };
  return { state: STATES.REFUSED, reason };
}

/**
 * @param {{read:()=>object, config:object, clock:{now:()=>number}, telemetry?:object, onChange?:Function,
 *   onRulesChange?:Function}} deps
 */
function createSurvivalRules(deps) {
  const settings = (deps.config && deps.config.survival) || {};
  const fuelSettings = settings.fuel || {};
  const marketSettings = settings.market || {};
  const enabled = settings.enabled === true;
  const refreshMs = settings.refreshMs;
  const telemetry = deps.telemetry && typeof deps.telemetry.count === "function" ? deps.telemetry : null;
  const unitsByType = new Map();
  let current = { state: null, reason: null, rules: null };
  let signature = null;
  let nextReadAt = -Infinity;

  function count(name, n = 1) {
    if (telemetry === null) return;
    try {
      telemetry.count(name, n);
    } catch (_err) {
    }
  }

  function noteState(next) {
    const nextSignature = signatureOf(next.state, next.rules);
    const changed = next.state !== current.state;
    const rulesChanged = nextSignature !== signature;
    if (rulesChanged) unitsByType.clear();
    signature = nextSignature;
    current = next;
    if (rulesChanged && typeof deps.onRulesChange === "function") {
      try {
        deps.onRulesChange(view());
      } catch (_err) {
      }
    }
    if (!changed) return;
    const name = next.state;
    count(`survival.contract.${name}`);
    if (typeof deps.onChange === "function") {
      try {
        deps.onChange(view());
      } catch (_err) {
      }
    }
  }

  function refresh() {
    if (!enabled) {
      if (signature === null) noteState({ state: STATES.OFF, reason: "DISABLED", rules: null });
      return current;
    }
    const now = deps.clock.now();
    if (now < nextReadAt) return current;
    nextReadAt = now + refreshMs;
    let read;
    try {
      read = deps.read();
    } catch (err) {
      read = { ok: false, reason: "INVALID", detail: String((err && err.message) || err) };
    }
    const { state, reason } = stateOfRead(read);
    noteState({ state, reason, rules: state === STATES.ON ? read.rules : null });
    return current;
  }

  function rulesOn() {
    const now = refresh();
    return now.state === STATES.ON ? now.rules : null;
  }

  function view() {
    const rules = current.rules;
    return Object.freeze({ state: current.state, reason: current.reason,
      fuel: rules !== null && rules.gateFuel.on && fuelSettings.enabled === true,
      market: rules !== null && rules.empireMarket.on && marketSettings.enabled === true,
      insurance: rules !== null && rules.insuranceBlock, toll: rules !== null && rules.gateToll.on });
  }

  function fuelRules() {
    const rules = rulesOn();
    return rules !== null && rules.gateFuel.on && fuelSettings.enabled === true ? rules : null;
  }

  function unitsPerJumpForType(typeId) {
    const rules = fuelRules();
    if (rules === null || !isTypeId(typeId)) return 0;
    if (unitsByType.has(typeId)) return unitsByType.get(typeId);
    const quote = rules.gateFuel.quoteForType(typeId);
    let units;
    if (quote.ok === true) {
      units = quote.free ? 0 : Math.ceil((quote.units * fuelSettings.costPermille) / PERMILLE);
    } else if (quote.reason === "NO_MASS") {
      units = 0;
      count("survival.fuel.noMass");
    } else if (quote.reason === "OFF") {
      return 0;
    } else {
      count("survival.fuel.quoteRefused");
      return fuelSettings.unknownHullUnits;
    }
    unitsByType.set(typeId, units);
    return units;
  }

  function fuelTypeIds() {
    const rules = fuelRules();
    return rules === null ? NO_IDS : rules.gateFuel.typeIds;
  }

  return Object.freeze({
    /** @returns {{state:"ON"|"OFF"|"ABSENT"|"NOT_READY"|"REFUSED", reason:string|null}} */
    status() {
      const now = refresh();
      return Object.freeze({ state: now.state, reason: now.reason });
    },
    describe() {
      refresh();
      return view();
    },
    fuelOn: () => fuelRules() !== null,
    fuelTypeIds,
    bayJumps() {
      const rules = fuelRules();
      return rules !== null && rules.gateFuel.bayOn ? rules.gateFuel.bayJumps : 0;
    },
    unitsPerJumpForType,
    unitsPerJumpForComposition(composition, factionId) {
      if (fuelRules() === null || !Array.isArray(composition)) return 0;
      let total = 0;
      for (const entry of composition) {
        const ships = entry && Number.isSafeInteger(entry.count) && entry.count > 0 ? entry.count : 0;
        if (ships === 0) continue;
        const typeId = typeIdOf(entry, factionId);
        if (typeId === null) {
          count("survival.fuel.noRepresentative");
          total += ships * fuelSettings.unknownHullUnits;
          continue;
        }
        total += ships * unitsPerJumpForType(typeId);
      }
      return total;
    },
    isotopeUnitIsk() {
      const rules = fuelRules();
      if (rules === null) return null;
      let lowest = null;
      for (const typeId of rules.gateFuel.typeIds) {
        const price = rules.iceBuyPrice(typeId);
        if (price > 0 && (lowest === null || price < lowest)) lowest = price;
      }
      return lowest === null ? null : (lowest * fuelSettings.pricePermille) / PERMILLE;
    },
    marketVisibleAt(npcStationId, typeId) {
      const rules = rulesOn();
      if (rules === null || !rules.empireMarket.on || marketSettings.enabled !== true) return true;
      return rules.empireMarket.isVisibleAt(npcStationId, typeId);
    },
    insuranceBlocked() {
      const rules = rulesOn();
      return rules !== null && rules.insuranceBlock;
    },
    tollOn() {
      const rules = rulesOn();
      return rules !== null && rules.gateToll.on;
    },
  });
}

module.exports = { STATES, COUNTER_NAMES, createSurvivalRules, typeIdOf };
