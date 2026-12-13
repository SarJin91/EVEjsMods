"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const {
  TABLE, MARKER, OWNERS_MARKER, loadRows, refreshCacheSync, createDungeonReadCache,
} = require("../lib/dungeonReadCache");
const { createPreloadSkip, MARKER: SKIP_MARKER } = require("../lib/preloadSkip");

const READ_BEFORE_PRELOAD = Object.freeze(["explorationAuthority", "itemTypes", "npcHostileUtilities", "shipDogmaAttributes",
  "skillTypes", "solarSystems", "stargates", "stations"]);

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function instance(id, roomState = "x") {
  return {
    instanceID: id, templateID: `t${id}`, solarSystemID: 30000142, lifecycleState: "active",
    timers: { createdAtMs: 1, lastUpdatedAtMs: 2 },
    roomStatesByKey: { a: { roomKey: "a", state: roomState, spawnedEntityIDs: [1, 2] } },
    environmentState: { seededAtMs: 4, extraProp: { z: id } },
    runtimeFlags: { manualSpawn: true },
  };
}

function register({ test, src, listJs, capture, loader, SERVER_SRC }) {
  const storeFile = path.join(SERVER_SRC, "gameStore", "sqliteStore.js");
  const serverVersion = String(JSON.parse(fs.readFileSync(path.join(SERVER_SRC, "..", "package.json"), "utf8")).version);
  let Database = null;
  try {
    Database = Module.createRequire(storeFile)("better-sqlite3");
  } catch (error) {
    console.log(`SKIP dungeon-read-cache sqlite: better-sqlite3 unavailable (${error && error.message || error})`);
  }

  let template = null;
  function worldTemplate() {
    if (template) return template;
    const { dungeonSchema } = require(path.join(SERVER_SRC, "gameStore", "shared-schema", "dungeonSchema.js"));
    const db = new Database(":memory:");
    db.exec(dungeonSchema());
    template = db.serialize();
    db.close();
    return template;
  }

  function withWorld(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-drc-"));
    const { subtreeDigests } = require(path.join(SERVER_SRC, "gameStore", "shared-schema", "subtreeDigests.js"));
    const file = path.join(dir, "world.sqlite");
    fs.writeFileSync(file, worldTemplate());
    const db = new Database(file);
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("synchronous = OFF");
      const upsert = db.prepare(`INSERT INTO "${TABLE}"(key, json, subtree_digests) VALUES (?, jsonb(?), jsonb(?))`);
      const put = (key, value, digests = true) => {
        const json = JSON.stringify(value);
        upsert.run(key, json, digests ? subtreeDigests(TABLE, key, json) : null);
      };
      const del = (key) => db.prepare(`DELETE FROM "${TABLE}" WHERE key = ?`).run(key);
      const vendor = () => db.prepare(`SELECT key, json FROM "${TABLE}"`).all();
      put("version", 3);
      put("nextInstanceSequence", 10);
      put("instancesByID", {});
      for (const id of [5, 2, 9, 7]) put(`instancesByID\u001f${id}`, instance(id));
      const base = { Database, worldDbPath: file, cacheDbPath: path.join(dir, "cache", "read.sqlite"), serverVersion };
      return fn({ dir, db, put, del, vendor, base });
    } finally {
      if (db.open) db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  const key = (id) => `instancesByID\u001f${id}`;

  test("dungeon-read-cache-flow: refresh then load gives the vendor text and order; a changed child and a re-added row are misses", () => {
    if (!Database) return;
    withWorld(({ put, del, vendor, base }) => {
      const refreshed = refreshCacheSync({ ...base, batchSize: 2, verifySample: 2, rng: seeded(1) });
      assert.strictEqual(refreshed.ok, true, JSON.stringify(refreshed));
      assert.strictEqual(refreshed.written, 4);
      const first = loadRows({ ...base, sampleSize: 64, rng: seeded(2) });
      assert.strictEqual(first.ok, true, JSON.stringify(first));
      assert.deepStrictEqual(first.rows, vendor());
      assert.deepStrictEqual([first.stats.hits, first.stats.misses, first.stats.noDigest, first.stats.verify, first.stats.verifyOk],
        [4, 3, 3, 4, 4]);
      put(key(2), instance(2, "changed"));
      del(key(9));
      del(key(5));
      put(key(5), instance(5));
      const expected = vendor();
      assert.deepStrictEqual(expected.map((r) => r.key).slice(-3), [key(2), key(7), key(5)]);
      const second = loadRows({ ...base, sampleSize: 64, rng: seeded(3), packSize: 1 });
      assert.strictEqual(second.ok, true, JSON.stringify(second));
      assert.deepStrictEqual(second.rows, expected);
      assert.ok(second.rows.find((r) => r.key === key(2)).json.includes("\"changed\""));
      assert.deepStrictEqual([second.stats.rows, second.stats.hits, second.stats.misses], [6, 1, 5]);
    });
  });

  test("dungeon-read-cache-keys: a root without digests is always a point read; another schema key refuses the cache", () => {
    if (!Database) return;
    withWorld(({ put, vendor, base }) => {
      assert.strictEqual(refreshCacheSync({ ...base, batchSize: 50, verifySample: 0 }).ok, true);
      put(key(7), instance(7, "plain"), false);
      const loaded = loadRows({ ...base, sampleSize: 64, rng: seeded(4) });
      assert.strictEqual(loaded.ok, true, JSON.stringify(loaded));
      assert.deepStrictEqual(loaded.rows, vendor());
      assert.deepStrictEqual([loaded.stats.hits, loaded.stats.noDigest], [3, 4]);
      assert.deepStrictEqual(loadRows({ ...base, serverVersion: "other", sampleSize: 0 }), { ok: false, reason: "schema" });
      const refreshed = refreshCacheSync({ ...base, batchSize: 50, verifySample: 0 });
      assert.strictEqual(refreshed.removed, 1, JSON.stringify(refreshed));
    });
  });

  test("dungeon-read-cache-verify: a stale cached text with an equal fingerprint is a mismatch, the file is deleted and the vendor rows are served", () => {
    if (!Database) return;
    withWorld(({ vendor, base }) => {
      const corrupt = () => {
        assert.strictEqual(refreshCacheSync({ ...base, batchSize: 50, verifySample: 0 }).ok, true);
        const cache = new Database(base.cacheDbPath);
        cache.prepare("UPDATE rows SET json = json || ' '").run();
        cache.close();
      };
      corrupt();
      const refreshed = refreshCacheSync({ ...base, batchSize: 50, verifySample: 4096, rng: seeded(6) });
      assert.strictEqual(refreshed.ok, false);
      assert.strictEqual(refreshed.reason, "mismatch");
      assert.strictEqual(fs.existsSync(base.cacheDbPath), false);
      corrupt();
      const vendorRows = vendor();
      const store = {
        loadExistingRows(table) { return table === TABLE ? vendorRows : []; },
        getDatabasePath: () => base.worldDbPath,
        isSharedSchemaTable: () => true,
      };
      const out = capture();
      const feature = createDungeonReadCache({
        config: { dungeonReadCacheVerifySample: 4096, dungeonReadCacheBusyTimeoutMs: 0 },
        log: out.log, cacheDbPath: base.cacheDbPath, driverOf: () => Database, rng: seeded(7),
      });
      assert.strictEqual(feature.patchSqliteStore(store, storeFile), true);
      assert.ok(store.loadExistingRows[MARKER]);
      assert.strictEqual(store.loadExistingRows(TABLE), vendorRows);
      assert.ok(out.lines.some((l) => /^WARN dungeonReadCache mismatch: verify=4\/0, cache deleted, vendor read ms=\d+$/.test(l)), out.lines.join("|"));
      assert.strictEqual(fs.existsSync(base.cacheDbPath), false);
    });
  });

  test("dungeon-read-cache-restart: a refresh interrupted after the first batch keeps consistent rows and no schema key; the next refresh finishes", () => {
    if (!Database) return;
    withWorld(({ vendor, base }) => {
      const interrupted = refreshCacheSync({
        ...base, batchSize: 2, verifySample: 0,
        onBatch: (n) => { if (n === 1) throw new Error("injected"); },
      });
      assert.strictEqual(interrupted.ok, false);
      assert.strictEqual(interrupted.written, 2);
      const cache = new Database(base.cacheDbPath, { readonly: true });
      const meta = cache.prepare("SELECT k, v FROM meta").all();
      const rows = cache.prepare("SELECT key, json FROM rows").all();
      cache.close();
      assert.deepStrictEqual(meta.map((m) => m.k).sort(), ["format", "pendingSchemaKey"]);
      const byKey = new Map(vendor().map((r) => [r.key, r.json]));
      assert.strictEqual(rows.length, 2);
      for (const row of rows) assert.strictEqual(row.json, byKey.get(row.key), row.key);
      assert.deepStrictEqual(loadRows({ ...base, sampleSize: 0 }), { ok: false, reason: "schema" });
      const finished = refreshCacheSync({ ...base, batchSize: 2, verifySample: 0 });
      assert.strictEqual(finished.ok, true);
      assert.strictEqual(finished.written, 2);
      const loaded = loadRows({ ...base, sampleSize: 64, rng: seeded(8) });
      assert.strictEqual(loaded.ok, true);
      assert.strictEqual(loaded.stats.hits, 4);
      assert.deepStrictEqual(loaded.rows, vendor());
    });
  });

  test("preload-skip-one-copy: a table read before the preload keeps that one object, the others are preloaded as before", () => {
    const DATA = path.resolve(os.tmpdir(), "hotpath-one-copy");
    const all = ["dungeonClientContent", "dungeonAuthority", ...READ_BEFORE_PRELOAD, "typeDogma"];
    const fakeFs = { readdirSync: () => all.map((name) => ({ name, isDirectory: () => true })) };
    const cache = {};
    const parses = [];
    const loadTable = (table) => { parses.push(table); cache[table] = { table }; };
    const store = {
      _dataDir: DATA, _sqliteTables: new Set(),
      read(table) { if (!(table in cache)) loadTable(table); return cache[table]; },
      preloadAll() { for (const entry of fakeFs.readdirSync(DATA)) loadTable(entry.name); },
    };
    const { loadConfig } = require("../config");
    const config = loadConfig({ env: {}, settingsPath: path.join(__dirname, "missing.json"), overrideValues: {} });
    const early = READ_BEFORE_PRELOAD.map((table) => store.read(table));
    const out = capture();
    assert.strictEqual(createPreloadSkip({ config, fs: fakeFs, log: out.log }).patchGameStore(store), true);
    store.preloadAll();
    READ_BEFORE_PRELOAD.forEach((table, i) => assert.strictEqual(store.read(table), early[i], table));
    assert.deepStrictEqual(parses, [...READ_BEFORE_PRELOAD, "typeDogma"]);
    assert.ok(!out.lines.some((l) => l.startsWith("WARN")), out.lines.join("|"));
    for (const table of [...READ_BEFORE_PRELOAD, "dungeonClientContent", "dungeonAuthority"]) {
      assert.ok(src("gameStore/tableOwnership.js").includes(`"${table}"`), `${table} is still a vendor table`);
    }
  });

  test("dungeon-read-cache-preload-skip: tables filtered for the preload only, readdirSync restored, lazy read works, flags off keep the vendor, vendor facts", () => {
    const DATA = path.resolve(os.tmpdir(), "hotpath-skip-data");
    const dirent = (name) => ({ name, isDirectory: () => true });
    const names = ["characters", "dungeonClientContent", "dungeonAuthority", "items"];
    const fakeFs = { readdirSync(dir) { return dir === DATA ? names.map(dirent) : []; } };
    const realReaddir = fakeFs.readdirSync;
    const makeStore = (fail) => {
      const cache = {};
      return {
        _dataDir: DATA, _sqliteTables: new Set(["items"]), cache,
        preloadAll() {
          for (const e of fakeFs.readdirSync(DATA, { withFileTypes: true })) cache[e.name] = { table: e.name };
          if (fail) throw new Error("boom");
        },
        read(table) {
          if (!(table in cache)) cache[table] = { table, lazy: true };
          return cache[table];
        },
      };
    };
    const out = capture();
    const skip = createPreloadSkip({ config: { preloadSkipTables: "dungeonClientContent,dungeonAuthority,gone" }, fs: fakeFs, log: out.log });
    const store = makeStore(false);
    assert.strictEqual(skip.patchGameStore(store), true);
    assert.ok(store.preloadAll[SKIP_MARKER]);
    store.preloadAll();
    assert.deepStrictEqual(Object.keys(store.cache), ["characters", "items"]);
    assert.strictEqual(fakeFs.readdirSync, realReaddir);
    assert.ok(out.lines.includes("preloadSkip tables=dungeonClientContent,dungeonAuthority"), out.lines.join("|"));
    assert.ok(out.lines.includes("WARN preloadSkip: not in the data directory: gone"), out.lines.join("|"));
    assert.deepStrictEqual(store.read("dungeonClientContent"), { table: "dungeonClientContent", lazy: true });
    assert.strictEqual(fakeFs.readdirSync(DATA).length, 4);
    const failing = makeStore(true);
    createPreloadSkip({ config: { preloadSkipTables: "dungeonAuthority" }, fs: fakeFs }).patchGameStore(failing);
    assert.throws(() => failing.preloadAll(), /boom/);
    assert.strictEqual(fakeFs.readdirSync, realReaddir);

    const { loadConfig } = require("../config");
    const MISSING = path.join(__dirname, "missing.json");
    const off = loadConfig({ env: { HOTPATH_DUNGEON_READ_CACHE: "0", HOTPATH_PRELOAD_SKIP: "0" }, settingsPath: MISSING, overrideValues: {} });
    const loadBefore = Module._load;
    assert.strictEqual(loader.installPreloadDietHook(off, { cache: {} }), null);
    assert.strictEqual(Module._load, loadBefore);
    const vendorLoad = function loadExistingRows() { return []; };
    const vendorPreload = function preloadAll() {};
    const fakeCache = (root) => ({
      [path.join(root, "server", "src", "gameStore", "sqliteStore.js")]: {
        loaded: true, exports: { loadExistingRows: vendorLoad, getDatabasePath: () => "x" },
      },
      [path.join(root, "server", "src", "gameStore", "index.js")]: { loaded: true, exports: { preloadAll: vendorPreload, _dataDir: DATA } },
      [path.join(root, "server", "src", "services", "scheduler", "productionSchedulerRuntime.js")]: {
        loaded: true, exports: { createProductionSchedulerRuntime() {} },
      },
    });
    const onlySkip = loadConfig({ env: { HOTPATH_DUNGEON_READ_CACHE: "0" }, settingsPath: MISSING, overrideValues: {} });
    const c1 = fakeCache(path.join(os.tmpdir(), "a"));
    const quiet = capture();
    loader.installPreloadDietHook(onlySkip, { cache: c1, log: quiet.log });
    const files1 = Object.values(c1);
    assert.strictEqual(files1[0].exports.loadExistingRows, vendorLoad);
    assert.notStrictEqual(files1[1].exports.preloadAll, vendorPreload);
    assert.strictEqual(Module._load, loadBefore);
    const def = loadConfig({ env: {}, settingsPath: MISSING, overrideValues: {} });
    assert.deepStrictEqual([def.dungeonReadCache, def.dungeonReadCacheVerifySample, def.dungeonReadCacheBatch, def.dungeonReadCachePauseMs,
      def.dungeonReadCacheStartDelayMs, def.dungeonReadCacheBusyTimeoutMs, def.preloadSkip, def.preloadSkipTables,
      def.dungeonReadCacheWorkerHeapMb, def.dungeonReadCachePackSize],
    [true, 64, 200, 50, 60000, 5000, true, ["dungeonClientContent", "dungeonAuthority", ...READ_BEFORE_PRELOAD].join(","), 512, 500]);
    const clamped = loadConfig({ env: { HOTPATH_DUNGEON_READ_CACHE_WORKER_HEAP_MB: "9", HOTPATH_DUNGEON_READ_CACHE_PACK_SIZE: "99999" },
      settingsPath: MISSING, overrideValues: {}, warn: () => {} });
    assert.deepStrictEqual([clamped.dungeonReadCacheWorkerHeapMb, clamped.dungeonReadCachePackSize], [64, 5000]);
    const c2 = fakeCache(path.join(os.tmpdir(), "b"));
    loader.installPreloadDietHook(def, { cache: c2, log: quiet.log, cacheDbPath: path.join(DATA, "none.sqlite") });
    const files2 = Object.values(c2);
    assert.ok(files2[0].exports.loadExistingRows[MARKER]);
    assert.ok(files2[1].exports.preloadAll[SKIP_MARKER]);
    assert.ok(!files2[2].exports.createProductionSchedulerRuntime[OWNERS_MARKER]);
    assert.ok(quiet.lines.includes("WARN dungeonReadCache: productionSchedulerRuntime loaded before the hook, no refresh"));
    assert.strictEqual(Module._load, loadBefore);

    const index = src("gameStore/index.js").replace(/\r\n/g, "\n");
    assert.ok(index.includes("const rawRows = sqliteStore.loadExistingRows(table);"));
    const preloadAt = index.indexOf("function preloadAll() {");
    const body = index.slice(preloadAt, index.indexOf("\n}\n", preloadAt));
    assert.ok(preloadAt > 0 && !/\basync\b|\bawait\b/.test(body));
    assert.ok(body.includes("const entries = fs.readdirSync(DATA_DIR, { withFileTypes: true });"));
    assert.ok(index.includes("  _dataDir: DATA_DIR,") && index.includes("  _sqliteTables: SQLITE_TABLES,"));
    assert.ok(index.includes("function ensureCached(table) {\n  if (!(table in cache)) {"));
    const store2 = src("gameStore/sqliteStore.js");
    assert.ok(store2.includes(".prepare(`SELECT key, json FROM \"${normalizedTable}\"`)"));
    assert.ok(store2.includes("if (digests) upsert.run(String(key), json, subtreeDigests(table, key, json));"));
    const boot = fs.readFileSync(path.join(SERVER_SRC, "..", "bootstrap.js"), "utf8");
    assert.ok(boot.includes("database.preloadAll();") && boot.includes("await productionSchedulerRuntime.start();"));
    const writers = [];
    const readers = [];
    for (const file of listJs(SERVER_SRC)) {
      const text = fs.readFileSync(file, "utf8");
      const rel = path.relative(SERVER_SRC, file).replace(/\\/g, "/");
      if (text.includes("dungeon_instances") || text.includes("dungeon_spawn_state")) writers.push(rel);
      if (text.includes("dungeonClientContent") || text.includes("DUNGEON_CLIENT_CONTENT")) readers.push(rel);
    }
    assert.deepStrictEqual(writers.sort(),
      ["gameStore/shared-schema/dungeonSchema.js", "gameStore/shared-schema/upgrades.js"]);
    assert.deepStrictEqual(readers.sort(),
      ["gameStore/tableOwnership.js", "services/_shared/referenceData.js", "services/dungeon/dungeonAuthorityPayload.js"]);
    assert.ok(src("services/dungeon/dungeonAuthorityPayload.js").includes("const result = readStaticJsonTable(tableName, { dataDir: options.dataDir });"));
  });
}

module.exports = { register };
