"use strict";

process.env.EVEJS_SSPF_NO_INSTALL = "1";

const assert = require("node:assert");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const runtimeRoot = path.resolve(modDir, "../..");
const gameStoreDir = path.join(runtimeRoot, "server", "src", "gameStore");
const schemaDir = path.join(gameStoreDir, "shared-schema");

const Database = Module.createRequire(path.join(gameStoreDir, "sqliteStore.js"))("better-sqlite3");
const { APPLICATION_ID, TYPED_TABLES } = require(path.join(schemaDir, "version.js"));
const { installRuntimeTable } = require(path.join(schemaDir, "install.js"));
const { structuresSchema } = require(path.join(schemaDir, "structureSchema.js"));
const { killmailSchema } = require(path.join(schemaDir, "killmailSchema.js"));
const { inventorySchema } = require(path.join(schemaDir, "inventorySchema.js"));

const config = require("../config");
const loader = require("../loader");
const cli = require("../tools/plannerPin");
const { STRUCTURES_TARGET, applyPlannerPin, countSamples, pinStatOf, readStat, writeStat } = require("../lib/plannerPin");
const { probeTriggerPlan, resolveTarget } = require("../lib/triggerProbe");
const mirrorSkip = require("../lib/mirrorSkip");
const leaseGuardLib = require("../lib/leaseGuard");
const writeTimingLib = require("../lib/writeTiming");
const structureDelta = require("../lib/structureDelta");
const deltaFixture = require("../lib/structureDeltaFixture");

const results = [];
let failed = 0;

