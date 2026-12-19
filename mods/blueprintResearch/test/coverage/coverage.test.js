"use strict";

const assert = require("node:assert/strict");
const { computeCoverage } = require("../../lib/core/coverage");
const { cfg } = require("../helpers");
const { SHIP, BIG, SMALL, STARTER, PACKED, smallWorld } = require("./smallWorld");

module.exports = ({ test }) => {
  test("coverage small graph: combat, flow, starter, excluded and one orphan", () => {
    const c = cfg();
    const world = smallWorld(c);
    const result = computeCoverage({ entries: world.entries, graph: world.graph, packBlueprints: world.packBlueprints,
      packPaths: world.packPaths, starterIds: world.starterIds, cfg: c });
    assert.equal(result.total, 5);
    assert.equal(result.covered, 3);
    assert.equal(result.excluded, 1);
    assert.equal(result.labOnly, 0);
    assert.deepEqual({ ...result.byPath }, { combat: 1, flow: 1, starter: 1, "declared:excluded": 1 });
    assert.deepEqual(result.orphans.map((orphan) => orphan.typeId), [SMALL.productTypeId]);
    assert.deepEqual([...result.pathsOf(SHIP.productTypeId)], ["combat"]);
    assert.deepEqual([...result.pathsOf(BIG.productTypeId)], ["flow"]);
    assert.deepEqual([...result.pathsOf(STARTER.productTypeId)], ["starter"]);
    assert.deepEqual([...result.pathsOf(PACKED.productTypeId)], ["declared:excluded"]);

    const noFlow = cfg({ flowEnabled: false, claimComponentPercent: 0 });
    const plain = computeCoverage({ entries: world.entries, graph: world.graph, packBlueprints: world.packBlueprints,
      packPaths: world.packPaths, starterIds: world.starterIds, cfg: noFlow });
    assert.deepEqual(plain.orphans.map((orphan) => orphan.typeId), [BIG.productTypeId, SMALL.productTypeId]);
  });
};
