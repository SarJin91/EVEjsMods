"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const GATE_DIR = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { runQuick } = require(path.join(GATE_DIR, "layers.js"));
const { buildManifest } = require(path.join(GATE_DIR, "manifest.js"));
const { stampKey, findStamp, readStamps, writeStamp, STAMPS_FILE } = require(path.join(GATE_DIR, "stamp.js"));

const L = "mods/livingNewEden/";
const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const HOUR_MS = 3600 * 1000;
const SIG = { node: "v26", platform: "win32", arch: "x64", env: {}, deps: {} };
const RUNNER = { ok: true, testFiles: ["./loader/loader.test.js", "./a.test.js", "./b.test.js"], bodySha: "body0" };

function lneReport(over = {}) {
  return {
    schema: 1, kind: "lne-test-report", summary: { pass: 10, total: 10, skip: 1 },
    files: { "./a.test.js": { total: 5, skip: 1 }, "./b.test.js": { total: 5, skip: 0 } },
    skips: ["S1 old skip"], fails: [], ...over,
  };
}

function baseConfig() {
  return {
    knownRed: [], minTotal: 10, maxSkip: 1,
    layers: {
      snapshotMaxAgeHours: 168, fullTriggers: ["tools/gate/"], smoke: ["./loader/loader.test.js"],
      lneCheckRoots: [L, "tools/lne-check/"], parallel: true,
      stampReuse: true, stampMaxAgeHours: 24, stampKeep: 4,
    },
    modSuites: { timeoutSec: 60, exclude: [], globalInputs: ["server/src/"], knownRed: {} },
  };
}

function manifestFiles(over = {}) {
  return {
    [`${L}test/run.js`]: "r0", [`${L}test/a.test.js`]: "ta", [`${L}test/b.test.js`]: "tb",
    [`${L}test/loader/loader.test.js`]: "tl", [`${L}lib/a.js`]: "a", "mods/shipWing/lib/w.js": "w",
    "tools/gate/gate-baseline.json": "g0", "tools/gate/layers.js": "l0", ...over,
  };
}

function snapshotRead() {
  return {
    ok: true,
    snapshot: {
      createdAt: "2026-12-08T10:00:00.000Z", signature: SIG, manifest: manifestFiles(), dirty: [],
      runner: { testFiles: RUNNER.testFiles, bodySha: "body0" }, lne: lneReport(),
      lneCheck: { verdictLine: "LNE-CHECK OK", summaryLine: null }, checksum: "snap0",
    },
    depmap: {
      tests: { "./a.test.js": `${L}test/a.test.js`, "./b.test.js": `${L}test/b.test.js`, "./loader/loader.test.js": `${L}test/loader/loader.test.js` },
      edges: { [`${L}test/a.test.js`]: [`${L}lib/a.js`], [`${L}test/b.test.js`]: ["mods/shipWing/lib/w.js"] },
      opaque: [],
    },
  };
}

const EDITED = manifestFiles({ [`${L}lib/a.js`]: "a2", "mods/shipWing/lib/w.js": "w2" });

function fakeDeps({ manifests = [EDITED], lne = lneReport(), stamps = [], head = RUNNER } = {}) {
  const calls = { lne: 0, mods: 0, lneCheck: 0, log: [], times: 0 };
  let m = 0;
  const deps = {
    manifest: () => {
      const files = manifests[Math.min(m, manifests.length - 1)];
      m += 1;
      return { ok: true, files, hashedNow: 0, ms: 1 };
    },
    readSnapshot: () => snapshotRead(),
    readStamps: () => stamps,
    signature: () => SIG,
    runner: () => RUNNER,
    changedPaths: () => [],
    headRunner: () => head,
    staticDepmap: () => ({ tests: {}, edges: {}, opaque: [] }),
    runLne: async () => {
      calls.lne += 1;
      return { status: 0, timedOut: false, out: "", ms: 5, report: lne, depmap: null };
    },
    runMod: async () => {
      calls.mods += 1;
      return { status: 0, timedOut: false, out: "", ms: 2 };
    },
    runLneCheck: async () => {
      calls.lneCheck += 1;
      return { status: 0, timedOut: false, out: "", ms: 3, problems: [], verdictLine: "LNE-CHECK OK", summaryLine: null };
    },
    writeTimes: () => { calls.times += 1; },
    log: (line) => calls.log.push(line),
    nowMs: () => NOW,
  };
  return { deps, calls };
}

const MODS = ["shipWing", "otherMod"];

async function greenStamp() {
  const first = fakeDeps();
  const r = await runQuick(first.deps, { base: baseConfig(), mods: MODS });
  assert.deepStrictEqual(r.problems, []);
  assert.ok(r.stamp, "a green quick run yields a stamp candidate");
  return r.stamp;
}

