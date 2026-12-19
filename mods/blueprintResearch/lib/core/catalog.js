"use strict";

const { isResearchBlueprint } = require("./packPaths");

const SHIP_CATEGORY_ID = 6;
const NONE = Object.freeze([]);
const TECH_ONE_SUFFIX = " I";
const TECH_TWO_SUFFIX = " II";

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function inRange(typeId, cfg) {
  return typeId >= cfg.excludeTypeIdMin && typeId <= cfg.excludeTypeIdMax;
}

function isGeneratedBlueprint(typeId, cfg) {
  return cfg.generatedBlueprintsEnabled === true
    && typeId >= cfg.generatedBlueprintTypeIdMin && typeId <= cfg.generatedBlueprintTypeIdMax;
}

function isExcludedByModRange(row, cfg, researchRanges = NONE) {
  const blueprintTypeId = positiveInt(row && row.blueprintTypeId);
  const productTypeId = positiveInt(row && row.productTypeId);
  if (isDeclaredResearch(blueprintTypeId, cfg, researchRanges)) return false;
  if (inRange(productTypeId, cfg)) return true;
  return inRange(blueprintTypeId, cfg) && !isGeneratedBlueprint(blueprintTypeId, cfg);
}

function isDeclaredResearch(blueprintTypeId, cfg, researchRanges) {
  // The generated range follows generatedBlueprintsEnabled even when a pack declares it as research.
  const generatedRange = blueprintTypeId >= cfg.generatedBlueprintTypeIdMin
    && blueprintTypeId <= cfg.generatedBlueprintTypeIdMax;
  return !generatedRange && isResearchBlueprint(blueprintTypeId, researchRanges);
}

function isModBlueprint(blueprintTypeId, cfg, researchRanges) {
  return isGeneratedBlueprint(blueprintTypeId, cfg) || isDeclaredResearch(blueprintTypeId, cfg, researchRanges);
}

function isAcceptedFormula(row, cfg) {
  return row.reaction === true && cfg.reactionFormulasEnabled === true;
}

function positiveNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

function materialValueOf(materials, priceOf) {
  let total = 0;
  for (const material of Array.isArray(materials) ? materials : []) {
    const quantity = positiveNumber(material && material.quantity);
    if (quantity === 0) continue;
    total += quantity * positiveNumber(priceOf(material.typeId));
  }
  return Number.isFinite(total) ? total : 0;
}

function valueOfRow(row) {
  if (row && row.placeholderRecipe === true) return 0;
  const materialValue = positiveNumber(row && row.materialValue);
  if (materialValue > 0 && row.materialsPriced !== false) return materialValue;
  const productValue = positiveNumber(row && row.productBasePrice) * (positiveInt(row && row.outputPerRun) || 1);
  return Math.max(materialValue, Number.isFinite(productValue) ? productValue : 0);
}

function entryOf(row, extra = {}) {
  const blueprintTypeId = positiveInt(row.blueprintTypeId);
  const productTypeId = positiveInt(row.productTypeId);
  const categoryId = positiveInt(row.productCategoryId);
  const productName = String(row.productName || `type ${productTypeId}`);
  return Object.freeze({
    productTypeId,
    blueprintTypeId,
    maxRuns: positiveInt(row.maxRuns),
    outputPerRun: positiveInt(row.outputPerRun) || 1,
    isShip: categoryId === SHIP_CATEGORY_ID,
    categoryId,
    productName,
    nameLower: productName.toLowerCase(),
    blueprintName: String(row.blueprintName || `type ${blueprintTypeId}`),
    reaction: row.reaction === true,
    groupId: positiveInt(row.productGroupId),
    value: valueOfRow(row),
    ...extra,
  });
}

function techOneBases(rows) {
  const invented = new Map();
  const byName = new Map();
  const nameKey = (row, name) => `${positiveInt(row.productGroupId)}:${name}`;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || positiveInt(row.blueprintTypeId) === 0 || positiveInt(row.productTypeId) === 0) continue;
    const name = String(row.productName || "");
    if (name.endsWith(TECH_ONE_SUFFIX) && !byName.has(nameKey(row, name))) byName.set(nameKey(row, name), row);
    for (const invention of Array.isArray(row.inventions) ? row.inventions : []) {
      const target = positiveInt(invention && invention.blueprintTypeId);
      if (target === 0 || target === positiveInt(row.blueprintTypeId)) continue;
      invented.set(target, [...(invented.get(target) || []), row]);
    }
  }
  return (row) => {
    const sources = invented.get(positiveInt(row.blueprintTypeId));
    if (sources) return Object.freeze(sources.map((source) => entryOf(source)));
    const name = String(row.productName || "");
    // Pack blueprints have no invention data, so their Tech I version is found by name.
    const source = name.endsWith(TECH_TWO_SUFFIX) ? byName.get(nameKey(row, name.slice(0, -1))) : null;
    return source ? Object.freeze([entryOf(source)]) : NONE;
  };
}

function buildCatalog(rows, cfg, researchRanges = NONE) {
  const basesOf = techOneBases(rows);
  const byProduct = new Map();
  const byBlueprint = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !(row.copyable === true || isAcceptedFormula(row, cfg))) continue;
    const blueprintTypeId = positiveInt(row.blueprintTypeId);
    const productTypeId = positiveInt(row.productTypeId);
    if (blueprintTypeId === 0 || productTypeId === 0) continue;
    if (isExcludedByModRange(row, cfg, researchRanges)) continue;
    const generated = isModBlueprint(blueprintTypeId, cfg, researchRanges);
    // Custom Types serves every pack blueprint type as unpublished, so mod ranges skip the published check.
    if (row.bpPublished !== true && !generated) continue;
    const previous = byProduct.get(productTypeId);
    if (previous) {
      const previousGenerated = isModBlueprint(previous.blueprintTypeId, cfg, researchRanges);
      if (generated && !previousGenerated) continue;
      if (!generated && previousGenerated) byBlueprint.delete(previous.blueprintTypeId);
    }
    const bases = basesOf(row);
    const entry = entryOf(row, bases.length > 0 ? { bases } : {});
    byProduct.set(productTypeId, entry);
    byBlueprint.set(blueprintTypeId, entry);
  }
  const lookup = (map) => (id) => map.get(positiveInt(id)) || null;
  const product = lookup(byProduct);
  const blueprint = lookup(byBlueprint);
  let sorted = null;
  function sortedByName() {
    if (sorted === null) {
      sorted = Object.freeze([...byProduct.values()].sort((a, b) => (a.nameLower < b.nameLower ? -1
        : a.nameLower > b.nameLower ? 1 : a.productTypeId - b.productTypeId)));
    }
    return sorted;
  }
  return Object.freeze({
    byProduct: product,
    byBlueprint: blueprint,
    resolve: (typeId) => product(typeId) || blueprint(typeId),
    sortedByName,
    size: byProduct.size,
  });
}

module.exports = { SHIP_CATEGORY_ID, positiveInt, isGeneratedBlueprint, materialValueOf, valueOfRow, entryOf,
  buildCatalog, isExcludedByModRange };
