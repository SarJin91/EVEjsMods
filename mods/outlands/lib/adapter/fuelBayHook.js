"use strict";

const OVERRIDES_EXPORT = "getAttributeOverrides";
const FUEL_BAY_ATTRIBUTE_ID = 1549;
const REQUEST = /(^|[\\/])dogma[\\/]gmDogmaOverrides(\.js)?$/;
const PARENT = /[\\/]services[\\/]fitting[\\/]liveFittingState\.js$/;

function fuelBayWanted(settings) {
  return Boolean(settings) && settings.gateFuelEnabled === true && settings.gateFuelBayEnabled === true;
}

function fittingStateCached(moduleApi) {
  const cache = moduleApi && moduleApi._cache;
  return Boolean(cache) && Object.keys(cache).some((file) => PARENT.test(file));
}

function isEmpty(value) {
  for (const _key in value) return false;
  return true;
}

function createFuelBayHook({ logger, planner = null }) {
  let current = planner;
  let status = { applied: false, reason: null };
  let failures = 0;
  let failureLogged = false;
  const onlyFuelBay = new Map();

  function fuelBayOnly(typeID, capacity) {
    const cached = onlyFuelBay.get(typeID);
    if (cached && cached[FUEL_BAY_ATTRIBUTE_ID] === capacity) return cached;
    const created = Object.freeze({ [FUEL_BAY_ATTRIBUTE_ID]: capacity });
    onlyFuelBay.set(typeID, created);
    return created;
  }

  function noteFailure(err) {
    failures += 1;
    if (failureLogged) return;
    failureLogged = true;
    try {
      logger.logError("fuel bay: capacity not added - ship keeps its own fuel bay", err);
    } catch (_ignored) {
    }
  }

  function createView(exportsObject) {
    function getAttributeOverrides(item) {
      const base = exportsObject[OVERRIDES_EXPORT].apply(exportsObject, arguments);
      if (current === null || !item || typeof item !== "object" || !base || typeof base !== "object") return base;
      try {
        const capacity = current.capacityFor(item.typeID);
        if (!(capacity > 0) || FUEL_BAY_ATTRIBUTE_ID in base) return base;
        if (isEmpty(base)) return fuelBayOnly(Number(item.typeID), capacity);
        return { [FUEL_BAY_ATTRIBUTE_ID]: capacity, ...base };
      } catch (err) {
        noteFailure(err);
        return base;
      }
    }
    return Object.create(exportsObject, { [OVERRIDES_EXPORT]: { value: getAttributeOverrides, enumerable: true } });
  }

  return {
    name: "fuelBay",
    request: REQUEST,
    parent: PARENT,
    match: (request) => REQUEST.test(request),
    replace(exportsObject) {
      if (!exportsObject || typeof exportsObject[OVERRIDES_EXPORT] !== "function") {
        status = { applied: false, reason: "EXPORT_MISSING" };
        return exportsObject;
      }
      status = { applied: true, reason: null };
      return createView(exportsObject);
    },
    setPlanner(next) {
      current = next && typeof next.capacityFor === "function" ? next : null;
    },
    state: () => ({ ...status, planner: current !== null, failures }),
  };
}

function describeFuelBay(settings, result) {
  if (!fuelBayWanted(settings)) return "fuel bay: off - disabled";
  if (result && result.ok === true) {
    return `fuel bay: on (${settings.gateFuelBayJumps} jumps, min ${settings.gateFuelBayMinM3} m3)`;
  }
  const reason = (result && result.reason) || "NOT_LOADED";
  return `fuel bay: off - ${reason}${result && result.detail ? `: ${result.detail}` : ""}`;
}

module.exports = { FUEL_BAY_ATTRIBUTE_ID, REQUEST, PARENT, fuelBayWanted, fittingStateCached, createFuelBayHook,
  describeFuelBay };
