"use strict";

const assert = require("node:assert/strict");
const { buildCatalog } = require("../../lib/core/catalog");
const { parsePackPaths } = require("../../lib/core/packPaths");
const { loadPackPaths, STATE } = require("../../lib/adapter/packPathsFile");
const { cfg } = require("../helpers");

function row(blueprintTypeId, productTypeId) {
  return { blueprintTypeId, productTypeId, maxRuns: 10, bpPublished: true, copyable: true, productCategoryId: 43,
    productName: `Product ${productTypeId}`, blueprintName: `Blueprint ${blueprintTypeId}` };
}

function ranges(paths) {
  return parsePackPaths({ version: 1, packs: { "pi-blueprints": { blueprintTypeIdMin: 340365,
    blueprintTypeIdMax: 340435, paths } } }).researchRanges;
}

module.exports = ({ test }) => {
  test("pack blueprint with a research path enters the catalog, off and loot keep it out", () => {
    const c = cfg();
    const rows = [row(340365, 340300)];
    assert.equal(buildCatalog(rows, c, ranges(["research"])).byBlueprint(340365).productTypeId, 340300);
    assert.equal(buildCatalog(rows, c, ranges(["loot"])).size, 0);
    assert.equal(buildCatalog(rows, c).size, 0);

    const fromFile = loadPackPaths(c);
    assert.equal(fromFile.state, STATE.ON);
    assert.equal(buildCatalog(rows, c, fromFile.packPaths.researchRanges).size, 1);

    const off = loadPackPaths(cfg({ packPathsEnabled: false }));
    assert.equal(off.state, STATE.OFF);
    assert.equal(buildCatalog(rows, c, off.packPaths.researchRanges).size, 0);

    const broken = loadPackPaths(cfg({ packPathsFile: "admin/pack-paths.json" }), () => "{ not json");
    assert.equal(broken.state, STATE.ERROR);
    assert.equal(broken.problems.length, 1);
    assert.equal(buildCatalog(rows, c, broken.packPaths.researchRanges).size, 0);
  });
};
