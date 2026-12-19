"use strict";

const assert = require("node:assert");
const path = require("node:path");

const GATE_DIR = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { hubIndex } = require(path.join(GATE_DIR, "hubs.js"));
const { prioritize } = require(path.join(GATE_DIR, "select.js"));
const { checkProcFields } = require(path.join(GATE_DIR, "procs.js"));

const L = "mods/livingNewEden/";
const T = `${L}test/`;

function testMap(keys) {
  return Object.fromEntries(keys.map((k) => [k, `${T}${k.slice(2)}`]));
}

function covers(result, candidates) {
  const seen = new Set([...result.run, ...result.deferred.map((d) => d.key)]);
  return candidates.every((k) => seen.has(k));
}

const LEAF_TESTS = [
  "./loader/loader.test.js", "./hub/hub.test.js", "./near.test.js", "./far.test.js",
  "./beyond1.test.js", "./beyond2.test.js", "./config/config.test.js",
];

function leafDepmap() {
  return {
    tests: testMap(LEAF_TESTS),
    edges: {
      [`${T}near.test.js`]: [`${L}lib/leaf.js`],
      [`${T}far.test.js`]: [`${L}lib/mid.js`],
      [`${L}lib/mid.js`]: [`${L}lib/leaf.js`],
      [`${L}lib/hub.js`]: [`${L}lib/leaf.js`],
      [`${T}beyond1.test.js`]: [`${L}lib/hub.js`],
      [`${T}beyond2.test.js`]: [`${L}lib/via.js`],
      [`${L}lib/via.js`]: [`${L}lib/hub.js`],
      [`${T}hub/hub.test.js`]: [`${L}lib/hub.js`],
    },
  };
}

function leafCfg(over = {}) {
  return {
    layers: {
      smoke: ["./loader/loader.test.js"],
      fullTriggers: [],
      hubs: [{ path: `${L}lib/hub.js`, contracts: ["./hub/"] }],
      ...over,
    },
  };
}

const LEAF_CANDIDATES = ["./loader/loader.test.js", "./hub/hub.test.js", "./near.test.js", "./far.test.js", "./beyond1.test.js", "./beyond2.test.js"];

