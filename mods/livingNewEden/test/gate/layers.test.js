"use strict";

const assert = require("node:assert");
const path = require("node:path");

const GATE_DIR = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { runQuick, runFull, runLneWorkers, splitFiles, judgeLne, judgeModSuite } = require(path.join(GATE_DIR, "layers.js"));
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
      return { status: 0, timedOut: false, out: "", ms: 3, problems: [], verdictLine: "LNE-CHECK OK", summaryLine: "lne-check: 0" };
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
    assert.deepStrictEqual(parseArgs(["review", "T-1", "--mutations"]), { cmd: "review", ids: ["T-1"], full: false, mutations: true });
    assert.deepStrictEqual(parseArgs(["done", "T-1", "T-2"]).ids, ["T-1", "T-2"]);
    assert.deepStrictEqual(parseArgs(["done"]).ids, []);
    assert.throws(() => parseArgs(["done", "T-1", "--full"]), /unknown flag --full/);
  });
};
