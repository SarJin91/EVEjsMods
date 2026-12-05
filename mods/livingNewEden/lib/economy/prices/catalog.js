"use strict";

const { ORE_TYPES } = require("../data/oreTypes");
const { GROUPS: HULL_RECIPES } = require("../data/hullRecipes");

const MINERAL_IDS = Object.freeze([34, 35, 36, 37, 38, 39, 40]);
const HULL_GROUPS = Object.freeze(["frigate", "destroyer", "cruiser", "battlecruiser", "battleship", "industrial",
  "mining_frigate", "mining_barge", "freighter"]);
const ORE_BANDS = Object.freeze(["highsec", "lowsec", "nullsec"]);
const AMMO = "ammo";

const MINERAL_COMMODITIES = Object.freeze(MINERAL_IDS.map((id) => `min:${id}`));
const HULL_COMMODITIES = Object.freeze(HULL_GROUPS.map((g) => `hull:${g}`));
const ORE_COMMODITIES = Object.freeze(ORE_BANDS.map((b) => `ore:${b}`));
const COMMODITIES = Object.freeze([...MINERAL_COMMODITIES, ...HULL_COMMODITIES, ...ORE_COMMODITIES, AMMO]);
const COMMODITY_SET = new Set(COMMODITIES);
const MAX_COMMODITY_LENGTH = 32;

const CLASS_TO_HULL_GROUP = Object.freeze({
  FRIGATE: "frigate",
  DESTROYER: "destroyer",
  CRUISER: "cruiser",
  BATTLECRUISER: "battlecruiser",
  BATTLESHIP: "battleship",
  MINING_FRIGATE: "mining_frigate",
  BARGE: "mining_barge",
  ORCA: "orca",
  INDUSTRIAL: "industrial",
  DST: "industrial",
  FREIGHTER: "freighter",
  EXPLORER: "frigate",
});

const ORE_BAND_FAMILIES = Object.freeze({
  highsec: Object.freeze(["Veldspar", "Scordite", "Pyroxeres", "Plagioclase"]),
  lowsec: Object.freeze(["Omber", "Kernite", "Jaspet", "Hemorphite", "Hedbergite"]),
  nullsec: Object.freeze(["Gneiss", "Dark Ochre", "Spodumain", "Crokite", "Bistot", "Arkonor", "Mercoxit"]),
});

const STOCK_KIND = Object.freeze({ MINERAL: "mineral", HULL: "hull" });
const SUPPLY_ITEM_KINDS = Object.freeze([STOCK_KIND.MINERAL, STOCK_KIND.HULL]);

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function bandMixOf(families) {
  const mix = Object.fromEntries(MINERAL_COMMODITIES.map((c) => [c, 0]));
  for (const ore of Object.values(ORE_TYPES)) {
    if (!ore || ore.grade !== 1 || !families.includes(ore.family)) continue;
    for (const [key, qty] of Object.entries(ore.minerals || {})) {
      const commodity = `min:${key.slice("type:".length)}`;
      if (own(mix, commodity) && Number.isFinite(qty) && qty > 0) mix[commodity] += qty;
    }
  }
  return Object.freeze(mix);
}

const ORE_BAND_MIX = Object.freeze(Object.fromEntries(ORE_BANDS.map((b) => [`ore:${b}`,
  bandMixOf(ORE_BAND_FAMILIES[b])])));

function mineralHullWeightsOf() {
  const out = {};
  for (const mineral of MINERAL_COMMODITIES) {
    const typeKey = `type:${mineral.slice("min:".length)}`;
    const list = [];
    for (const group of HULL_GROUPS) {
      const recipe = own(HULL_RECIPES, group) ? HULL_RECIPES[group] : null;
      if (!recipe || !recipe.minerals || !(recipe.mineralSum > 0)) continue;
      const qty = recipe.minerals[typeKey];
      if (Number.isFinite(qty) && qty > 0) list.push(Object.freeze([`hull:${group}`, qty / recipe.mineralSum]));
    }
    out[mineral] = Object.freeze(list);
  }
  return Object.freeze(out);
}

const MINERAL_HULL_WEIGHTS = mineralHullWeightsOf();

function mineralMixOf(recipe) {
  const parts = MINERAL_IDS.map((id) => {
    const qty = recipe && recipe.minerals ? recipe.minerals[`type:${id}`] : 0;
    return Object.freeze({ itemKey: `type:${id}`, weight: Number.isSafeInteger(qty) && qty > 0 ? qty : 0 });
  });
  return Object.freeze({ parts: Object.freeze(parts), total: parts.reduce((s, p) => s + p.weight, 0) });
}

const MINERAL_MIX = mineralMixOf(own(HULL_RECIPES, "frigate") ? HULL_RECIPES.frigate : null);

function isCommodity(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_COMMODITY_LENGTH
    && COMMODITY_SET.has(value);
}

function classToHullGroup(className) {
  return typeof className === "string" && own(CLASS_TO_HULL_GROUP, className) ? CLASS_TO_HULL_GROUP[className] : null;
}

function hullCommodityOfClass(className) {
  const group = classToHullGroup(className);
  const commodity = group === null ? null : `hull:${group}`;
  return commodity !== null && HULL_COMMODITIES.includes(commodity) ? commodity : null;
}

function commodityOfLedgerHull(hull) {
  if (typeof hull !== "string" || hull.length === 0) return null;
  const group = classToHullGroup(hull) || hull;
  const commodity = `hull:${group}`;
  return HULL_COMMODITIES.includes(commodity) ? commodity : null;
}

function warClassOf(commodity) {
  if (commodity === AMMO) return "ammo";
  if (typeof commodity !== "string") return null;
  if (commodity.startsWith("hull:")) return "hull";
  if (commodity.startsWith("min:")) return "mineral";
  if (commodity.startsWith("ore:")) return "ore";
  return null;
}

function stockKeyOf(commodity) {
  if (MINERAL_COMMODITIES.includes(commodity)) {
    return { itemKind: STOCK_KIND.MINERAL, itemKey: `type:${commodity.slice("min:".length)}` };
  }
  if (HULL_COMMODITIES.includes(commodity)) {
    return { itemKind: STOCK_KIND.HULL, itemKey: `group:${commodity.slice("hull:".length)}` };
  }
  return null;
}

function commodityOfStock(itemKind, itemKey) {
  if (typeof itemKey !== "string") return null;
  if (itemKind === STOCK_KIND.MINERAL && itemKey.startsWith("type:")) {
    const c = `min:${itemKey.slice("type:".length)}`;
    return MINERAL_COMMODITIES.includes(c) ? c : null;
  }
  if (itemKind === STOCK_KIND.HULL && itemKey.startsWith("group:")) {
    const c = `hull:${itemKey.slice("group:".length)}`;
    return HULL_COMMODITIES.includes(c) ? c : null;
  }
  return null;
}

module.exports = { MINERAL_IDS, HULL_GROUPS, ORE_BANDS, AMMO, MINERAL_COMMODITIES, HULL_COMMODITIES,
  ORE_COMMODITIES, COMMODITIES, MAX_COMMODITY_LENGTH, CLASS_TO_HULL_GROUP, ORE_BAND_FAMILIES, ORE_BAND_MIX,
  MINERAL_HULL_WEIGHTS, MINERAL_MIX, STOCK_KIND, SUPPLY_ITEM_KINDS, isCommodity, classToHullGroup, hullCommodityOfClass,
  commodityOfLedgerHull, warClassOf,
  stockKeyOf, commodityOfStock };
