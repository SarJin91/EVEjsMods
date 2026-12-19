"use strict";

const { applyMaterialValues } = require("../core/itemValue");

const INDUSTRY_MODULE = "services/industry/industryStaticData";
const TYPES_MODULE = "services/inventory/itemTypeRegistry";
const BLUEPRINT_REWARD_MODULE = "services/inventory/blueprintRewardState";

const ACTIVITY = Object.freeze({ MANUFACTURING: "manufacturing", REACTION: "reaction" });

function activityOf(definition, name) {
  const activities = definition && definition.activities;
  const activity = activities && typeof activities === "object" ? activities[name] : null;
  return activity && typeof activity === "object" ? activity : null;
}

function listOf(activity, key) {
  return activity && Array.isArray(activity[key]) ? activity[key] : [];
}

function materialsOf(activity) {
  const out = [];
  for (const material of listOf(activity, "materials")) {
    const typeId = Number(material && material.typeID);
    const quantity = Number(material && material.quantity);
    if (Number.isSafeInteger(typeId) && typeId > 0 && Number.isFinite(quantity) && quantity > 0) {
      out.push({ typeId, quantity });
    }
  }
  return out;
}

function outputPerRunOf(definition, productTypeId) {
  const products = [...listOf(activityOf(definition, ACTIVITY.MANUFACTURING), "products"),
    ...listOf(activityOf(definition, ACTIVITY.REACTION), "products")];
  const product = products.find((entry) => entry && Number(entry.typeID) === productTypeId);
  return product ? Number(product.quantity) || 1 : 1;
}

function productTypeIdOf(definition) {
  const declared = Number(definition && definition.productTypeID);
  if (Number.isSafeInteger(declared) && declared > 0) return declared;
  const first = listOf(activityOf(definition, ACTIVITY.REACTION), "products")[0];
  const fallback = Number(first && first.typeID);
  return Number.isSafeInteger(fallback) && fallback > 0 ? fallback : 0;
}

function inventionsOf(definition) {
  const invention = activityOf(definition, "invention");
  const materials = materialsOf(invention);
  const out = [];
  for (const product of listOf(invention, "products")) {
    const blueprintTypeId = Number(product && product.typeID);
    if (Number.isSafeInteger(blueprintTypeId) && blueprintTypeId > 0) {
      out.push({ blueprintTypeId, materials: materials.map((m) => ({ ...m })) });
    }
  }
  return out;
}

function rowsFromGame(game, cfg) {
  const rows = [];
  const prices = new Map();
  const priceOf = (typeId) => {
    if (prices.has(typeId)) return prices.get(typeId);
    const type = game.resolveItemByTypeID(typeId);
    const price = Number(type && type.basePrice);
    const value = Number.isFinite(price) && price > 0 ? price : 0;
    prices.set(typeId, value);
    return value;
  };
  for (const definition of game.listBlueprintDefinitions()) {
    const blueprintTypeId = Number(definition && definition.blueprintTypeID);
    const productTypeId = productTypeIdOf(definition);
    const blueprintType = game.resolveItemByTypeID(blueprintTypeId);
    const productType = game.resolveItemByTypeID(productTypeId);
    if (!blueprintType || !productType) continue;
    const manufacturing = activityOf(definition, ACTIVITY.MANUFACTURING);
    const reaction = activityOf(definition, ACTIVITY.REACTION);
    const basePrice = Number(productType.basePrice);
    rows.push({
      blueprintTypeId,
      productTypeId,
      maxRuns: Number(definition.maxProductionLimit) || 0,
      outputPerRun: outputPerRunOf(definition, productTypeId),
      bpPublished: blueprintType.published !== false,
      copyable: game.isBlueprintCopyRewardType(blueprintType) === true,
      productCategoryId: Number(productType.categoryID) || 0,
      productName: String(productType.name || ""),
      blueprintName: String(blueprintType.name || ""),
      activity: manufacturing ? ACTIVITY.MANUFACTURING : reaction ? ACTIVITY.REACTION : "",
      materials: materialsOf(manufacturing || reaction),
      inventions: inventionsOf(definition),
      reaction: reaction !== null && manufacturing === null,
      productGroupId: Number(productType.groupID) || 0,
      productBasePrice: Number.isFinite(basePrice) && basePrice > 0 ? basePrice : 0,
    });
  }
  return applyMaterialValues(rows, priceOf, cfg);
}

