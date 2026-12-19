"use strict";

const { buildCatalog } = require("../../lib/core/catalog");
const { buildRecipeGraph } = require("../../lib/core/recipes");
const { parsePackPaths } = require("../../lib/core/packPaths");
const { packBlueprintsOf } = require("../../lib/core/coverage");

const SHIP = Object.freeze({ productTypeId: 21000, blueprintTypeId: 21001 });
const BIG = Object.freeze({ productTypeId: 22000, blueprintTypeId: 22001 });
const SMALL = Object.freeze({ productTypeId: 23000, blueprintTypeId: 23001 });
const STARTER = Object.freeze({ productTypeId: 24000, blueprintTypeId: 24001 });
const PACKED = Object.freeze({ productTypeId: 349001, blueprintTypeId: 349000 });
const PRICES = Object.freeze({ [BIG.productTypeId]: 900, [SMALL.productTypeId]: 100 });

const PACK_DOC = Object.freeze({ version: 1, packs: {
  trophies: { blueprintTypeIdMin: 349000, blueprintTypeIdMax: 349009, paths: ["excluded"] } } });

function row(ids, categoryId, materials = []) {
  return { ...ids, maxRuns: 10, bpPublished: true, copyable: true, productCategoryId: categoryId,
    activity: "manufacturing", reaction: false, materials, productName: `Product ${ids.productTypeId}`,
    blueprintName: `Blueprint ${ids.blueprintTypeId}` };
}

function rows() {
  return [
    row(SHIP, 6, [{ typeId: BIG.productTypeId, quantity: 1 }, { typeId: SMALL.productTypeId, quantity: 1 }]),
    row(BIG, 17),
    row(SMALL, 17),
    row(STARTER, 4),
    row(PACKED, 17),
  ];
}

function typeFacts(typeId) {
  const price = PRICES[typeId] || 0;
  return { basePrice: price, groupId: 1, categoryId: 17, published: true, name: `type ${typeId}` };
}

function smallWorld(c) {
  const all = rows();
  const packPaths = parsePackPaths(PACK_DOC);
  const catalog = buildCatalog(all, c, packPaths.researchRanges);
  const graph = buildRecipeGraph(all, catalog, typeFacts, c);
  return { rows: all, packPaths, catalog, graph, entries: catalog.sortedByName(),
    packBlueprints: packBlueprintsOf(all, packPaths), starterIds: [STARTER.productTypeId] };
}

module.exports = { SHIP, BIG, SMALL, STARTER, PACKED, PACK_DOC, smallWorld };