function withTmp(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/.test(key)) delete env[key];
  return { ...env, ...extra };
}

function git(cwd, args, extra) {
  const r = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", env: cleanEnv(extra) });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
}

function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

const HAS_GIT = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;

module.exports = ({ test, skip }) => {
  test("stamp reuse skips LNE, mod suites and lne-check on an unchanged tree", async () => {
    const stamp = await greenStamp();
    assert.match(stamp.key, /^[0-9a-f]{64}$/);
    assert.deepStrictEqual(stamp.covered, { lneFiles: ["./loader/loader.test.js", "./a.test.js", "./b.test.js"], modSuites: ["shipWing"], lneCheck: true });
    assert.strictEqual(stamp.createdAt, new Date(NOW).toISOString());
    assert.strictEqual(stamp.plan, "delta");

    const second = fakeDeps({ stamps: [stamp] });
    const r = await runQuick(second.deps, { base: baseConfig(), mods: MODS });
    assert.deepStrictEqual([second.calls.lne, second.calls.mods, second.calls.lneCheck, second.calls.times], [0, 0, 0, 0]);
    assert.ok(second.calls.log.some((l) => l.startsWith(`gate: reusing GATE OK from ${stamp.createdAt} (tree ${stamp.key.slice(0, 12)}, 3 LNE files, 1 mod suites, lne-check run)`)));
    assert.deepStrictEqual(r.problems, []);
    assert.strictEqual(r.reused, stamp.createdAt);
    assert.strictEqual(r.stamp, null);
    assert.deepStrictEqual([r.timings.lne, r.timings.mods, r.timings.lneCheck], [null, null, null]);

    const off = baseConfig();
    delete off.layers.stampReuse;
    const disabled = fakeDeps({ stamps: [stamp] });
    const d = await runQuick(disabled.deps, { base: off, mods: MODS });
    assert.strictEqual(disabled.calls.lne, 1);
    assert.strictEqual(d.stamp, null);
  });

  test("stamp never replaces a FAIL: red runs write nothing, HEAD checks still count, a wider plan runs again", async () => {
    const red = fakeDeps({ lne: lneReport({ fails: ["X1 broke"] }) });
    const rr = await runQuick(red.deps, { base: baseConfig(), mods: MODS });
    assert.deepStrictEqual(rr.problems, ["FAIL X1 broke"]);
    assert.strictEqual(rr.stamp, null);

    const stamp = await greenStamp();
    const head = { ok: true, testFiles: [...RUNNER.testFiles, "./gone.test.js"], bodySha: "h" };
    const dropped = fakeDeps({ stamps: [stamp], head });
    const d = await runQuick(dropped.deps, { base: baseConfig(), mods: MODS });
    assert.strictEqual(dropped.calls.lne, 0);
    assert.strictEqual(d.reused, stamp.createdAt);
    assert.strictEqual(d.problems.length, 1);
    assert.match(d.problems[0], /^test file removed from TEST_FILES: \.\/gone\.test\.js/);

    const narrow = { ...stamp, covered: { ...stamp.covered, lneFiles: ["./loader/loader.test.js", "./a.test.js"] } };
    const wider = fakeDeps({ stamps: [narrow] });
    const w = await runQuick(wider.deps, { base: baseConfig(), mods: MODS });
    assert.strictEqual(wider.calls.lne, 1);
    assert.strictEqual(w.reused, undefined);
    assert.ok(!wider.calls.log.some((l) => l.includes("reusing GATE OK")));
  });

  test("stamp key changes with any input byte, node version, runner shape or snapshot", () => {
    const input = {
      manifest: manifestFiles(), signature: SIG, runner: { testFiles: RUNNER.testFiles, bodySha: "body0" },
      snapshotChecksum: "snap0", mods: MODS,
    };
    const k = stampKey(input);
    const variants = {
      baseline: { manifest: manifestFiles({ "tools/gate/gate-baseline.json": "g1" }) },
      layers: { manifest: manifestFiles({ "tools/gate/layers.js": "l1" }) },
      modFile: { manifest: manifestFiles({ [`${L}lib/a.js`]: "a1" }) },
      node: { signature: { ...SIG, node: "v27" } },
      runner: { runner: { ...input.runner, bodySha: "body1" } },
      snapshot: { snapshotChecksum: "snap1" },
      noSnapshot: { snapshotChecksum: null },
    };
    for (const [name, over] of Object.entries(variants)) {
      assert.notStrictEqual(stampKey({ ...input, ...over }), k, `${name} must change the key`);
    }
    const reversed = Object.fromEntries(Object.entries(manifestFiles()).reverse());
    assert.strictEqual(stampKey({ ...input, manifest: reversed }), k);

    const stamp = { key: k, createdAt: new Date(NOW - 2 * HOUR_MS).toISOString(), covered: { lneFiles: ["./a.test.js"], modSuites: [], lneCheck: false }, plan: "delta", durationMs: 1 };
    const plan = { lneFiles: ["./a.test.js"], modSuites: [], lneCheck: false };
    assert.ok(findStamp([stamp], { key: k, plan, nowMs: NOW, maxAgeHours: 24 }));
    assert.strictEqual(findStamp([stamp], { key: k, plan, nowMs: NOW + 23 * HOUR_MS, maxAgeHours: 24 }), null);
    assert.strictEqual(findStamp([stamp], { key: k, plan: { ...plan, lneCheck: true }, nowMs: NOW, maxAgeHours: 24 }), null);
    assert.strictEqual(findStamp([stamp], { key: "other", plan, nowMs: NOW, maxAgeHours: 24 }), null);

    withTmp("lne-gate-stamps-", (dir) => {
      const root = path.join(dir, "repo");
      assert.deepStrictEqual(readStamps(dir, root), []);
      for (let i = 0; i < 5; i += 1) assert.deepStrictEqual(writeStamp(dir, root, { ...stamp, key: `k${i}` }, 4), { ok: true });
      assert.deepStrictEqual(writeStamp(dir, root, { ...stamp, key: "k2", durationMs: 9 }, 4), { ok: true });
      const saved = readStamps(dir, root);
      assert.deepStrictEqual(saved.map((s) => s.key), ["k2", "k4", "k3", "k1"]);
      assert.strictEqual(saved[0].durationMs, 9);
      assert.deepStrictEqual(readStamps(dir, path.join(dir, "other")), []);
      const file = path.join(dir, STAMPS_FILE);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"k4"', '"k5"'));
      assert.deepStrictEqual(readStamps(dir, root), []);
    });
  });

  test("tree edited during the run writes no stamp", async () => {
    const moved = fakeDeps({ manifests: [EDITED, { ...EDITED, [`${L}lib/a.js`]: "a3" }] });
    const r = await runQuick(moved.deps, { base: baseConfig(), mods: MODS });
    assert.deepStrictEqual(r.problems, []);
    assert.strictEqual(r.stamp, null);
    assert.ok(moved.calls.log.includes("gate: stamp not written: tree changed during the run (1 paths)"));
  });

  const gitCase = "manifest of the working tree ignores HEAD and the index used by a partial commit";
  if (!HAS_GIT) {
    skip(gitCase, "git not found in PATH");
    return;
  }
  test(gitCase, () => {
    withTmp("lne-gate-stamp-git-", (root) => {
      git(root, ["init", "-q"]);
      write(root, ".gitignore", "ign/\n");
      write(root, "a.js", "a0\n");
      write(root, "b.js", "b0\n");
      git(root, ["add", "."]);
      git(root, ["commit", "-q", "-m", "init"]);
      write(root, "a.js", "a1\n");
      write(root, "b.js", "b1\n");
      write(root, "c.js", "c new\n");
      const cfg = { treeExclude: ["Kanban"], ignoredInputRoots: ["ign"], ignoredExclude: [], racyWindowMs: 0, streamAboveBytes: 1024 };
      const cacheFile = path.join(root, ".git", "lne-gate", "manifest-cache.json");
      const build = () => {
        const r = buildManifest({ root, cfg, cacheFile });
        assert.strictEqual(r.ok, true, JSON.stringify(r));
        return r.files;
      };

      const plain = build();
      assert.deepStrictEqual(Object.keys(plain).sort(), [".gitignore", "a.js", "b.js", "c.js"]);

      const tmpIndex = path.join(root, ".git", "partial-index");
      git(root, ["read-tree", "HEAD"], { GIT_INDEX_FILE: tmpIndex });
      git(root, ["update-index", "--add", "a.js"], { GIT_INDEX_FILE: tmpIndex });
      const saved = process.env.GIT_INDEX_FILE;
      let partial;
      try {
        process.env.GIT_INDEX_FILE = tmpIndex;
        partial = build();
      } finally {
        if (saved === undefined) delete process.env.GIT_INDEX_FILE;
        else process.env.GIT_INDEX_FILE = saved;
      }
      assert.deepStrictEqual(partial, plain);

      git(root, ["add", "a.js"]);
      git(root, ["commit", "-q", "-m", "part"]);
      assert.deepStrictEqual(build(), plain);
    });
  });
};
