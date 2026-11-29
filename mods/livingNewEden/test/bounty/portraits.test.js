"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { loadPool, createPortraitStep, RNG_STREAM_PORTRAIT } = require("../../lib/bounty/portraits");
const { COUNTER_NAMES } = require("../../lib/bounty/service");
const { portraitDirOf } = require("../../lib/bounty");
const { createPortraitSeams, STORE_PATH } = require("../../lib/adapter/portraits");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createAdapter } = require("../../lib/adapter");
const { MODULE_NAMES } = require("../../config");
const { deriveSeed } = require("../../lib/util/rng");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const SEED = 123456789;
const POOL = Object.freeze(["/p/a.jpg", "/p/b.jpg", "/p/c.jpg"]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function fakeSeams(existing = []) {
  const has = new Set(existing);
  const calls = { has: [], store: [] };
  return {
    calls,
    hasPortrait(id) {
      calls.has.push(id);
      return { ok: true, has: has.has(id) };
    },
    storePortrait(id, bytes, ext) {
      calls.store.push([id, bytes.length, ext]);
      has.add(id);
      return { ok: true };
    },
  };
}

function counterSpy() {
  const c = {};
  return { c, bump: (name, n = 1) => { if (n > 0) c[name] = (c[name] || 0) + n; } };
}

function fakeFs(entries) {
  const calls = { readdir: 0, stat: [] };
  return {
    calls,
    readdirSync() {
      calls.readdir += 1;
      return Object.keys(entries);
    },
    statSync(file) {
      const name = path.basename(file);
      calls.stat.push(name);
      const e = entries[name];
      if (e === undefined) throw new Error("ENOENT");
      return { isFile: () => e !== "dir", size: e === "dir" ? 0 : e };
    },
  };
}

module.exports = ({ test }) => {
  test("BP1 portrait step: deterministic file, maxPerPass, existing skipped, off = no calls", () => {
    const reads = [];
    const readFile = (file) => {
      reads.push(file);
      return JPEG;
    };
    const seams = fakeSeams([12]);
    const spy = counterSpy();
    const step = createPortraitStep({ pool: POOL, seams, worldSeed: SEED, maxPerPass: 2, maxBytes: 1024, readFile,
      bump: spy.bump });
    const ids = [11, 12, 13, 14, 15];
    assert.deepStrictEqual(step.step(ids), { ok: true, off: false, written: 2, skipped: 1, failed: 0 });
    assert.deepStrictEqual(seams.calls.store.map((c) => c[0]), [11, 13]);
    assert.deepStrictEqual(seams.calls.store[0], [11, JPEG.length, "jpg"]);
    for (const id of [11, 13]) {
      assert.strictEqual(step.fileOf(id), POOL[deriveSeed(SEED >>> 0, RNG_STREAM_PORTRAIT, id) % POOL.length]);
    }
    assert.deepStrictEqual(reads, [step.fileOf(11), step.fileOf(13)]);
    assert.deepStrictEqual(step.step(ids), { ok: true, off: false, written: 2, skipped: 0, failed: 0 });
    assert.deepStrictEqual(step.step(ids), { ok: true, off: false, written: 0, skipped: 0, failed: 0 });
    assert.deepStrictEqual(seams.calls.has, [11, 12, 13, 14, 15]);
    assert.deepStrictEqual(spy.c, { portraitWritten: 4, portraitSkipped: 1 });

    const restarted = createPortraitStep({ pool: POOL, seams, worldSeed: SEED, maxPerPass: 2, readFile,
      bump: () => {} });
    assert.strictEqual(restarted.fileOf(13), step.fileOf(13));
    assert.deepStrictEqual(restarted.step(ids), { ok: true, off: false, written: 0, skipped: 5, failed: 0 });
    assert.strictEqual(seams.calls.store.length, 4);

    const failing = createPortraitStep({ pool: POOL, seams: { hasPortrait: () => ({ ok: true, has: false }),
      storePortrait: () => ({ ok: false, reason: "VENDOR_FAILED" }) }, worldSeed: SEED, maxPerPass: 4,
    readFile: () => Buffer.alloc(0), bump: () => {} });
    assert.deepStrictEqual(failing.step([1, 2]), { ok: true, off: false, written: 0, skipped: 0, failed: 2 });

    const offSeams = fakeSeams();
    for (const off of [{ pool: [] }, { pool: null }, { maxPerPass: 0 }, { seams: null }]) {
      const s = createPortraitStep({ pool: POOL, seams: offSeams, worldSeed: SEED, maxPerPass: 2, readFile, ...off });
      assert.strictEqual(s.active, false, JSON.stringify(off));
      assert.deepStrictEqual(s.step(ids), { ok: true, off: true, written: 0, skipped: 0, failed: 0 });
    }
    assert.deepStrictEqual(offSeams.calls, { has: [], store: [] });
    assert.deepStrictEqual(COUNTER_NAMES.slice(-3), ["portraitWritten", "portraitSkipped", "portraitFailed"]);
  });

  test("BP2 loadPool: jpg only, sorted, file and size limits, empty dir = off without reads", () => {
    const f = fakeFs({ "c.jpg": 500, "a.JPG": 400, "b.png": 100, "big.jpg": 5000, "d.jpg": 300, "e.jpg": 200,
      "sub.jpg": "dir", ".jpg": 10, "zero.jpg": 0 });
    const r = loadPool({ dir: "/pool", maxFiles: 3, maxBytes: 1000, fs: f });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.files, ["a.JPG", "c.jpg", "d.jpg"].map((n) => path.join("/pool", n)));
    assert.strictEqual(r.skipped, 1);
    assert.deepStrictEqual(f.calls.stat, ["a.JPG", "big.jpg", "c.jpg", "d.jpg"]);
    const all = loadPool({ dir: "/pool", maxFiles: 50, maxBytes: 1000, fs: f });
    assert.deepStrictEqual(all.files.map((x) => path.basename(x)), ["a.JPG", "c.jpg", "d.jpg", "e.jpg"]);
    assert.strictEqual(all.skipped, 3);

    const none = fakeFs({ "a.jpg": 10 });
    assert.deepStrictEqual(loadPool({ dir: "", maxFiles: 3, maxBytes: 1000, fs: none }),
      { ok: true, off: true, files: [], skipped: 0 });
    assert.deepStrictEqual(none.calls, { readdir: 0, stat: [] });
    const broken = { readdirSync: () => { throw Object.assign(new Error("nope"), { code: "ENOENT" }); },
      statSync: () => null };
    assert.deepStrictEqual(loadPool({ dir: "/x", maxFiles: 3, maxBytes: 1000, fs: broken }),
      { ok: false, reason: "POOL_UNREADABLE", detail: "ENOENT" });

    const dataDir = path.resolve("/data", "mods", "livingNewEden");
    assert.strictEqual(portraitDirOf("", dataDir), "");
    assert.strictEqual(portraitDirOf("faces", dataDir), path.resolve("/data", "faces"));
    assert.strictEqual(portraitDirOf(path.resolve("/abs/faces"), dataDir), path.resolve("/abs/faces"));
    assert.strictEqual(portraitDirOf("faces", undefined), null);
  });

  test("BP3 vendor facts of portraitImageStore, GAME_MODULES entry, seams through the real adapter", () => {
    const src = fs.readFileSync(path.join(SERVER_SRC, "services", "character", "portraitImageStore.js"), "utf8")
      .replace(/\r\n/g, "\n");
    const exportsBlock = src.slice(src.lastIndexOf("module.exports"));
    assert.match(exportsBlock, /^ {2}storeCharacterPortrait,$/m);
    assert.match(exportsBlock, /^ {2}findCharacterPortraitPath,$/m);
    const storeAt = src.indexOf("function storeCharacterPortrait(charId, bytes, options = {})");
    assert.ok(storeAt >= 0, "storeCharacterPortrait signature");
    const storeBody = src.slice(storeAt, src.indexOf("\nfunction ", storeAt + 1));
    assert.ok(storeBody.includes("publishFileAtomicSync("), "atomic publish per size");
    assert.ok(storeBody.includes("Array.isArray(options.sizes)"), "options.sizes honoured");
    assert.ok(src.includes("function findCharacterPortraitPath(charId, size = null) {"), "find signature");

    assert.ok(!MODULE_NAMES.includes("bountyPortraits"), "bountyPortraits is not a module name");
    const entry = GAME_MODULES.find((e) => e.path === STORE_PATH);
    const find = entry.symbols.find((s) => s.name === "findCharacterPortraitPath");
    assert.ok(find && find.kind === "export" && find.wrap !== true && find.consumers.includes("bountyPortraits"));
    assert.ok(entry.symbols.find((s) => s.name === "storeCharacterPortrait").consumers.includes("bountyPortraits"));

    const dir = path.resolve("/fake-server-src");
    const stored = [];
    const vendor = {
      findCharacterPortraitPath: (id, size) => (id === 7 && size === 64 ? "/img/7_64.jpg" : null),
      storeCharacterPortrait: (id, bytes, options) => {
        stored.push([id, bytes.length, options]);
        return { success: true, data: { sizes: options.sizes } };
      },
    };
    const cache = { [path.join(dir, `${STORE_PATH}.js`)]: { exports: vendor } };
    const adapter = createAdapter({ moduleApi: { _cache: cache }, gameModules: [entry] });
    assert.strictEqual(adapter.setServerSrc(dir).ok, true);
    const seams = adapter.bountyPortraitSeams();
    assert.deepStrictEqual(seams.hasPortrait(7), { ok: true, has: true });
    assert.deepStrictEqual(seams.hasPortrait(8), { ok: true, has: false });
    assert.deepStrictEqual(seams.storePortrait(8, JPEG, "jpg"), { ok: true });
    assert.deepStrictEqual(stored, [[8, JPEG.length, { extension: "jpg", sizes: [32, 64, 128, 256] }]]);
    assert.deepStrictEqual(seams.storePortrait(8, Buffer.alloc(0), "jpg"), { ok: false, reason: "INVALID_INPUT" });

    const blind = createPortraitSeams((rel) => ({ ok: false, reason: rel === STORE_PATH ? "not_booted" : "x" }));
    assert.deepStrictEqual(blind.hasPortrait(8), { ok: false, reason: "SEAM_UNAVAILABLE",
      detail: "findCharacterPortraitPath" });
    const throwing = createPortraitSeams(() => ({ ok: true, exports: { storeCharacterPortrait: () => {
      throw new Error("disk full");
    } } }));
    assert.deepStrictEqual(throwing.storePortrait(8, JPEG, "jpg"), { ok: false, reason: "VENDOR_FAILED",
      detail: "disk full" });

    const driftCache = { [path.join(dir, `${STORE_PATH}.js`)]: { exports: {
      storeCharacterPortrait: vendor.storeCharacterPortrait, clearCharacterPortraits: () => {} } } };
    const drifted = createAdapter({ moduleApi: { _cache: driftCache }, gameModules: [entry] });
    drifted.setServerSrc(dir);
    const report = drifted.runProbe();
    assert.ok(Object.hasOwn(report.disabledModules, "bountyPortraits"));
    assert.ok(!Object.hasOwn(report.disabledModules, "bounty"), "bounty module stays on");
    const off = drifted.bountyPortraitSeams().storePortrait(8, JPEG, "jpg");
    assert.strictEqual(off.reason, "SEAM_UNAVAILABLE");
  });
};
