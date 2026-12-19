"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { planFlow } = require("../../lib/core/flow");
const { dropEligibility } = require("../../lib/core/research");
const { createFlowService } = require("../../lib/service/flowService");
const { loadConfig } = require("../../config");
const { sqliteDatabase, cfg, tempDir, removeDir } = require("../helpers");
const F = require("./fixture");

function grant(ids, add, pointsBefore) {
  return { productTypeId: ids.productTypeId, add, pointsBefore };
}

module.exports = ({ test }) => {
  test("flow-three-level-tree", () => {
    const c = cfg();
    const { graph, catalog } = F.treeWorld(c);
    assert.deepEqual(graph.componentsOf(F.SHIP.productTypeId).map((part) => [part.typeId, part.share]),
      [[F.COMP_A.productTypeId, 0.6], [F.COMP_B.productTypeId, 0.4], [F.RAW, 0]]);
    assert.deepEqual(F.asObject(planFlow([grant(F.SHIP, 1000, 0)], graph, catalog, c)),
      { 12000: 300, 12100: 200, 13000: 75, 14000: 37 });
    assert.deepEqual(F.asObject(planFlow([grant(F.SHIP, 1000, 0)], graph, catalog, cfg({ flowMaxDepth: 2 }))),
      { 12000: 300, 12100: 200, 13000: 75 });
    assert.deepEqual(F.asObject(planFlow([grant(F.SHIP, 1000, 4900)], graph, catalog, c)),
      { 12000: 30, 12100: 20, 13000: 7, 14000: 3 });
    assert.equal(planFlow([grant(F.SHIP, 1000, 5000)], graph, catalog, c).size, 0);
    assert.equal(planFlow([grant(F.SHIP, 1000, 0)], graph, catalog, cfg({ flowFactor: 0 })).size, 0);
  });

  test("flow-no-self-feeding-and-cycles", () => {
    const X = { productTypeId: 15000, blueprintTypeId: 15001 };
    const Y = { productTypeId: 15100, blueprintTypeId: 15101 };
    const Z = { productTypeId: 15200, blueprintTypeId: 15201 };
    const rows = [F.row(X, [F.mat(Y.productTypeId, 1)]), F.row(Y, [F.mat(X.productTypeId, 1)]),
      F.row(Z, [F.mat(Z.productTypeId, 1)])];
    const c = cfg({ flowMaxDepth: 8 });
    const cyc = F.treeWorld(c, rows);
    assert.deepEqual(F.asObject(planFlow([grant(X, 1000, 0)], cyc.graph, cyc.catalog, c)), { 15100: 500 });
    assert.equal(planFlow([grant(Z, 1000, 0)], cyc.graph, cyc.catalog, c).size, 0);
    const walk = cyc.graph.walkDown(X.productTypeId, { maxDepth: 8, maxNodes: 64 });
    assert.deepEqual(walk.nodes.map((node) => node.kind), ["item", "item", "cycle"]);

    const tree = F.treeWorld(cfg());
    assert.deepEqual(F.asObject(planFlow([grant(F.SHIP, 1000, 0)], tree.graph, tree.catalog,
      cfg({ flowMaxNodesPerGrant: 2 }))), { 12000: 300, 12100: 200 });

    const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
    assert.equal(opened.ok, true, opened.detail);
    const store = opened.store;
    try {
      store.addPoints(F.CHAR, [{ ...F.SHIP, add: 1000, source: "scan" }]);
      const flowItem = [{ ...F.SHIP, add: 1000 }];
      const withFlow = createFlowService({ store, catalog: tree.catalog, recipes: () => tree.graph,
        cfg: cfg({ flowSources: ["scan", "flow"] }), now: () => 1000 });
      assert.deepEqual(withFlow.afterGrant(F.CHAR, flowItem, "flow"), { ok: true, added: 0, capped: 0 });
      const off = createFlowService({ store, catalog: tree.catalog, recipes: () => tree.graph,
        cfg: cfg({ flowEnabled: false }), now: () => 1000 });
      assert.deepEqual(off.afterGrant(F.CHAR, flowItem, "scan"), { ok: true, added: 0, capped: 0 });
      assert.equal(store.getProgress(F.CHAR, F.COMP_A.productTypeId), null);
      assert.equal(store.getSourceDay(F.CHAR, 0, "flow", []).total, 0);
    } finally {
      store.close();
    }

    const dir = tempDir("flow-config");
    try {
      fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ flowSources: ["scan", "flow"] }));
      const loaded = loadConfig({ env: { EVEJS_DATA_ROOT: dir }, modDir: dir });
      assert.deepEqual(loaded.settings.flowSources, ["scan"]);
      assert.ok(loaded.warnings.some((line) => /flowSources must not contain "flow"/.test(line)), loaded.warnings);
    } finally {
      removeDir(dir);
    }
  });

  test("flow-reaction-formulas-in-catalog", () => {
    const on = F.treeWorld(cfg());
    const entry = on.catalog.byProduct(F.REACT_C.productTypeId);
    assert.equal(entry.blueprintTypeId, F.REACT_C.blueprintTypeId);
    assert.equal(entry.reaction, true);
    assert.deepEqual(dropEligibility(null, entry, cfg()), { bpc: false, bpo: true });
    assert.equal(on.catalog.byProduct(F.COMP_A.productTypeId).reaction, false);

    const offCfg = cfg({ reactionFormulasEnabled: false });
    const off = F.treeWorld(offCfg);
    assert.equal(off.catalog.byProduct(F.REACT_C.productTypeId), null);
    assert.equal(off.catalog.byBlueprint(F.REACT_D.blueprintTypeId), null);
    assert.equal(off.catalog.size, 3);
    assert.deepEqual(F.asObject(planFlow([grant(F.SHIP, 1000, 0)], off.graph, off.catalog, offCfg)),
      { 12000: 300, 12100: 200 });
  });
};
