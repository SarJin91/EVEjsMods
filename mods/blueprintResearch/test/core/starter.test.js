"use strict";

const assert = require("node:assert/strict");
const { buildStarterIndex, normalizeStarterIds } = require("../../lib/core/starter");
const { buildCatalog } = require("../../lib/core/catalog");
const research = require("../../lib/core/research");
const { CAP, usageAward } = require("../../lib/core/usage");
const { cfg } = require("../helpers");

const ROWS = Object.freeze([
  { blueprintTypeId: 1075, productTypeId: 443, maxRuns: 300, bpPublished: true, copyable: true,
    productCategoryId: 7, productName: "Ship Scanner I", blueprintName: "Ship Scanner I Blueprint" },
  { blueprintTypeId: 341701, productTypeId: 341700, maxRuns: 1, bpPublished: false, copyable: false,
    productCategoryId: 22, productName: "Outlands Shelter", blueprintName: "Outlands Shelter Blueprint" },
  { blueprintTypeId: 342500, productTypeId: 500, maxRuns: 10, bpPublished: true, copyable: true,
    productCategoryId: 7, productName: "Gen", blueprintName: "Gen Blueprint generated" },
  { blueprintTypeId: 501, productTypeId: 500, maxRuns: 10, bpPublished: true, copyable: true,
    productCategoryId: 7, productName: "Gen", blueprintName: "Gen Blueprint" },
]);

module.exports = ({ test }) => {
  test("starter index resolves product, blueprint and excluded range ids", () => {
    const c = cfg();
    const index = buildStarterIndex(ROWS, [443, 341701, 500, 999, 1075], c);
    assert.deepEqual(index.entries.map((e) => e.productTypeId), [443, 341700, 500]);
    assert.deepEqual(index.missing, [999]);
    const scanner = index.byProduct.get(443);
    assert.equal(scanner.starter, true);
    assert.equal(scanner.blueprintTypeId, 1075);
    assert.equal(Object.isFrozen(scanner), true);
    assert.equal(index.byBlueprint.get(341701).productName, "Outlands Shelter");
    assert.equal(index.byProduct.get(500).blueprintTypeId, 501);
    const regular = buildCatalog(ROWS, c).byProduct(443);
    assert.deepEqual(Object.keys(scanner), [...Object.keys(regular), "starter"]);
    assert.equal(buildCatalog(ROWS, c).resolve(341701), null);

    const mailbox = new Map([["zeta", [7, 443]], ["alpha", [9, -1, 1.5]]]);
    assert.deepEqual(normalizeStarterIds([443, 5], mailbox, { external: true, maxTypes: 3 }),
      { ids: [443, 5, 9], overflow: [7] });
    assert.deepEqual(normalizeStarterIds([443], mailbox, { external: false, maxTypes: 32 }),
      { ids: [443], overflow: [] });
  });

  test("starter entries are always ready and never gain points or drops", () => {
    const c = cfg();
    const entry = buildStarterIndex(ROWS, [443], c).byProduct.get(443);
    const claimedRow = { points: 10, claimedAtMs: 5, bpcDropped: 2, bpoDropped: 1 };
    assert.deepEqual(research.statusOf(claimedRow, entry, c),
      { state: "READY", points: 1000, target: 1000, percent: 100, bpcDropped: 0, bpcLeft: 0, bpoDropped: 0 });
    assert.deepEqual(research.pointsGain(null, entry, c, 5), { ok: false, reason: "STARTER" });
    assert.deepEqual(research.dropEligibility(null, entry, c), { bpc: false, bpo: false });
    assert.deepEqual(research.claimCheck(claimedRow, entry, c), { ok: true });
    const analysis = research.analysisGain(null, entry, c, 10, 0);
    assert.equal(analysis.gain, 0);
    assert.equal(analysis.state, "READY");
    assert.deepEqual(usageAward({ row: null, entry, cfg: c, want: 10, dayType: 0, dayCharacter: 0 }),
      { add: 0, capped: CAP.READY });
  });
};
