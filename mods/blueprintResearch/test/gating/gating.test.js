"use strict";

const assert = require("node:assert/strict");
const { buildCatalog } = require("../../lib/core/catalog");
const { buildRecipeGraph } = require("../../lib/core/recipes");
const { computeCoverage } = require("../../lib/core/coverage");
const { planPrerequisites, finalizeGate, deadEndsOf, lockOf } = require("../../lib/core/gating");
const { cfg } = require("../helpers");
const { SHIP, BIG, SMALL, STARTER, smallWorld } = require("../coverage/smallWorld");

const HULL = Object.freeze({ productTypeId: 25000, blueprintTypeId: 25001 });
const TINY = Object.freeze({ productTypeId: 26000, blueprintTypeId: 26001 });
const PRICES = Object.freeze({ [SHIP.productTypeId]: 1000, [BIG.productTypeId]: 900, [SMALL.productTypeId]: 100,
  [TINY.productTypeId]: 1, [STARTER.productTypeId]: 5000 });

function row(ids, categoryId, materials = [], inventions = []) {
  return { ...ids, maxRuns: 10, bpPublished: true, copyable: true, productCategoryId: categoryId,
    activity: "manufacturing", reaction: false, materials, inventions, productName: `Product ${ids.productTypeId}`,
    blueprintName: `Blueprint ${ids.blueprintTypeId}` };
}

function techWorld(c) {
  const part = (ids) => ({ typeId: ids.productTypeId, quantity: 1 });
  const rows = [
    row(SHIP, 6, [part(BIG), part(SMALL)], [{ blueprintTypeId: HULL.blueprintTypeId }]),
    row(HULL, 6, [part(STARTER), part(SHIP), part(BIG), part(SMALL), part(TINY)]),
    row(BIG, 17),
    row(SMALL, 17),
    row(TINY, 17),
    row(STARTER, 4),
  ];
  const catalog = buildCatalog(rows, c);
  const graph = buildRecipeGraph(rows, catalog, (typeId) => ({ basePrice: PRICES[typeId] || 0 }), c);
  const plan = planPrerequisites({ entries: catalog.sortedByName(), catalog, graph,
    isStarterType: (typeId) => typeId === STARTER.productTypeId, cfg: c });
  return { catalog, graph, plan };
}

function listOf(plan, ids) {
  return plan.prerequisitesOf(ids.productTypeId).map((p) => [p.typeId, p.why, p.need]);
}

module.exports = ({ test }) => {
  test("prerequisites: direct researchable parts by share, invention first, max N, starter never gated", () => {
    const plain = techWorld(cfg({ gatingEnabled: true })).plan;
    assert.deepEqual(listOf(plain, HULL), [[SHIP.productTypeId, "invention", 50], [BIG.productTypeId, "recipe", 50]]);
    assert.deepEqual(listOf(plain, SHIP), [[BIG.productTypeId, "recipe", 50], [SMALL.productTypeId, "recipe", 50]]);
    assert.deepEqual(listOf(plain, STARTER), []);
    assert.deepEqual({ ...plain.size }, { gated: 2, edges: 4, invention: 1 });
    assert.equal(plain.requires(HULL.productTypeId, SHIP.productTypeId), true);
    assert.equal(plain.requires(SHIP.productTypeId, HULL.productTypeId), false);

    const capped = techWorld(cfg({ gatingEnabled: true, gatingMinShare: 0, gatingMaxPrerequisites: 2 })).plan;
    assert.deepEqual(listOf(capped, HULL).map(([id]) => id), [SHIP.productTypeId, BIG.productTypeId]);
    const wide = techWorld(cfg({ gatingEnabled: true, gatingMinShare: 0, gatingInventionPrerequisite: false })).plan;
    assert.deepEqual(listOf(wide, HULL), [[SHIP.productTypeId, "recipe", 50], [BIG.productTypeId, "recipe", 50],
      [SMALL.productTypeId, "recipe", 50]]);
  });

  test("lock: pct below need blocks, claimed/starter/pct at need unblocks; category 0 = no prerequisites", () => {
    const c = cfg({ gatingEnabled: true });
    const { catalog, plan } = techWorld(c);
    const hull = catalog.byProduct(HULL.productTypeId);
    const prereqs = plan.prerequisitesOf(HULL.productTypeId);
    const progress = new Map([[SHIP.productTypeId, { points: 2499, claimedAtMs: null }],
      [BIG.productTypeId, { points: 500, claimedAtMs: null }]]);
    assert.deepEqual(lockOf(hull, prereqs, progress, catalog, c), { locked: true,
      blockers: [{ typeId: SHIP.productTypeId, name: `Product ${SHIP.productTypeId}`, pct: 49, need: 50 }] });
    progress.set(SHIP.productTypeId, { points: 2500, claimedAtMs: null });
    assert.deepEqual(lockOf(hull, prereqs, progress, catalog, c), { locked: false, blockers: [] });
    progress.set(SHIP.productTypeId, { points: 0, claimedAtMs: 1 });
    assert.equal(lockOf(hull, prereqs, progress, catalog, c).locked, false);
    progress.set(BIG.productTypeId, null);
    assert.equal(lockOf(hull, prereqs, progress, catalog, c).locked, true);
    assert.equal(lockOf({ ...hull, starter: true }, prereqs, progress, catalog, c).locked, false);

    const free = techWorld(cfg({ gatingEnabled: true, gatingCategoryPercents: ["6:0"] })).plan;
    assert.deepEqual(listOf(free, HULL), []);
    assert.deepEqual(listOf(free, SHIP), []);
    const strict = techWorld(cfg({ gatingEnabled: true, gatingCategoryPercents: ["6:80"] })).plan;
    assert.deepEqual(listOf(strict, SHIP).map(([, , need]) => need), [80, 80]);
  });

  test("bonus-only part: candidate is a dead end, finalize drops it", () => {
    const c = cfg({ gatingEnabled: true, claimComponentPercent: 100 });
    const world = smallWorld(c);
    const base = { entries: world.entries, graph: world.graph, packBlueprints: world.packBlueprints,
      packPaths: world.packPaths, starterIds: world.starterIds, cfg: c };
    const plain = computeCoverage(base);
    assert.deepEqual([...plain.pathsOf(SMALL.productTypeId)], ["flow"]);
    const isStarterType = (typeId) => plain.pathsOf(typeId).includes("starter");
    const candidates = planPrerequisites({ entries: world.entries, catalog: world.catalog, graph: world.graph,
      isStarterType, cfg: c });
    const candidateResult = computeCoverage({ ...base, requires: candidates.requires });
    assert.deepEqual(deadEndsOf(candidates, candidateResult.pathsOf, isStarterType),
      [{ typeId: SHIP.productTypeId, componentTypeId: SMALL.productTypeId }]);
    const gate = finalizeGate(candidates, candidateResult.pathsOf, isStarterType);
    assert.equal(gate.size.droppedUncovered, 1);
    assert.deepEqual(gate.dropped.map((pair) => ({ ...pair })),
      [{ typeId: SHIP.productTypeId, componentTypeId: SMALL.productTypeId }]);
    assert.deepEqual(gate.prerequisitesOf(SHIP.productTypeId).map((p) => p.typeId), [BIG.productTypeId]);
    const gated = computeCoverage({ ...base, requires: gate.requires });
    assert.deepEqual(deadEndsOf(gate, gated.pathsOf, isStarterType), []);
    assert.deepEqual(gated.orphans.map((o) => o.typeId), plain.orphans.map((o) => o.typeId));
  });
};
