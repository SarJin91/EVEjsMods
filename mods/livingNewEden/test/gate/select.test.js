"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { selectPlan } = require(path.join(__dirname, "..", "..", "..", "..", "tools", "gate", "select.js"));

const L = "mods/livingNewEden/";
const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const TEST_FILES = ["./loader/loader.test.js", "./t1.test.js", "./t2.test.js", "./t3.test.js", "./t4.test.js"];
const SIG = { node: "v26.13.1", platform: "win32", arch: "x64", env: { EVEJS_X: "aa" }, deps: { "node_modules/.package-lock.json": "bb" } };

function baseManifest() {
  return {
    [`${L}test/run.js`]: "r0",
    [`${L}test/t1.test.js`]: "1",
    [`${L}test/t2.test.js`]: "2",
    [`${L}test/t3.test.js`]: "3",
    [`${L}test/t4.test.js`]: "4",
    [`${L}test/loader/loader.test.js`]: "5",
    [`${L}test/_support/helper.js`]: "h",
    [`${L}lib/a.js`]: "a",
    [`${L}lib/b.js`]: "b",
    [`${L}lib/c.js`]: "c",
    [`${L}lib/z.js`]: "z",
    [`${L}lib/plugins/q.js`]: "q",
    [`${L}lib/spawner.js`]: "s",
    [`${L}data/x.json`]: "x",
    "mods/shipWing/lib/w.js": "w",
    "mods/shipWing/lib/v.js": "v",
    "tools/gate/gate-baseline.json": "g",
    "docs/readme.md": "d",
  };
}

function depmap() {
  return {
    schema: 1, kind: "lne-test-depmap", root: "h:/eve", recordedAt: "2026-12-07T10:00:00.000Z",
    tests: {
      "./loader/loader.test.js": `${L}test/loader/loader.test.js`,
      "./t1.test.js": `${L}test/t1.test.js`,
      "./t2.test.js": `${L}test/t2.test.js`,
      "./t3.test.js": `${L}test/t3.test.js`,
      "./t4.test.js": `${L}test/t4.test.js`,
    },
    edges: {
      [`${L}test/t1.test.js`]: [`${L}test/_support/helper.js`],
      [`${L}test/_support/helper.js`]: [`${L}lib/a.js`],
      [`${L}lib/a.js`]: [`${L}lib/b.js`, "mods/shipWing/lib/w.js"],
      [`${L}test/t2.test.js`]: [`${L}lib/c.js`],
      [`${L}lib/c.js`]: [`${L}data/x.json`],
      [`${L}test/t3.test.js`]: [`dir:${L}lib/plugins`],
      [`${L}test/t4.test.js`]: [`${L}lib/spawner.js`],
    },
    opaque: [],
  };
}

function snapshot(over = {}) {
  return {
    schema: 1, kind: "lne-gate-snapshot", root: "h:/eve", createdAt: "2026-12-07T10:00:00.000Z", durationMs: 1,
    signature: SIG, manifest: baseManifest(), dirty: [],
    runner: { testFiles: TEST_FILES, bodySha: "body0" }, depmapSha: "dm",
    lne: { schema: 1, kind: "lne-test-report", summary: { pass: 1, total: 1, skip: 0 }, files: {}, skips: [], fails: [] },
    modSuites: {}, lneCheck: { verdictLine: "LNE-CHECK OK", summaryLine: null }, checksum: "c",
    ...over,
  };
}

function cfg() {
  return {
    layers: {
      snapshotMaxAgeHours: 168,
      fullTriggers: ["tools/gate/", `${L}test/_support/runCore.js`],
      smoke: ["./loader/loader.test.js"],
      lneCheckRoots: [L, "tools/lne-check/", "server/src/"],
    },
    modSuites: { exclude: [], globalInputs: ["server/src/", "content-packs/"] },
  };
}

