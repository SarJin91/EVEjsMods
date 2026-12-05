"use strict";

const crypto = require("crypto");
const fs = require("fs");
const Module = require("module");
const path = require("path");

const TABLE = "dungeonRuntimeState";
const FORMAT = "1";
const CACHE_FILE = "dungeon-read-cache.sqlite";
const MARKER = "__hotPathPerfDungeonReadCache";
const OWNERS_MARKER = "__hotPathPerfDungeonReadCacheOwners";
const WORKER_FILE = path.join(__dirname, "dungeonReadCache.worker.js");
const DEFAULT_WORKER_HEAP_MB = 512;
const DEFAULT_PACK_SIZE = 500;
const PACK_SIZE_MAX = 5000;
const REASON_MAX = 160;
const SAFE_NAME = /^[A-Za-z0-9_]+$/;
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;
const ROOT_ARM = /\bFROM\s+"?([A-Za-z0-9_]+)_legacy_rows"?/g;
const CACHE_DDL = "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);" +
  "CREATE TABLE IF NOT EXISTS rows (key TEXT PRIMARY KEY, fp TEXT NOT NULL, json TEXT NOT NULL);";

function fit(text) {
  const s = String(text);
  return s.length > REASON_MAX ? s.slice(0, REASON_MAX) : s;
}

function reasonOf(error) {
  if (error && typeof error.code === "string" && error.code) return error.code;
  return fit(error && error.message || error);
}

function intIn(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function packsOf(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function pickSample(list, size, rng) {
  const n = Math.min(list.length, Math.max(0, size));
  if (n === 0) return [];
  const copy = list.slice();
  for (let i = 0; i < n; i += 1) {
    const j = i + Math.floor(rng() * (copy.length - i));
    const t = copy[i];
    copy[i] = copy[j];
    copy[j] = t;
  }
  return copy.slice(0, n);
}

function encodeValue(value) {
  if (value instanceof Uint8Array) return { b: Buffer.from(value).toString("hex") };
  if (typeof value === "bigint") return { n: String(value) };
  return value;
}

function fingerprintOf(values, digestIndex) {
  if (digestIndex < 0 || values[digestIndex] === null || values[digestIndex] === undefined) return null;
  return crypto.createHash("sha1").update(JSON.stringify(values.map(encodeValue))).digest("hex");
}

function deleteCacheFile(file) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      fs.rmSync(file + suffix, { force: true });
    } catch (_error) {
    }
  }
}

function openWorld(Database, file, busyTimeoutMs) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  db.pragma(`busy_timeout = ${intIn(busyTimeoutMs, 0, 600000, 0)}`);
  db.pragma("query_only = ON");
  return db;
}

function openCacheReadOnly(Database, file, busyTimeoutMs) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  db.pragma(`busy_timeout = ${intIn(busyTimeoutMs, 0, 600000, 0)}`);
  return db;
}

function openCacheWritable(Database, file, busyTimeoutMs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma(`busy_timeout = ${intIn(busyTimeoutMs, 0, 600000, 0)}`);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.exec(CACHE_DDL);
  return db;
}

function closeQuietly(db) {
  try {
    if (db && db.open) db.close();
  } catch (_error) {
  }
}

function readSnapshot(db, fn) {
  db.prepare("BEGIN DEFERRED").run();
  let ok = false;
  try {
    const result = fn();
    ok = true;
    return result;
  } finally {
    if (db.inTransaction) db.prepare(ok ? "COMMIT" : "ROLLBACK").run();
  }
}

function readMaster(db) {
  return db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master").all();
}

function dependencyNames(master) {
  const byName = new Map();
  for (const row of master) if (row.type === "table" || row.type === "view") byName.set(row.name, row);
  const seen = new Set([TABLE]);
  const queue = [TABLE];
  while (queue.length > 0) {
    const row = byName.get(queue.shift());
    if (!row || row.type !== "view") continue;
    for (const token of String(row.sql || "").match(IDENT) || []) {
      if (!seen.has(token) && byName.has(token)) {
        seen.add(token);
        queue.push(token);
      }
    }
  }
  return seen;
}

