"use strict";

const assert = require("node:assert/strict");
const { buildCatalog, isExcludedByModRange, materialValueOf } = require("../../lib/core/catalog");
const { DEFAULTS, loadConfig } = require("../../config");
const { cfg, tempDir, removeDir } = require("../helpers");

function row(blueprintTypeId, productTypeId) {
  return { blueprintTypeId, productTypeId, maxRuns: 10, bpPublished: true, copyable: true, productCategoryId: 7,
    productName: `Product ${productTypeId}`, blueprintName: `Blueprint ${blueprintTypeId}` };
}

module.exports = ({ test }) => {
  test("entry value from materials, then product price", () => {
    const prices = { 34: 4, 35: 10 };
    const materials = [{ typeId: 34, quantity: 100 }, { typeId: 35, quantity: 5 }, { typeId: 99, quantity: 7 }];
    assert.equal(materialValueOf(materials, (typeId) => prices[typeId] || 0), 450);
    const withMaterials = { ...row(2455, 2454), materialValue: 450, productBasePrice: 9000, outputPerRun: 1 };
    assert.equal(buildCatalog([withMaterials], cfg()).byProduct(2454).value, 450);
    const priced = { ...row(2455, 2454), materialValue: 0, productBasePrice: 12, outputPerRun: 100 };
    assert.equal(buildCatalog([priced], cfg()).byProduct(2454).value, 1200);
    assert.equal(buildCatalog([row(2455, 2454)], cfg()).byProduct(2454).value, 0);
  });

  test("generated blueprint for a vanilla product is in the catalog", () => {
    const catalog = buildCatalog([row(342010, 2048)], cfg());
    assert.equal(catalog.size, 1);
    assert.equal(catalog.byBlueprint(342010).productTypeId, 2048);
    assert.equal(isExcludedByModRange(row(346999, 2048), cfg()), false);
    assert.equal(isExcludedByModRange(row(342000, 2048), cfg()), false);
    assert.equal(isExcludedByModRange(row(341999, 2048), cfg()), true);
  });

  test("game blueprint wins over a generated one for the same product, in either row order", () => {
    for (const rows of [[row(2455, 2454), row(342010, 2454)], [row(342010, 2454), row(2455, 2454)]]) {
      const catalog = buildCatalog(rows, cfg());
      assert.equal(catalog.size, 1);
      assert.equal(catalog.byProduct(2454).blueprintTypeId, 2455);
      assert.equal(catalog.byBlueprint(342010), null);
      assert.equal(catalog.byBlueprint(2455).productTypeId, 2454);
    }
  });

  test("generated blueprints off keeps them out of the catalog", () => {
    const off = cfg({ generatedBlueprintsEnabled: false });
    assert.equal(buildCatalog([row(342010, 2048)], off).size, 0);
    assert.equal(isExcludedByModRange(row(342010, 2048), off), true);
  });

  test("mod range outside the generated range and mod products stay excluded", () => {
    const c = cfg();
    assert.equal(isExcludedByModRange(row(341001, 2048), c), true);
    assert.equal(isExcludedByModRange(row(341701, 2048), c), true);
    assert.equal(isExcludedByModRange(row(347000, 2048), c), true);
    assert.equal(isExcludedByModRange(row(342010, 340500), c), true);
    assert.equal(isExcludedByModRange(row(2455, 2454), c), false);
    const catalog = buildCatalog([row(341001, 2048), row(341701, 2049), row(342010, 340500), row(2455, 2454)], c);
    assert.equal(catalog.size, 1);
    assert.equal(catalog.byProduct(2454).blueprintTypeId, 2455);
  });

  test("generated blueprint range with min above max falls back to defaults", () => {
    const root = tempDir("catalog-config");
    try {
      const loaded = loadConfig({ env: { EVEJS_DATA_ROOT: root, EVEJS_BPR_GENERATED_BLUEPRINT_TYPE_ID_MIN: "346000",
        EVEJS_BPR_GENERATED_BLUEPRINT_TYPE_ID_MAX: "343000" } });
      assert.equal(loaded.settings.generatedBlueprintTypeIdMin, DEFAULTS.generatedBlueprintTypeIdMin);
      assert.equal(loaded.settings.generatedBlueprintTypeIdMax, DEFAULTS.generatedBlueprintTypeIdMax);
      assert.equal(loaded.warnings.length, 1);
      assert.match(loaded.warnings[0], /generatedBlueprintTypeIdMin is above generatedBlueprintTypeIdMax/);
    } finally {
      removeDir(root);
    }
  });
};