function plan({ change = {}, remove = [], snap, dm, runner, signature, readFailure = null } = {}) {
  const manifest = { ...baseManifest(), ...change };
  for (const p of remove) delete manifest[p];
  return selectPlan({
    snapshot: snap === undefined ? snapshot() : snap,
    depmap: dm === undefined ? depmap() : dm,
    readFailure,
    current: { manifest, signature: signature || SIG, runner: runner || { testFiles: TEST_FILES, bodySha: "body0" } },
    cfg: cfg(),
    mods: ["shipWing", "otherMod"],
    nowMs: NOW,
  });
}

module.exports = ({ test }) => {
  test("delta selects tests through require chains, lazy data reads and directory listings", () => {
    const viaChain = plan({ change: { [`${L}lib/b.js`]: "b2" } });
    assert.strictEqual(viaChain.mode, "delta");
    assert.deepStrictEqual(viaChain.lneFiles, ["./loader/loader.test.js", "./t1.test.js"]);
    assert.strictEqual(viaChain.causes["./t1.test.js"], `${L}lib/b.js`);

    const viaData = plan({ change: { [`${L}data/x.json`]: "x2" } });
    assert.strictEqual(viaData.mode, "delta");
    assert.deepStrictEqual(viaData.lneFiles, ["./loader/loader.test.js", "./t2.test.js"]);

    const viaDir = plan({ change: { [`${L}lib/plugins/p.js`]: "p" } });
    assert.deepStrictEqual(viaDir.lneFiles, ["./loader/loader.test.js", "./t3.test.js"]);
    assert.deepStrictEqual(viaDir.delta.added, [`${L}lib/plugins/p.js`]);

    const viaForeign = plan({ change: { "mods/shipWing/lib/w.js": "w2" } });
    assert.deepStrictEqual(viaForeign.lneFiles, ["./loader/loader.test.js", "./t1.test.js"]);
    assert.deepStrictEqual(viaForeign.modSuites, ["shipWing"]);
    assert.strictEqual(viaForeign.lneCheck, true);

    const unrelated = plan({ change: { "mods/shipWing/lib/v.js": "v2" } });
    assert.deepStrictEqual(unrelated.lneFiles, []);
    assert.deepStrictEqual(unrelated.modSuites, ["shipWing"]);
    assert.strictEqual(unrelated.lneCheck, false);
  });

  test("full suite reasons are named and adding to TEST_FILES is not one of them", () => {
    const full = (p) => {
      assert.strictEqual(p.mode, "full", JSON.stringify(p));
      return p.reasons;
    };
    assert.deepStrictEqual(full(plan({ change: { "tools/gate/gate-baseline.json": "g2" } })), ["FULL_TRIGGER tools/gate/gate-baseline.json"]);
    const runChanged = { [`${L}test/run.js`]: "r1" };
    assert.deepStrictEqual(full(plan({ change: runChanged, runner: { testFiles: TEST_FILES, bodySha: "body1" } })), ["RUNNER_CHANGED"]);
    assert.deepStrictEqual(
      full(plan({ change: runChanged, runner: { testFiles: TEST_FILES.filter((f) => f !== "./t3.test.js"), bodySha: "body0" } })),
      ["TEST_FILE_REMOVED ./t3.test.js"],
    );
    assert.deepStrictEqual(full(plan({ change: { [`${L}lib/data.jsonl`]: "j" } })), [`UNMODELED ${L}lib/data.jsonl`]);
    assert.deepStrictEqual(full(plan({ signature: { ...SIG, node: "v27.0.0" } })), ["NODE_CHANGED"]);
    assert.deepStrictEqual(full(plan({ signature: { ...SIG, env: {} } })), ["ENV_CHANGED EVEJS_X"]);
    assert.deepStrictEqual(full(plan({ signature: { ...SIG, deps: { "node_modules/.package-lock.json": "absent" } } })), ["DEPENDENCY_CHANGED node_modules/.package-lock.json"]);
    assert.deepStrictEqual(full(plan({ snap: null, dm: null, readFailure: "CHECKSUM" })), ["NO_SNAPSHOT CHECKSUM"]);
    assert.deepStrictEqual(full(plan({ snap: snapshot({ createdAt: "2026-11-01T00:00:00.000Z" }) })), ["SNAPSHOT_EXPIRED"]);
    assert.deepStrictEqual(full(plan({ snap: snapshot({ createdAt: "2026-12-08T00:00:00.000Z" }) })), ["SNAPSHOT_FUTURE"]);
    assert.deepStrictEqual(full(plan({ change: { [`${L}lib/plugins.js`]: "n" }, dm: { ...depmap(), edges: { ...depmap().edges, [`${L}lib/c.js`]: [`${L}lib/plugins/index.js`] } } })), [`RESOLUTION_SHADOW ${L}lib/plugins.js`]);
    assert.deepStrictEqual(
      full(plan({ change: { "tools/gate/gate-baseline.json": "g2" }, signature: { ...SIG, node: "v27.0.0" } })),
      ["NODE_CHANGED", "FULL_TRIGGER tools/gate/gate-baseline.json"],
    );

    const dirty = plan({ snap: snapshot({ dirty: [`${L}lib/c.js`] }) });
    assert.strictEqual(dirty.mode, "delta");
    assert.deepStrictEqual(dirty.delta.modified, [`${L}lib/c.js`]);
    assert.deepStrictEqual(dirty.lneFiles, ["./loader/loader.test.js", "./t2.test.js"]);

    const added = plan({
      change: { [`${L}test/run.js`]: "r1", [`${L}test/t5.test.js`]: "5" },
      runner: { testFiles: [...TEST_FILES, "./t5.test.js"], bodySha: "body0" },
    });
    assert.strictEqual(added.mode, "delta", JSON.stringify(added));
    assert.deepStrictEqual(added.lneFiles, ["./loader/loader.test.js", "./t5.test.js"]);
    assert.strictEqual(added.causes["./t5.test.js"], "added to TEST_FILES");
  });

  test("a change in another mod or the entrypoint runs lne-check but not the LNE suite", () => {
    const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "..", "tools", "gate", "gate-baseline.json"), "utf8"));
    const withRoots = (change) => {
      const manifest = { ...baseManifest(), ...change };
      return selectPlan({
        snapshot: snapshot(), depmap: depmap(), readFailure: null,
        current: { manifest, signature: SIG, runner: { testFiles: TEST_FILES, bodySha: "body0" } },
        cfg: { ...cfg(), layers: { ...cfg().layers, lneCheckRoots: baseline.layers.lneCheckRoots } },
        mods: ["shipWing", "otherMod"],
        nowMs: NOW,
      });
    };
    const foreign = withRoots({ "mods/shipWing/loader.js": "l" });
    assert.deepStrictEqual([foreign.mode, foreign.lneFiles, foreign.modSuites, foreign.lneCheck], ["delta", [], ["shipWing"], true]);
    const entry = withRoots({ "docker/entrypoint.sh": "e" });
    assert.deepStrictEqual([entry.mode, entry.lneFiles, entry.modSuites, entry.lneCheck], ["delta", [], [], true]);
    const docs = withRoots({ "docs/readme.md": "d2" });
    assert.strictEqual(docs.lneCheck, false);
  });

  test("opaque and smoke tests join only when the delta touches their scope", () => {
    const dm = { ...depmap(), opaque: [`${L}lib/spawner.js`] };
    const inScope = plan({ dm, change: { [`${L}lib/z.js`]: "z2" } });
    assert.deepStrictEqual(inScope.lneFiles, ["./loader/loader.test.js", "./t4.test.js"]);
    assert.strictEqual(inScope.opaque, 1);

    const outOfScope = plan({ dm, change: { "docs/readme.md": "d2" } });
    assert.deepStrictEqual(outOfScope.lneFiles, []);
    assert.strictEqual(outOfScope.opaque, 0);
    assert.strictEqual(outOfScope.lneCheck, false);

    const empty = plan({ dm });
    assert.deepStrictEqual(
      [empty.mode, empty.lneFiles, empty.modSuites, empty.lneCheck, empty.delta],
      ["delta", [], [], false, { added: [], removed: [], modified: [] }],
    );
  });
};