function loadFunctions(adapter) {
  const pick = (relPath, name) => {
    const loaded = adapter.requireGame(relPath);
    if (!loaded || !loaded.ok) throw new Error(`${relPath}: ${(loaded && loaded.reason) || "load_failed"}`);
    const fn = loaded.exports && loaded.exports[name];
    if (typeof fn !== "function") throw new Error(`${relPath}.${name} missing`);
    return fn;
  };
  return {
    listBlueprintDefinitions: pick(INDUSTRY_MODULE, "listBlueprintDefinitions"),
    resolveItemByTypeID: pick(TYPES_MODULE, "resolveItemByTypeID"),
    isBlueprintCopyRewardType: pick(BLUEPRINT_REWARD_MODULE, "isBlueprintCopyRewardType"),
  };
}

function readCatalogRows(adapter, cfg) {
  try {
    return { ok: true, rows: rowsFromGame(loadFunctions(adapter), cfg) };
  } catch (err) {
    return { ok: false, reason: "CATALOG_UNAVAILABLE", detail: String((err && err.message) || err) };
  }
}

function createTypeNames(adapter) {
  let resolve = null;
  let failed = false;
  return (typeId) => {
    try {
      if (resolve === null && !failed) {
        const loaded = adapter.requireGame(TYPES_MODULE);
        const fn = loaded && loaded.ok && loaded.exports ? loaded.exports.resolveItemByTypeID : null;
        if (typeof fn === "function") resolve = fn;
        else failed = true;
      }
      const type = resolve ? resolve(Number(typeId)) : null;
      return type && type.name ? String(type.name) : "";
    } catch (_err) {
      return "";
    }
  };
}

function factsOf(type) {
  if (!type) return null;
  const basePrice = Number(type.basePrice);
  return Object.freeze({
    basePrice: Number.isFinite(basePrice) && basePrice > 0 ? basePrice : 0,
    groupId: Number(type.groupID) || 0,
    categoryId: Number(type.categoryID) || 0,
    published: type.published !== false,
    name: String(type.name || ""),
  });
}

function createTypeFacts(adapter) {
  const cache = new Map();
  let resolve = null;
  let failed = false;
  return (typeId) => {
    const id = Number(typeId);
    if (cache.has(id)) return cache.get(id);
    let facts = null;
    try {
      if (resolve === null && !failed) {
        const loaded = adapter.requireGame(TYPES_MODULE);
        const fn = loaded && loaded.ok && loaded.exports ? loaded.exports.resolveItemByTypeID : null;
        if (typeof fn === "function") resolve = fn;
        else failed = true;
      }
      facts = resolve ? factsOf(resolve(id)) : null;
    } catch (_err) {
      facts = null;
    }
    cache.set(id, facts);
    return facts;
  };
}

function createGroupTypes(adapter, wantedGroups, onUnavailable = null) {
  let index = null;
  let offReason = null;
  function build() {
    index = new Map();
    const wanted = typeof wantedGroups === "function" ? wantedGroups() : null;
    const loaded = adapter.requireGame(TYPES_MODULE);
    const list = loaded && loaded.ok && loaded.exports ? loaded.exports.listItemTypes : null;
    if (typeof list !== "function") {
      const cause = loaded && !loaded.ok && loaded.reason ? ` (${loaded.reason})` : "";
      throw new Error(`${TYPES_MODULE}.listItemTypes missing${cause}`);
    }
    const types = list();
    if (!Array.isArray(types)) throw new Error(`${TYPES_MODULE}.listItemTypes returned no list`);
    for (const type of types) {
      const facts = factsOf(type);
      const typeId = Number(type && type.typeID);
      if (!facts || !facts.published || facts.basePrice <= 0 || !Number.isSafeInteger(typeId) || typeId <= 0) continue;
      if (wanted && !wanted.has(facts.groupId)) continue;
      const ids = index.get(facts.groupId) || [];
      ids.push(typeId);
      index.set(facts.groupId, ids);
    }
    for (const [groupId, ids] of index) index.set(groupId, Object.freeze(ids.sort((a, b) => a - b)));
  }
  function groupTypes(groupId) {
    if (index === null) {
      try {
        build();
      } catch (err) {
        index = new Map();
        offReason = String((err && err.message) || err);
        try {
          if (typeof onUnavailable === "function") onUnavailable(offReason);
        } catch (_err) {
        }
      }
    }
    return index.get(Number(groupId)) || [];
  }
  groupTypes.offReason = () => offReason;
  return groupTypes;
}

module.exports = { ACTIVITY, rowsFromGame, readCatalogRows, createTypeNames, createTypeFacts, createGroupTypes,
  outputPerRunOf };
