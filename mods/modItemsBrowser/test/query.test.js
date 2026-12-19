"use strict";

const assert = require("node:assert/strict");
const { buildIndex } = require("../lib/catalog/index");
const { kindOf } = require("../lib/catalog/kinds");
const { queryPage, itemDetail } = require("../lib/catalog/query");
const { catalogFixture, ownersFixture, modInfoFixture } = require("./fixtures");

const PAGE_SIZE = 2;
const FACETS = 60;

function fixtureIndex() {
  return buildIndex(catalogFixture(), ownersFixture(), modInfoFixture(), kindOf);
}

function ids(result) {
  return result.rows.map((row) => row.typeId);
}

module.exports = function register({ test }) {
  test("MIB-Q1 queryPage filters, pages and counts cascading facets", () => {
    const index = fixtureIndex();
    const all = (filter, lang = "en") => queryPage(index, filter, lang, 10, FACETS);

    assert.deepEqual(ids(all({ mod: "livingNewEden" })), [340560, 340561]);
    assert.deepEqual(ids(all({ mod: "outlands" })), [360001, 350001, 350002, 350003]);

    const blueprints = all({ kind: "blueprint" });
    assert.equal(blueprints.total, 2);
    assert.ok(blueprints.rows.every((row) => row.categoryId === 9 && row.blueprint === true));

    assert.deepEqual(ids(all({ text: "fuel" })), [340560, 340561]);
    assert.deepEqual(ids(all({ text: "340560" })), [340560]);
    assert.deepEqual(ids(all({ text: "stacja" }, "pl")), [340560]);
    assert.equal(all({}, "pl").rows.find((row) => row.typeId === 340560).name, "Stacja paliwowa");

    const paged = queryPage(index, { page: 99 }, "en", PAGE_SIZE, FACETS);
    assert.equal(paged.ok, true);
    assert.deepEqual([paged.total, paged.pages, paged.page, paged.rows.length], [6, 3, 2, 2]);

    const structures = all({ mod: "outlands", category: 65 });
    assert.deepEqual(structures.facets.groups, [[1657, "Citadel", 2], [1658, "Keep", 1]]);
    assert.deepEqual(structures.facets.categories, [[65, "Structure", 3], [9, "Blueprint", 1]]);
    assert.deepEqual(structures.facets.mods, [["outlands", "Outlands", 4, true],
      ["livingNewEden", "Living New Eden", 2, false]]);
    assert.deepEqual(structures.facets.kinds, [["blueprint", 2], ["structure", 3], ["deployable", 1]]);

    const unknown = all({ mod: "nope" });
    assert.deepEqual([unknown.ok, unknown.total, unknown.rows.length, unknown.page], [true, 0, 0, 0]);

    assert.equal(all({ text: "fuel" }).facets.mods.length, 1);
    assert.deepEqual(Object.keys(all({}).rows[0]), ["typeId", "name", "groupName", "categoryId", "categoryName",
      "kind", "mods", "packId", "active", "blueprint"]);
  });

  test("MIB-DT1 itemDetail names materials, products and skills from the index and links blueprint and product", () => {
    const index = fixtureIndex();
    const blueprint = itemDetail(index, {
      typeID: 340561,
      descriptions: { en: "Builds a fuel station." },
      attributes: [{ attributeID: 4, name: "mass", value: 100 }, { attributeID: 9999, value: 2 }],
      effects: [11, 12],
      activities: {
        manufacturing: {
          time: 600,
          materials: [{ typeID: 350001, quantity: 2 }, { typeID: 34, quantity: 1000 }],
          products: [{ typeID: 340560, quantity: 1 }],
          skills: [{ typeID: 360001, level: 1 }, { typeID: 3380, level: 4 }],
        },
      },
    }, "pl");
    assert.equal(blueprint.ok, true);
    const item = blueprint.item;
    assert.deepEqual([item.typeId, item.productTypeId, item.productName, item.blueprintTypeId],
      [340561, 340560, "Stacja paliwowa", null]);
    assert.equal(item.description, "Builds a fuel station.");
    assert.deepEqual(item.packAttributes, [{ attributeId: 4, name: "mass", value: 100 },
      { attributeId: 9999, name: null, value: 2 }]);
    assert.deepEqual(item.packEffects, [11, 12]);
    const [manufacturing] = item.activities;
    assert.equal(manufacturing.activity, "manufacturing");
    assert.deepEqual(manufacturing.materials, [{ typeId: 350001, quantity: 2, name: "Outlands Citadel" },
      { typeId: 34, quantity: 1000, name: null }]);
    assert.deepEqual(manufacturing.products, [{ typeId: 340560, quantity: 1, name: "Stacja paliwowa" }]);
    assert.deepEqual(manufacturing.skills, [{ typeId: 360001, level: 1, name: "Drill Blueprint" },
      { typeId: 3380, level: 4, name: null }]);

    const product = itemDetail(index, { typeID: 340560 }, "pl").item;
    assert.deepEqual([product.name, product.blueprintTypeId, product.blueprintName],
      ["Stacja paliwowa", 340561, "Fuel Station Blueprint"]);
    assert.deepEqual(itemDetail(index, { typeID: 1 }, "en"), { ok: false, reason: "UNKNOWN_TYPE" });
  });
};
