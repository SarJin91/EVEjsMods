"use strict";

const assert = require("node:assert/strict");
const { applyMaterialValues, isPlaceholderRecipe } = require("../../lib/core/itemValue");
const { buildCatalog } = require("../../lib/core/catalog");
const { targetPoints } = require("../../lib/core/research");
const { cfg } = require("../helpers");

const PRICES = Object.freeze({ 34: 2, 35: 10 });
const priceOf = (typeId) => PRICES[typeId] || 0;

function recipe(productTypeId, materials, extra = {}) {
  return { blueprintTypeId: 100000 + productTypeId, productTypeId, maxRuns: 10, outputPerRun: 1, bpPublished: true,
    copyable: true, productCategoryId: 7, productGroupId: 1, productName: `Product ${productTypeId}`,
    blueprintName: `Blueprint ${productTypeId}`, activity: "manufacturing", productBasePrice: 0,
    materials: materials.map(([typeId, quantity]) => ({ typeId, quantity })), ...extra };
}

function valuesOf(rows, c) {
  return new Map(applyMaterialValues(rows, priceOf, c).map((row) => [row.productTypeId, row.materialValue]));
}

module.exports = ({ test }) => {
  test("placeholder recipe counts as no value and falls back to the flat target", () => {
    const c = cfg();
    const ship = { productCategoryId: 6, productBasePrice: 36000000 };
    const rows = applyMaterialValues([recipe(1, [[34, 1]], ship), recipe(2, [[34, 2778]], ship),
      recipe(3, [[34, 1], [35, 1]])], priceOf, c);
    assert.deepEqual(rows.map((row) => row.placeholderRecipe), [true, false, false]);
    const catalog = buildCatalog(rows, c);
    assert.equal(targetPoints(catalog.byProduct(1), c), c.pointsToBpo * c.shipPointsMultiplier);
    assert.equal(targetPoints(catalog.byProduct(2), c), 550);
    assert.equal(catalog.byProduct(3).value, 12);
    const limit = c.pointsScalePlaceholderValue;
    const single = { materials: [{ typeId: 34, quantity: 1 }] };
    assert.deepEqual([limit, limit + 1, 0].map((value) => isPlaceholderRecipe(single, value, c)), [true, false, false]);
    assert.equal(isPlaceholderRecipe(single, 2, cfg({ pointsScalePlaceholderValue: 0 })), false);
  });

  test("material without a price is valued from its own recipe per unit", () => {
    const rows = () => [recipe(1, [[34, 1000]]), recipe(2, [[1, 1], [35, 50]]),
      recipe(3, [[35, 100]], { outputPerRun: 10 }), recipe(4, [[3, 5], [2, 1]])];
    assert.deepEqual([...valuesOf(rows(), cfg())], [[1, 2000], [2, 2500], [3, 1000], [4, 3000]]);
    assert.deepEqual([...valuesOf(rows(), cfg({ pointsScaleRecipeDepth: 1 }))],
      [[1, 2000], [2, 2500], [3, 1000], [4, 1000]]);
    assert.deepEqual([...valuesOf(rows(), cfg({ pointsScaleRecipeDepth: 0 }))],
      [[1, 2000], [2, 500], [3, 1000], [4, 0]]);
  });

  test("recipe loops end and the value does not depend on the row order", () => {
    const rows = () => [recipe(1, [[2, 1], [34, 100]]), recipe(2, [[1, 1], [35, 10]]), recipe(3, [[3, 1], [34, 5]]),
      recipe(4, [[1, 1]])];
    const forward = valuesOf(rows(), cfg());
    assert.deepEqual([...forward], [[1, 300], [2, 300], [3, 10], [4, 300]]);
    const backward = valuesOf(rows().reverse(), cfg());
    for (const [typeId, value] of forward) assert.equal(backward.get(typeId), value, String(typeId));
  });

  test("an estimate from recipes alone does not lower the product price", () => {
    const rows = applyMaterialValues([recipe(1, [[34, 100]]), recipe(2, [[1, 1]], { productBasePrice: 9000 }),
      recipe(3, [[1, 1], [34, 1]], { productBasePrice: 9000 })], priceOf, cfg());
    const catalog = buildCatalog(rows, cfg());
    assert.equal(catalog.byProduct(2).value, 9000);
    assert.equal(catalog.byProduct(3).value, 202);
  });

  test("a Tech II target is never below its Tech I base", () => {
    const c = cfg();
    const inventions = [{ blueprintTypeId: 100002, materials: [] }];
    const rows = [recipe(1, [[35, 1000000]], { inventions }), recipe(2, [[34, 500]]),
      recipe(3, [[35, 1000000]], { productName: "Pack Rig I" }), recipe(4, [[34, 500]], { productName: "Pack Rig II" }),
      recipe(5, [[34, 500]], { productName: "Pack Rig II", productGroupId: 2 })];
    const catalog = buildCatalog(applyMaterialValues(rows, priceOf, c), c);
    const target = (typeId) => targetPoints(catalog.byProduct(typeId), c);
    assert.ok(target(1) > target(5));
    assert.equal(target(2), target(1));
    assert.equal(target(4), target(3));
    const flat = cfg({ pointsScaleEnabled: false });
    assert.equal(targetPoints(catalog.byProduct(2), flat), flat.pointsToBpo);
  });
};
