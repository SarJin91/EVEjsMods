"use strict";

const assert = require("node:assert");

const { distancesFrom, nearestWhere } = require("../../lib/graph/jumpReach");
const F = require("../population/fixture");

module.exports = ({ test }) => {
  test("JR1 jump reach: distances from many sources, accept filter, truncation and nearest by lower id", () => {
    const graph = F.fakeGraph();
    const all = distancesFrom(graph, [F.sid(9)], { maxJumps: 3, maxSystems: 100 });
    assert.strictEqual(all.ok, true);
    assert.deepStrictEqual([all.dist.get(F.sid(9)), all.dist.get(F.sid(10)), all.dist.get(F.sid(12)),
      all.dist.get(F.sid(6)), all.dist.has(F.sid(5))], [0, 1, 3, 3, false]);
    assert.deepStrictEqual([all.visited, all.truncated], [7, false]);

    const many = distancesFrom(graph, Int32Array.from([F.sid(1), F.sid(12)]), { maxJumps: 1, maxSystems: 100 });
    assert.deepStrictEqual([...many.dist].sort((a, b) => a[0] - b[0]),
      [[F.sid(1), 0], [F.sid(2), 1], [F.sid(11), 1], [F.sid(12), 0]]);

    const nullsec = (id) => graph.getSystem(id).secClass === "nullsec";
    const onlyNull = distancesFrom(graph, [F.sid(9)], { maxJumps: 3, maxSystems: 100, accept: nullsec });
    assert.deepStrictEqual([...onlyNull.dist], [[F.sid(10), 1], [F.sid(11), 2], [F.sid(12), 3]]);
    assert.strictEqual(onlyNull.visited, 7);

    const cut = distancesFrom(graph, [F.sid(9)], { maxJumps: 3, maxSystems: 2 });
    assert.deepStrictEqual([cut.ok, cut.truncated, cut.visited], [true, true, 2]);

    const station = (id) => F.STATIONS.has(id) && graph.getSystem(id).secClass !== "nullsec"
      && graph.getSystem(id).secClass !== "wormhole";
    assert.deepStrictEqual(nearestWhere(graph, F.sid(11), station, { maxJumps: 10 }),
      { ok: true, systemId: F.sid(8), jumps: 3 });
    assert.deepStrictEqual(nearestWhere(graph, F.sid(8), station, { maxJumps: 10 }),
      { ok: true, systemId: F.sid(8), jumps: 0 });
    assert.deepStrictEqual(nearestWhere(graph, F.sid(2), station, { maxJumps: 10 }),
      { ok: true, systemId: F.sid(1), jumps: 1 });
    assert.deepStrictEqual(nearestWhere(graph, F.sid(11), station, { maxJumps: 2 }),
      { ok: true, systemId: 0, jumps: -1 });
    assert.deepStrictEqual(nearestWhere({}, F.sid(11), station, { maxJumps: 2 }),
      { ok: false, reason: "GRAPH_INVALID" });
    assert.deepStrictEqual(distancesFrom(null, [F.sid(1)], { maxJumps: 2 }), { ok: false, reason: "GRAPH_INVALID" });
  });
};