function schemaKeyOf(db, master, serverVersion) {
  const names = dependencyNames(master);
  const objects = master
    .filter((row) => names.has(row.tbl_name))
    .map((row) => [row.type, row.name, row.tbl_name, row.sql === null ? null : String(row.sql)])
    .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const payload = JSON.stringify({
    format: FORMAT,
    serverVersion: String(serverVersion || ""),
    userVersion: db.pragma("user_version", { simple: true }),
    applicationId: db.pragma("application_id", { simple: true }),
    objects,
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function describeRoots(db, master) {
  const view = master.find((row) => row.type === "view" && row.name === TABLE);
  if (!view || typeof view.sql !== "string") throw Object.assign(new Error("view missing"), { code: "no_view" });
  const tables = new Set(master.filter((row) => row.type === "table").map((row) => row.name));
  const roots = [];
  for (const match of view.sql.matchAll(ROOT_ARM)) {
    const table = match[1];
    if (!SAFE_NAME.test(table) || !tables.has(table)) throw Object.assign(new Error(`root ${table}`), { code: "drift" });
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
    const keyIndex = columns.indexOf("legacy_key");
    if (keyIndex < 0 || !columns.includes("row_id")) throw Object.assign(new Error(`root ${table}`), { code: "drift" });
    roots.push({ table, keyIndex, digestIndex: columns.indexOf("subtree_digests") });
  }
  if (roots.length === 0) throw Object.assign(new Error("no roots"), { code: "drift" });
  return roots;
}

function listRoots(db, roots) {
  const list = [];
  roots.forEach((root, index) => {
    for (const values of db.prepare(`SELECT * FROM "${root.table}" ORDER BY row_id`).raw().iterate()) {
      list.push({ key: String(values[root.keyIndex]), fp: fingerprintOf(values, root.digestIndex), root: index });
    }
  });
  return list;
}

function readRootFingerprints(db, roots, entries) {
  const out = new Map();
  roots.forEach((root, index) => {
    const keys = entries.filter((e) => e.root === index).map((e) => e.key);
    if (keys.length === 0) return;
    const stmt = db.prepare(`SELECT * FROM "${root.table}" WHERE legacy_key IN (SELECT value FROM json_each(?))`).raw();
    for (const values of stmt.iterate(JSON.stringify(keys))) {
      out.set(String(values[root.keyIndex]), fingerprintOf(values, root.digestIndex));
    }
  });
  return out;
}

function packSizeOf(value) {
  return intIn(value, 1, PACK_SIZE_MAX, DEFAULT_PACK_SIZE);
}

function pointRead(db, keys, packSize) {
  const out = new Map();
  if (keys.length === 0) return out;
  const stmt = db.prepare(`SELECT key, json FROM "${TABLE}" WHERE key IN (SELECT value FROM json_each(?))`);
  for (const pack of packsOf(keys, packSizeOf(packSize))) {
    for (const row of stmt.iterate(JSON.stringify(pack))) out.set(row.key, row.json);
  }
  return out;
}

function readMeta(cache) {
  const meta = {};
  for (const row of cache.prepare("SELECT k, v FROM meta").all()) meta[row.k] = row.v;
  return meta;
}

function readCached(cache, keys, packSize) {
  const out = new Map();
  if (keys.length === 0) return out;
  const stmt = cache.prepare("SELECT key, fp, json FROM rows WHERE key IN (SELECT value FROM json_each(?))");
  for (const pack of packsOf(keys, packSizeOf(packSize))) {
    for (const row of stmt.iterate(JSON.stringify(pack))) out.set(row.key, row);
  }
  return out;
}

function loadRows(options = {}) {
  const Database = options.Database;
  const cacheDbPath = options.cacheDbPath;
  const sampleSize = intIn(options.sampleSize, 0, 4096, 0);
  const packSize = packSizeOf(options.packSize);
  const rng = typeof options.rng === "function" ? options.rng : Math.random;
  if (typeof Database !== "function") return { ok: false, reason: "no_driver" };
  if (typeof options.worldDbPath !== "string" || options.worldDbPath === "") return { ok: false, reason: "no_db_path" };
  if (typeof cacheDbPath !== "string" || !fs.existsSync(cacheDbPath)) return { ok: false, reason: "no_cache" };
  let world = null;
  let cache = null;
  let result;
  try {
    world = openWorld(Database, options.worldDbPath, options.busyTimeoutMs);
    cache = openCacheReadOnly(Database, cacheDbPath, options.busyTimeoutMs);
    const meta = readMeta(cache);
    result = readSnapshot(world, () => {
      const master = readMaster(world);
      if (meta.format !== FORMAT || meta.schemaKey !== schemaKeyOf(world, master, options.serverVersion)) {
        return { ok: false, reason: "schema" };
      }
      const list = listRoots(world, describeRoots(world, master));
      const cached = readCached(cache, list.filter((e) => e.fp !== null).map((e) => e.key), packSize);
      const rows = new Array(list.length);
      const hits = [];
      const misses = [];
      let noDigest = 0;
      list.forEach((entry, i) => {
        const hit = entry.fp !== null ? cached.get(entry.key) : undefined;
        if (hit && hit.fp === entry.fp) {
          rows[i] = { key: entry.key, json: hit.json };
          hits.push(i);
        } else {
          if (entry.fp === null) noDigest += 1;
          misses.push(i);
        }
      });
      const read = pointRead(world, misses.map((i) => list[i].key), packSize);
      for (const i of misses) {
        const key = list[i].key;
        if (!read.has(key)) return { ok: false, reason: "missing_row" };
        rows[i] = { key, json: read.get(key) };
      }
      const sample = pickSample(hits, sampleSize, rng);
      const fresh = pointRead(world, sample.map((i) => list[i].key), packSize);
      let verified = 0;
      for (const i of sample) {
        if (fresh.get(list[i].key) !== rows[i].json) return { ok: false, reason: "verify", verify: sample.length, verifyOk: verified };
        verified += 1;
      }
      return {
        ok: true,
        rows,
        stats: { rows: rows.length, hits: hits.length, misses: misses.length, noDigest, verify: sample.length, verifyOk: verified },
      };
    });
  } catch (error) {
    result = { ok: false, reason: reasonOf(error) };
  } finally {
    closeQuietly(cache);
    closeQuietly(world);
  }
  if (result.reason === "verify") deleteCacheFile(cacheDbPath);
  return result;
}

function createRefresher(options = {}) {
  const Database = options.Database;
  const batchSize = intIn(options.batchSize, 1, 5000, 200);
  const verifySample = intIn(options.verifySample, 0, 4096, 0);
  const packSize = packSizeOf(options.packSize);
  const rng = typeof options.rng === "function" ? options.rng : Math.random;
  const stats = { written: 0, removed: 0, verified: 0, mismatch: 0, batches: 0, queued: 0 };
  let world = null;
  let cache = null;
  let plan = null;

  function begin() {
    if (typeof Database !== "function") throw Object.assign(new Error("driver missing"), { code: "no_driver" });
    world = openWorld(Database, options.worldDbPath, options.busyTimeoutMs);
    cache = openCacheWritable(Database, options.cacheDbPath, options.busyTimeoutMs);
    const snap = readSnapshot(world, () => {
      const master = readMaster(world);
      const roots = describeRoots(world, master);
      return { schemaKey: schemaKeyOf(world, master, options.serverVersion), roots, list: listRoots(world, roots) };
    });
    const meta = readMeta(cache);
    const sameSchema = meta.format === FORMAT &&
      (meta.schemaKey === snap.schemaKey || (meta.schemaKey === undefined && meta.pendingSchemaKey === snap.schemaKey));
    if (!sameSchema) {
      cache.transaction(() => {
        cache.prepare("DELETE FROM meta").run();
        cache.prepare("DELETE FROM rows").run();
        const put = cache.prepare("INSERT INTO meta (k, v) VALUES (?, ?)");
        put.run("format", FORMAT);
        put.run("pendingSchemaKey", snap.schemaKey);
      }).immediate();
    }
    const cachedFp = new Map();
    for (const row of cache.prepare("SELECT key, fp FROM rows").iterate()) cachedFp.set(row.key, row.fp);
    const live = new Set();
    const equal = [];
    const changed = [];
    for (const entry of snap.list) {
      if (entry.fp === null) continue;
      live.add(entry.key);
      if (cachedFp.get(entry.key) === entry.fp) equal.push(entry);
      else changed.push(entry);
    }
    const stale = [];
    for (const key of cachedFp.keys()) if (!live.has(key)) stale.push(key);
    if (stale.length > 0) {
      const del = cache.prepare("DELETE FROM rows WHERE key = ?");
      cache.transaction(() => { for (const key of stale) del.run(key); }).immediate();
      stats.removed += stale.length;
    }
    const queue = pickSample(equal, verifySample, rng).map((e) => ({ ...e, verify: true })).concat(changed);
    stats.queued = queue.length;
    plan = { schemaKey: snap.schemaKey, roots: snap.roots, queue, pos: 0 };
    return plan;
  }

  function step() {
    if (!plan) throw new Error("refresh not started");
    if (stats.mismatch > 0 || plan.pos >= plan.queue.length) return false;
    const batch = plan.queue.slice(plan.pos, plan.pos + batchSize);
    plan.pos += batch.length;
    const read = readSnapshot(world, () => ({
      fps: readRootFingerprints(world, plan.roots, batch),
      json: pointRead(world, batch.map((e) => e.key), packSize),
    }));
    const verifyKeys = batch.filter((e) => e.verify).map((e) => e.key);
    const cached = readCached(cache, verifyKeys, packSize);
    const writes = [];
    const deletes = [];
    for (const entry of batch) {
      const fp = read.fps.has(entry.key) ? read.fps.get(entry.key) : null;
      const json = read.json.get(entry.key);
      if (entry.verify) {
        const saved = cached.get(entry.key);
        if (saved && fp !== null && saved.fp === fp && typeof json === "string") {
          stats.verified += 1;
          if (saved.json !== json) stats.mismatch += 1;
          continue;
        }
      }
      if (fp === null || typeof json !== "string") deletes.push(entry.key);
      else writes.push([entry.key, fp, json]);
    }
    if (stats.mismatch > 0) return false;
    const put = cache.prepare("INSERT OR REPLACE INTO rows (key, fp, json) VALUES (?, ?, ?)");
    const del = cache.prepare("DELETE FROM rows WHERE key = ?");
    cache.transaction(() => {
      for (const w of writes) put.run(w[0], w[1], w[2]);
      for (const key of deletes) del.run(key);
    }).immediate();
    stats.written += writes.length;
    stats.removed += deletes.length;
    stats.batches += 1;
    if (typeof options.onBatch === "function") options.onBatch(stats.batches);
    return plan.pos < plan.queue.length;
  }

  function finish() {
    if (!plan) throw new Error("refresh not started");
    if (stats.mismatch > 0) {
      closeQuietly(cache);
      cache = null;
      deleteCacheFile(options.cacheDbPath);
      return { ok: false, reason: "mismatch", ...stats };
    }
    const put = cache.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)");
    cache.transaction(() => {
      put.run("format", FORMAT);
      put.run("schemaKey", plan.schemaKey);
      cache.prepare("DELETE FROM meta WHERE k = 'pendingSchemaKey'").run();
    }).immediate();
    return { ok: true, ...stats };
  }

  function close() {
    closeQuietly(cache);
    closeQuietly(world);
    cache = null;
    world = null;
  }

  return { begin, step, finish, close, stats: () => ({ ...stats }) };
}

function refreshCacheSync(options = {}) {
  const refresher = createRefresher(options);
  try {
    refresher.begin();
    while (refresher.step()) {
    }
    return refresher.finish();
  } catch (error) {
    return { ok: false, reason: reasonOf(error), ...refresher.stats() };
  } finally {
    refresher.close();
  }
}

async function refreshCache(options = {}) {
  const pauseMs = intIn(options.pauseMs, 0, 600000, 0);
  const sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const refresher = createRefresher(options);
  try {
    refresher.begin();
    while (refresher.step()) {
      if (pauseMs > 0) await sleep(pauseMs);
    }
    return refresher.finish();
  } catch (error) {
    return { ok: false, reason: reasonOf(error), ...refresher.stats() };
  } finally {
    refresher.close();
  }
}

function serverVersionOf(sqliteStoreFilename) {
  try {
    const file = path.resolve(path.dirname(String(sqliteStoreFilename)), "..", "..", "package.json");
    return String(JSON.parse(fs.readFileSync(file, "utf8")).version || "");
  } catch (_error) {
    return "";
  }
}

function loadDriver(sqliteStoreFilename) {
  return Module.createRequire(sqliteStoreFilename)("better-sqlite3");
}

function defaultStartWorker(file, opts) {
  const { Worker } = require("worker_threads");
  return new Worker(file, opts);
}

function markWrapped(wrapper, original, marker) {
  Object.defineProperty(wrapper, marker, { value: original });
  Object.defineProperty(wrapper, "name", { value: original.name });
  return wrapper;
}

function withStartHook(runtime, onReady) {
  if (!runtime || typeof runtime !== "object" || typeof runtime.start !== "function") return runtime;
  const out = {};
  for (const key of Object.keys(runtime)) {
    const value = runtime[key];
    out[key] = typeof value === "function" ? function delegate() { return value.apply(runtime, arguments); } : value;
  }
  const originalStart = runtime.start;
  out.start = function start() {
    const result = originalStart.apply(runtime, arguments);
    if (result && typeof result.then === "function") result.then(() => onReady(), () => {});
    else onReady();
    return result;
  };
  return Object.isFrozen(runtime) ? Object.freeze(out) : out;
}

function createDungeonReadCache(options = {}) {
  const config = options.config || {};
  const log = options.log || (() => {});
  const clock = typeof options.clock === "function" ? options.clock : Date.now;
  const cacheDbPath = options.cacheDbPath;
  const driverOf = typeof options.driverOf === "function" ? options.driverOf : loadDriver;
  const startWorker = typeof options.startWorker === "function" ? options.startWorker : defaultStartWorker;
  const setTimeoutFn = typeof options.setTimeout === "function" ? options.setTimeout : setTimeout;
  const rng = typeof options.rng === "function" ? options.rng : Math.random;
  let disabledReason = null;
  let store = null;
  let storeFilename = null;
  let served = false;
  let ownersHooked = false;
  let refresh = "idle";

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = String(reason);
    log(`WARN dungeonReadCache disabled: ${disabledReason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function serve(original, self, args) {
    served = true;
    const t0 = clock();
    let result;
    try {
      const Database = driverOf(storeFilename);
      result = loadRows({
        Database, worldDbPath: store.getDatabasePath(), cacheDbPath,
        sampleSize: config.dungeonReadCacheVerifySample, busyTimeoutMs: config.dungeonReadCacheBusyTimeoutMs,
        packSize: config.dungeonReadCachePackSize, rng, serverVersion: serverVersionOf(storeFilename),
      });
    } catch (error) {
      result = { ok: false, reason: reasonOf(error) };
    }
    const ms = Math.max(0, Math.round(clock() - t0));
    if (result && result.ok === true) {
      const s = result.stats;
      log(`dungeonReadCache rows=${s.rows} hits=${s.hits} misses=${s.misses} noDigest=${s.noDigest}` +
        ` verify=${s.verify}/${s.verifyOk} ms=${ms}`);
      return result.rows;
    }
    const reason = result && result.reason || "unknown";
    if (reason === "verify") {
      log(`WARN dungeonReadCache mismatch: verify=${result.verify}/${result.verifyOk}, cache deleted, vendor read ms=${ms}`);
    } else {
      log(`dungeonReadCache: vendor read (${fit(reason)}) ms=${ms}`);
    }
    return original.apply(self, args);
  }

  function wrapLoad(original) {
    return markWrapped(function hotPathPerfDungeonReadCacheLoad(table) {
      if (disabledReason || served || table !== TABLE) return original.apply(this, arguments);
      let shared = false;
      try {
        shared = typeof store.isSharedSchemaTable !== "function" || store.isSharedSchemaTable(TABLE) === true;
      } catch (_error) {
        shared = false;
      }
      if (!shared) {
        served = true;
        log("dungeonReadCache: vendor read (not_typed)");
        return original.apply(this, arguments);
      }
      return serve(original, this, arguments);
    }, original, MARKER);
  }

  function patchSqliteStore(exportsValue, filename) {
    if (disabledReason) return false;
    if (store) return true;
    const m = exportsValue && typeof exportsValue === "object" ? exportsValue : null;
    const missing = [];
    if (!m || typeof m.loadExistingRows !== "function") missing.push("loadExistingRows");
    if (!m || typeof m.getDatabasePath !== "function") missing.push("getDatabasePath");
    if (missing.length > 0) {
      disable("drift", `DRIFT: ${missing.join(", ")}`);
      return false;
    }
    store = m;
    storeFilename = String(filename);
    if (!m.loadExistingRows[MARKER]) m.loadExistingRows = wrapLoad(m.loadExistingRows);
    return true;
  }

  function onWorkerResult(result, t0) {
    const ms = Math.max(0, Math.round(clock() - t0));
    const r = result || {};
    if (r.ok === true) {
      refresh = "done";
      log(`dungeonReadCache refresh written=${r.written} removed=${r.removed} verified=${r.verified}` +
        ` refreshMismatch=0 batches=${r.batches} ms=${ms}`);
      return;
    }
    if (r.reason === "mismatch") {
      refresh = "mismatch";
      log(`ERROR dungeonReadCache refreshMismatch=${r.mismatch}: cache deleted, off until restart ms=${ms}`);
      disable("mismatch");
      return;
    }
    refresh = "failed";
    log(`WARN dungeonReadCache refresh failed (${fit(r.reason || "unknown")}) written=${r.written || 0} ms=${ms}`);
  }

  function startRefresh() {
    if (disabledReason) return;
    refresh = "running";
    const t0 = clock();
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      onWorkerResult(result, t0);
    };
    let worker;
    try {
      worker = startWorker(WORKER_FILE, {
        workerData: {
          sqliteStoreFilename: storeFilename, worldDbPath: store.getDatabasePath(), cacheDbPath,
          batchSize: config.dungeonReadCacheBatch, pauseMs: config.dungeonReadCachePauseMs,
          verifySample: config.dungeonReadCacheVerifySample, busyTimeoutMs: config.dungeonReadCacheBusyTimeoutMs,
          packSize: config.dungeonReadCachePackSize, serverVersion: serverVersionOf(storeFilename),
        },
        execArgv: [],
        resourceLimits: {
          maxOldGenerationSizeMb: intIn(config.dungeonReadCacheWorkerHeapMb, 1, Number.MAX_SAFE_INTEGER, DEFAULT_WORKER_HEAP_MB),
        },
      });
    } catch (error) {
      settle({ ok: false, reason: reasonOf(error) });
      return;
    }
    worker.on("message", (message) => settle(message));
    worker.on("error", (error) => settle({ ok: false, reason: reasonOf(error) }));
    worker.on("exit", (code) => settle({ ok: false, reason: `exit_${code}` }));
    if (typeof worker.unref === "function") worker.unref();
  }

  function ownersReady() {
    if (disabledReason || !served || !store || refresh !== "idle") return false;
    refresh = "scheduled";
    const delay = Math.max(0, Math.floor(Number(config.dungeonReadCacheStartDelayMs) || 0));
    const timer = setTimeoutFn(() => {
      try {
        startRefresh();
      } catch (error) {
        refresh = "failed";
        log(`WARN dungeonReadCache refresh failed (${reasonOf(error)})`);
      }
    }, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
    return true;
  }

  function patchScheduler(exportsValue) {
    if (ownersHooked) return true;
    const m = exportsValue && typeof exportsValue === "object" ? exportsValue : null;
    const current = m && m.createProductionSchedulerRuntime;
    const descriptor = m ? Object.getOwnPropertyDescriptor(m, "createProductionSchedulerRuntime") : null;
    const writable = descriptor && (descriptor.writable === true || typeof descriptor.set === "function");
    if (typeof current !== "function" || !writable) {
      log("WARN dungeonReadCache: DRIFT createProductionSchedulerRuntime not wrapped, no refresh");
      return false;
    }
    if (!current[OWNERS_MARKER]) {
      m.createProductionSchedulerRuntime = markWrapped(function createProductionSchedulerRuntime() {
        const runtime = current.apply(this, arguments);
        try {
          return withStartHook(runtime, ownersReady);
        } catch (_error) {
          return runtime;
        }
      }, current, OWNERS_MARKER);
    }
    ownersHooked = true;
    return true;
  }

  function status() {
    return { disabledReason, patched: Boolean(store), served, ownersHooked, refresh };
  }

  return { patchSqliteStore, patchScheduler, ownersReady, disable, status };
}

module.exports = {
  TABLE, FORMAT, CACHE_FILE, MARKER, OWNERS_MARKER, WORKER_FILE,
  loadRows, refreshCache, refreshCacheSync, createRefresher, createDungeonReadCache, deleteCacheFile,
  schemaKeyOf, describeRoots, withStartHook,
};