function test(name, operation) {
  try {
    operation();
    results.push(name);
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}`);
    console.log(error && error.stack ? error.stack : String(error));
  }
}

const RECORD_COUNT = 200;
const PIN_ROWS = 100000;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sspf-test-"));

const CROSS_CHILD_JOIN = /AS (entry|source) CROSS JOIN (\w+) AS child ON/gu;

function plainJoined(sql) {
  return String(sql).replace(CROSS_CHILD_JOIN, "AS $1 JOIN $2 AS child ON");
}

function legacyStructuresSchema() {
  return plainJoined(structuresSchema());
}

function useLegacyChildJoins(db) {
  const triggers = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND sql LIKE '% CROSS JOIN % AS child ON %'").all();
  db.transaction(() => {
    for (const { name, sql } of triggers) {
      db.exec(`DROP TRIGGER "${name}"`);
      db.exec(plainJoined(sql));
    }
  })();
  return triggers.length;
}

// The fixture is a database saved before EveJS switched child joins to CROSS JOIN, the state the pin exists for.
function buildImage() {
  const db = new Database(":memory:");
  for (const table of ["killmails", "items", "structures"]) installRuntimeTable(db, table, TYPED_TABLES.get(table));
  assert.ok(useLegacyChildJoins(db) > 0, "fixture rewrote no CROSS JOIN child trigger");
  db.pragma(`application_id = ${APPLICATION_ID}`);
  const image = db.serialize();
  db.close();
  return image;
}

const image = buildImage();

function cloneDb() {
  const db = new Database(image);
  db.pragma("foreign_keys = ON");
  return db;
}

function fileDb(name) {
  const file = path.join(tmpRoot, name);
  fs.writeFileSync(file, image);
  return file;
}

function structure(index) {
  return {
    structureID: 1000000000000 + index,
    typeID: index % 10 === 0 ? 35832 : 32458,
    solarSystemID: 30000000 + index,
    ownerCorpID: 98000002 + (index % 23),
    name: `Hub ${index}`,
    state: 1,
    stateStartedAt: 1700000000000 + index,
    position: { x: index, y: 2 * index, z: 3 * index },
    rotation: [0, 0, 0],
    serviceStates: { 1: 1, 2: 0 },
    devFlags: {
      sovereigntyMirror: true,
      sovereigntyCaptured: true,
      sovereigntyGmAnchored: true,
      sovereigntyCaptureEpoch: `gm-capture:${30000000 + index}:${index}:1700000000000`,
      entosisCapture: { campaignID: index, startedAt: 1700000000000, progress: 0.5, attackers: [98000002, 98000003] },
    },
  };
}

const DOCUMENT = JSON.stringify(Array.from({ length: RECORD_COUNT }, (_, index) => structure(index)));

function writeStructures(db) {
  const started = process.hrtime.bigint();
  db.prepare("INSERT INTO \"structures\"(key, json) VALUES (?, jsonb(?))").run("structures", DOCUMENT);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return { ms, view: db.prepare("SELECT json FROM structures WHERE key = 'structures'").get().json };
}

function deps(extra = {}) {
  return { readOnly: false, pinRows: PIN_ROWS, applicationId: APPLICATION_ID, vendorSchemaSql: legacyStructuresSchema, cache: {}, ...extra };
}

function liveProbe(db) {
  const target = resolveTarget(db, STRUCTURES_TARGET);
  assert.strictEqual(target.ok, true, target.reason);
  return probeTriggerPlan(db, target);
}

function totalChanges(db) {
  return db.prepare("SELECT total_changes() AS c").get().c;
}

function crossJoined(sql) {
  return sql.replace(/(^|[^A-Z]) JOIN (structure_\w+) AS child ON/gu, (_match, before, table) => `${before} CROSS JOIN ${table} AS child ON`);
}

function statRows(db) {
  return db.prepare("SELECT tbl, idx, stat FROM sqlite_stat1 ORDER BY tbl, idx").all();
}

const SEEK_OPCODES = new Set(["SeekGE", "SeekGT", "SeekLE", "SeekLT"]);
const STEP_OPCODES = new Set(["Next", "Prev"]);

// EXPLAIN of the write also lists the trigger programs, so this sees the plan the trigger really runs.
function childIndexAccess(db, indexName) {
  const { rootpage } = db.prepare("SELECT rootpage FROM sqlite_schema WHERE type = 'index' AND name = ?").get(indexName);
  const keyColumns = db.prepare("SELECT count(*) AS n FROM pragma_index_info(?)").get(indexName).n;
  const program = db.prepare("EXPLAIN INSERT INTO \"structures\"(key, json) VALUES (?, jsonb(?))").all("structures", "[]");
  const open = new Map();
  const loops = [];
  for (const op of program) {
    if (op.opcode.startsWith("Open")) {
      const loop = op.opcode === "OpenRead" && op.p2 === rootpage ? { seekKeys: 0, steps: 0 } : null;
      open.set(op.p1, loop);
      if (loop) loops.push(loop);
      continue;
    }
    const loop = open.get(op.p1);
    if (!loop) continue;
    if (SEEK_OPCODES.has(op.opcode)) loop.seekKeys = Math.max(loop.seekKeys, Number(op.p4));
    if (STEP_OPCODES.has(op.opcode)) loop.steps += 1;
  }
  return {
    rangeScans: loops.filter((loop) => loop.steps > 0).length,
    pointLookups: loops.filter((loop) => loop.steps === 0 && loop.seekKeys === keyColumns).length,
    total: loops.length,
  };
}

test("pin-happy-path: plan goes from bad to good, child rows are looked up by full key, round trip is identical", () => {
  const vanilla = cloneDb();
  const pinned = cloneDb();
  assert.strictEqual(liveProbe(vanilla).reason, "BAD");
  const pinDeps = deps();
  const result = applyPlannerPin(pinned, pinDeps);
  assert.strictEqual(result.reason, "PINNED", JSON.stringify(result));
  assert.strictEqual(pinDeps.cache.vendorProbe.probe.reason, "BAD", JSON.stringify(pinDeps.cache.vendorProbe));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.indexName, "sqlite_autoindex_structure_records_2");
  assert.strictEqual(result.probe.bad, 0);
  assert.ok(result.probe.total >= 10, `probe statements ${result.probe.total}`);
  assert.strictEqual(liveProbe(pinned).reason, "GOOD");
  assert.deepStrictEqual(statRows(pinned), [{ tbl: "structure_records", idx: result.indexName, stat: pinStatOf(PIN_ROWS) }]);

  const before = childIndexAccess(vanilla, result.indexName);
  const after = childIndexAccess(pinned, result.indexName);
  assert.strictEqual(before.pointLookups, 0, JSON.stringify(before));
  assert.ok(after.pointLookups >= result.probe.total, JSON.stringify({ after, probe: result.probe }));
  assert.strictEqual(after.total, before.total, JSON.stringify({ before, after }));
  assert.strictEqual(after.rangeScans + after.pointLookups, before.rangeScans, JSON.stringify({ before, after }));

  const fast = writeStructures(pinned);
  const slow = writeStructures(vanilla);
  console.log(`     ${RECORD_COUNT} structures: vanilla ${slow.ms.toFixed(0)} ms, pinned ${fast.ms.toFixed(0)} ms (informational)`);
  assert.strictEqual(fast.view, slow.view);
  assert.strictEqual(JSON.parse(fast.view).length, RECORD_COUNT);
  assert.deepStrictEqual(pinned.pragma("foreign_key_check"), []);
  vanilla.close();
  pinned.close();
});

test("pin-idempotent: second apply and a fresh connection write nothing", () => {
  const file = fileDb("restart.sqlite");
  const first = new Database(file);
  assert.strictEqual(applyPlannerPin(first, deps()).reason, "PINNED");
  const before = totalChanges(first);
  const again = applyPlannerPin(first, deps());
  assert.strictEqual(again.reason, "ALREADY_PINNED");
  assert.strictEqual(totalChanges(first), before);

  const second = new Database(file);
  assert.strictEqual(liveProbe(second).reason, "GOOD");
  const reopened = applyPlannerPin(second, deps());
  assert.strictEqual(reopened.reason, "ALREADY_PINNED");
  assert.strictEqual(totalChanges(second), 0);
  first.close();
  second.close();
});

test("vendor-fixed: a generator with a good plan removes only the pinned row", () => {
  const fixedSql = crossJoined(legacyStructuresSchema());
  const db = cloneDb();
  const stored = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?").get(STRUCTURES_TARGET.trigger).sql;
  db.transaction(() => {
    db.exec(`DROP TRIGGER ${STRUCTURES_TARGET.trigger}`);
    db.exec(crossJoined(stored));
  })();
  const target = resolveTarget(db, STRUCTURES_TARGET);
  writeStat(db, "structure_records", target.indexName, pinStatOf(PIN_ROWS));
  db.prepare("INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES ('structure_records', 'structure_records_by_system', '500 5 1')").run();
  const result = applyPlannerPin(db, deps({ vendorSchemaSql: () => fixedSql }));
  assert.strictEqual(result.reason, "VENDOR_FIXED", JSON.stringify(result));
  assert.strictEqual(result.removed, true);
  assert.strictEqual(readStat(db, "structure_records", target.indexName), null);
  assert.strictEqual(readStat(db, "structure_records", "structure_records_by_system"), "500 5 1");
  db.close();

  const oldTrigger = cloneDb();
  const kept = applyPlannerPin(oldTrigger, deps({ vendorSchemaSql: () => fixedSql }));
  assert.strictEqual(kept.reason, "PINNED", "a fixed generator does not help a database that still has the old trigger");
  oldTrigger.close();
});

function memoryWithGoodPlan() {
  const memory = new Database(":memory:");
  const run = memory.exec.bind(memory);
  memory.exec = (sql) => {
    memory.exec = run;
    run(sql);
    writeStat(memory, "structure_records", resolveTarget(memory, STRUCTURES_TARGET).indexName, pinStatOf(PIN_ROWS));
    return memory;
  };
  return memory;
}

test("vendor-fixed-live-bad: a generator good in memory keeps or restores the pin when the live plan is bad", () => {
  const db = cloneDb();
  const target = resolveTarget(db, STRUCTURES_TARGET);
  const liveBadDeps = () => deps({ openMemoryDb: memoryWithGoodPlan });
  const vendorProbe = liveBadDeps();
  const first = applyPlannerPin(db, vendorProbe);
  assert.strictEqual(vendorProbe.cache.vendorProbe.good, true, JSON.stringify(vendorProbe.cache.vendorProbe));
  assert.strictEqual(first.reason, "PINNED", JSON.stringify(first));
  assert.strictEqual(first.detail, "vendor generator good, live plan bad");
  assert.strictEqual(readStat(db, "structure_records", target.indexName), pinStatOf(PIN_ROWS));

  const again = applyPlannerPin(db, liveBadDeps());
  assert.strictEqual(again.reason, "PINNED", JSON.stringify(again));
  assert.strictEqual(again.detail, "vendor generator good, live plan bad");
  assert.strictEqual(again.removed, undefined);
  assert.strictEqual(readStat(db, "structure_records", target.indexName), pinStatOf(PIN_ROWS));
  assert.strictEqual(db.inTransaction, false);
  assert.strictEqual(liveProbe(db).reason, "GOOD");
  db.close();
});

function addSamples(db, indexName, count) {
  if (!db.prepare("SELECT 1 AS present FROM sqlite_schema WHERE name = 'sqlite_stat4'").get()) {
    db.unsafeMode(true);
    db.pragma("writable_schema = ON");
    db.exec("CREATE TABLE sqlite_stat4(tbl,idx,neq,nlt,ndlt,sample)");
    db.pragma("writable_schema = OFF");
    db.unsafeMode(false);
  }
  const insert = db.prepare("INSERT INTO sqlite_stat4 (tbl, idx, neq, nlt, ndlt, sample) VALUES ('structure_records', ?, '1 1', ?, ?, X'00')");
  for (let index = 0; index < count; index += 1) insert.run(indexName, `${index} ${index}`, `${index} ${index}`);
}

test("stat4-samples: pin, an older pin and remove leave no samples of the index, other samples stay", () => {
  const file = fileDb("stat4.sqlite");
  const db = new Database(file);
  writeStructures(db);
  const target = resolveTarget(db, STRUCTURES_TARGET);
  addSamples(db, target.indexName, 24);
  addSamples(db, "structure_records_by_system", 1);

  assert.strictEqual(applyPlannerPin(db, deps()).reason, "PINNED");
  assert.strictEqual(countSamples(db, "structure_records", target.indexName), 0);
  assert.strictEqual(countSamples(db, "structure_records", "structure_records_by_system"), 1);

  addSamples(db, target.indexName, 3);
  assert.strictEqual(applyPlannerPin(db, deps()).reason, "ALREADY_PINNED");
  assert.strictEqual(countSamples(db, "structure_records", target.indexName), 0);
  assert.strictEqual(readStat(db, "structure_records", target.indexName), pinStatOf(PIN_ROWS));
  assert.strictEqual(liveProbe(db).reason, "GOOD");

  addSamples(db, target.indexName, 3);
  db.close();
  const lines = [];
  assert.strictEqual(cli.main(["--remove", file], (line) => lines.push(line)), 0, lines.join("\n"));
  const reopened = new Database(file);
  assert.strictEqual(countSamples(reopened, "structure_records", target.indexName), 0);
  assert.strictEqual(readStat(reopened, "structure_records", target.indexName), null);
  assert.strictEqual(countSamples(reopened, "structure_records", "structure_records_by_system"), 1);
  reopened.close();
});

test("drift-and-passive: missing trigger or index, read-only, foreign database, disabled", () => {
  const noTrigger = cloneDb();
  noTrigger.exec(`DROP TRIGGER ${STRUCTURES_TARGET.trigger}`);
  const before = totalChanges(noTrigger);
  const drift = applyPlannerPin(noTrigger, deps());
  assert.strictEqual(drift.reason, "DRIFT");
  assert.strictEqual(drift.detail, "NO_TRIGGER");
  assert.strictEqual(totalChanges(noTrigger), before);
  noTrigger.close();

  const noIndex = new Database(":memory:");
  noIndex.pragma(`application_id = ${APPLICATION_ID}`);
  noIndex.exec([
    "CREATE TABLE structures (key TEXT PRIMARY KEY, json BLOB)",
    "CREATE TABLE structure_records (row_id INTEGER PRIMARY KEY, parent_id INTEGER, ordinal INTEGER)",
    `CREATE TRIGGER ${STRUCTURES_TARGET.trigger} AFTER INSERT ON structures BEGIN SELECT 1; END`,
  ].join(";\n"));
  const noIndexResult = applyPlannerPin(noIndex, deps());
  assert.strictEqual(noIndexResult.reason, "DRIFT");
  assert.strictEqual(noIndexResult.detail, "NO_INDEX");
  assert.strictEqual(totalChanges(noIndex), 0);
  noIndex.close();

  const passive = cloneDb();
  assert.strictEqual(applyPlannerPin(passive, deps({ readOnly: true })).reason, "READ_ONLY");
  assert.strictEqual(applyPlannerPin(passive, deps({ enabled: false })).reason, "DISABLED");
  assert.strictEqual(applyPlannerPin(passive, deps({ applicationId: APPLICATION_ID + 1 })).reason, "NOT_SHARED");
  assert.strictEqual(totalChanges(passive), 0);
  passive.close();
});

function readVendor(relative) {
  return fs.readFileSync(path.join(runtimeRoot, "server", ...relative.split("/")), "utf8").replace(/\r\n/gu, "\n");
}

function listJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJs(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

test("vendor-facts: init seam, callers, startup check and generator shape", () => {
  const store = readVendor("src/gameStore/sqliteStore.js");
  const initStart = store.indexOf("function init(");
  assert.ok(initStart >= 0, "sqliteStore.js function init(");
  const initBody = store.slice(initStart, store.indexOf("\n}\n", initStart));
  assert.ok(initBody.includes("return db;"), "init returns db");
  const exportsBlock = store.slice(store.lastIndexOf("module.exports"));
  assert.ok(/\n {2}init,\n/u.test(exportsBlock), "init is exported by property");

  assert.ok(readVendor("src/gameStore/index.js").includes("sqliteStore.init("));
  assert.ok(readVendor("src/gameStore/persistenceWorker.worker.js").includes("sqliteStore.init("));
  assert.ok(readVendor("src/gameStore/persistenceWorker.js").includes("journal.init("));
  const destructuring = listJs(gameStoreDir).filter((file) => /\{[ \t]*init\b/u.test(fs.readFileSync(file, "utf8")));
  assert.deepStrictEqual(destructuring, [], "nobody destructures init");

  const startup = readVendor("src/gameStore/startupSharedStore.js");
  const assertStart = startup.indexOf("function assertSharedStore(");
  assert.ok(assertStart >= 0, "assertSharedStore exists");
  const assertBody = startup.slice(assertStart, startup.indexOf("\n}\n", assertStart)).toLowerCase();
  for (const word of ["sqlite_stat", "trigger", "index"]) assert.ok(!assertBody.includes(word), `assertSharedStore mentions ${word}`);

  assert.ok(readVendor("src/gameStore/shared-schema/nestedRecordSql.js").includes("${from} CROSS JOIN ${node.table} AS child ON"),
    "nested record generator emits a CROSS JOIN child lookup");
  const upgrades = readVendor("src/gameStore/shared-schema/upgrades.js");
  assert.ok(upgrades.includes("function upgradeChildJoinOrder(db)"), "saved plain child joins are upgraded in place");
  assert.ok(upgrades.includes("childJoinOrder: upgradeChildJoinOrder(db),"), "the upgrade runs with the schema upgrades");
});

test("vendor-current-schema: the current generator and its saved triggers need no pin and an old pin is removed", () => {
  const db = new Database(":memory:");
  for (const table of ["killmails", "items", "structures"]) installRuntimeTable(db, table, TYPED_TABLES.get(table));
  db.pragma(`application_id = ${APPLICATION_ID}`);
  assert.strictEqual(liveProbe(db).reason, "GOOD");
  const target = resolveTarget(db, STRUCTURES_TARGET);
  writeStat(db, "structure_records", target.indexName, pinStatOf(PIN_ROWS));
  const result = applyPlannerPin(db, deps({ vendorSchemaSql: structuresSchema }));
  assert.strictEqual(result.reason, "VENDOR_FIXED", JSON.stringify(result));
  assert.strictEqual(result.removed, true);
  assert.strictEqual(readStat(db, "structure_records", target.indexName), null);
  assert.strictEqual(liveProbe(db).reason, "GOOD");
  const again = applyPlannerPin(db, deps({ vendorSchemaSql: structuresSchema }));
  assert.strictEqual(again.reason, "VENDOR_FIXED", JSON.stringify(again));
  assert.strictEqual(again.removed, false);
  db.close();
});

test("loader-wrap: init result and arguments pass through, failures stay inside, no double wrap", () => {
  const calls = [];
  const fakeDb = { prepare() {}, pragma(text) { calls.push(["pragma", text]); } };
  const exportsObject = {
    init(target, options) {
      calls.push(["init", this, target, options]);
      return fakeDb;
    },
  };
  const seen = [];
  const errors = [];
  const runtime = loader._testing.createRuntime({
    config: { ...config.DEFAULTS, pinRows: PIN_ROWS, leaseGuard: false, slowWriteLogMs: 0 },
    leaseMsFn: () => 30000,
    vendorFacts: { ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, vendorVersion: "test" },
    applyDelta: () => ({ ok: true, reason: "NOT_SHARED", ms: 0 }),
    applyPin: (db, pinDeps) => {
      seen.push(pinDeps.readOnly);
      if (seen.length === 2) throw new Error("boom");
      return { ok: true, reason: "BUSY", ms: 0 };
    },
    logFn: () => {},
    warnFn: () => {},
    logErrorFn: (message) => errors.push(message),
  });
  assert.deepStrictEqual(runtime.wrapInit(exportsObject), { ok: true });
  const wrapped = exportsObject.init;
  assert.strictEqual(wrapped[loader.WRAPPED], true);
  assert.strictEqual(exportsObject.init("a.sqlite", { readOnly: false }), fakeDb);
  assert.strictEqual(exportsObject.init("a.sqlite"), fakeDb);
  assert.strictEqual(calls[0][1], exportsObject);
  assert.strictEqual(calls[0][2], "a.sqlite");
  assert.deepStrictEqual(calls.filter((call) => call[0] === "pragma").map((call) => call[1]), ["busy_timeout = 15000", "busy_timeout = 15000"]);
  assert.deepStrictEqual(seen, [false, false]);
  assert.strictEqual(runtime.stats.errors, 1);
  assert.strictEqual(errors.length, 1);

  const other = loader._testing.createRuntime({ config: { enabled: true, pinRows: PIN_ROWS, busyTimeoutMs: 0 }, logFn: () => {} });
  other.wrapInit(exportsObject);
  assert.strictEqual(exportsObject.init, wrapped);

  const broken = loader._testing.createRuntime({
    config: { enabled: true, pinRows: PIN_ROWS, busyTimeoutMs: 0 },
    logErrorFn: (message) => errors.push(message),
  });
  assert.deepStrictEqual(broken.wrapInit({ open() {} }), { ok: false, reason: "drift" });
  assert.strictEqual(broken.state.inert, true);
});

test("config: defaults, environment wins, invalid values and disabled switch", () => {
  const missing = { settingsPath: path.join(tmpRoot, "none.json"), envFilePath: path.join(tmpRoot, "none.env") };
  const defaults = config.load(modDir, {}, missing);
  assert.deepStrictEqual({ ...defaults, problems: [...defaults.problems] }, {
    enabled: true, pinRows: 100000, busyTimeoutMs: 15000, ownerBusyTimeoutMs: 15000, mirrorSkip: true,
    leaseMarginMs: 5000, workerBusyTimeoutMs: 9000, leaseGuard: true, leaseSkipPermille: 0,
    slowWriteLogMs: 2000, slowWriteLogPerMinute: 60, structureDelta: true, problems: [],
  });
  assert.strictEqual(config.load(modDir, { EVEJS_SSPF_STRUCTURE_DELTA: "0" }, missing).structureDelta, false);
  const tuned = config.load(modDir, {
    EVEJS_SSPF_LEASE_GUARD: "off", EVEJS_SSPF_LEASE_SKIP_PERMILLE: "500", EVEJS_SSPF_SLOW_WRITE_LOG_MS: "0",
    EVEJS_SSPF_WORKER_BUSY_TIMEOUT_MS: "0", EVEJS_SSPF_LEASE_MARGIN_MS: "1000", EVEJS_SSPF_SLOW_WRITE_LOG_PER_MINUTE: "1",
  }, missing);
  assert.deepStrictEqual([tuned.leaseGuard, tuned.leaseSkipPermille, tuned.slowWriteLogMs, tuned.workerBusyTimeoutMs,
    tuned.leaseMarginMs, tuned.slowWriteLogPerMinute, tuned.problems.length], [false, 500, 0, 0, 1000, 1, 0]);
  const outOfRange = config.load(modDir, {
    EVEJS_SSPF_LEASE_SKIP_PERMILLE: "901", EVEJS_SSPF_LEASE_MARGIN_MS: "999", EVEJS_SSPF_SLOW_WRITE_LOG_PER_MINUTE: "0",
    EVEJS_SSPF_WORKER_BUSY_TIMEOUT_MS: "9001",
  }, missing);
  assert.strictEqual(outOfRange.problems.length, 4);
  assert.strictEqual(outOfRange.workerBusyTimeoutMs, 9000);
  assert.strictEqual(config.load(modDir, { EVEJS_SSPF_OWNER_BUSY_TIMEOUT_MS: "0" }, missing).ownerBusyTimeoutMs, 0);
  assert.strictEqual(config.load(modDir, { EVEJS_SSPF_OWNER_BUSY_TIMEOUT_MS: "20001" }, missing).problems.length, 1);
  assert.strictEqual(config.load(modDir, { EVEJS_SSPF_MIRROR_SKIP: "0" }, missing).mirrorSkip, false);
  const custom = config.load(modDir, { EVEJS_SSPF_PIN_ROWS: "50000", EVEJS_SSPF_BUSY_TIMEOUT_MS: "15000" }, missing);
  assert.strictEqual(custom.pinRows, 50000);
  assert.strictEqual(custom.busyTimeoutMs, 15000);
  const invalid = config.load(modDir, { EVEJS_SSPF_PIN_ROWS: "10", EVEJS_SSPF_ENABLED: "maybe" }, missing);
  assert.strictEqual(invalid.problems.length, 2);

  const off = loader.install({ environment: { EVEJS_SSPF_ENABLED: "0" }, configOptions: missing, logFn: () => {} });
  assert.strictEqual(off.active, false);
  assert.strictEqual(off.reason, "disabled");
});

test("owner-lock-wait: with the busy timeout off only scheduler and wallet wait longer, world and read-only keep the default", () => {
  const { lockWaitMs } = loader._testing;
  const owner = { ...config.DEFAULTS, busyTimeoutMs: 0, ownerBusyTimeoutMs: 15000, leaseGuard: false, slowWriteLogMs: 0 };
  const context = { mainThread: true, leaseMs: 30000 };
  assert.strictEqual(lockWaitMs(owner, "scheduler", context).waitMs, 15000);
  assert.strictEqual(lockWaitMs(owner, "wallet", context).waitMs, 15000);
  assert.strictEqual(lockWaitMs(owner, "world", context).waitMs, 0);
  assert.strictEqual(lockWaitMs(owner, "", context).waitMs, 0);
  assert.strictEqual(lockWaitMs({ ...owner, busyTimeoutMs: 8000, ownerBusyTimeoutMs: 0 }, "scheduler", context).waitMs, 8000);

  const lines = [];
  const role = { value: "scheduler" };
  const runtimeFor = (mainThread) => loader._testing.createRuntime({
    config: { ...owner, pinRows: PIN_ROWS, workerBusyTimeoutMs: 0 },
    leaseMsFn: () => 30000,
    vendorFacts: { ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, vendorVersion: "test" },
    applyPin: () => ({ ok: true, reason: "ALREADY_PINNED", ms: 0 }),
    roleFn: () => role.value,
    mainThread,
    logFn: (line) => lines.push(line),
  });
  const file = path.join(tmpRoot, "owner-wait.sqlite");
  const opened = [];
  const exportsObject = {
    init(target, options) {
      const db = new Database(target, options && options.readOnly ? { readonly: true, fileMustExist: true } : undefined);
      db.pragma("busy_timeout = 5000");
      opened.push(db);
      return db;
    },
  };
  const rawInit = exportsObject.init;
  const main = runtimeFor(true);
  main.wrapInit(exportsObject);
  const wait = (db) => db.pragma("busy_timeout", { simple: true });
  assert.strictEqual(wait(exportsObject.init(file)), 15000);
  assert.strictEqual(wait(exportsObject.init(file, { readOnly: true })), 5000);
  role.value = "world";
  assert.strictEqual(wait(exportsObject.init(file)), 5000);
  assert.deepStrictEqual(lines, [`v${loader.MOD_VERSION} lock wait 15000ms for the scheduler owner connections (worker 5000ms, lease 30000ms)`]);

  const worker = runtimeFor(false);
  const workerExports = { init: rawInit };
  worker.wrapInit(workerExports);
  role.value = "wallet";
  assert.strictEqual(wait(workerExports.init(file)), 5000);
  assert.strictEqual(lines.length, 1);
  for (const db of opened) db.close();
});

test("owner-lock-wait-vendor-facts: role set before the store loads, worker inherits it, lease leaves room", () => {
  for (const [relative, role] of [
    ["src/services/scheduler/durableSchedulerProcess.worker.js", "scheduler"],
    ["src/services/account/walletAuthorityProcess.worker.js", "wallet"],
  ]) {
    const source = readVendor(relative);
    const roleAt = source.indexOf(`process.env.${loader.ROLE_ENV} = "${role}";`);
    assert.ok(roleAt >= 0, `${relative} sets the ${role} role`);
    const storeAt = source.search(/require\([^)]*gameStore/u);
    assert.ok(storeAt > roleAt, `${relative} sets the role before it loads the game store`);
  }
  const roles = readVendor("src/gameStore/persistenceRoles.js");
  for (const role of loader.OFF_LOOP_OWNER_ROLES) assert.ok(roles.includes(`: "${role}",`), `persistenceRoles has ${role}`);
  const worker = readVendor("src/gameStore/persistenceWorker.js");
  const create = worker.slice(worker.indexOf("nextState.worker = createWorker("), worker.indexOf("state = nextState;"));
  assert.ok(create.length > 0 && !/\benv\s*:/u.test(create), "persistence worker inherits the process environment");
  assert.ok(readVendor("src/gameStore/sqliteStore.js").includes("db.pragma(\"busy_timeout = 5000\");"), "server default lock wait");
  assert.ok(readVendor("src/gameStore/persistenceLeasePolicy.js").includes("const DEFAULT_LEASE_MS = 30_000;"), "30 s owner lease");
  const leaseMs = 30000;
  const renewMs = Math.floor(leaseMs / 3);
  const widest = { ...config.DEFAULTS, busyTimeoutMs: config.INTEGER_RANGES.busyTimeoutMs[1], ownerBusyTimeoutMs: config.INTEGER_RANGES.ownerBusyTimeoutMs[1] };
  for (const role of loader.OFF_LOOP_OWNER_ROLES) {
    const result = loader._testing.lockWaitMs(widest, role, { mainThread: true, leaseMs });
    assert.ok(result.waitMs <= leaseMs - renewMs - config.DEFAULTS.leaseMarginMs, `${role} lock wait leaves the lease margin`);
  }
});

function busyError() {
  const error = new Error("database is locked");
  error.code = "SQLITE_BUSY";
  return error;
}

function guardConfig(extra = {}) {
  return { leaseGuard: true, leaseSkipPermille: 500, ...extra };
}

test("lease-guard-real-sqlite: read-first skips the write, a lock falls back to the stored lease, expiry and checkpoint keep vendor", () => {
  const store = require(path.join(gameStoreDir, "sqliteStore.js"));
  const originalRenew = store.renewPersistenceOwner;
  const file = path.join(tmpRoot, "lease-guard.sqlite");
  let other = null;
  try {
    const db = store.init(file);
    db.pragma("busy_timeout = 50");
    const fence = store.acquirePersistenceOwner("world", "world:test", { leaseMs: 30000 });
    other = new Database(file);
    other.pragma("busy_timeout = 50");
    const storedLease = () => other.prepare("SELECT lease_expires_at AS t FROM _persistence_owners WHERE owner_role = 'world'").pluck().get();
    const settings = guardConfig();
    const lines = [];
    const guard = leaseGuardLib.createLeaseGuard({ config: settings, mainThread: true, warnFn: (line) => lines.push(line), version: "t" });
    assert.deepStrictEqual(guard.wrapExports(store), { ok: true });

    const before = storedLease();
    const read = store.renewPersistenceOwner(fence, { leaseMs: 30000 });
    assert.strictEqual(read.leaseExpiresAt, before);
    assert.strictEqual(storedLease(), before);
    assert.strictEqual(guard.stats.skipped, 1);

    settings.leaseSkipPermille = 0;
    other.exec("BEGIN IMMEDIATE");
    const covered = store.renewPersistenceOwner(fence, { leaseMs: 30000 });
    other.exec("ROLLBACK");
    assert.strictEqual(covered.leaseExpiresAt, before);
    assert.deepStrictEqual(Object.keys(covered).sort(), ["epoch", "instanceId", "leaseExpiresAt", "ownerRole"]);
    assert.strictEqual(guard.stats.covered, 1);
    assert.strictEqual(lines.length, 1);
    assert.ok(lines[0].startsWith("vt owner lease renewal for world hit a database lock;"), lines[0]);

    const checkpointed = store.renewPersistenceOwner(fence, { leaseMs: 40000, checkpointOnCommit: true });
    assert.ok(checkpointed.leaseExpiresAt > before, "checkpoint renewal writes through the vendor");
    assert.strictEqual(storedLease(), checkpointed.leaseExpiresAt);
    settings.leaseSkipPermille = 500;
    const afterCheckpoint = store.renewPersistenceOwner(fence, { leaseMs: 40000, checkpointOnCommit: true });
    assert.ok(afterCheckpoint.leaseExpiresAt >= checkpointed.leaseExpiresAt);
    assert.strictEqual(guard.stats.skipped, 1, "read-first never runs with checkpointOnCommit");

    settings.leaseSkipPermille = 0;
    other.prepare("UPDATE _persistence_owners SET lease_expires_at = ? WHERE owner_role = 'world'").run(Date.now() - 1);
    other.exec("BEGIN IMMEDIATE");
    assert.throws(() => store.renewPersistenceOwner(fence, { leaseMs: 30000 }), (error) => String(error.code).startsWith("SQLITE_BUSY"));
    other.exec("ROLLBACK");
    assert.strictEqual(guard.stats.rethrown, 1);
    settings.leaseSkipPermille = 500;
    assert.throws(() => store.renewPersistenceOwner(fence, { leaseMs: 30000 }), { code: "PERSISTENCE_OWNER_STALE" });
    assert.strictEqual(guard.stats.rethrown, 2);
  } finally {
    store.renewPersistenceOwner = originalRenew;
    if (other) other.close();
    store.close();
  }
});

test("lease-guard-scope: worker, non-production role, switch off, double wrap and other errors stay vendor", () => {
  const calls = { renew: 0, read: 0 };
  const failure = new Error("boom");
  failure.code = "SQLITE_CORRUPT";
  const fake = () => ({
    DEFAULT_PERSISTENCE_OWNER_LEASE_MS: 30000,
    renewPersistenceOwner(fence, options) {
      calls.renew += 1;
      if (options && options.fail) throw options.fail;
      return { ...fence, leaseExpiresAt: 1 };
    },
    assertPersistenceOwner(fence) {
      calls.read += 1;
      return { ...fence, leaseExpiresAt: Date.now() + 30000 };
    },
  });
  const worker = fake();
  const raw = worker.renewPersistenceOwner;
  assert.deepStrictEqual(leaseGuardLib.createLeaseGuard({ config: guardConfig(), mainThread: false }).wrapExports(worker),
    { ok: false, reason: "worker" });
  assert.strictEqual(worker.renewPersistenceOwner, raw);
  const off = fake();
  assert.deepStrictEqual(leaseGuardLib.createLeaseGuard({ config: guardConfig({ leaseGuard: false }), mainThread: true }).wrapExports(off),
    { ok: false, reason: "disabled" });

  const main = fake();
  const guard = leaseGuardLib.createLeaseGuard({ config: guardConfig({ leaseSkipPermille: 0 }), mainThread: true });
  guard.wrapExports(main);
  const wrapped = main.renewPersistenceOwner;
  assert.notStrictEqual(wrapped, raw);
  leaseGuardLib.createLeaseGuard({ config: guardConfig(), mainThread: true }).wrapExports(main);
  assert.strictEqual(main.renewPersistenceOwner, wrapped);

  assert.deepStrictEqual(main.renewPersistenceOwner({ ownerRole: "maintenance", epoch: 1, instanceId: "m" }, {}),
    { ownerRole: "maintenance", epoch: 1, instanceId: "m", leaseExpiresAt: 1 });
  assert.deepStrictEqual([calls.renew, calls.read, guard.stats.passed], [1, 0, 1]);
  assert.throws(() => main.renewPersistenceOwner({ ownerRole: "world", epoch: 1, instanceId: "w" }, { fail: failure }), (error) => error === failure);
  assert.deepStrictEqual([calls.renew, calls.read], [2, 0]);

  const byDefault = fake();
  const defaultGuard = leaseGuardLib.createLeaseGuard({ config: config.DEFAULTS, mainThread: true });
  assert.deepStrictEqual(defaultGuard.wrapExports(byDefault), { ok: true });
  byDefault.renewPersistenceOwner({ ownerRole: "world", epoch: 1, instanceId: "w" }, { leaseMs: 30000 });
  assert.deepStrictEqual([calls.renew, calls.read, defaultGuard.stats.skipped], [3, 0, 0], "default config always writes");

  const drifted = leaseGuardLib.createLeaseGuard({ config: guardConfig(), mainThread: true, logErrorFn: () => {} });
  assert.deepStrictEqual(drifted.wrapExports({ renewPersistenceOwner() {} }), { ok: false, reason: "drift" });
  assert.strictEqual(drifted.stats.drift, 1);
  assert.ok(leaseGuardLib.isBusy(busyError()));
  assert.ok(leaseGuardLib.isBusy({ code: "SQLITE_BUSY_SNAPSHOT" }));
});

test("lease-guard-obsolete: this EveJS renews production leases only in the worker, the guard stays off and says so", () => {
  assert.strictEqual(loader._testing.loadLeaseRenewalInert(runtimeRoot), true, "vendor main thread renewal returns the fence");
  assert.strictEqual(loader._testing.loadLeaseRenewalInert(path.join(tmpRoot, "missing-root")), false);
  const older = "function renewPersistenceOwnerLeaseNow() { persistenceOwnerFence = persistenceWorker.renewOwner(); }\n"
    + "persistenceOwnerRenewTimer = setInterval(renewPersistenceOwnerLease, PERSISTENCE_OWNER_RENEW_MS);";
  assert.strictEqual(leaseGuardLib.mainThreadRenewalIsInert(older), false);
  assert.strictEqual(leaseGuardLib.mainThreadRenewalIsInert(undefined), false);

  const exportsObject = {
    renewPersistenceOwner() { return null; },
    assertPersistenceOwner() { return null; },
  };
  const raw = exportsObject.renewPersistenceOwner;
  const guard = leaseGuardLib.createLeaseGuard({ config: guardConfig(), mainThread: true, obsolete: true });
  assert.deepStrictEqual(guard.wrapExports(exportsObject), { ok: false, reason: "obsolete" });
  assert.strictEqual(exportsObject.renewPersistenceOwner, raw);
  assert.strictEqual(guard.stats.obsolete, true);
  const off = leaseGuardLib.createLeaseGuard({ config: guardConfig({ leaseGuard: false }), mainThread: true, obsolete: true });
  assert.deepStrictEqual(off.wrapExports(exportsObject), { ok: false, reason: "disabled" });
  assert.strictEqual(off.stats.obsolete, false);
});

test("wrap-order: main thread puts the lease guard outside write timing, the worker thread gets timing only", () => {
  const fakeStore = (calls) => {
    const exportsObject = { init() {} };
    for (const name of writeTimingLib.TIMED_FUNCTIONS) exportsObject[name] = () => ({});
    exportsObject.renewPersistenceOwner = (fence) => {
      calls.push("renew");
      return { ...fence, leaseExpiresAt: Date.now() + 30000 };
    };
    exportsObject.assertPersistenceOwner = (fence) => ({ ...fence, leaseExpiresAt: Date.now() + 30000 });
    return exportsObject;
  };
  const runtimeFor = (mainThread) => loader._testing.createRuntime({
    config: { ...config.DEFAULTS, pinRows: PIN_ROWS },
    leaseMsFn: () => 30000,
    vendorFacts: { ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, vendorVersion: "test" },
    applyPin: () => ({ ok: true, reason: "ALREADY_PINNED", ms: 0 }),
    roleFn: () => "world",
    mainThread,
    logFn: () => {},
    warnFn: () => {},
  });
  const fence = { ownerRole: "world", epoch: 1, instanceId: "w" };

  const mainCalls = [];
  const mainStore = fakeStore(mainCalls);
  const main = runtimeFor(true);
  assert.deepStrictEqual(main.wrapInit(mainStore), { ok: true });
  assert.strictEqual(mainStore.renewPersistenceOwner[leaseGuardLib.GUARDED], true);
  assert.strictEqual(mainStore.renewPersistenceOwner[writeTimingLib.TIMED], undefined);
  mainStore.renewPersistenceOwner(fence, { leaseMs: 30000 });
  assert.deepStrictEqual(mainCalls, ["renew"]);
  assert.deepStrictEqual([main.leaseGuard.stats.skipped, main.writeTiming.stats.timed], [0, 1]);

  const workerCalls = [];
  const workerStore = fakeStore(workerCalls);
  const worker = runtimeFor(false);
  assert.deepStrictEqual(worker.wrapInit(workerStore), { ok: true });
  assert.strictEqual(workerStore.renewPersistenceOwner[leaseGuardLib.GUARDED], undefined);
  assert.strictEqual(workerStore.renewPersistenceOwner[writeTimingLib.TIMED], true);
  workerStore.renewPersistenceOwner(fence, { leaseMs: 30000 });
  assert.deepStrictEqual([workerCalls.length, worker.writeTiming.stats.timed], [1, 1]);
});

test("lock-wait-lease: wait is bounded by the lease, the worker thread stays under the drain timeout, real connections", () => {
  const { lockWaitMs } = loader._testing;
  const defaults = config.DEFAULTS;
  const lease30 = (mainThread) => ({ mainThread, leaseMs: 30000 });
  for (const role of ["world", "scheduler", "wallet"]) {
    assert.deepStrictEqual(lockWaitMs(defaults, role, lease30(true)), { waitMs: 15000, clampMs: 15000, reason: "raised" }, role);
    assert.strictEqual(lockWaitMs(defaults, role, lease30(false)).waitMs, 9000, role);
  }
  assert.strictEqual(lockWaitMs({ ...defaults, busyTimeoutMs: 120000 }, "world", lease30(true)).waitMs, 15000);
  assert.deepStrictEqual(lockWaitMs(defaults, "world", { mainThread: true, leaseMs: 9000 }), { waitMs: 0, clampMs: 1000, reason: "vendor" });
  assert.deepStrictEqual(lockWaitMs({ ...defaults, busyTimeoutMs: 3000 }, "world", lease30(true)).reason, "vendor");
  const widest = { ...defaults, busyTimeoutMs: 120000, ownerBusyTimeoutMs: 20000 };
  for (const mainThread of [true, false]) {
    assert.deepStrictEqual(lockWaitMs(widest, "scheduler", { mainThread, leaseMs: 9000 }), { waitMs: 0, clampMs: 1000, reason: "vendor" });
  }
  assert.strictEqual(lockWaitMs({ ...widest, busyTimeoutMs: 0 }, "scheduler", { mainThread: true, leaseMs: 60000 }).waitMs, 20000);
  assert.strictEqual(lockWaitMs({ ...widest, workerBusyTimeoutMs: 0 }, "scheduler", lease30(false)).waitMs, 0);
  assert.strictEqual(lockWaitMs({ ...widest, workerBusyTimeoutMs: 0 }, "scheduler", { mainThread: false, leaseMs: 60000 }).waitMs, 0);

  const lines = [];
  const runtimeFor = (mainThread, extra = {}) => loader._testing.createRuntime({
    config: { ...defaults, pinRows: PIN_ROWS, leaseGuard: false, slowWriteLogMs: 0, ...extra },
    vendorFacts: { ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, vendorVersion: "test" },
    applyPin: () => ({ ok: true, reason: "ALREADY_PINNED", ms: 0 }),
    roleFn: () => "world",
    mainThread,
    logFn: (line) => lines.push(line),
  });
  const file = path.join(tmpRoot, "lease-wait.sqlite");
  const opened = [];
  const open = (target, options) => {
    const db = new Database(target, options && options.readOnly ? { readonly: true, fileMustExist: true } : undefined);
    db.pragma("busy_timeout = 5000");
    opened.push(db);
    return db;
  };
  const wait = (db) => db.pragma("busy_timeout", { simple: true });
  const mainExports = { init: open };
  const main = runtimeFor(true);
  main.wrapInit(mainExports);
  assert.strictEqual(wait(mainExports.init(file)), 15000);
  assert.strictEqual(wait(mainExports.init(file, { readOnly: true })), 5000);
  const workerExports = { init: open };
  runtimeFor(false).wrapInit(workerExports);
  assert.strictEqual(wait(workerExports.init(file)), 9000);
  assert.deepStrictEqual(main.stats.lockWait, { waitMs: 15000, workerWaitMs: 9000, leaseMs: 30000, clampMs: 15000 });
  assert.deepStrictEqual(lines, [`v${loader.MOD_VERSION} lock wait 15000ms for the world owner connections (worker 9000ms, lease 30000ms)`]);

  lines.length = 0;
  const capped = { init: open };
  runtimeFor(true, { busyTimeoutMs: 120000 }).wrapInit(capped);
  capped.init(file);
  assert.strictEqual(lines[1], `v${loader.MOD_VERSION} lock wait 120000ms capped to 15000ms by the 30000ms owner lease`);

  lines.length = 0;
  const shortLease = { init: open };
  loader._testing.createRuntime({
    config: { ...defaults, pinRows: PIN_ROWS, leaseGuard: false, slowWriteLogMs: 0, ownerBusyTimeoutMs: 20000 },
    vendorFacts: { ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, vendorVersion: "test" },
    applyPin: () => ({ ok: true, reason: "ALREADY_PINNED", ms: 0 }),
    roleFn: () => "scheduler",
    mainThread: true,
    leaseMsFn: () => 9000,
    logFn: (line) => lines.push(line),
  }).wrapInit(shortLease);
  assert.strictEqual(wait(shortLease.init(file)), 5000);
  assert.deepStrictEqual(lines, [`v${loader.MOD_VERSION} lock wait 20000ms capped to 1000ms by the 9000ms owner lease; `
    + "the server default 5000ms stays"]);
  for (const db of opened) db.close();
});

test("slow-write-log: slow calls log shape and outcome, fast calls stay quiet, rate limit and drift", () => {
  const clock = { ms: 0 };
  const delays = { value: 2500 };
  const fakeStore = {};
  for (const name of writeTimingLib.TIMED_FUNCTIONS) {
    fakeStore[name] = function fakeWrite(...args) {
      clock.ms += delays.value;
      if (args[0] === "fail") throw busyError();
      return { self: this, args };
    };
  }
  delete fakeStore.adoptLegacyPersistenceOperations;
  const lines = [];
  const errors = [];
  const settings = { slowWriteLogMs: 2000, slowWriteLogPerMinute: 4 };
  const timing = writeTimingLib.createWriteTiming({
    config: settings,
    clockMs: () => clock.ms,
    nowFn: () => Date.UTC(2026, 10, 30, 12, 0, 0),
    logFn: (line) => lines.push(line),
    logErrorFn: (line) => errors.push(line),
    thread: "main",
    roleFn: () => "world",
    version: "t",
  });
  assert.deepStrictEqual(timing.wrapExports(fakeStore), { ok: true, drift: ["adoptLegacyPersistenceOperations"] });
  const wrapped = fakeStore.journalDeferredBatches;
  timing.wrapExports(fakeStore);
  assert.strictEqual(fakeStore.journalDeferredBatches, wrapped);
  assert.deepStrictEqual(errors, ["DRIFT sqliteStore.adoptLegacyPersistenceOperations - not timed"]);

  const batches = [
    { table: "structures", upserts: [["a", "{}"], ["b", "[1]"]], deletes: [] },
    { table: "items", upserts: [["c", "12345"]], deletes: ["x"] },
  ];
  const result = fakeStore.journalDeferredBatches(batches, { epoch: 1 });
  assert.strictEqual(result.self, fakeStore);
  assert.strictEqual(result.args[0], batches);
  assert.strictEqual(lines[0], "vt slow write fn=journalDeferredBatches table=structures,items thread=main role=world "
    + "start=2026-11-30T12:00:00.000Z ms=2500 rows=3/1 bytes=10 outcome=ok");
  fakeStore.applyPersistenceOperation(7, "structures", { epoch: 1 });
  assert.ok(lines[1].includes("fn=applyPersistenceOperation table=structures ") && lines[1].includes("rows=~2/0 bytes=~5 outcome=ok"), lines[1]);
  assert.throws(() => fakeStore.applyChanges("fail", [], []), { code: "SQLITE_BUSY" });
  assert.ok(lines[2].endsWith("outcome=SQLITE_BUSY"), lines[2]);
  delays.value = 10;
  fakeStore.replaceAll("items", {});
  assert.strictEqual(lines.length, 3);
  delays.value = 2500;
  fakeStore.replaceAll("items", {});
  assert.ok(lines[3].includes("fn=replaceAll table=items ") && lines[3].includes("rows=- bytes=-"), lines[3]);
  fakeStore.markMigrated("items", { epoch: 1 });
  fakeStore.markMigrated("items", { epoch: 1 });
  assert.strictEqual(lines.length, 4);
  assert.strictEqual(timing.stats.suppressed, 2);
  clock.ms += writeTimingLib.WINDOW_MS;
  fakeStore.ensureSqlTable("structures");
  assert.ok(lines[4].endsWith("outcome=ok suppressed=2"), lines[4]);
  assert.deepStrictEqual({ ...timing.stats }, { timed: 8, slow: 7, suppressed: 2, drift: 1 });

  settings.slowWriteLogMs = 0;
  const off = writeTimingLib.createWriteTiming({ config: settings, thread: "worker" });
  const untouched = { applyChanges() {} };
  const raw = untouched.applyChanges;
  assert.strictEqual(off.wrapExports(untouched).ok, false);
  assert.strictEqual(untouched.applyChanges, raw);
});

test("lease-and-timing-vendor-facts: wrapped exports, renewal call sites, lease policy and drain timeout", () => {
  const store = readVendor("src/gameStore/sqliteStore.js");
  const exportsBlock = store.slice(store.lastIndexOf("module.exports"));
  for (const name of [...writeTimingLib.TIMED_FUNCTIONS, "assertPersistenceOwner", "DEFAULT_PERSISTENCE_OWNER_LEASE_MS"]) {
    assert.ok(new RegExp(`\\n {2}${name},\\n`, "u").test(exportsBlock), `sqliteStore exports ${name}`);
  }
  const renewStart = store.indexOf("function renewPersistenceOwner(ownerFence, options = {}) {");
  assert.ok(renewStart >= 0, "renewPersistenceOwner signature");
  const renewBody = store.slice(renewStart, store.indexOf("\n}\n", renewStart));
  assert.ok(renewBody.includes("const checkpointOnCommit = options.checkpointOnCommit === true;"), "renewal reads checkpointOnCommit");
  assert.ok(renewBody.includes("renew.immediate()"), "renewal takes the write lock");
  assert.ok(store.includes("function assertPersistenceOwner(ownerFence) {\n  return copyPersistenceOwnerFence(assertActivePersistenceOwner(ownerFence));"),
    "assertPersistenceOwner returns the stored fence");
  const activeStart = store.indexOf("function assertActivePersistenceOwner(ownerFence) {");
  const activeBody = store.slice(activeStart, store.indexOf("\n}\n", activeStart));
  assert.ok(activeStart >= 0 && !activeBody.includes("transaction(") && activeBody.includes("\"PERSISTENCE_OWNER_STALE\""),
    "the owner check is a plain read that throws PERSISTENCE_OWNER_STALE");

  const worker = readVendor("src/gameStore/persistenceWorker.js");
  assert.ok(worker.includes("const journal = options.journal || sqliteStore;"), "main thread journal is the store module");
  assert.ok(worker.includes("journal.renewPersistenceOwner("), "main thread renewal goes through the export");
  const drain = /const DRAIN_TIMEOUT_MS = (\d+);/u.exec(worker);
  assert.ok(drain, "persistence worker drain timeout");
  assert.ok(config.DEFAULTS.workerBusyTimeoutMs < Number(drain[1]), "worker lock wait stays under the drain timeout");
  assert.ok(config.INTEGER_RANGES.workerBusyTimeoutMs[1] < Number(drain[1]), "no worker lock wait setting reaches the drain timeout");
  assert.ok(readVendor("src/gameStore/persistenceWorker.worker.js").includes("checkpointOnCommit: checkpointOnLeaseRenewal"),
    "the worker keeper renewal carries the WAL checkpoint");

  const index = readVendor("src/gameStore/index.js");
  assert.ok(index.includes("Math.floor(PERSISTENCE_OWNER_LEASE_MS / 3)"), "renew interval is a third of the lease");
  assert.ok(index.includes("const sqliteStore = require(\"./sqliteStore\");"), "index uses the store module object");
  assert.ok(index.includes("persistenceLeasePolicy.configuredLeaseMs(\n  process.env.EVEJS_PERSISTENCE_OWNER_LEASE_MS,"), "lease comes from the policy");
  const policy = readVendor("src/gameStore/persistenceLeasePolicy.js");
  assert.ok(!policy.includes("require("), "lease policy loads nothing");
  assert.strictEqual(loader._testing.loadLeaseMs(runtimeRoot, {}), 30000);
  assert.strictEqual(loader._testing.loadLeaseMs(runtimeRoot, { EVEJS_PERSISTENCE_OWNER_LEASE_MS: "9000" }), 9000);
  assert.strictEqual(loader.VENDOR_BUSY_TIMEOUT_MS, 5000);

  const names = [...writeTimingLib.TIMED_FUNCTIONS, "assertPersistenceOwner"].join("|");
  const pattern = new RegExp(`\\{[^}]*\\b(${names})\\b[^}]*\\}\\s*=\\s*require`, "u");
  const testDir = `${path.sep}test${path.sep}`;
  const destructuring = listJs(path.join(runtimeRoot, "server", "src"))
    .filter((file) => !file.includes(testDir) && pattern.test(fs.readFileSync(file, "utf8")));
  assert.deepStrictEqual(destructuring, [], "nobody destructures the wrapped store exports");
});

test("cli: status reports would pin, apply pins, remove deletes the row", () => {
  const file = fileDb("cli.sqlite");
  const lines = [];
  const print = (line) => lines.push(line);
  assert.strictEqual(cli.main(["--status", file], print), 0, lines.join("\n"));
  assert.ok(lines.includes("verdict: would pin"), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith("plan now: BAD")), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith("plan of vendor generator with the pin: GOOD")), lines.join("\n"));
  lines.length = 0;
  assert.strictEqual(cli.main(["--apply", file], print), 0, lines.join("\n"));
  assert.ok(lines[0].startsWith("apply: PINNED index=sqlite_autoindex_structure_records_2"), lines.join("\n"));
  lines.length = 0;
  assert.strictEqual(cli.main(["--remove", file], print), 0, lines.join("\n"));
  assert.strictEqual(lines[0], "remove: REMOVED index=sqlite_autoindex_structure_records_2");
  assert.strictEqual(cli.main(["--status"], () => {}), 2);
});

function fakeNormalize(entry) {
  const position = entry.position && typeof entry.position === "object" ? entry.position : {};
  return {
    structureID: Math.trunc(Number(entry.structureID)) || 0,
    typeID: Math.trunc(Number(entry.typeID)) || 0,
    ownerCorpID: Math.trunc(Number(entry.ownerCorpID || entry.ownerID)) || 1,
    state: Number.isFinite(Number(entry.state)) ? Math.trunc(Number(entry.state)) : 0,
    stateStartedAt: Number.isFinite(Number(entry.stateStartedAt)) ? Math.trunc(Number(entry.stateStartedAt)) : null,
    position: { x: Number(position.x) || 0, y: Number(position.y) || 0, z: Number(position.z) || 0 },
    jumpBridgeCapacitor: entry.jumpBridgeCapacitor || null,
    devFlags: entry.devFlags && typeof entry.devFlags === "object" ? structuredClone(entry.devFlags) : {},
  };
}

const MIRROR_ID = 1000000000777;

function storedMirror(extra = {}) {
  return fakeNormalize({
    structureID: MIRROR_ID,
    typeID: 32458,
    ownerCorpID: 98000002,
    state: 1,
    stateStartedAt: 1700000000000,
    position: { x: 1.5, y: 2, z: 3 },
    devFlags: { sovereigntyKind: "ihub", entosisCapture: null, sovereigntyMirror: true },
    ...extra,
  });
}

function mirrorUpdate(stored, overrides = {}) {
  return {
    ...stored,
    groupID: 1416,
    categoryID: 65,
    stateStartedAt: 1800000000000,
    devFlags: { sovereigntyMirror: true, entosisCapture: null, sovereigntyKind: "ihub" },
    ...overrides,
  };
}

function fakeStructureState(rows, receipts = {}) {
  const byID = new Map(rows.map((row) => [row.structureID, row]));
  const writes = [];
  const exportsObject = {
    upsertStructureRecord(record, options) {
      writes.push({ self: this, record, options });
      const next = fakeNormalize(record);
      byID.set(next.structureID, next);
      return { success: true, data: next };
    },
    getStructureByID(structureID, options) {
      assert.strictEqual(options && options.refresh, false);
      return byID.get(structureID) || null;
    },
    getStructureSelfDestructRecord: (structureID) => receipts[structureID] || null,
    _testing: { normalizeStructureRecord: fakeNormalize },
  };
  return { exportsObject, writes, byID };
}

function fakeVendor(rows, receipts) {
  const { exportsObject } = fakeStructureState(rows, receipts);
  return {
    normalize: exportsObject._testing.normalizeStructureRecord,
    getExisting: (structureID) => exportsObject.getStructureByID(structureID, { refresh: false }),
    selfDestructReceipt: exportsObject.getStructureSelfDestructRecord,
  };
}

test("mirror-plan: unchanged mirror skips, changes write with the old state start, others pass", () => {
  const stored = storedMirror();
  const vendor = fakeVendor([stored]);

  const unchanged = mirrorSkip.planMirrorUpsert(mirrorUpdate(stored), {}, vendor);
  assert.strictEqual(unchanged.action, "skip");
  assert.strictEqual(unchanged.record.stateStartedAt, 1700000000000);
  assert.ok(mirrorSkip.sameValue(unchanged.data, stored));
  assert.notStrictEqual(unchanged.data, stored);

  const moved = mirrorSkip.planMirrorUpsert(mirrorUpdate(stored, { position: { x: 9, y: 2, z: 3 } }), {}, vendor);
  assert.strictEqual(moved.action, "write");
  assert.strictEqual(moved.record.stateStartedAt, 1700000000000);
  for (const overrides of [
    { ownerCorpID: 98000003 },
    { devFlags: { sovereigntyMirror: true, entosisCapture: { campaignID: 5, progress: 0.5 }, sovereigntyKind: "ihub" } },
  ]) {
    assert.strictEqual(mirrorSkip.planMirrorUpsert(mirrorUpdate(stored, overrides), {}, vendor).action, "write");
  }

  const reinforced = mirrorUpdate(stored, { state: 2 });
  const stateChange = mirrorSkip.planMirrorUpsert(reinforced, {}, vendor);
  assert.deepStrictEqual([stateChange.action, stateChange.reason], ["pass", "stateChanged"]);
  assert.strictEqual(stateChange.record, reinforced);

  const plain = { structureID: MIRROR_ID, state: 1, devFlags: { sovereigntyMirror: "yes" } };
  assert.strictEqual(mirrorSkip.planMirrorUpsert(plain, {}, vendor).reason, "notMirror");
  assert.strictEqual(mirrorSkip.planMirrorUpsert(null, {}, vendor).reason, "notMirror");
  assert.strictEqual(mirrorSkip.planMirrorUpsert(mirrorUpdate(stored), { durable: true }, vendor).reason, "durable");
  assert.strictEqual(mirrorSkip.planMirrorUpsert(mirrorUpdate(stored, { structureID: 5 }), {}, vendor).reason, "new");
  assert.strictEqual(mirrorSkip.planMirrorUpsert(mirrorUpdate(stored, { structureID: 0 }), {}, vendor).reason, "noStructureID");

  const countdown = fakeVendor([stored], { [MIRROR_ID]: { state: "countdown" } });
  assert.strictEqual(mirrorSkip.planMirrorUpsert(mirrorUpdate(stored), {}, countdown).reason, "selfDestruct");
  const aborted = fakeVendor([stored], { [MIRROR_ID]: { state: "aborted" } });
  assert.strictEqual(mirrorSkip.planMirrorUpsert(mirrorUpdate(stored), {}, aborted).action, "skip");

  const bridge = storedMirror({ jumpBridgeCapacitor: { chargeGJ: 1, atMs: 2, etag: 0, receipts: [] } });
  const carried = mirrorSkip.planMirrorUpsert(mirrorUpdate(bridge, { jumpBridgeCapacitor: null }), {}, fakeVendor([bridge]));
  assert.strictEqual(carried.action, "skip");
  assert.notStrictEqual(carried.data.jumpBridgeCapacitor, bridge.jumpBridgeCapacitor);

  assert.ok(mirrorSkip.sameValue({ a: 1, b: undefined }, { a: 1 }));
  assert.ok(!mirrorSkip.sameValue({ a: null }, {}));
  assert.ok(!mirrorSkip.sameValue([1, 2], { 0: 1, 1: 2 }));
});

test("mirror-wrap: skip returns success without a write, other calls pass through, failures stay inside", () => {
  const stored = storedMirror();
  const { exportsObject, writes } = fakeStructureState([stored, fakeNormalize({ structureID: 42, state: 1 })]);
  const original = exportsObject.upsertStructureRecord;
  const errors = [];
  const mirror = mirrorSkip.createMirrorSkip({ logErrorFn: (message) => errors.push(message), publish: false });
  assert.deepStrictEqual(mirror.wrapExports(exportsObject), { ok: true });
  const wrapped = exportsObject.upsertStructureRecord;
  assert.notStrictEqual(wrapped, original);
  assert.strictEqual(wrapped[mirrorSkip.WRAPPED], true);

  const skipped = exportsObject.upsertStructureRecord(mirrorUpdate(stored), { emitLive: false });
  assert.strictEqual(skipped.success, true);
  assert.ok(mirrorSkip.sameValue(skipped.data, stored));
  assert.strictEqual(writes.length, 0);

  const plain = { structureID: 42, state: 1, stateStartedAt: 5 };
  const options = { emitLive: true };
  const passed = exportsObject.upsertStructureRecord(plain, options);
  assert.strictEqual(writes.length, 1);
  assert.strictEqual(writes[0].self, exportsObject);
  assert.strictEqual(writes[0].record, plain);
  assert.strictEqual(writes[0].options, options);
  assert.deepStrictEqual(passed, { success: true, data: fakeNormalize(plain) });

  exportsObject.upsertStructureRecord(mirrorUpdate(stored, { position: { x: 7, y: 7, z: 7 } }), { emitLive: false });
  assert.strictEqual(writes.length, 2);
  assert.strictEqual(writes[1].record.stateStartedAt, 1700000000000);
  assert.deepStrictEqual(writes[1].options, { emitLive: false });

  const fresh = mirrorUpdate(stored, { structureID: 5 });
  exportsObject.upsertStructureRecord(fresh, { emitLive: false });
  assert.strictEqual(writes.length, 3);
  assert.strictEqual(writes[2].record, fresh);

  exportsObject._testing.normalizeStructureRecord = () => {
    throw new Error("boom");
  };
  const fallback = mirrorUpdate(stored, { stateStartedAt: 3 });
  exportsObject.upsertStructureRecord(fallback, {});
  assert.strictEqual(writes[3].record, fallback);
  assert.deepStrictEqual({ ...mirror.stats },
    { skipped: 1, written: 1, keptStartedAt: 1, errors: 1, drift: 0, passed: 1, passReasons: { new: 1 } });
  assert.strictEqual(errors.length, 1);

  const other = mirrorSkip.createMirrorSkip({ publish: false });
  assert.deepStrictEqual(other.wrapExports(exportsObject), { ok: true });
  assert.strictEqual(exportsObject.upsertStructureRecord, wrapped);

  const partial = mirrorSkip.createMirrorSkip({ publish: false });
  assert.deepStrictEqual(partial.wrapExports({}), { ok: false, reason: "pending" });
  assert.strictEqual(partial.state.inert, false);
  const drifted = mirrorSkip.createMirrorSkip({ logErrorFn: (message) => errors.push(message), publish: false });
  const noTesting = { ...fakeStructureState([]).exportsObject, _testing: {} };
  assert.deepStrictEqual(drifted.wrapExports(noTesting), { ok: false, reason: "drift" });
  assert.strictEqual(drifted.state.inert, true);
  assert.ok(errors[1].startsWith("DRIFT structureState._testing.normalizeStructureRecord"), errors[1]);
});

test("mirror-hook: loader wraps the structure state module on load and publishes the counter", () => {
  const root = path.join(tmpRoot, "runtime");
  const storeFile = path.join(root, "server", "src", "gameStore", "sqliteStore.js");
  const stateFile = path.join(root, "server", "src", "services", "structure", "structureState.js");
  fs.mkdirSync(path.dirname(storeFile), { recursive: true });
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(storeFile, "\"use strict\";\nmodule.exports = { init() { return null; } };\n");
  fs.writeFileSync(stateFile, [
    "\"use strict\";",
    "Object.assign(module.exports, {",
    "  upsertStructureRecord: (record) => ({ success: true, data: record }),",
    "  getStructureByID: () => null,",
    "  getStructureSelfDestructRecord: () => null,",
    "  _testing: { normalizeStructureRecord: (record) => ({ ...record }) },",
    "});",
    "",
  ].join("\n"));
  const runtime = loader._testing.createRuntime({
    runtimeRoot: root,
    config: { enabled: true, pinRows: PIN_ROWS, busyTimeoutMs: 0 },
    vendorFacts: { ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, vendorVersion: "test" },
    logFn: () => {},
  });
  const mirror = mirrorSkip.createMirrorSkip();
  assert.strictEqual(globalThis[Symbol.for(mirrorSkip.STATS_SYMBOL)], mirror.stats);
  const hookState = loader._testing.installModuleHook(runtime, root, () => {}, mirror);
  try {
    const state = require(stateFile);
    assert.strictEqual(mirror.state.wrapped, true);
    assert.strictEqual(state.upsertStructureRecord[mirrorSkip.WRAPPED], true);
    assert.strictEqual(runtime.state.wrapped, false);
    require(storeFile);
    assert.strictEqual(runtime.state.wrapped, true);
  } finally {
    Module._load = hookState.previousLoad;
    delete require.cache[stateFile];
    delete require.cache[storeFile];
    delete globalThis[Symbol.for(mirrorSkip.STATS_SYMBOL)];
  }
});

test("require-memo-non-target: 10k repeated requires of a non-target never resolve, a later target still wraps", () => {
  const root = path.join(tmpRoot, "memo-runtime");
  const storeFile = path.join(root, "server", "src", "gameStore", "sqliteStore.js");
  const plainFile = path.join(root, "server", "src", "gameStore", "plain.js");
  fs.mkdirSync(path.dirname(storeFile), { recursive: true });
  fs.writeFileSync(storeFile, "\"use strict\";\nmodule.exports = { init() { return null; } };\n");
  fs.writeFileSync(plainFile, "\"use strict\";\nmodule.exports = { plain: true };\n");
  const runtime = loader._testing.createRuntime({
    runtimeRoot: root,
    config: { enabled: true, pinRows: PIN_ROWS, busyTimeoutMs: 0 },
    vendorFacts: { ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, vendorVersion: "test" },
    logFn: () => {},
  });
  const parentFile = path.join(root, "server", "src", "gameStore", "index.js");
  const parent = new Module(parentFile, null);
  parent.filename = parentFile;
  parent.paths = Module._nodeModulePaths(path.dirname(parentFile));
  parent.loaded = true;
  const savedResolve = Module._resolveFilename;
  const hookState = loader._testing.installModuleHook(runtime, root, () => {}, null);
  try {
    const first = parent.require("./plain");
    let calls = 0;
    Module._resolveFilename = function countedResolve() {
      calls += 1;
      return savedResolve.apply(this, arguments);
    };
    for (let i = 0; i < 10000; i += 1) assert.strictEqual(parent.require("./plain"), first);
    assert.strictEqual(calls, 0);
    Module._resolveFilename = savedResolve;
    assert.strictEqual(runtime.state.wrapped, false);
    parent.require("./sqliteStore");
    assert.strictEqual(runtime.state.wrapped, true);
  } finally {
    Module._load = hookState.previousLoad;
    Module._resolveFilename = savedResolve;
    delete require.cache[plainFile];
    delete require.cache[storeFile];
  }
});

test("mirror-roundtrip: a mirror record reads back from the shared store unchanged", () => {
  const db = cloneDb();
  const record = {
    structureID: MIRROR_ID, typeID: 32458, name: "Infrastructure Hub", itemName: "Infrastructure Hub", description: "",
    ownerCorpID: 98000002, ownerID: 98000002, allianceID: null, moonID: null, moonMiningBinding: null,
    solarSystemID: 30000001, constellationID: 20000001, regionID: 10000001,
    position: { x: 1.5, y: -2.25, z: 123456789.123 }, rotation: [0, 0, 0], radius: 5000,
    structureFamily: "sovereignty", structureSize: "large", state: 1, stateStartedAt: 1700000000000, stateEndsAt: 0,
    deployStartedAt: null, deployEndsAt: null, timerPausedAt: null, upkeepState: 1, hasQuantumCore: false,
    quantumCoreItemTypeID: null, reinforceWeekday: 6, reinforceHour: 22, nextReinforceWeekday: null,
    nextReinforceHour: null, nextReinforceApply: null, profileID: 1, serviceStates: {}, fuelExpiresAt: 0,
    assetSafetyMode: "enabled", destroyedAt: 0, selfDestructAt: null, selfDestructGeneration: null, wars: [],
    unanchoring: null, abandonAt: null, abandonmentWarningAbandonAt: null, abandonmentWarningRecipients: [],
    lowFuelAlertAt: null, liquidOzoneQty: 0, jumpBridgeCapacitor: null, deliveryFuelReceipts: [],
    devFlags: {
      sovereigntyMirror: true, sovereigntyKind: "ihub", sovereigntyCaptured: true,
      entosisCapture: { campaignID: 5, startedAt: 1700000000000, progress: 0.5, attackers: [98000002] },
      campaignSourceInfo: [[1, 2], [3, 4]],
    },
    accessProfile: { docking: "none", tethering: "none" },
    conditionState: { damage: 0, charge: 1, armorDamage: 0, shieldCharge: 1, incapacitated: false },
    shieldCapacity: 1000, armorHP: 1000, hullHP: 1000, capacitorCapacity: 0, maxTargetRange: 0, maxLockedTargets: 0,
    tetheringRange: 3000, tetherRepairEffectMode: null, damageCap: 0, dockable: false, published: true,
  };
  const empty = { ...record, structureID: MIRROR_ID + 1, devFlags: { ...record.devFlags, entosisCapture: null, campaignSourceInfo: null } };
  try {
    db.prepare("INSERT INTO \"structures\"(key, json) VALUES (?, jsonb(?))").run("structures", JSON.stringify([record, empty]));
    const back = JSON.parse(db.prepare("SELECT json FROM structures WHERE key = 'structures'").get().json);
    assert.ok(mirrorSkip.sameValue(back[0], record));
    assert.ok(mirrorSkip.sameValue(back[1], empty));
  } finally {
    db.close();
  }
});

test("mirror-vendor-facts: wrapped seam, its caller and the stamped state start", () => {
  const state = readVendor("src/services/structure/structureState.js");
  const exportsBlock = state.slice(state.lastIndexOf("Object.assign(module.exports, {"));
  for (const name of ["upsertStructureRecord", "getStructureByID", "getStructureSelfDestructRecord", "normalizeStructureRecord"]) {
    assert.ok(new RegExp(`\\n {2,4}${name},\\n`, "u").test(exportsBlock), `structureState exports ${name}`);
  }
  const upsertStart = state.indexOf("function upsertStructureRecord(record, options = {}) {");
  assert.ok(upsertStart >= 0, "upsertStructureRecord signature");
  const upsertBody = state.slice(upsertStart, state.indexOf("\n}\n", upsertStart));
  assert.ok(upsertBody.includes("rows[index].jumpBridgeCapacitor"), "upsert carries the stored capacitor");

  const interop = readVendor("src/services/sovereignty/sovSpaceInterop.js");
  assert.ok(interop.includes("structureState.upsertStructureRecord(mirror, {"), "mirror sync calls upsert through the module");
  assert.ok(interop.includes("sovereigntyMirror: true,"), "mirror records carry the flag");
  assert.ok(interop.includes("stateStartedAt: nowMs,"),
    "buildMirrorRecord no longer stamps the current time; check whether the mirror skip is still needed");
  const destructuring = listJs(path.join(runtimeRoot, "server", "src"))
    .filter((file) => /\{[^}]*\bupsertStructureRecord\b[^}]*\}\s*=\s*require/u.test(fs.readFileSync(file, "utf8")));
  assert.deepStrictEqual(destructuring, [], "nobody destructures upsertStructureRecord");
});

const DELTA_CACHE = {};

function deltaDependencies() {
  return [killmailSchema(), inventorySchema()];
}

function deltaDeps(extra = {}) {
  return {
    enabled: true,
    readOnly: false,
    applicationId: APPLICATION_ID,
    vendorSchemaSql: structuresSchema,
    dependencySql: deltaDependencies,
    openMemoryDb: () => new Database(":memory:"),
    cache: DELTA_CACHE,
    ...extra,
  };
}

let currentImageBuffer = null;

function currentImage() {
  if (!currentImageBuffer) {
    const db = new Database(":memory:");
    for (const table of ["killmails", "items", "structures"]) installRuntimeTable(db, table, TYPED_TABLES.get(table));
    db.pragma(`application_id = ${APPLICATION_ID}`);
    currentImageBuffer = db.serialize();
    db.close();
  }
  return currentImageBuffer;
}

function currentDb() {
  const db = new Database(currentImage());
  db.pragma("foreign_keys = ON");
  return db;
}

function currentFile(name) {
  const file = path.join(tmpRoot, name);
  fs.writeFileSync(file, currentImage());
  return file;
}

function liveTrigger(db) {
  const row = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?").get(structureDelta.TRIGGER);
  return row ? row.sql : null;
}

function replaceTrigger(db, sql) {
  db.transaction(() => {
    db.exec(`DROP TRIGGER ${structureDelta.TRIGGER}`);
    db.exec(sql);
  })();
}

// Preparing a statement on the structures view costs about 100 ms, so each connection prepares it once.
const preparedByDb = new WeakMap();

function prepared(db, sql) {
  if (!preparedByDb.has(db)) preparedByDb.set(db, new Map());
  const statements = preparedByDb.get(db);
  if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
  return statements.get(sql);
}

function saveStructures(db, json) {
  try {
    prepared(db, "INSERT INTO \"structures\"(key, json) VALUES (?, jsonb(?))").run("structures", json);
    return null;
  } catch (error) {
    return String(error.message);
  }
}

function storedProjection(db) {
  const row = prepared(db, "SELECT json FROM structures WHERE key = 'structures'").get();
  return row ? row.json : null;
}

function structureCounts(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'structure%' ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n]));
}

function countRows(db, table) {
  return db.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n;
}

function modTables(db) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'sspf%' ORDER BY name").all().map((row) => row.name);
}

function recordRowIds(db) {
  return db.prepare("SELECT ordinal, row_id FROM structure_records ORDER BY ordinal").all();
}

test("structure-delta-equivalence: every fixture step stores the rows of the vendor trigger, a bad shape fails the same way", () => {
  const vendorDb = currentDb();
  const deltaDb = currentDb();
  try {
    const installed = structureDelta.applyStructureDelta(deltaDb, deltaDeps());
    assert.strictEqual(installed.reason, "INSTALLED", JSON.stringify(installed));
    assert.strictEqual(DELTA_CACHE.structureDelta.probe.reason, "EQUAL", JSON.stringify(DELTA_CACHE.structureDelta.probe));
    for (const step of deltaFixture.steps()) {
      const before = storedProjection(vendorDb);
      const vendorError = saveStructures(vendorDb, step.json);
      const deltaError = saveStructures(deltaDb, step.json);
      assert.strictEqual(deltaError, vendorError, step.name);
      if (step.fails) {
        assert.ok(String(vendorError).includes(step.error), `${step.name}: ${vendorError}`);
        assert.strictEqual(storedProjection(vendorDb), before, step.name);
      } else {
        assert.strictEqual(vendorError, null, step.name);
      }
      assert.strictEqual(storedProjection(deltaDb), storedProjection(vendorDb), step.name);
      assert.deepStrictEqual(structureCounts(deltaDb), structureCounts(vendorDb), step.name);
      assert.strictEqual(countRows(deltaDb, structureDelta.PRINTS_TABLE), countRows(deltaDb, "structure_records"), step.name);
      assert.strictEqual(countRows(deltaDb, structureDelta.CHANGES_TABLE), 0, step.name);
    }

    const vendor = structureDelta.vendorTriggerOf(deltaDeps());
    const blind = vendor.deltaSql.replace("OR print.json IS NOT entry.value", "");
    assert.notStrictEqual(blind, vendor.deltaSql);
    const probe = structureDelta.probeEquivalence({ ...deltaDeps(), vendorTriggerSql: vendor.vendorTriggerSql, deltaSql: blind });
    assert.deepStrictEqual([probe.ok, probe.reason, probe.step], [false, "DIFFERENT", "change"], JSON.stringify(probe));
  } finally {
    vendorDb.close();
    deltaDb.close();
  }
});

test("structure-delta-incremental: unchanged records keep their rows, a change rewrites only its ordinal, shortening cascades prints", () => {
  const db = currentDb();
  try {
    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps()).reason, "INSTALLED");
    const rows = deltaFixture.records();
    saveStructures(db, JSON.stringify(rows));
    const first = recordRowIds(db);
    assert.strictEqual(first.length, rows.length);
    saveStructures(db, JSON.stringify(rows));
    assert.deepStrictEqual(recordRowIds(db), first);

    const changed = rows.slice();
    changed[3] = deltaFixture.record(3, { name: "Renamed" });
    saveStructures(db, JSON.stringify(changed));
    const after = recordRowIds(db);
    after.forEach((row, index) => {
      if (index === 3) assert.notStrictEqual(row.row_id, first[index].row_id);
      else assert.strictEqual(row.row_id, first[index].row_id, `ordinal ${index}`);
    });
    assert.strictEqual(JSON.parse(storedProjection(db))[3].name, "Renamed");

    saveStructures(db, JSON.stringify(changed.slice(0, 5)));
    assert.deepStrictEqual(recordRowIds(db), after.slice(0, 5));
    assert.strictEqual(countRows(db, structureDelta.PRINTS_TABLE), 5);
    assert.deepStrictEqual(db.pragma("foreign_key_check"), []);
  } finally {
    db.close();
  }
});

test("structure-delta-states: install, already, foreign, stale, lock, off and the offline tool", () => {
  const file = currentFile("delta-states.sqlite");
  const db = new Database(file);
  db.pragma("foreign_keys = ON");
  let other = null;
  try {
    const vendorSql = liveTrigger(db);
    const installed = structureDelta.applyStructureDelta(db, deltaDeps());
    assert.strictEqual(installed.reason, "INSTALLED", JSON.stringify(installed));
    assert.ok(Number.isFinite(installed.probeMs));
    const deltaSql = liveTrigger(db);
    assert.notStrictEqual(deltaSql, vendorSql);
    assert.strictEqual(structureDelta.classifyTrigger(deltaSql, vendorSql, deltaSql), "DELTA");
    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps()).reason, "ALREADY");
    saveStructures(db, JSON.stringify(deltaFixture.records()));

    replaceTrigger(db, deltaSql.replace(/END\s*$/u, "SELECT 1;\n    END"));
    assert.strictEqual(structureDelta.classifyTrigger(liveTrigger(db), vendorSql, deltaSql), "DELTA_STALE");
    const reinstalled = structureDelta.applyStructureDelta(db, deltaDeps());
    assert.deepStrictEqual([reinstalled.reason, reinstalled.replacedStale], ["INSTALLED", true]);
    assert.strictEqual(liveTrigger(db), deltaSql);
    assert.strictEqual(countRows(db, structureDelta.PRINTS_TABLE), 0);

    other = new Database(file);
    other.exec("BEGIN IMMEDIATE");
    db.pragma("busy_timeout = 50");
    const busy = structureDelta.applyStructureDelta(db, deltaDeps({ enabled: false }));
    other.exec("ROLLBACK");
    assert.strictEqual(busy.reason, "BUSY", JSON.stringify(busy));
    assert.strictEqual(liveTrigger(db), deltaSql);
    assert.deepStrictEqual(modTables(db), [structureDelta.CHANGES_TABLE, structureDelta.PRINTS_TABLE].sort());

    const off = structureDelta.applyStructureDelta(db, deltaDeps({ enabled: false }));
    assert.strictEqual(off.reason, "RESTORED", JSON.stringify(off));
    assert.strictEqual(liveTrigger(db), vendorSql);
    assert.deepStrictEqual(modTables(db), []);
    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps({ enabled: false })).reason, "DISABLED");

    const foreignSql = vendorSql.replace(" BEGIN\n", " BEGIN\n      SELECT 1;\n");
    assert.notStrictEqual(foreignSql, vendorSql);
    replaceTrigger(db, foreignSql);
    const drift = structureDelta.applyStructureDelta(db, deltaDeps());
    assert.deepStrictEqual([drift.ok, drift.reason], [false, "DRIFT"]);
    assert.strictEqual(liveTrigger(db), foreignSql);
    assert.deepStrictEqual(modTables(db), []);
    replaceTrigger(db, vendorSql);
    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps()).reason, "INSTALLED");
  } finally {
    if (other) other.close();
    db.close();
  }

  const lines = [];
  const print = (line) => lines.push(line);
  assert.strictEqual(cli.main(["--delta-status", file], print), 0, lines.join("\n"));
  assert.ok(lines.includes("trigger: DELTA") && lines.includes("mod tables: present"), lines.join("\n"));
  lines.length = 0;
  assert.strictEqual(cli.main(["--delta-remove", file], print), 0, lines.join("\n"));
  assert.deepStrictEqual(lines, ["delta-remove: RESTORED"]);
  lines.length = 0;
  assert.strictEqual(cli.main(["--delta-remove", file], print), 0, lines.join("\n"));
  assert.deepStrictEqual(lines, ["delta-remove: NOT_INSTALLED"]);
  lines.length = 0;
  cli.main(["--delta-status", file], print);
  assert.ok(lines.includes("trigger: VENDOR") && lines.includes("mod tables: absent"), lines.join("\n"));
  const reopened = new Database(file, { readonly: true });
  assert.ok(mirrorSkip.sameValue(JSON.parse(storedProjection(reopened)), deltaFixture.records()), "rows survive the restore");
  reopened.close();
});

function updatedStructuresSchema() {
  return structuresSchema().split(structureDelta.DELETE_ALL).join(structureDelta.DELETE_ALL.replace("DELETE FROM", "DELETE  FROM"));
}

function noTriggerSchema() {
  return "SELECT 1";
}

function deltaRuntimeErrors(file, vendorSchemaSql) {
  const errors = [];
  const runtime = loader._testing.createRuntime({
    config: { ...config.DEFAULTS, leaseGuard: false, slowWriteLogMs: 0 },
    leaseMsFn: () => 30000,
    vendorFacts: {
      ok: true, applicationId: APPLICATION_ID, vendorSchemaSql, dependencySql: deltaDependencies, vendorVersion: "test",
    },
    roleFn: () => "world",
    mainThread: true,
    logFn: () => {},
    warnFn: () => {},
    logErrorFn: (line) => errors.push(line),
  });
  let connection = null;
  const exportsObject = {
    init(target) {
      connection = new Database(target);
      connection.pragma("foreign_keys = ON");
      return connection;
    },
  };
  try {
    runtime.wrapInit(exportsObject);
    exportsObject.init(file);
    return { errors: errors.filter((line) => line.includes("structures incremental save")), state: runtime.stats.structureDelta };
  } finally {
    if (connection) connection.close();
  }
}

test("structure-delta-untransformable-vendor: off, the offline tool and on restore the EveJS trigger, the log tells what stays", () => {
  const file = currentFile("delta-untransformable.sqlite");
  const updatedDeps = (extra = {}) => deltaDeps({ vendorSchemaSql: updatedStructuresSchema, cache: {}, ...extra });
  const generated = structureDelta.vendorTriggerOf(updatedDeps());
  assert.deepStrictEqual([generated.ok, generated.detail], [false, "transform NO_DELETE_ALL"]);
  assert.ok(generated.vendorTriggerSql.includes("DELETE  FROM structure_records"), generated.vendorTriggerSql);
  const updatedSql = generated.vendorTriggerSql;
  const rows = deltaFixture.records();
  let oldVendorSql = null;
  let deltaSql = null;
  const withDb = (operation) => {
    const db = new Database(file);
    db.pragma("foreign_keys = ON");
    try {
      return operation(db);
    } finally {
      db.close();
    }
  };
  const installOld = (db) => {
    if (liveTrigger(db) !== oldVendorSql) replaceTrigger(db, oldVendorSql);
    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps()).reason, "INSTALLED");
    assert.strictEqual(liveTrigger(db), deltaSql);
  };
  const assertVendor = (db, sql) => {
    assert.strictEqual(liveTrigger(db), sql);
    assert.deepStrictEqual(modTables(db), []);
    assert.ok(mirrorSkip.sameValue(JSON.parse(storedProjection(db)), rows), "rows survive the restore");
  };

  withDb((db) => {
    oldVendorSql = liveTrigger(db);
    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps()).reason, "INSTALLED");
    deltaSql = liveTrigger(db);
    assert.strictEqual(saveStructures(db, JSON.stringify(rows)), null);

    const off = structureDelta.applyStructureDelta(db, updatedDeps({ enabled: false }));
    assert.deepStrictEqual([off.ok, off.reason], [true, "RESTORED"], JSON.stringify(off));
    assertVendor(db, updatedSql);

    installOld(db);
    const on = structureDelta.applyStructureDelta(db, updatedDeps());
    assert.deepStrictEqual([on.ok, on.reason, on.restored, on.detail], [false, "DRIFT", true, "transform NO_DELETE_ALL"], JSON.stringify(on));
    assertVendor(db, updatedSql);
    const again = structureDelta.applyStructureDelta(db, updatedDeps());
    assert.deepStrictEqual([again.reason, again.restored], ["DRIFT", undefined], JSON.stringify(again));

    installOld(db);
    const lost = structureDelta.applyStructureDelta(db, deltaDeps({ vendorSchemaSql: noTriggerSchema, cache: {} }));
    assert.deepStrictEqual([lost.reason, lost.deltaLeft], ["DRIFT", true], JSON.stringify(lost));
    assert.strictEqual(liveTrigger(db), deltaSql);
  });

  const lines = [];
  const print = (line) => lines.push(line);
  const api = (schema) => ({ Database, applicationId: APPLICATION_ID, structuresSchema: schema });
  assert.strictEqual(cli.main(["--delta-remove", file], print, api(noTriggerSchema)), 1);
  assert.deepStrictEqual(lines, ["delta-remove: DRIFT (vendor generator: generator has no structures trigger); nothing changed"]);
  lines.length = 0;
  assert.strictEqual(cli.main(["--delta-remove", file], print, api(updatedStructuresSchema)), 0, lines.join("\n"));
  assert.deepStrictEqual(lines, ["delta-remove: RESTORED"]);
  withDb((db) => {
    assertVendor(db, updatedSql);
    installOld(db);
  });

  const restored = deltaRuntimeErrors(file, updatedStructuresSchema);
  assert.deepStrictEqual(restored.errors, [
    "v1.4.2 structures incremental save DRIFT vendor trigger restored (transform NO_DELETE_ALL) - structures writes stay as vanilla",
  ]);
  assert.deepStrictEqual([restored.state.state, restored.state.restores, restored.state.drift], ["DRIFT", 1, 1]);
  withDb((db) => {
    assertVendor(db, updatedSql);
    installOld(db);
  });
  const left = deltaRuntimeErrors(file, noTriggerSchema);
  assert.strictEqual(left.errors.length, 1, left.errors.join("\n"));
  assert.ok(left.errors[0].startsWith("v1.4.2 structures incremental save DRIFT (generator has no structures trigger) - "), left.errors[0]);
  assert.ok(left.errors[0].includes("trigger stays in the database") && !left.errors[0].includes("vanilla"), left.errors[0]);
  withDb((db) => assert.strictEqual(liveTrigger(db), deltaSql));
});

test("structure-delta-self-heal: a vendor rebuild drops the prints by cascade and the next open installs again", () => {
  const vendorDb = currentDb();
  const db = currentDb();
  try {
    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps()).reason, "INSTALLED");
    const deltaSql = liveTrigger(db);
    const rows = deltaFixture.records();
    for (const target of [vendorDb, db]) saveStructures(target, JSON.stringify(rows));
    assert.strictEqual(countRows(db, structureDelta.PRINTS_TABLE), rows.length);

    replaceTrigger(db, liveTrigger(vendorDb));
    const changed = rows.slice(0, 6);
    changed[1] = deltaFixture.record(1, { name: "Rebuilt" });
    for (const target of [vendorDb, db]) saveStructures(target, JSON.stringify(changed));
    assert.strictEqual(countRows(db, structureDelta.PRINTS_TABLE), 0);

    assert.strictEqual(structureDelta.applyStructureDelta(db, deltaDeps()).reason, "INSTALLED");
    assert.strictEqual(liveTrigger(db), deltaSql);
    const grown = [...changed, deltaFixture.record(9)];
    for (const target of [vendorDb, db]) assert.strictEqual(saveStructures(target, JSON.stringify(grown)), null);
    assert.strictEqual(storedProjection(db), storedProjection(vendorDb));
    assert.deepStrictEqual(structureCounts(db), structureCounts(vendorDb));
    assert.strictEqual(countRows(db, structureDelta.PRINTS_TABLE), grown.length);
  } finally {
    vendorDb.close();
    db.close();
  }
});

test("structure-delta-vendor-facts: trigger anchors, upsert shape, foreign keys, and the planner pin treats the delta as vendor", () => {
  const memory = new Database(":memory:");
  memory.exec(structuresSchema());
  const generated = liveTrigger(memory);
  memory.close();
  assert.strictEqual(generated.split(structureDelta.DELETE_ALL).length - 1, 1, "one delete of all records");
  assert.ok(generated.split(structureDelta.EACH).length - 1 >= 1, "records are walked from the root document");
  assert.ok(generated.includes(structureDelta.ROOT), "root document expression");
  const transformed = structureDelta.transformStructuresTrigger(generated);
  assert.strictEqual(transformed.ok, true, transformed.reason);
  assert.strictEqual(structureDelta.transformStructuresTrigger(transformed.sql).reason, "NO_DELETE_ALL");
  const store = readVendor("src/gameStore/sqliteStore.js");
  assert.ok(store.includes("`INSERT INTO \"${table}\"(key, json) VALUES (?, jsonb(?))`"), "typed upsert statement");
  assert.ok(store.includes("db.pragma(\"foreign_keys = ON\");"), "writing connections enforce foreign keys");

  const file = currentFile("delta-runtime.sqlite");
  const lines = [];
  const errors = [];
  const runtime = loader._testing.createRuntime({
    config: { ...config.DEFAULTS, leaseGuard: false, slowWriteLogMs: 0 },
    leaseMsFn: () => 30000,
    vendorFacts: {
      ok: true, applicationId: APPLICATION_ID, vendorSchemaSql: structuresSchema, dependencySql: deltaDependencies, vendorVersion: "test",
    },
    roleFn: () => "world",
    mainThread: true,
    logFn: (line) => lines.push(line),
    warnFn: (line) => lines.push(line),
    logErrorFn: (line) => errors.push(line),
  });
  const opened = [];
  const exportsObject = {
    init(target) {
      const connection = new Database(target);
      connection.pragma("foreign_keys = ON");
      opened.push(connection);
      return connection;
    },
  };
  runtime.state.cache.structureDelta = DELTA_CACHE.structureDelta;
  try {
    runtime.wrapInit(exportsObject);
    exportsObject.init(file);
    exportsObject.init(file);
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(runtime.stats.vendorFixed, 2);
    assert.strictEqual(runtime.stats.structureDelta.installs, 1);
    assert.strictEqual(runtime.stats.structureDelta.state, "ALREADY");
    assert.ok(lines.some((line) => /^v1.4.2 structures incremental save INSTALLED \(probe \d+ms\)$/u.test(line)), lines.join("\n"));
    assert.ok(liveTrigger(opened[1]).includes(structureDelta.CHANGES_TABLE));
    const stat = opened[1].prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'sqlite_stat1'").get().n
      ? opened[1].prepare("SELECT count(*) AS n FROM sqlite_stat1").get().n
      : 0;
    assert.strictEqual(stat, 0);
  } finally {
    for (const connection of opened) connection.close();
  }
});

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
} catch (_error) {
  // A locked temp file on Windows is left for the OS to clean.
}

console.log(`\n${results.length}/${results.length + failed} PASS`);
if (failed > 0) process.exitCode = 1;
