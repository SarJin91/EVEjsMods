"use strict";

const assert = require("node:assert");

const { buildRegionAdjacency, regionsWithin } = require("../../lib/graph/regionAdjacency");
const F = require("../population/fixture");

const arr = (a) => Array.from(a);

module.exports = ({ test }) => {
  test("RA1 region adjacency: fakeGraph chain 10-20-30 gives sorted neighbours, rings by hops and an isolated "
    + "wormhole region", () => {
    const adj = buildRegionAdjacency(F.fakeGraph());
    assert.strictEqual(adj.ok, true, JSON.stringify(adj));
    assert.deepStrictEqual([...adj.neighbors.keys()].sort((a, b) => a - b), [10, 20, 30]);
    assert.deepStrictEqual(arr(adj.neighbors.get(10)), [20]);
    assert.deepStrictEqual(arr(adj.neighbors.get(20)), [10, 30]);
    assert.deepStrictEqual(arr(adj.neighbors.get(30)), [20]);
    assert.strictEqual(adj.neighbors.has(40), false);
    assert.deepStrictEqual([adj.regions, adj.links], [3, 4]);
    assert.deepStrictEqual(arr(regionsWithin(adj.neighbors, 10, 0)), [10]);
    assert.deepStrictEqual(arr(regionsWithin(adj.neighbors, 10, 1)), [10, 20]);
    assert.deepStrictEqual(arr(regionsWithin(adj.neighbors, 10, 2)), [10, 20, 30]);
    assert.deepStrictEqual(arr(regionsWithin(adj.neighbors, 20, 1)), [20, 10, 30]);
    assert.deepStrictEqual(arr(regionsWithin(adj.neighbors, 40, 3)), [40]);
    const { getSystem, ...noSystem } = F.fakeGraph();
    assert.strictEqual(typeof getSystem, "function");
    assert.deepStrictEqual(buildRegionAdjacency(noSystem), { ok: false, reason: "GRAPH_INVALID" });
    assert.deepStrictEqual(buildRegionAdjacency(null), { ok: false, reason: "GRAPH_INVALID" });
  });
};
