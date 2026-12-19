"use strict";

const { materialValueOf, positiveInt } = require("./catalog");

const RECIPE_ACTIVITIES = Object.freeze(["manufacturing", "reaction"]);

function nonNegative(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

function materialsOf(row) {
  return row && Array.isArray(row.materials) ? row.materials : [];
}

function isPlaceholderRecipe(row, materialValue, cfg) {
  return materialsOf(row).length === 1 && materialValue > 0
    && materialValue <= nonNegative(cfg && cfg.pointsScalePlaceholderValue);
}

function recipesByProduct(rows) {
  const picked = new Map();
  const rank = (row) => RECIPE_ACTIVITIES.indexOf(row.activity);
  for (const row of rows) {
    const productTypeId = positiveInt(row && row.productTypeId);
    if (productTypeId === 0 || rank(row) < 0 || materialsOf(row).length === 0) continue;
    const held = picked.get(productTypeId);
    if (!held || rank(row) < rank(held)
      || (rank(row) === rank(held) && row.blueprintTypeId < held.blueprintTypeId)) picked.set(productTypeId, row);
  }
  return picked;
}

function createUnitValues(rows, priceOf, cfg) {
  const recipes = recipesByProduct(rows);
  const maxDepth = Math.floor(nonNegative(cfg && cfg.pointsScaleRecipeDepth));
  const known = new Map();
  const open = new Set();

  function valueAt(typeId, depth) {
    const held = known.get(typeId);
    if (held && depth + held.height <= maxDepth) return held;
    const price = nonNegative(priceOf(typeId));
    const recipe = price > 0 ? null : recipes.get(typeId);
    if (!recipe) return keep(typeId, { value: price, height: 0, complete: true });
    if (open.has(typeId) || depth >= maxDepth) return { value: 0, height: 0, complete: false };
    open.add(typeId);
    let complete = true;
    let height = 0;
    const total = materialValueOf(recipe.materials, (materialTypeId) => {
      const part = valueAt(materialTypeId, depth + 1);
      if (!part.complete) complete = false;
      height = Math.max(height, part.height);
      return part.value;
    });
    open.delete(typeId);
    const value = isPlaceholderRecipe(recipe, total, cfg) ? 0 : total / (positiveInt(recipe.outputPerRun) || 1);
    const result = { value, height: height + 1, complete };
    // A value cut short by a loop or the depth limit depends on where the walk started, so it is not kept.
    return complete ? keep(typeId, result) : result;
  }

  function keep(typeId, result) {
    known.set(typeId, result);
    return result;
  }

  return (typeId, consumerTypeId) => {
    open.clear();
    open.add(consumerTypeId);
    return valueAt(typeId, 0).value;
  };
}

function applyMaterialValues(rows, priceOf, cfg) {
  const unitValueOf = createUnitValues(rows, priceOf, cfg);
  for (const row of rows) {
    row.materialValue = materialValueOf(row.materials, (typeId) => unitValueOf(typeId, row.productTypeId));
    row.materialsPriced = materialsOf(row).some((material) => nonNegative(priceOf(material.typeId)) > 0);
    row.placeholderRecipe = isPlaceholderRecipe(row, row.materialValue, cfg);
  }
  return rows;
}

module.exports = { isPlaceholderRecipe, createUnitValues, applyMaterialValues };
