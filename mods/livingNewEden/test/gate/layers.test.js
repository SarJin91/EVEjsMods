"use strict";

const assert = require("node:assert");
const path = require("node:path");

const GATE_DIR = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { emptyLedger } = require(path.join(GATE_DIR, "deferred.js"));
const { runQuick, runFull, runDeferred, runLneWorkers, splitFiles, judgeLne, judgeModSuite, parseLneCheck } = require(path.join(GATE_DIR, "layers.js"));
const { parseArgs, gateMode } = require(path.join(GATE_DIR, "gate.js"));
const { scanRequires } = require(path.join(GATE_DIR, "requireScan.js"));

const L = "mods/livingNewEden/";
const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const SIG = { node: "v26", platform: "win32", arch: "x64", env: {}, deps: {} };
const RUNNER = { ok: true, testFiles: ["./loader/loader.test.js", "./a.test.js", "./b.test.js"], bodySha: "body0" };

function lneReport(over = {}) {
  return {
    schema: 1, kind: "lne-test-report", summary: { pass: 10, total: 10, skip: 1 },
    files: { "./a.test.js": { total: 5, skip: 1 }, "./b.test.js": { total: 5, skip: 0 } },
    skips: ["S1 old skip"], fails: [], ...over,
  };
}

function baseConfig(over = {}) {
  return {
    knownRed: ["A3"], minTotal: 10, maxSkip: 1,
    layers: {
      snapshotMaxAgeHours: 168, fullTriggers: ["tools/gate/"], smoke: ["./loader/loader.test.js"],
      lneCheckRoots: [L, "tools/lne-check/"], parallel: true,
    },
    modSuites: { timeoutSec: 60, exclude: [], globalInputs: ["server/src/"], knownRed: {} },
    ...over,
  };
}

function manifestFiles(over = {}) {
  return {
    [`${L}test/run.js`]: "r0", [`${L}test/a.test.js`]: "ta", [`${L}test/b.test.js`]: "tb",
    [`${L}test/loader/loader.test.js`]: "tl", [`${L}lib/a.js`]: "a", "mods/shipWing/lib/w.js": "w",
    "tools/gate/gate-baseline.json": "g0", ...over,
  };
}

function snapshotRead(over = {}) {
  return {
    ok: true,
    snapshot: {
      createdAt: "2026-12-07T10:00:00.000Z", signature: SIG, manifest: manifestFiles(), dirty: [],
      runner: { testFiles: RUNNER.testFiles, bodySha: "body0" }, lne: lneReport(),
      lneCheck: { verdictLine: "LNE-CHECK OK", summaryLine: null }, ...over,
    },
    depmap: {
      tests: { "./a.test.js": `${L}test/a.test.js`, "./b.test.js": `${L}test/b.test.js`, "./loader/loader.test.js": `${L}test/loader/loader.test.js` },
      edges: { [`${L}test/a.test.js`]: [`${L}lib/a.js`], [`${L}test/b.test.js`]: ["mods/shipWing/lib/w.js"] },
      opaque: [],
    },
  };
}

const SOURCES = {
  [`${L}test/a.test.js`]: 'const a = require("../lib/a");',
  [`${L}test/b.test.js`]: 'const W = path.join(__dirname, "..", "..", "shipWing");\nconst w = require(path.join(W, "lib", "w.js"));',
  [`${L}test/loader/loader.test.js`]: 'require("node:assert");',
  [`${L}lib/a.js`]: "module.exports = require('./deep');",
  [`${L}lib/deep.js`]: "module.exports = 1;",
};

function fakeDeps({ manifests, read, lne, lneStatus = 0, mods = {}, ratchetChanges = false, changed = [], head = RUNNER }) {
  const calls = { lne: [], mods: [], lneCheck: 0, written: [], log: [], scans: 0 };
  let m = 0;
  const deps = {
    manifest: () => {
      const files = manifests[Math.min(m, manifests.length - 1)];
      m += 1;
      return { ok: true, files, hashedNow: 0, ms: 1 };
    },
    readSnapshot: () => read,
    signature: () => SIG,
    runner: () => RUNNER,
    changedPaths: () => changed,
    headRunner: () => head,
    staticDepmap: (current) => {
      calls.scans += 1;
      return scanRequires({
        testFiles: current.runner.testFiles, testDir: `${L}test/`, files: new Map(Object.entries(current.manifest)),
        read: (rel) => SOURCES[rel] || null, descendRoots: ["mods/"], cache: new Map(),
      });
    },
    runLne: async (opts) => {
      calls.lne.push(opts);
      return { status: lneStatus, timedOut: false, out: "tail of run", ms: 5, report: lne, depmap: opts.recordDeps ? { tests: {}, edges: {}, opaque: [] } : null };
    },
    runMod: async (mod) => {
      calls.mods.push(mod);
      return { status: 0, timedOut: false, out: "", ms: 2, ...(mods[mod] || {}) };
    },
    runLneCheck: async () => {
      calls.lneCheck += 1;
      return { status: 0, timedOut: false, out: "", ms: 3, problems: [], verdictLine: "LNE-CHECK OK", summaryLine: "lne-check: 0", seamsLine: "lne-check seams: high=0 blocking=0" };
    },
    writeSnapshot: (data, depmap) => {
      calls.written.push({ data, depmap });
      return { ok: true };
    },
    ratchet: () => ratchetChanges,
    rehash: (p) => `rehashed:${p}`,
    log: (line) => calls.log.push(line),
    nowMs: () => NOW,
  };
  return { deps, calls };
}

