"use strict";

const { makeRepairPrice } = require("../travel/repairPrice");

const PRICE_EXPORT = "getAdjustedAveragePrice";
const REQUEST = /[\\/]reprocessing[\\/]reprocessingStaticData(\.js)?$/;
const PARENT = /[\\/]services[\\/]station[\\/]repairRuntime\.js$/;

function repairCostWanted(settings) {
  return Boolean(settings) && settings.repairCostEnabled === true && settings.repairCostMultiplier !== 1;
}

function repairRuntimeCached(moduleApi) {
  const cache = moduleApi && moduleApi._cache;
  return Boolean(cache) && Object.keys(cache).some((file) => PARENT.test(file));
}

function createRepairPriceHook({ settings }) {
  let status = { applied: false, reason: null };
  return {
    name: "repairPrice",
    request: REQUEST,
    parent: PARENT,
    match: (request) => REQUEST.test(request),
    replace(exportsObject) {
      if (!exportsObject || typeof exportsObject[PRICE_EXPORT] !== "function") {
        status = { applied: false, reason: "EXPORT_MISSING" };
        return exportsObject;
      }
      try {
        const wrapped = makeRepairPrice(exportsObject[PRICE_EXPORT], settings.repairCostMultiplier);
        const view = Object.create(exportsObject, { [PRICE_EXPORT]: { value: wrapped, enumerable: true } });
        status = { applied: true, reason: null };
        return view;
      } catch (err) {
        status = { applied: false, reason: `INTERNAL: ${String((err && err.message) || err)}` };
        return exportsObject;
      }
    },
    state: () => ({ ...status }),
  };
}

function describeRepairCost(settings, status) {
  if (!repairCostWanted(settings)) return "repair cost: off - DISABLED";
  if (status && status.applied === true) return `repair cost: x${settings.repairCostMultiplier} at NPC stations`;
  return `repair cost: off - ${(status && status.reason) || "NOT_LOADED"}`;
}

module.exports = { REQUEST, PARENT, repairCostWanted, repairRuntimeCached, createRepairPriceHook, describeRepairCost };
