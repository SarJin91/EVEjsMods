"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { rowsFromGame } = require("../../lib/adapter/catalogSource");
const { buildCatalog } = require("../../lib/core/catalog");
const { computeCoverage, packBlueprintsOf } = require("../../lib/core/coverage");
const { parsePackPaths } = require("../../lib/core/packPaths");
const facts = require("../../tools/coverageFacts");
const { SERVER_SRC, cfg } = require("../helpers");

const CUSTOM_TYPES_PACK = path.join(facts.REPO_ROOT, "mods", "customTypes", "lib", "pack.js");
const REWARD_STATE = path.join(SERVER_SRC, "services", "inventory", "blueprintRewardState.js");

const GROUPS = { 18: [4, "Mineral"], 41: [7, "Remote Shield Booster"], 121: [9, "Remote Shield Booster Blueprint"] };

function itemRow(typeID, groupID, name, published, basePrice) {
  return { typeID, groupID, categoryID: GROUPS[groupID][0], groupName: GROUPS[groupID][1], name, published,
    basePrice };
}

const ITEM_ROWS = [
  itemRow(34, 18, "Tritanium", true, 4),
  itemRow(405, 41, "'Micro' Remote Shield Booster", true, 9000),
  itemRow(3608, 41, "Small Remote Shield Booster I", true, 8000),
  itemRow(3609, 121, "Small Remote Shield Booster I Blueprint", true, 80000),
  itemRow(33196, 121, "Template Blueprint", false, 1),
];

const MANUFACTURING = (productTypeID) => ({ manufacturing: { time: 600, materials: [{ typeID: 34, quantity: 100 }],
  products: [{ typeID: productTypeID, quantity: 1 }] } });

const VANILLA_DEFINITIONS = [{ blueprintTypeID: 3609, productTypeID: 3608, maxProductionLimit: 300, published: true,
  activities: MANUFACTURING(3608) }];

const PACK = { packID: "research-blueprints-extra", version: 1,
  types: [{ typeID: 343000, sourceTypeID: 33196, overrides: { name: "'Micro' Remote Shield Booster Blueprint",
    groupID: 121, basePrice: 149880, published: true } }],
  blueprints: [{ blueprintTypeID: 343000, productTypeID: 405, maxProductionLimit: 200,
    activities: MANUFACTURING(405) }] };

const PACK_PATHS = parsePackPaths({ version: 1, packs: { "research-blueprints-extra": { blueprintTypeIdMin: 343000,
  blueprintTypeIdMax: 344222, paths: ["research"] } } });

function runtimeRows() {
  const { buildPlan } = require(CUSTOM_TYPES_PACK);
  const { isBlueprintCopyRewardType } = require(REWARD_STATE);
  const plan = buildPlan([{ file: "research-blueprints-extra.json", pack: PACK }],
    { itemTypeRows: ITEM_ROWS, blueprintDefinitions: VANILLA_DEFINITIONS });
  assert.deepEqual(plan.rejected, []);
  const registry = new Map(ITEM_ROWS.map((row) => [row.typeID, row]));
  for (const row of plan.packs[0].typeRows) registry.set(row.typeID, row);
  const definitions = [...VANILLA_DEFINITIONS, ...plan.packs[0].definitions];
  return rowsFromGame({ listBlueprintDefinitions: () => definitions,
    resolveItemByTypeID: (typeId) => registry.get(Number(typeId)) || null, isBlueprintCopyRewardType }, cfg());
}

function toolRows() {
  const typeFact = (row) => [row.categoryID, row.groupID, row.basePrice, row.published ? 1 : 0, row.name];
  const product = ITEM_ROWS.find((row) => row.typeID === 3608);
  const data = { blueprints: [[3609, 3608, "manufacturing", 1, 1, product.categoryID, product.groupID,
    product.basePrice, product.name, [[34, 100]]]], materials: { 34: 4 }, groups: GROUPS,
  types: Object.fromEntries(ITEM_ROWS.filter((row) => row.typeID !== 3608).map((row) => [row.typeID, typeFact(row)])) };
  return facts.rowsFromFacts(data, [{ file: "research-blueprints-extra.json", pack: PACK }], cfg()).rows;
}

function coverageOf(rows, c) {
  const catalog = buildCatalog(rows, c, PACK_PATHS.researchRanges);
  return computeCoverage({ entries: catalog.sortedByName(), packBlueprints: packBlueprintsOf(rows, PACK_PATHS),
    packPaths: PACK_PATHS, cfg: c });
}

function summary(result) {
  return { total: result.total, covered: result.covered, byPath: { ...result.byPath },
    orphans: result.orphans.map((orphan) => orphan.typeId), paths405: [...result.pathsOf(405)] };
}

module.exports = ({ test }) => {
  test("coverage from game rows with a custom types pack equals the coverage tool", () => {
    if (!fs.existsSync(CUSTOM_TYPES_PACK)) return { skip: "mods/customTypes/lib/pack.js not found" };
    if (!fs.existsSync(REWARD_STATE)) return { skip: "server/src blueprintRewardState.js not found" };
    const c = cfg();
    const live = summary(coverageOf(runtimeRows(), c));
    assert.deepEqual(summary(coverageOf(toolRows(), c)), live);
    assert.deepEqual(live.orphans, []);
    assert.equal(live.paths405.includes("combat"), true);
  });

  test("game rows and tool rows give the same item value", () => {
    if (!fs.existsSync(CUSTOM_TYPES_PACK)) return { skip: "mods/customTypes/lib/pack.js not found" };
    if (!fs.existsSync(REWARD_STATE)) return { skip: "server/src blueprintRewardState.js not found" };
    const valuesOf = (rows) => buildCatalog(rows, cfg(), PACK_PATHS.researchRanges).sortedByName()
      .map((entry) => [entry.productTypeId, entry.value]);
    const live = valuesOf(runtimeRows());
    assert.deepEqual(valuesOf(toolRows()), live);
    assert.deepEqual(live.map((pair) => pair[1]), [400, 400]);
  });
};
