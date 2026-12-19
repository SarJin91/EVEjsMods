"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { buildRecipeGraph } = require("../../lib/core/recipes");
const { TREE_NODE_FIELDS } = require("../../lib/core/codexView");
const { createClaimService } = require("../../lib/service/claimService");
const { createCodexService } = require("../../lib/service/codexService");
const { createBlueprintResearchServiceClass, WIRE_LIMITS } = require("../../lib/adapter/clientService");
const { CHAR, SHIP, COMP_A, COMP_B, REACT_C, RAW, MOON, row, formula, mat, typeFacts } = require("../flow/fixture");
const { sqliteDatabase, cfg } = require("../helpers");

const PLAIN = Object.freeze({ productTypeId: 15000, blueprintTypeId: 15001 });

class FakeBaseService {
  constructor(name) {
    this.name = name;
  }
}

function rows() {
  return [
    row(SHIP, [mat(COMP_A.productTypeId, 6), mat(COMP_B.productTypeId, 4), mat(RAW, 1000)], { productCategoryId: 6 }),
    row(COMP_A, [mat(REACT_C.productTypeId, 5), mat(MOON, 50)]),
    row(COMP_B, [mat(REACT_C.productTypeId, 2), mat(RAW, 300)]),
    formula(REACT_C, [mat(COMP_A.productTypeId, 1), mat(MOON, 10)]),
    row(PLAIN, []),
  ];
}

function setup(settings = {}, paths = {}) {
  const c = cfg(settings);
  const list = rows();
  const catalog = buildCatalog(list, c);
  const graph = buildRecipeGraph(list, catalog, typeFacts, c);
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
  assert.equal(opened.ok, true, opened.detail);
  const store = opened.store;
  const reads = { progress: 0 };
  const counted = { ...store, getProgressMany: (...args) => {
    reads.progress += 1;
    return store.getProgressMany(...args);
  } };
  const claimService = createClaimService({ store, catalog, redeem: {}, cfg: c, now: () => 1000 });
  const codex = createCodexService({ store: counted, catalog, claimService, cfg: c, now: () => 1000,
    sendOpen: () => null, typeName: (id) => `Type ${id}`, recipes: () => graph,
    pathsOf: (id) => paths[id] || [] });
  return { codex, store, reads };
}

function records(tree) {
  return tree.nodes.map((values) => Object.fromEntries(tree.fields.map((field, index) => [field, values[index]])));
}

module.exports = ({ test }) => {
  test("tree depth and node limits", () => {
    const { codex, store } = setup();
    const tree = codex.getTree(CHAR, SHIP.blueprintTypeId);
    assert.equal(tree.ok, true, JSON.stringify(tree));
    assert.deepEqual([tree.rootTypeId, tree.truncated, tree.fields], [SHIP.productTypeId, false, TREE_NODE_FIELDS]);
    const nodes = records(tree);
    assert.deepEqual(nodes.map((node) => [node.typeId, node.depth, node.kind]), [
      [SHIP.productTypeId, 0, "item"],
      [COMP_A.productTypeId, 1, "item"],
      [REACT_C.productTypeId, 2, "item"],
      [COMP_A.productTypeId, 3, "cycle"],
      [MOON, 3, "raw"],
      [MOON, 2, "raw"],
      [COMP_B.productTypeId, 1, "item"],
      [REACT_C.productTypeId, 2, "repeat"],
      [RAW, 2, "raw"],
      [RAW, 1, "raw"],
    ]);
    assert.deepEqual([nodes[0].parent, nodes[0].shareMille, nodes[0].blueprintTypeId], [-1, 1000, SHIP.blueprintTypeId]);
    assert.deepEqual([nodes[1].parent, nodes[1].quantity, nodes[2].parent], [0, 6, 1]);
    assert.deepEqual([nodes[9].blueprintTypeId, nodes[9].name, nodes[9].state, nodes[9].paths], [0, "Type 34", "", ""]);

    const capped = setup({ codexTreeMaxNodes: 5 }).codex.getTree(CHAR, SHIP.productTypeId);
    assert.deepEqual([capped.truncated, capped.nodes.length], [true, 5]);
    const shallow = records(setup({ codexTreeMaxDepth: 1 }).codex.getTree(CHAR, SHIP.productTypeId));
    assert.deepEqual(shallow.map((node) => node.kind), ["item", "cut", "cut", "raw"]);
    store.close();
  });

  test("tree progress and paths", () => {
    const { codex, store, reads } = setup({}, { [COMP_A.productTypeId]: ["flow", "lab"] });
    const added = store.addPoints(CHAR, [
      { productTypeId: COMP_A.productTypeId, blueprintTypeId: COMP_A.blueprintTypeId, add: 40, source: "flow" },
      { productTypeId: COMP_A.productTypeId, blueprintTypeId: COMP_A.blueprintTypeId, add: 60, source: "lab" }]);
    assert.equal(added.ok, true, JSON.stringify(added));
    const node = records(codex.getTree(CHAR, SHIP.productTypeId))[1];
    assert.deepEqual([node.points, node.threshold, node.flow, node.lab, node.scan, node.state, node.pct, node.paths],
      [100, 1000, 40, 60, 0, "OPEN", 10, "flow,lab"]);
    assert.equal(reads.progress, 1);

    assert.deepEqual(codex.getTree(CHAR, RAW), { ok: false, reason: "NOT_DISCOVERABLE" });
    assert.deepEqual(codex.getTree(CHAR, 999999), { ok: false, reason: "NOT_DISCOVERABLE" });
    const single = codex.getTree(CHAR, PLAIN.productTypeId);
    assert.deepEqual([single.ok, single.nodes.length, records(single)[0].kind], [true, 1, "item"]);

    const ServiceClass = createBlueprintResearchServiceClass(FakeBaseService, { getTree: codex.rpcGetTree });
    const wire = new Map(new ServiceClass().Handle_GetTree([SHIP.productTypeId], { characterID: CHAR }).entries);
    assert.equal(wire.get("ok"), true);
    assert.ok(wire.get("nodes").length <= WIRE_LIMITS.maxItems);
    assert.equal(wire.get("nodes")[0].length, TREE_NODE_FIELDS.length);
    store.close();
  });

  test("tree disabled", () => {
    const on = setup();
    assert.equal(on.codex.getCodex(CHAR, "catalog", 0, "").summary.tree, 1);
    assert.deepEqual(on.codex.getCodex(CHAR, "tree", 0, "").rows, []);
    on.store.close();

    const { codex, store } = setup({ codexTreeEnabled: false });
    assert.equal(codex.getCodex(CHAR, "catalog", 0, "").summary.tree, 0);
    assert.equal(codex.getCodex(CHAR, "tree", 0, "").reason, "BAD_TAB");
    assert.deepEqual(codex.getTree(CHAR, SHIP.productTypeId), { ok: false, reason: "DISABLED" });
    assert.deepEqual(codex.rpcGetTree({ characterID: CHAR }, SHIP.productTypeId), { ok: false, reason: "DISABLED" });
    store.close();
  });
};
