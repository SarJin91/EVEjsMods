"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const TOOLS = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { buildManifest, diffManifests } = require(path.join(TOOLS, "manifest.js"));
const { writeSnapshot, readSnapshot } = require(path.join(TOOLS, "snapshot.js"));

const HOUR_MS = 3600 * 1000;

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/.test(key)) delete env[key];
  return env;
}

function git(cwd, args) {
  const r = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", env: cleanEnv() });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
}

function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function layersCfg() {
  return {
    treeExclude: ["Kanban"],
    ignoredInputRoots: ["ign"],
    ignoredExclude: ["\\.pyc$"],
    racyWindowMs: 3000,
    streamAboveBytes: 8,
  };
}

function flipByteKeepTimes(abs) {
  const st = fs.statSync(abs);
  const bytes = fs.readFileSync(abs);
  bytes[0] = bytes[0] === 0x61 ? 0x62 : 0x61;
  fs.writeFileSync(abs, bytes);
  fs.utimesSync(abs, st.atime, st.mtime);
  assert.strictEqual(fs.statSync(abs).size, st.size);
  assert.strictEqual(fs.statSync(abs).mtimeMs, st.mtimeMs);
}

function withTmp(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = ({ test }) => {
  test("manifest hashes raw bytes of tracked, untracked and ignored inputs and skips excluded roots", () => {
    withTmp("lne-gate-manifest-", (root) => {
      git(root, ["init", "-q"]);
      write(root, ".gitignore", "ign/\n*.pyc\n");
      write(root, "a.js", "aaaa tracked\n");
      write(root, "Kanban/x.md", "note\n");
      git(root, ["add", "."]);
      git(root, ["commit", "-q", "-m", "init"]);
      write(root, "b.js", "aaaa untracked\n");
      write(root, "ign/c.json", "aaaa ignored input\n");
      write(root, "ign/skip.pyc", "x");
      const oldTime = new Date(Math.floor((Date.now() - 48 * HOUR_MS) / 1000) * 1000);
      for (const rel of ["a.js", "b.js", "ign/c.json"]) fs.utimesSync(path.join(root, rel), oldTime, oldTime);
      const cacheFile = path.join(root, ".git", "lne-gate", "hash-cache.json");
      const later = () => Date.now() + HOUR_MS;
      const build = () => {
        const r = buildManifest({ root, cfg: layersCfg(), cacheFile, now: later });
        assert.strictEqual(r.ok, true, JSON.stringify(r));
        return r;
      };

      const first = build();
      assert.deepStrictEqual(Object.keys(first.files).sort(), [".gitignore", "a.js", "b.js", "ign/c.json"]);
      assert.strictEqual(first.hashedNow, 4);
      const second = build();
      assert.strictEqual(second.hashedNow, 0);
      assert.deepStrictEqual(second.files, first.files);

      let prev = second.files;
      for (const rel of ["a.js", "b.js", "ign/c.json"]) {
        flipByteKeepTimes(path.join(root, rel));
        const next = build().files;
        assert.notStrictEqual(next[rel], prev[rel], `${rel} hash must change on a same-size edit with restored mtime`);
        prev = next;
      }

      const a = path.join(root, "a.js");
      fs.writeFileSync(a, fs.readFileSync(a));
      const rewritten = build();
      assert.deepStrictEqual(rewritten.files, prev);

      const badCfg = buildManifest({ root, cfg: { ...layersCfg(), racyWindowMs: "3000" }, cacheFile });
      assert.deepStrictEqual([badCfg.ok, badCfg.reason, badCfg.detail], [false, "BAD_CONFIG", "racyWindowMs"]);

      fs.rmSync(path.join(root, "b.js"));
      write(root, "d.js", "new\n");
      write(root, "a.js", "changed\n");
      const after = build().files;
      assert.deepStrictEqual(diffManifests(prev, after), { added: ["d.js"], removed: ["b.js"], modified: ["a.js"] });
    });
  });

  test("snapshot round trip rejects corrupt, foreign, tampered and half-written records", () => {
    withTmp("lne-gate-snapshot-", (dir) => {
      const root = path.join(dir, "repo");
      const data = {
        schema: 1, kind: "lne-gate-snapshot", root, createdAt: "2026-12-07T10:00:00.000Z", durationMs: 5,
        signature: { node: "v26", platform: "win32", arch: "x64", env: {}, deps: {} },
        manifest: { "a.js": "00" }, dirty: [], runner: { testFiles: ["./a.test.js"], bodySha: "11" },
        lne: { schema: 1, kind: "lne-test-report", summary: { pass: 1, total: 1, skip: 0 }, files: {}, skips: [], fails: [] },
        modSuites: {}, lneCheck: { verdictLine: "LNE-CHECK OK", summaryLine: null },
      };
      const depmap = { schema: 1, kind: "lne-test-depmap", root, recordedAt: "x", tests: {}, edges: { "a.js": ["b.js"] }, opaque: [] };
      const snapFile = path.join(dir, "snapshot.json");
      const depFile = path.join(dir, "depmap.json");

      assert.strictEqual(readSnapshot(dir, root).reason, "MISSING");
      assert.deepStrictEqual(writeSnapshot(dir, data, depmap), { ok: true });
      const ok = readSnapshot(dir, root);
      assert.strictEqual(ok.ok, true);
      assert.deepStrictEqual(ok.depmap, depmap);
      assert.deepStrictEqual(ok.snapshot.manifest, data.manifest);
      const good = fs.readFileSync(snapFile, "utf8");

      fs.writeFileSync(snapFile, good.slice(0, good.length - 10));
      assert.strictEqual(readSnapshot(dir, root).reason, "CORRUPT");

      fs.writeFileSync(snapFile, good.replace('"a.js":"00"', '"a.js":"01"'));
      assert.strictEqual(readSnapshot(dir, root).reason, "CHECKSUM");

      fs.writeFileSync(snapFile, good.replace('"schema":1,"kind":"lne-gate-snapshot"', '"schema":2,"kind":"lne-gate-snapshot"'));
      assert.strictEqual(readSnapshot(dir, root).reason, "SCHEMA");

      fs.writeFileSync(snapFile, good);
      assert.strictEqual(readSnapshot(dir, path.join(dir, "other")).reason, "FOREIGN");

      fs.writeFileSync(depFile, JSON.stringify({ ...depmap, edges: {} }));
      assert.strictEqual(readSnapshot(dir, root).reason, "DEPMAP_MISMATCH");
    });
  });
};
