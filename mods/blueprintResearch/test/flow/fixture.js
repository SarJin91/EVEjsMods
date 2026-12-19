"use strict";

const { buildCatalog } = require("../../lib/core/catalog");
const { buildRecipeGraph } = require("../../lib/core/recipes");

const CHAR = 90000001;
const SHIP = Object.freeze({ productTypeId: 11000, blueprintTypeId: 11001 });
const COMP_A = Object.freeze({ productTypeId: 12000, blueprintTypeId: 12001 });
const COMP_B = Object.freeze({ productTypeId: 12100, blueprintTypeId: 12101 });
const REACT_C = Object.freeze({ productTypeId: 13000, blueprintTypeId: 13001 });
const REACT_D = Object.freeze({ productTypeId: 14000, blueprintTypeId: 14001 });
const RAW = 34;
const MOON = 16633;

const PRICES = Object.freeze({ [COMP_A.productTypeId]: 100, [COMP_B.productTypeId]: 100,
  [REACT_C.productTypeId]: 10, [REACT_D.productTypeId]: 10, [RAW]: 0, [MOON]: 1 });

function mat(typeId, quantity) {
  return { typeId, quantity };
}

function row(ids, materials, extra = {}) {
  return { ...ids, maxRuns: 10, bpPublished: true, copyable: true, productCategoryId: 7, activity: "manufacturing",
    reaction: false, materials, productName: `Product ${ids.productTypeId}`,
    blueprintName: `Blueprint ${ids.blueprintTypeId}`, ...extra };
}

function formula(ids, materials) {
  return row(ids, materials, { copyable: false, activity: "reaction", reaction: true, productCategoryId: 4 });
}

function treeRows() {
  return [
    row(SHIP, [mat(COMP_A.productTypeId, 6), mat(COMP_B.productTypeId, 4), mat(RAW, 1000)],
      { productCategoryId: 6 }),
    row(COMP_A, [mat(REACT_C.productTypeId, 5), mat(MOON, 50)]),
    row(COMP_B, [mat(RAW, 300)]),
    formula(REACT_C, [mat(REACT_D.productTypeId, 10)]),
    formula(REACT_D, [mat(MOON, 100)]),
  ];
}

function typeFacts(typeId) {
  return Object.prototype.hasOwnProperty.call(PRICES, typeId)
    ? { basePrice: PRICES[typeId], groupId: 1, categoryId: 4, published: true, name: `type ${typeId}` } : null;
}

function treeWorld(c, rows = treeRows()) {
  const catalog = buildCatalog(rows, c);
  const graph = buildRecipeGraph(rows, catalog, typeFacts, c);
  return { rows, catalog, graph };
}

function asObject(map) {
  return Object.fromEntries([...map].map(([key, value]) => [String(key), value]));
}

module.exports = { CHAR, SHIP, COMP_A, COMP_B, REACT_C, REACT_D, RAW, MOON, row, formula, mat, treeRows, typeFacts,
  treeWorld, asObject };