module.exports = ({ test }) => {
  test("auto hubs come from out edges or direct test importers, never from test files or other mods", () => {
    const keys = ["./u1.test.js", "./u2.test.js", "./big.test.js"];
    const depmap = {
      tests: testMap(keys),
      edges: {
        [`${L}lib/agg.js`]: [`${L}lib/x1.js`, `${L}lib/x2.js`, `${L}lib/x3.js`],
        [`${T}u1.test.js`]: [`${L}lib/util.js`, "mods/shipWing/lib/w.js"],
        [`${T}u2.test.js`]: [`${L}lib/util.js`, "mods/shipWing/lib/w.js"],
        [`${T}big.test.js`]: [`${L}lib/util.js`, `${L}lib/x1.js`, `${L}lib/x2.js`, `${L}lib/x3.js`, `${T}u1.test.js`, `${T}u2.test.js`],
        [`${L}lib/small.js`]: [`${L}lib/x1.js`],
      },
    };
    const cfg = { layers: { hubs: [], hubAuto: { minOut: 3, minDirectTests: 3, universalMinOut: 6, maxContracts: 2 }, fullTriggers: [] } };
    const index = hubIndex({ depmap, testFiles: keys, cfg, times: {} });
    assert.deepStrictEqual([...index.cut].sort(), [`${L}lib/agg.js`, `${L}lib/util.js`]);
    assert.strictEqual(index.isHub(`${T}big.test.js`), false);
    assert.strictEqual(index.isHub("mods/shipWing/lib/w.js"), false);
    assert.deepStrictEqual([...index.universal], ["./big.test.js"]);

    const vendorKeys = [...keys, "./vendor.test.js", "./agg.test.js", "./aggregate.test.js", "./agg/more.test.js"];
    const vendorEdges = { ...depmap.edges, [`${T}vendor.test.js`]: Array.from({ length: 8 }, (_, i) => `server/src/v${i}.js`) };
    const mirror = hubIndex({ depmap: { tests: testMap(vendorKeys), edges: vendorEdges }, testFiles: vendorKeys, cfg, times: {} });
    assert.deepStrictEqual([...mirror.universal], ["./big.test.js"]);
    assert.deepStrictEqual(mirror.contractsOf(`${L}lib/agg.js`), ["./agg.test.js", "./agg/more.test.js"]);

    const off = hubIndex({ depmap, testFiles: keys, cfg: { layers: { hubAuto: cfg.layers.hubAuto } }, times: {} });
    assert.strictEqual(off.cut.size, 0);
    assert.strictEqual(off.universal.size, 0);
  });

  test("a leaf change under a hub runs tests before it and its contracts and defers tests beyond it", () => {
    const r = prioritize({
      plan: { lneFiles: LEAF_CANDIDATES, causes: {} },
      changes: [{ path: `${L}lib/leaf.js`, status: "M" }],
      depmap: leafDepmap(), testFiles: LEAF_TESTS, cfg: leafCfg(), times: {}, workers: 1,
    });
    assert.deepStrictEqual(r.tiers, {
      t0: [], t1: ["./loader/loader.test.js", "./hub/hub.test.js"], t2: ["./near.test.js"], t3: ["./far.test.js"],
    });
    assert.deepStrictEqual(r.deferred, [
      { key: "./beyond1.test.js", reason: "beyond-hub", cause: `${L}lib/leaf.js` },
      { key: "./beyond2.test.js", reason: "beyond-hub", cause: `${L}lib/leaf.js` },
    ]);
    assert.deepStrictEqual(r.run, ["./loader/loader.test.js", "./hub/hub.test.js", "./near.test.js", "./far.test.js"]);
    assert.ok(covers(r, LEAF_CANDIDATES));

    const hubChange = prioritize({
      plan: { lneFiles: ["./loader/loader.test.js", "./hub/hub.test.js", "./beyond1.test.js", "./beyond2.test.js"], causes: {} },
      changes: [{ path: `${L}lib/hub.js`, status: "M" }],
      depmap: leafDepmap(), testFiles: LEAF_TESTS, cfg: leafCfg(), times: {}, workers: 1,
    });
    assert.deepStrictEqual(hubChange.hubs, [{ path: `${L}lib/hub.js`, kind: "changed", contracts: 1 }]);
    assert.deepStrictEqual(hubChange.tiers.t2, ["./beyond1.test.js"]);
    assert.deepStrictEqual(hubChange.tiers.t3, ["./beyond2.test.js"]);
  });

  test("tests over the budget are deferred while changed tests and contracts always run", () => {
    const keys = ["./loader/loader.test.js", "./t0.test.js", "./n1.test.js", "./n2.test.js", "./n3.test.js", "./n4.test.js"];
    const depmap = {
      tests: testMap(keys),
      edges: Object.fromEntries(["n1", "n2", "n3", "n4"].map((n) => [`${T}${n}.test.js`, [`${L}lib/leaf.js`]])),
    };
    const times = Object.fromEntries(keys.map((k) => [k, 1000]));
    const run = (budget) => prioritize({
      plan: { lneFiles: keys, causes: {} },
      changes: [{ path: `${L}lib/leaf.js`, status: "M" }, { path: `${T}t0.test.js`, status: "M" }],
      depmap, testFiles: keys, cfg: leafCfg({ hubs: [], lneBudgetSec: budget, lneWallFactor: 1 }), times, workers: 2,
    });
    const r = run(2);
    assert.deepStrictEqual(r.run, ["./loader/loader.test.js", "./t0.test.js", "./n1.test.js", "./n2.test.js"]);
    assert.deepStrictEqual(r.deferred.map((d) => [d.key, d.reason]), [["./n3.test.js", "budget"], ["./n4.test.js", "budget"]]);
    assert.strictEqual(r.estimateSec, 2);

    const tight = run(0.5);
    assert.deepStrictEqual(tight.run, ["./loader/loader.test.js", "./t0.test.js"]);
    assert.deepStrictEqual(tight.tiers.t0, ["./t0.test.js"]);
    assert.strictEqual(tight.deferred.length, 4);
    assert.ok(covers(tight, keys));
  });

  test("without hubs and budget the selection is the candidate list unchanged", () => {
    const r = prioritize({
      plan: { lneFiles: LEAF_CANDIDATES, causes: {} },
      changes: [{ path: `${L}lib/leaf.js`, status: "M" }],
      depmap: leafDepmap(), testFiles: LEAF_TESTS, cfg: { layers: { smoke: ["./loader/loader.test.js"], fullTriggers: [] } },
      times: { "./near.test.js": 999999 }, workers: 1,
    });
    assert.deepStrictEqual(r.run, LEAF_CANDIDATES);
    assert.deepStrictEqual(r.deferred, []);
  });

  test("baseline hub and budget fields are validated", () => {
    const procs = { processPriority: 10, lneWorkers: 3 };
    assert.strictEqual(checkProcFields(procs), null);
    const good = { ...procs, hubs: [{ path: `${L}config.js`, contracts: ["./config/"], docStrings: true }], hubAuto: { minOut: 40, minDirectTests: 50, universalMinOut: 1000, maxContracts: 15 }, lneBudgetSec: 180, lneWallFactor: 1.15 };
    assert.strictEqual(checkProcFields(good), null);
    assert.strictEqual(checkProcFields({ ...good, hubs: [{ path: "", contracts: [] }] }), "hubs");
    assert.strictEqual(checkProcFields({ ...good, hubs: [{ path: "x", contracts: "./config/" }] }), "hubs");
    assert.strictEqual(checkProcFields({ ...good, hubAuto: { ...good.hubAuto, maxContracts: 0 } }), "hubAuto");
    assert.strictEqual(checkProcFields({ ...good, lneBudgetSec: 0 }), "lneBudgetSec");
    assert.strictEqual(checkProcFields({ ...good, lneWallFactor: -1 }), "lneWallFactor");
    assert.strictEqual(checkProcFields({ ...good, hubKeys: { maxFiles: 100, maxDiffLines: 100000 } }), "hubKeys");

    const baseline = require(path.join(GATE_DIR, "gate-baseline.json"));
    assert.strictEqual(checkProcFields(baseline.layers), null);
    assert.strictEqual(baseline.layers.lneBudgetSec, 180);
    assert.strictEqual(baseline.layers.lneWallFactor, 1.15);
    assert.deepStrictEqual(baseline.layers.hubAuto, { minOut: 40, minDirectTests: 50, universalMinOut: 1000, maxContracts: 15 });
    assert.strictEqual(baseline.layers.hubs.length, 10);
    assert.deepStrictEqual(baseline.layers.hubKeys, { maxFiles: 100, maxDiffLines: 100000, maxDiffEdits: 2000 });
  });
};
