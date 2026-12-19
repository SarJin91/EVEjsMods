"use strict";

const assert = require("node:assert/strict");
const { createCodexService } = require("../../lib/service/codexService");
const { CHAR, BIG, SMALL, T1, gateWorld } = require("../gating/gateWorld");

function treeOf(w) {
  const codex = createCodexService({ store: w.store, catalog: w.catalog, claimService: w.claimService, cfg: w.cfg,
    now: () => 5000, sendOpen: () => null, recipes: () => w.graph, gate: w.gateService });
  const tree = codex.getTree(CHAR, T1.productTypeId);
  assert.equal(tree.ok, true, JSON.stringify(tree));
  const records = tree.nodes.map((values) => Object.fromEntries(tree.fields.map((field, at) => [field, values[at]])));
  return new Map(records.map((node) => [node.typeId, node]));
}

function marks(node) {
  return [node.state, node.locked, node.need, node.blocks];
}

module.exports = ({ test }) => {
  test("tree marks blocking children with need and blocks; gating off gives zeros", () => {
    const w = gateWorld();
    w.points(T1, 1000);
    w.points(BIG, 1000);
    const on = treeOf(w);
    assert.deepEqual(marks(on.get(T1.productTypeId)), ["LOCKED", 1, 0, 0]);
    assert.deepEqual(marks(on.get(BIG.productTypeId)), ["READY", 0, 50, 0]);
    assert.deepEqual(marks(on.get(SMALL.productTypeId)), ["UNKNOWN", 0, 50, 1]);
    w.store.close();

    const off = gateWorld({ gatingEnabled: false });
    off.points(T1, 1000);
    off.points(BIG, 1000);
    const plain = treeOf(off);
    assert.deepEqual(marks(plain.get(T1.productTypeId)), ["READY", 0, 0, 0]);
    assert.deepEqual(marks(plain.get(SMALL.productTypeId)), ["UNKNOWN", 0, 0, 0]);
    off.store.close();
  });
};