module.exports = ({ test }) => {
  test("quick judge blocks unexpected fails, removed tests and new skips but not known red", () => {
    const base = baseConfig();
    const snapshot = snapshotRead().snapshot;
    const judge = (report) => judgeLne(report, { base, snapshot, files: ["./a.test.js", "./b.test.js"], full: false, out: "x\ncrash line" });

    assert.deepStrictEqual(judge(lneReport({ fails: ["X1 broke"] })), ["FAIL X1 broke"]);
    assert.deepStrictEqual(judge(lneReport({ fails: ["A3 known red"] })), []);

    const removed = judge(lneReport({ files: { "./a.test.js": { total: 4, skip: 1 }, "./b.test.js": { total: 5, skip: 0 } } }));
    assert.strictEqual(removed.length, 1);
    assert.match(removed[0], /^tests removed from \.\/a\.test\.js: 5 -> 4; restore the test or ask PM/);

    const skipped = judge(lneReport({ skips: ["S1 old skip", "S2 new skip"] }));
    assert.strictEqual(skipped.length, 1);
    assert.match(skipped[0], /^new SKIP S2 new skip; /);

    const crashed = judge(null);
    assert.match(crashed[0], /produced no report/);
    assert.ok(crashed.some((l) => l.includes("crash line")));

    const full = judgeLne(lneReport({ summary: { pass: 9, total: 9, skip: 2 }, skips: ["S9"] }), { base, snapshot: null, files: null, full: true });
    assert.deepStrictEqual(full.map((p) => p.split(" ")[0]), ["tests", "SKIP"]);
  });

  test("full layer runs everything with the dependency map and quick fallback selects tests through a static require scan", async () => {
    const mods = ["shipWing", "otherMod"];
    const full = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport() });
    const r = await runFull(full.deps, { base: baseConfig(), mods });
    assert.deepStrictEqual(r.problems, []);
    assert.deepStrictEqual(full.calls.lne, [{ files: null, recordDeps: true }]);
    assert.deepStrictEqual(full.calls.mods, mods);
    assert.strictEqual(full.calls.lneCheck, 1);

    const withDeep = (over) => manifestFiles({ [`${L}lib/deep.js`]: "d", ...over });
    const quick = fakeDeps({
      manifests: [withDeep({ [`${L}lib/deep.js`]: "d2" })], read: { ok: false, reason: "MISSING" }, lne: lneReport(),
      changed: [`${L}lib/deep.js`],
    });
    const q = await runQuick(quick.deps, { base: baseConfig(), mods });
    assert.ok(quick.calls.log.some((l) => l.includes("full suite required (NO_SNAPSHOT MISSING)")));
    assert.ok(quick.calls.log.some((l) => l.startsWith("gate plan: fallback 1 changed paths")));
    assert.strictEqual(quick.calls.scans, 1);
    assert.strictEqual(quick.calls.lne.length, 1);
    assert.strictEqual(quick.calls.lne[0].recordDeps, false);
    assert.deepStrictEqual(quick.calls.lne[0].files, ["./loader/loader.test.js", "./a.test.js"]);
    assert.strictEqual(quick.calls.lneCheck, 1);
    assert.strictEqual(q.plan.mode, "fallback");
    assert.deepStrictEqual(q.problems, []);

    const viaAlias = fakeDeps({
      manifests: [withDeep({ "mods/shipWing/lib/w.js": "w2" })], read: { ok: false, reason: "MISSING" }, lne: lneReport(),
      changed: ["mods/shipWing/lib/w.js"],
    });
    await runQuick(viaAlias.deps, { base: baseConfig(), mods });
    assert.deepStrictEqual(viaAlias.calls.lne[0].files, ["./loader/loader.test.js", "./b.test.js"]);
    assert.deepStrictEqual(viaAlias.calls.mods, ["shipWing"]);

    const orphan = fakeDeps({
      manifests: [withDeep({ [`${L}lib/orphan.js`]: "o" })], read: { ok: false, reason: "MISSING" }, lne: lneReport(),
      changed: [`${L}lib/orphan.js`],
    });
    await runQuick(orphan.deps, { base: baseConfig(), mods });
    assert.ok(orphan.calls.log.some((l) => l.startsWith(`gate: UNMODELED (no test reaches): ${L}lib/orphan.js`)));
    assert.deepStrictEqual(orphan.calls.lne[0].files, ["./loader/loader.test.js"]);
    assert.strictEqual(orphan.calls.lneCheck, 1);

    const expired = fakeDeps({
      manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })],
      read: snapshotRead({ createdAt: "2026-11-01T00:00:00.000Z" }), lne: lneReport(), changed: [`${L}lib/a.js`],
    });
    const e = await runQuick(expired.deps, { base: baseConfig(), mods });
    assert.strictEqual(expired.calls.scans, 0);
    assert.deepStrictEqual(expired.calls.lne[0].files, ["./loader/loader.test.js", "./a.test.js"]);
    assert.deepStrictEqual(e.problems, []);
  });

  test("quick layer fails on test files dropped against HEAD and on a non-zero LNE exit", async () => {
    const head = { ok: true, testFiles: ["./loader/loader.test.js", "./a.test.js", "./b.test.js", "./gone.test.js"], bodySha: "h" };
    const dropped = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport(), head });
    const d = await runQuick(dropped.deps, { base: baseConfig(), mods: [] });
    assert.strictEqual(d.problems.length, 1);
    assert.match(d.problems[0], /^test file removed from TEST_FILES: \.\/gone\.test\.js; restore the test/);

    const withSnapshot = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: snapshotRead(), lne: lneReport(), head });
    const s = await runQuick(withSnapshot.deps, { base: baseConfig(), mods: [] });
    assert.ok(s.problems.some((p) => p.startsWith("test file removed from TEST_FILES: ./gone.test.js")));

    const unreadable = fakeDeps({ manifests: [manifestFiles()], read: snapshotRead(), lne: lneReport(), head: { ok: false, reason: "GIT_SHOW exit 128" } });
    const u = await runQuick(unreadable.deps, { base: baseConfig(), mods: [] });
    assert.deepStrictEqual(u.problems, [`cannot compare TEST_FILES with HEAD:${L}test/run.js (GIT_SHOW exit 128)`]);

    const exited = fakeDeps({
      manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: snapshotRead(), lne: lneReport(), lneStatus: 1,
    });
    const x = await runQuick(exited.deps, { base: baseConfig(), mods: [] });
    assert.strictEqual(x.problems[0], "LNE exit 1");
    assert.ok(x.problems.includes("    tail of run"));
  });

  test("delta plan runs only selected files, touched mods and lne-check when needed", async () => {
    const shipWing = fakeDeps({ manifests: [manifestFiles({ "mods/shipWing/lib/w.js": "w2" })], read: snapshotRead(), lne: lneReport() });
    const r = await runQuick(shipWing.deps, { base: baseConfig(), mods: ["shipWing", "otherMod"] });
    assert.strictEqual(r.plan.mode, "delta");
    assert.deepStrictEqual(shipWing.calls.lne, [{ files: ["./loader/loader.test.js", "./b.test.js"], recordDeps: false }]);
    assert.deepStrictEqual(shipWing.calls.mods, ["shipWing"]);
    assert.strictEqual(shipWing.calls.lneCheck, 1);
    assert.ok(shipWing.calls.log.some((l) => l.startsWith("gate plan: delta 1 paths, lne 2/3 files, mods [shipWing], lne-check run")));
    assert.ok(shipWing.calls.log.includes("lne-check seams: high=0 blocking=0"));
    assert.deepStrictEqual(
      parseLneCheck(0, "lne-check seams: high=0 blocking=0 (5 ms)\nlne-check: 0\nLNE-CHECK OK").seamsLine,
      "lne-check seams: high=0 blocking=0 (5 ms)",
    );

    const unread = fakeDeps({ manifests: [manifestFiles({ "mods/shipWing/lib/v.js": "v" })], read: snapshotRead(), lne: lneReport() });
    await runQuick(unread.deps, { base: baseConfig(), mods: ["shipWing", "otherMod"] });
    assert.deepStrictEqual(unread.calls.lne, []);
    assert.deepStrictEqual(unread.calls.mods, ["shipWing"]);
    assert.strictEqual(unread.calls.lneCheck, 0);
    assert.ok(unread.calls.log.includes("lne-check: reused LNE-CHECK OK"));

    const lneLib = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: snapshotRead(), lne: lneReport() });
    await runQuick(lneLib.deps, { base: baseConfig(), mods: ["shipWing"] });
    assert.deepStrictEqual(lneLib.calls.lne[0].files, ["./loader/loader.test.js", "./a.test.js"]);
    assert.strictEqual(lneLib.calls.lneCheck, 1);

    const none = fakeDeps({ manifests: [manifestFiles({ "docs/x.md": "d" })], read: snapshotRead(), lne: lneReport() });
    await runQuick(none.deps, { base: baseConfig(), mods: ["shipWing"] });
    assert.deepStrictEqual(none.calls.lne, []);
    assert.deepStrictEqual(none.calls.mods, []);
  });

  test("quick layer runs only tests before a hub and reports the deferred ones", async () => {
    const read = snapshotRead();
    read.depmap.edges = {
      [`${L}test/a.test.js`]: [`${L}lib/hub.js`],
      [`${L}lib/hub.js`]: [`${L}lib/a.js`],
      [`${L}test/b.test.js`]: [`${L}lib/a.js`],
    };
    const base = baseConfig();
    base.layers = { ...base.layers, hubs: [{ path: `${L}lib/hub.js`, contracts: [] }], lneBudgetSec: 180, lneWallFactor: 1.15 };
    const cut = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read, lne: lneReport() });
    const r = await runQuick(cut.deps, { base, mods: [] });
    assert.deepStrictEqual(cut.calls.lne[0].files, ["./loader/loader.test.js", "./b.test.js"]);
    assert.deepStrictEqual(r.plan.lneFiles, ["./loader/loader.test.js", "./b.test.js"]);
    assert.ok(cut.calls.log.some((l) => l.startsWith("gate plan: delta 1 paths, lne 2/3 files")));
    assert.ok(cut.calls.log.some((l) => l.startsWith("gate tiers: T0 0, T1 1, T2 1, T3 0 (est ") && l.endsWith("of 180 s budget); candidates 3")));
    assert.ok(cut.calls.log.includes("gate deferred: 1 LNE files to check --full (beyond-hub 1, hub-additive 0, budget 0); first: ./a.test.js"));

    const plain = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: snapshotRead(), lne: lneReport() });
    await runQuick(plain.deps, { base: baseConfig(), mods: [] });
    assert.ok(plain.calls.log.includes("gate deferred: none"));
  });

  test("a changed hub runs importers that hold a changed key and defers the others", async () => {
    const HUB = `${L}lib/hub.js`;
    const read = snapshotRead({ manifest: manifestFiles({ [HUB]: "h1" }) });
    read.depmap.edges = { [`${L}test/a.test.js`]: [HUB], [`${L}test/b.test.js`]: [HUB] };
    const base = baseConfig();
    base.layers = { ...base.layers, hubs: [{ path: HUB, contracts: [] }], hubKeys: { maxFiles: 100, maxDiffLines: 1000, maxDiffEdits: 100 } };
    const texts = {
      [HUB]: "const LOOK = {\n  graphicId: 2008,\n};\n",
      [`${L}test/a.test.js`]: "assert.strictEqual(LOOK.graphicId, 2008);",
      [`${L}test/b.test.js`]: "assert.ok(LOOK);",
    };
    const run = async (before) => {
      const f = fakeDeps({ manifests: [manifestFiles({ [HUB]: "h2" })], read, lne: lneReport() });
      f.deps.beforeText = ({ path: p, hash }) => (p === HUB && hash === "h1" ? before : null);
      f.deps.readText = (p) => (p in texts ? texts[p] : null);
      await runQuick(f.deps, { base, mods: [] });
      return f.calls;
    };
    const keyed = await run("const LOOK = {\n  graphicId: 2007,\n};\n");
    assert.deepStrictEqual(keyed.lne[0].files, ["./loader/loader.test.js", "./a.test.js"]);
    assert.ok(keyed.log.includes("gate hubs: lib/hub.js changed (0 contracts, keys 1, importers 1/2)"));
    assert.ok(keyed.log.some((l) => l.startsWith("gate deferred: 1 LNE files") && l.includes("hub-key 1") && l.endsWith("first: ./b.test.js")));

    const additive = await run("const LOOK = {\n};\n");
    assert.deepStrictEqual(additive.lne[0].files, ["./loader/loader.test.js"]);
    assert.ok(additive.log.some((l) => l.startsWith("gate deferred: 2 LNE files") && l.includes("hub-additive 2")));

    const lost = await run(null);
    assert.deepStrictEqual(lost.lne[0].files, ["./loader/loader.test.js", "./a.test.js", "./b.test.js"]);
    assert.ok(lost.log.includes("gate hubs: lib/hub.js changed (0 contracts, before unavailable)"));
  });

  test("a changed config row default runs importers that read the setting by its short name", async () => {
    const CFG = `${L}config.js`;
    const read = snapshotRead({ manifest: manifestFiles({ [CFG]: "c1" }) });
    read.depmap.edges = { [`${L}test/a.test.js`]: [CFG], [`${L}test/b.test.js`]: [CFG] };
    const base = baseConfig();
    base.layers = { ...base.layers, hubs: [{ path: CFG, contracts: [] }], hubKeys: { maxFiles: 100, maxDiffLines: 1000, maxDiffEdits: 100 } };
    const row = (def) => `const SCHEMA = [\n  {\n    key: "strategy.someSetting", type: "integer", default: ${def},\n  },\n];\n`;
    const texts = {
      [CFG]: row(40),
      [`${L}test/a.test.js`]: "const S = cfg.strategy;\nassert.strictEqual(S.someSetting, 40);",
      [`${L}test/b.test.js`]: "assert.ok(cfg);",
    };
    const f = fakeDeps({ manifests: [manifestFiles({ [CFG]: "c2" })], read, lne: lneReport() });
    f.deps.beforeText = ({ hash }) => (hash === "c1" ? row(30) : null);
    f.deps.readText = (p) => (p in texts ? texts[p] : null);
    await runQuick(f.deps, { base, mods: [] });
    assert.deepStrictEqual(f.calls.lne[0].files, ["./loader/loader.test.js", "./a.test.js"]);

    const MID = `${L}lib/mid.js`;
    read.depmap.edges = { [`${L}test/a.test.js`]: [CFG], [MID]: [CFG], [`${L}test/b.test.js`]: [MID] };
    texts[MID] = "module.exports = (cfg) => cfg.ai;";
    texts[`${L}test/b.test.js`] = "assert.strictEqual(mid(cfg).someSetting, 40);";
    const g = fakeDeps({ manifests: [manifestFiles({ [CFG]: "c2" })], read, lne: lneReport() });
    g.deps.beforeText = f.deps.beforeText;
    g.deps.readText = f.deps.readText;
    await runQuick(g.deps, { base, mods: [] });
    assert.deepStrictEqual(g.calls.lne[0].files, ["./loader/loader.test.js", "./a.test.js", "./b.test.js"]);
  });

  test("a changed row helper that no importer names reaches every importer", async () => {
    const CFG = `${L}config.js`;
    const read = snapshotRead({ manifest: manifestFiles({ [CFG]: "c1" }) });
    read.depmap.edges = { [`${L}test/a.test.js`]: [CFG], [`${L}test/b.test.js`]: [CFG] };
    const base = baseConfig();
    base.layers = { ...base.layers, hubs: [{ path: CFG, contracts: [] }], hubKeys: { maxFiles: 100, maxDiffLines: 1000, maxDiffEdits: 100 } };
    const helper = (params) => `function depotRow(${params}) {\n  const row = { key: \`depot.\${name}\`, type, default: def, env: envSuffix };\n  return row;\n}\n`;
    const texts = {
      [CFG]: helper("name, scope, envSuffix, type, def"),
      [`${L}test/a.test.js`]: "assert.strictEqual(cfg.depot.limit, 3);",
      [`${L}test/b.test.js`]: "assert.ok(cfg.depot);",
    };
    const f = fakeDeps({ manifests: [manifestFiles({ [CFG]: "c2" })], read, lne: lneReport() });
    f.deps.beforeText = ({ hash }) => (hash === "c1" ? helper("name, envSuffix, type, def") : null);
    f.deps.readText = (p) => (p in texts ? texts[p] : null);
    await runQuick(f.deps, { base, mods: [] });
    assert.deepStrictEqual(f.calls.lne[0].files, ["./loader/loader.test.js", "./a.test.js", "./b.test.js"]);
    assert.ok(f.calls.log.includes("gate hubs: config.js changed (0 contracts)"));
  });

  test("fallback marks a file missing from the snapshot as added and reaches its directory readers", async () => {
    const read = snapshotRead({ createdAt: "2026-11-01T00:00:00.000Z" });
    read.depmap.edges = { [`${L}test/b.test.js`]: [`dir:${L}lib`] };
    const f = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/new.js`]: "n" })], read, lne: lneReport(), changed: [`${L}lib/new.js`] });
    const r = await runQuick(f.deps, { base: baseConfig(), mods: [] });
    assert.strictEqual(r.plan.mode, "fallback");
    assert.deepStrictEqual(f.calls.lne[0].files, ["./loader/loader.test.js", "./b.test.js"]);
  });

  test("a green full run keeps blobs of hub files only", async () => {
    const base = baseConfig();
    base.layers = { ...base.layers, hubs: [{ path: `${L}lib/a.js`, contracts: [] }] };
    const green = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport() });
    const synced = [];
    green.deps.syncBlobs = (entries) => {
      synced.push(entries);
      return { ok: true };
    };
    await runFull(green.deps, { base, mods: [] });
    assert.deepStrictEqual(synced, [[{ path: `${L}lib/a.js`, hash: "a" }]]);

    const red = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport({ fails: ["X1 broke"] }) });
    red.deps.syncBlobs = () => {
      throw new Error("must not sync after a red run");
    };
    await runFull(red.deps, { base, mods: [] });
  });

  test("red or moved full runs never write a snapshot and ratchet rehashes the baseline", async () => {
    const red = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport({ fails: ["X1 broke"] }) });
    const rr = await runFull(red.deps, { base: baseConfig(), mods: [] });
    assert.deepStrictEqual(rr.problems, ["FAIL X1 broke"]);
    assert.strictEqual(red.calls.written.length, 0);

    const redMod = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport(), mods: { m: { status: 1, out: "FAIL K2 x" } } });
    await runFull(redMod.deps, { base: baseConfig(), mods: ["m"] });
    assert.strictEqual(redMod.calls.written.length, 0);

    const moved = fakeDeps({
      manifests: [manifestFiles(), manifestFiles({ [`${L}lib/a.js`]: "a-moved" })],
      read: { ok: false, reason: "MISSING" }, lne: lneReport(), ratchetChanges: true,
    });
    await runFull(moved.deps, { base: baseConfig(), mods: [] });
    assert.strictEqual(moved.calls.written.length, 1);
    const { data } = moved.calls.written[0];
    assert.deepStrictEqual(data.dirty, [`${L}lib/a.js`]);
    assert.strictEqual(data.manifest[`${L}lib/a.js`], "a");
    assert.strictEqual(data.manifest["tools/gate/gate-baseline.json"], "rehashed:tools/gate/gate-baseline.json");
  });

  test("LNE workers split by time, merge reports and turn any failed or timed out worker red", async () => {
    const files = Array.from({ length: 6 }, (_, i) => `./f${i}.test.js`);
    const layers = { lneWorkers: 3, lneWorkerMinFiles: 4 };
    assert.deepStrictEqual(splitFiles(files, layers, {}), [["./f0.test.js", "./f3.test.js"], ["./f1.test.js", "./f4.test.js"], ["./f2.test.js", "./f5.test.js"]]);
    const timed = splitFiles(files, layers, { "./f0.test.js": 90, "./f1.test.js": 50, "./f2.test.js": 40, "./f3.test.js": 10, "./f4.test.js": 10, "./f5.test.js": 10 });
    assert.deepStrictEqual(timed, [["./f0.test.js"], ["./f1.test.js", "./f4.test.js"], ["./f2.test.js", "./f3.test.js", "./f5.test.js"]]);
    assert.deepStrictEqual(splitFiles(files.slice(0, 3), layers, {}), [files.slice(0, 3)]);
    assert.deepStrictEqual(splitFiles(files, { ...layers, lneWorkers: 1 }, {}), [files]);

    const workerReport = (group, over = {}) => ({
      schema: 1, kind: "lne-test-report", summary: { pass: group.length, total: group.length, skip: 0 },
      files: Object.fromEntries(group.map((f) => [f, { total: 1, skip: 0 }])), skips: [], fails: [],
      fileMs: Object.fromEntries(group.map((f) => [f, 5])), ...over,
    });
    const run = (behave) => {
      const calls = [];
      const deps = {
        runLne: async (opts) => {
          calls.push(opts.files);
          return { status: 0, timedOut: false, out: `out ${calls.length}`, ms: 10 * calls.length, report: workerReport(opts.files), ...behave(opts.files, calls.length) };
        },
      };
      return { deps, calls };
    };
    const base = baseConfig();
    base.layers = { ...base.layers, ...layers };

    const green = run(() => ({}));
    const g = await runLneWorkers(green.deps, base, files, {});
    assert.strictEqual(green.calls.length, 3);
    assert.strictEqual(g.workers, 3);
    assert.deepStrictEqual(g.report.summary, { pass: 6, total: 6, skip: 0 });
    assert.deepStrictEqual(Object.keys(g.report.files).sort(), files);
    assert.strictEqual(g.ms, 30);
    assert.strictEqual(g.status, 0);

    const failed = run((group, n) => (n === 2 ? { status: 1, report: workerReport(group, { summary: { pass: 1, total: 2, skip: 0 }, fails: ["X1 broke"] }) } : {}));
    const f = await runLneWorkers(failed.deps, base, files, {});
    assert.deepStrictEqual(judgeLne(f.report, { base, snapshot: null, files, full: false, out: f.out }), ["FAIL X1 broke"]);

    const slow = run((group, n) => (n === 3 ? { status: null, timedOut: true, out: "partial\nLNE tests stopped after 60 s", report: null } : {}));
    const s = await runLneWorkers(slow.deps, base, files, {});
    assert.strictEqual(s.report, null);
    assert.strictEqual(s.timedOut, true);
    const sp = judgeLne(s.report, { base, snapshot: null, files, full: false, out: s.out });
    assert.match(sp[0], /produced no report/);
    assert.ok(sp.some((l) => l.includes("LNE tests stopped after 60 s")));
    assert.ok(sp.some((l) => l.includes("LNE worker 3/3 (2 files) exit null, timed out")));

    const single = run(() => ({}));
    const one = await runLneWorkers(single.deps, { ...base, layers: { ...base.layers, lneWorkers: 1 } }, files, {});
    assert.deepStrictEqual(single.calls, [files]);
    assert.strictEqual(one.workers, 1);
    assert.deepStrictEqual(one.report.summary, { pass: 6, total: 6, skip: 0 });
  });

  test("mod suite judge uses exit code and known red prefixes", () => {
    const base = baseConfig({ modSuites: { timeoutSec: 60, exclude: [], globalInputs: [], knownRed: { m: ["K1"] } } });
    assert.deepStrictEqual(judgeModSuite("m", { status: 1, timedOut: false, out: "PASS a\nFAIL K1 x\n" }, base), []);
    assert.deepStrictEqual(judgeModSuite("m", { status: 1, timedOut: false, out: "FAIL K2 y\n" }, base), ["m: FAIL K2 y"]);
    const exit = judgeModSuite("m", { status: 1, timedOut: false, out: "boom\nlast line" }, base);
    assert.strictEqual(exit[0], "m: exit 1");
    assert.ok(exit.includes("    last line"));
    assert.deepStrictEqual(judgeModSuite("m", { status: null, timedOut: true, out: "" }, base), ["m: timeout 60 s"]);
    assert.deepStrictEqual(judgeModSuite("m", { status: 0, timedOut: false, out: "FAIL K9 printed" }, base), []);

    assert.strictEqual(gateMode({ minTotal: 1 }, parseArgs(["check"])), "legacy");
    assert.strictEqual(gateMode({ layers: {} }, parseArgs(["check", "--full"])), "full");
    assert.strictEqual(gateMode({ layers: {} }, parseArgs(["review", "T-1"])), "quick");
    assert.deepStrictEqual(parseArgs(["review", "T-1", "--mutations"]), { cmd: "review", ids: ["T-1"], full: false, deferred: false, mutations: true });
    assert.deepStrictEqual(parseArgs(["done", "T-1", "T-2"]).ids, ["T-1", "T-2"]);
    assert.deepStrictEqual(parseArgs(["done"]).ids, []);
    assert.throws(() => parseArgs(["done", "T-1", "--full"]), /unknown flag --full/);
    assert.strictEqual(parseArgs(["check", "--deferred"]).deferred, true);
    assert.strictEqual(gateMode({ layers: {} }, parseArgs(["check", "--deferred"])), "deferred");
    assert.throws(() => parseArgs(["review", "T-1", "--deferred"]), /unknown flag --deferred/);
    assert.throws(() => parseArgs(["check", "--full", "--deferred"]), /cannot be combined/);
  });

  const SINCE = "2026-12-01T08:30:00.000Z";
  const hubRead = () => {
    const read = snapshotRead();
    read.depmap.edges = {
      [`${L}test/a.test.js`]: [`${L}lib/hub.js`],
      [`${L}lib/hub.js`]: [`${L}lib/a.js`],
      [`${L}test/b.test.js`]: [`${L}lib/a.js`],
    };
    return read;
  };
  const hubBase = () => {
    const base = baseConfig();
    base.layers = { ...base.layers, hubs: [{ path: `${L}lib/hub.js`, contracts: [] }], lneBudgetSec: 180, lneWallFactor: 1.15, deferredSliceSec: 30 };
    return base;
  };
  const withLedger = (f, ledger) => {
    const store = { ledger, writes: [] };
    f.deps.readDeferred = () => (store.ledger
      ? { ok: true, ledger: JSON.parse(JSON.stringify(store.ledger)) }
      : { ok: false, reason: "MISSING", ledger: emptyLedger() });
    f.deps.writeDeferred = (next) => {
      store.writes.push(next);
      store.ledger = next;
      return { ok: true };
    };
    return store;
  };
  const scriptedLne = (f, reportFor) => {
    f.deps.runLne = async (opts) => {
      f.calls.lne.push(opts);
      const report = reportFor(opts.files);
      const failing = report && report.fails.length > 0;
      return { status: report ? (failing ? 1 : 0) : null, timedOut: false, out: "tail of run", ms: 5, report, depmap: null };
    };
  };

  test("quick layer rotates the oldest deferred file, clears it on a pass and keeps it with a late fail on a FAIL", async () => {
    const ledgerOf = () => ({ ...emptyLedger(), files: { "./a.test.js": { since: SINCE, reason: "beyond-hub", cause: `${L}lib/a.js` } } });

    const green = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: lneReport() });
    const greenStore = withLedger(green, ledgerOf());
    const g = await runQuick(green.deps, { base: hubBase(), mods: [] });
    assert.deepStrictEqual(g.problems, []);
    assert.deepStrictEqual(green.calls.lne.map((c) => c.files), [["./loader/loader.test.js", "./b.test.js"], ["./a.test.js"]]);
    assert.ok(green.calls.log.some((l) => l.startsWith("gate deferred: 1 LNE files to check --full") && l.endsWith("; list .git/lne-gate/deferred.json")));
    assert.ok(green.calls.log.includes("gate deferred: rotation ran 1 of 1 pending (oldest since 2026-12-01T08:30Z)"));
    assert.deepStrictEqual(g.plan.lneFiles, ["./loader/loader.test.js", "./b.test.js"]);
    assert.deepStrictEqual(greenStore.ledger.files, {});

    const red = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: lneReport() });
    const redStore = withLedger(red, ledgerOf());
    scriptedLne(red, (files) => lneReport(files.includes("./a.test.js") ? { fails: ["X9 late break"] } : {}));
    const r = await runQuick(red.deps, { base: hubBase(), mods: [] });
    assert.deepStrictEqual(r.problems, [`FAIL X9 late break (deferred since ${SINCE})`]);
    assert.deepStrictEqual(red.calls.lne.map((c) => c.files), [["./loader/loader.test.js", "./b.test.js"], ["./a.test.js"], ["./a.test.js"]]);
    assert.deepStrictEqual(redStore.ledger.files["./a.test.js"].since, SINCE);
    assert.deepStrictEqual(redStore.ledger.lateFails, [{ key: "./a.test.js", since: SINCE, at: new Date(NOW).toISOString() }]);
    assert.ok(red.calls.log.includes("gate deferred: late fails ./a.test.js"));

    const off = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: lneReport() });
    const offStore = withLedger(off, null);
    const base = hubBase();
    base.layers.deferredSliceSec = 0;
    await runQuick(off.deps, { base, mods: [] });
    assert.ok(off.calls.log.includes("gate: deferred ledger unreadable (MISSING), starting empty"));
    assert.ok(off.calls.log.includes("gate deferred: rotation off, 1 pending"));
    assert.strictEqual(off.calls.lne.length, 1);
    assert.deepStrictEqual(Object.keys(offStore.ledger.files), ["./a.test.js"]);
    assert.strictEqual(offStore.ledger.files["./a.test.js"].since, new Date(NOW).toISOString());
  });

  test("a rotated file with a stray exit, removed tests or a new skip stays in the deferred ledger", async () => {
    const ledgerOf = () => ({ ...emptyLedger(), files: { "./a.test.js": { since: SINCE, reason: "beyond-hub", cause: `${L}lib/a.js` } } });
    const runWith = async (rotationRun) => {
      const f = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: lneReport() });
      const store = withLedger(f, ledgerOf());
      f.deps.runLne = async (opts) => {
        f.calls.lne.push(opts);
        if (!opts.files.includes("./a.test.js")) return { status: 0, timedOut: false, out: "", ms: 5, report: lneReport(), depmap: null };
        return { timedOut: false, out: "tail of run", ms: 5, depmap: null, ...rotationRun };
      };
      const r = await runQuick(f.deps, { base: hubBase(), mods: [] });
      return { r, store };
    };
    const stray = await runWith({ status: 1, report: lneReport() });
    assert.ok(stray.r.problems.some((p) => p.startsWith("deferred rotation: LNE exit 1")));
    assert.deepStrictEqual(Object.keys(stray.store.ledger.files), ["./a.test.js"]);
    assert.strictEqual(stray.store.ledger.files["./a.test.js"].since, SINCE);

    const removed = await runWith({ status: 0, report: lneReport({ files: { "./a.test.js": { total: 4, skip: 1 } } }) });
    assert.ok(removed.r.problems.some((p) => p.startsWith("deferred rotation: tests removed from ./a.test.js")));
    assert.deepStrictEqual(Object.keys(removed.store.ledger.files), ["./a.test.js"]);

    const skipped = await runWith({ status: 0, report: lneReport({ skips: ["S1 old skip", "S7 new skip"] }) });
    assert.ok(skipped.r.problems.some((p) => p.startsWith("deferred rotation: new SKIP S7 new skip")));
    assert.deepStrictEqual(Object.keys(skipped.store.ledger.files), ["./a.test.js"]);
  });

  test("an unreadable ledger skips rotation and writes nothing, and the write merges a concurrent update", async () => {
    const f = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: lneReport() });
    let writes = 0;
    f.deps.readDeferred = () => ({ ok: false, reason: "IO_FAILED", detail: "EBUSY", ledger: emptyLedger() });
    f.deps.writeDeferred = () => {
      writes += 1;
      return { ok: true };
    };
    await runQuick(f.deps, { base: hubBase(), mods: [] });
    assert.strictEqual(writes, 0);
    assert.strictEqual(f.calls.lne.length, 1);
    assert.ok(f.calls.log.includes("gate: deferred ledger unreadable (IO_FAILED EBUSY); rotation and ledger update skipped"));

    const full = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport() });
    full.deps.readDeferred = f.deps.readDeferred;
    full.deps.writeDeferred = f.deps.writeDeferred;
    await runFull(full.deps, { base: baseConfig(), mods: [] });
    assert.strictEqual(writes, 0);

    const later = fakeDeps({ manifests: [manifestFiles()], read: snapshotRead(), lne: lneReport() });
    later.deps.readDeferred = f.deps.readDeferred;
    const d = await runDeferred(later.deps, { base: baseConfig(), mods: [] });
    assert.deepStrictEqual(d.problems, ["deferred ledger unreadable (IO_FAILED EBUSY)"]);
    assert.strictEqual(later.calls.lne.length, 0);

    const merged = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: lneReport() });
    const store = withLedger(merged, emptyLedger());
    const readStart = merged.deps.readDeferred;
    let reads = 0;
    merged.deps.readDeferred = () => {
      reads += 1;
      if (reads === 2) store.ledger = { ...emptyLedger(), files: { "./other.test.js": { since: SINCE, reason: "budget", cause: "lneBudgetSec" } } };
      return readStart();
    };
    await runQuick(merged.deps, { base: hubBase(), mods: [] });
    assert.deepStrictEqual(Object.keys(store.ledger.files).sort(), ["./a.test.js", "./other.test.js"]);
  });

  test("an interrupted quick run leaves the deferred ledger untouched", async () => {
    const ledger = { ...emptyLedger(), files: { "./a.test.js": { since: SINCE, reason: "beyond-hub", cause: `${L}lib/a.js` } } };
    const crashed = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: null });
    const crashedStore = withLedger(crashed, ledger);
    const c = await runQuick(crashed.deps, { base: hubBase(), mods: [] });
    assert.match(c.problems[0], /produced no report/);
    assert.strictEqual(crashed.calls.lne.length, 1);
    assert.deepStrictEqual(crashedStore.writes, []);

    const rotationCrash = fakeDeps({ manifests: [manifestFiles({ [`${L}lib/a.js`]: "a2" })], read: hubRead(), lne: lneReport() });
    const rotationStore = withLedger(rotationCrash, ledger);
    scriptedLne(rotationCrash, (files) => (files.includes("./a.test.js") ? null : lneReport()));
    const rc = await runQuick(rotationCrash.deps, { base: hubBase(), mods: [] });
    assert.match(rc.problems[0], /^deferred rotation: LNE tests produced no report/);
    assert.deepStrictEqual(rotationStore.writes, []);
  });

  test("a clean full run clears deferred files but keeps late fails, a red one leaves the ledger", async () => {
    const late = [{ key: "./b.test.js", since: SINCE, at: SINCE }];
    const ledger = { ...emptyLedger(), files: { "./a.test.js": { since: SINCE, reason: "budget", cause: "lneBudgetSec" } }, lateFails: late };
    const clean = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport() });
    const cleanStore = withLedger(clean, ledger);
    await runFull(clean.deps, { base: baseConfig(), mods: [] });
    assert.deepStrictEqual(cleanStore.ledger, { ...emptyLedger(), lateFails: late });
    assert.ok(clean.calls.log.includes("gate deferred: ledger cleared (1 files, late fails kept 1)"));

    const red = fakeDeps({ manifests: [manifestFiles()], read: { ok: false, reason: "MISSING" }, lne: lneReport({ fails: ["X1 broke"] }) });
    const redStore = withLedger(red, ledger);
    const r = await runFull(red.deps, { base: baseConfig(), mods: [] });
    assert.ok(r.problems.includes("FAIL X1 broke"));
    assert.deepStrictEqual(redStore.writes, []);
  });

  test("check --deferred runs every registered ledger file without a budget and updates the ledger", async () => {
    const ledger = { ...emptyLedger(), files: {
      "./a.test.js": { since: SINCE, reason: "beyond-hub", cause: "x" },
      "./b.test.js": { since: SINCE, reason: "budget", cause: "lneBudgetSec" },
      "./gone.test.js": { since: SINCE, reason: "budget", cause: "lneBudgetSec" },
    } };
    const f = fakeDeps({ manifests: [manifestFiles()], read: snapshotRead(), lne: lneReport() });
    const store = withLedger(f, ledger);
    scriptedLne(f, (files) => lneReport(files.includes("./b.test.js") ? { fails: ["X2 late"] } : {}));
    const r = await runDeferred(f.deps, { base: baseConfig(), mods: [] });
    assert.ok(f.calls.log.includes("gate plan: deferred, lne 2/3 files from .git/lne-gate/deferred.json, 1 not in TEST_FILES"));
    assert.deepStrictEqual(f.calls.lne[0].files, ["./a.test.js", "./b.test.js"]);
    assert.deepStrictEqual(r.problems, [`FAIL X2 late (deferred since ${SINCE})`]);
    assert.deepStrictEqual(Object.keys(store.ledger.files).sort(), ["./b.test.js", "./gone.test.js"]);
    assert.deepStrictEqual(store.ledger.lateFails.map((e) => e.key), ["./b.test.js"]);
    assert.ok(f.calls.log.includes("gate deferred: 1 cleared, 1 late fails, 2 pending"));
  });
};
