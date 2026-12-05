"use strict";

const pricing = require("../../economy/prices/pricing");
const catalog = require("../../economy/prices/catalog");
const { BASE_PERMILLE } = require("../../economy/prices/model");
const { HULL_CLASS_NAMES } = require("../data/hullPools");
const { BANDS } = require("../schema");

const HULL_CLASS_COMMODITIES = Object.freeze(HULL_CLASS_NAMES.map((n) => catalog.hullCommodityOfClass(n)));
const ORE_BAND_COMMODITIES = Object.freeze(BANDS.map((b) => `ore:${b}`));

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createRegionPrices(deps) {
  const baseCosts = deps.hullIskCost;
  const baseFaction = deps.faction || null;
  const getPrices = deps.getPrices;
  const onFallback = typeof deps.onFallback === "function" ? deps.onFallback : () => {};
  const maxCached = Number.isSafeInteger(deps.maxCachedRegions) && deps.maxCachedRegions > 0
    ? deps.maxCachedRegions : 1;
  const cache = new Map();
  let lastFacade = null;
  let lastSnap = null;
  let live = false;

  function facadeOf() {
    const facade = safe(() => getPrices(), null);
    if (!facade || typeof facade.indexOf !== "function" || typeof facade.snapshot !== "function"
      || typeof facade.getStatus !== "function") {
      lastFacade = null;
      lastSnap = null;
      cache.clear();
      return null;
    }
    const snap = safe(() => facade.snapshot(), null);
    if (facade !== lastFacade || snap !== lastSnap) {
      lastFacade = facade;
      lastSnap = snap;
      cache.clear();
      const st = safe(() => facade.getStatus(), null);
      live = snap !== null && Boolean(st) && st.state === "on";
    }
    return live ? facade : null;
  }

  function entryOf(regionId) {
    const facade = facadeOf();
    if (facade === null) {
      onFallback();
      return null;
    }
    const hit = cache.get(regionId);
    if (hit) return hit;
    const indexOf = (region, commodity) => {
      if (commodity === null) return BASE_PERMILLE;
      const v = safe(() => facade.indexOf(region, commodity), BASE_PERMILLE);
      return Number.isSafeInteger(v) && v > 0 ? v : BASE_PERMILLE;
    };
    const costs = pricing.scaleCosts(baseCosts, (k) => indexOf(regionId, HULL_CLASS_COMMODITIES[k] || null));
    const faction = baseFaction === null ? null : Object.freeze({ ...baseFaction,
      oreSellIsk: Object.freeze(baseFaction.oreSellIsk.map((p, b) => pricing.scaleIsk(p,
        indexOf(regionId, ORE_BAND_COMMODITIES[b] || null)))),
      mineralSellIsk: pricing.scaleIsk(baseFaction.mineralSellIsk,
        pricing.basketIndexOf(indexOf, regionId, catalog.MINERAL_COMMODITIES)) });
    const entry = Object.freeze({ costs, faction });
    if (cache.size >= maxCached) cache.clear();
    cache.set(regionId, entry);
    return entry;
  }

  return Object.freeze({
    hullCostsOf(regionId) {
      const e = entryOf(regionId);
      return e === null ? baseCosts : e.costs;
    },
    factionOf(regionId) {
      const e = entryOf(regionId);
      return e === null || e.faction === null ? baseFaction : e.faction;
    },
    cachedRegions: () => cache.size,
  });
}

module.exports = { createRegionPrices, HULL_CLASS_COMMODITIES, ORE_BAND_COMMODITIES };
