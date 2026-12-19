"use strict";

const assert = require("node:assert/strict");
const research = require("../../lib/core/research");
const { buildCatalog } = require("../../lib/core/catalog");
const { cfg } = require("../helpers");

const MODULE = Object.freeze({ productTypeId: 2454, blueprintTypeId: 2455, maxRuns: 300, isShip: false,
  productName: "Hobgoblin I", blueprintName: "Hobgoblin I Blueprint" });
const SHIP = Object.freeze({ productTypeId: 587, blueprintTypeId: 691, maxRuns: 30, isShip: true,
  productName: "Rifter", blueprintName: "Rifter Blueprint" });
const LOW_RUNS = Object.freeze({ ...MODULE, maxRuns: 4 });

function row(points, extra = {}) {
  return { characterId: 9, productTypeId: MODULE.productTypeId, blueprintTypeId: MODULE.blueprintTypeId, points,
    pointsScan: 0, pointsKill: 0, bpcDropped: 0, bpoDropped: 0, claimedAtMs: null, claimTokenId: null, version: 1,
    updatedAtMs: 1, ...extra };
}

module.exports = ({ test }) => {
  test("value scales the target", () => {
    const c = cfg();
    const targets = [1100, 40000, 256000, 95000000]
      .map((value, i) => research.targetPoints({ ...(i < 2 ? MODULE : SHIP), value }, c));
    assert.deepEqual(targets, [350, 1000, 1750, 10300]);
    for (let i = 1; i < targets.length; i += 1) assert.ok(targets[i] > targets[i - 1]);
  });

  test("scale clamps and falls back", () => {
    const c = cfg();
    assert.equal(research.targetPoints({ ...MODULE, value: 1 }, c), c.pointsScaleMin);
    assert.equal(research.targetPoints({ ...SHIP, value: 1e12 }, c), c.pointsScaleMax);
    assert.equal(research.targetPoints({ ...MODULE, value: 0 }, c), 1000);
    assert.equal(research.targetPoints({ ...SHIP, value: 0 }, c), 5000);
    const off = cfg({ pointsScaleEnabled: false });
    assert.equal(research.targetPoints({ ...MODULE, value: 95000000 }, off), 1000);
    assert.equal(research.targetPoints({ ...SHIP, value: 95000000 }, off), 5000);
    assert.equal(research.minTargetPoints(c), c.pointsScaleMin);
    assert.equal(research.minTargetPoints(off), 1000);
  });

  test("research engine", () => {
    const c = cfg();
    assert.equal(research.targetPoints(MODULE, c), 1000);
    assert.equal(research.targetPoints(SHIP, c), 5000);

    assert.equal(research.statusOf(null, MODULE, c).state, "UNKNOWN");
    const open = research.statusOf(row(999), MODULE, c);
    assert.equal(open.state, "OPEN");
    assert.equal(open.percent, 99);
    assert.equal(research.statusOf(row(1000), MODULE, c).state, "READY");
    const over = research.statusOf(row(1500), MODULE, c);
    assert.equal(over.state, "READY");
    assert.equal(over.percent, 100);

    const claimed = row(1500, { claimedAtMs: 5, claimTokenId: 700000001 });
    assert.equal(research.statusOf(claimed, MODULE, c).state, "CLAIMED");
    assert.deepEqual(research.pointsGain(claimed, MODULE, c, 3), { ok: false, reason: "CLAIMED" });
    assert.deepEqual(research.dropEligibility(claimed, MODULE, c), { bpc: false, bpo: false });
    assert.deepEqual(research.claimCheck(claimed, MODULE, c), { ok: false, reason: "ALREADY_CLAIMED" });

    assert.deepEqual(research.pointsGain(row(10), MODULE, c, 3), { ok: true, add: 3 });
    assert.deepEqual(research.pointsGain(row(10), MODULE, c, 0), { ok: false, reason: "BAD_AMOUNT" });
    assert.deepEqual(research.dropEligibility(row(10, { bpcDropped: 4 }), MODULE, c), { bpc: true, bpo: true });
    assert.deepEqual(research.dropEligibility(row(10, { bpcDropped: 5, bpoDropped: 1 }), MODULE, c),
      { bpc: false, bpo: false });
    assert.equal(research.statusOf(row(10, { bpcDropped: 5 }), MODULE, c).bpcLeft, 0);

    assert.deepEqual(research.claimCheck(row(999), MODULE, c),
      { ok: false, reason: "NOT_READY", points: 999, target: 1000 });
    assert.deepEqual(research.claimCheck(row(1000), MODULE, c), { ok: true });
    assert.deepEqual(research.claimCheck(row(1000), null, c), { ok: false, reason: "NOT_DISCOVERABLE" });

    assert.equal(research.bpcRunsFor(SHIP, c), 1);
    assert.equal(research.bpcRunsFor(MODULE, c), 10);
    assert.equal(research.bpcRunsFor(LOW_RUNS, c), 4);

    const catalog = buildCatalog([
      { blueprintTypeId: 2455, productTypeId: 2454, maxRuns: 300, bpPublished: true, copyable: true,
        productCategoryId: 18, productName: "Hobgoblin I", blueprintName: "Hobgoblin I Blueprint" },
      { blueprintTypeId: 691, productTypeId: 587, maxRuns: 30, bpPublished: true, copyable: true,
        productCategoryId: 6, productName: "Rifter", blueprintName: "Rifter Blueprint" },
      { blueprintTypeId: 46166, productTypeId: 16670, maxRuns: 0, bpPublished: true, copyable: false,
        productCategoryId: 4, productName: "Crystalline Carbonide",
        blueprintName: "Crystalline Carbonide Reaction Formula" },
      { blueprintTypeId: 340501, productTypeId: 340500, maxRuns: 10, bpPublished: true, copyable: true,
        productCategoryId: 7, productName: "Custom", blueprintName: "Custom Blueprint" },
      { blueprintTypeId: 999, productTypeId: 998, maxRuns: 10, bpPublished: false, copyable: true,
        productCategoryId: 7, productName: "Hidden", blueprintName: "Hidden Blueprint" },
    ], c);
    assert.equal(catalog.size, 2);
    assert.equal(catalog.resolve(16670), null);
    assert.equal(catalog.resolve(46166), null);
    assert.equal(catalog.resolve(340500), null);
    assert.equal(catalog.resolve(998), null);
    assert.equal(catalog.resolve(2455).productTypeId, 2454);
    assert.equal(catalog.byProduct(587).isShip, true);
    assert.equal(Object.isFrozen(catalog.byProduct(2454)), true);
  });
};
