"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const { createTimeline, MARKER } = require("../lib/bootTimeline");

function fakeStoreTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-boottl-"));
  const dir = path.join(root, "server", "src", "gameStore");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "sqliteStore.js"), "\"use strict\";\nconst calls = [];\n" +
    "function init(file) { calls.push(`init:${file}`); return { open: true }; }\nmodule.exports = { init, calls };\n");
  fs.writeFileSync(path.join(dir, "persistenceWorker.js"), "\"use strict\";\nconst sqliteStore = require(\"./sqliteStore\");\n" +
    "const controller = {\n  acquireOwner(file) { sqliteStore.calls.push(`acquire:${file}`); return { epoch: 1 }; },\n" +
    "  startOwnerLease(file) { sqliteStore.calls.push(`lease:${file}`); return { epoch: 1 }; },\n" +
    "  recover(file) { sqliteStore.calls.push(`recover:${file}`); return []; },\n};\n" +
    "module.exports = { acquireOwner: controller.acquireOwner, startOwnerLease: controller.startOwnerLease, recover: controller.recover };\n");
  fs.writeFileSync(path.join(dir, "index.js"), "\"use strict\";\nconst sqliteStore = require(\"./sqliteStore\");\n" +
    "const persistenceWorker = require(\"./persistenceWorker\");\n" +
    "function ensureSqliteReady() {\n  sqliteStore.init(\"db\");\n  persistenceWorker.acquireOwner(\"db\");\n" +
    "  persistenceWorker.startOwnerLease(\"db\");\n  persistenceWorker.recover(\"db\");\n}\n" +
    "function preloadAll() { ensureSqliteReady(); return \"loaded\"; }\nmodule.exports = { ensureSqliteReady, preloadAll };\n");
  return { root, dir };
}

function withStoreTree(fn) {
  const tree = fakeStoreTree();
  const previous = Module._load;
  try {
    return fn(tree);
  } finally {
    Module._load = previous;
    for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
    fs.rmSync(tree.root, { recursive: true, force: true });
  }
}

function register({ test, src, loader }) {
  test("boot-timeline-marks: phases, the first span only, loaders up to the first phase, unaccounted = total minus the union", () => {
    let t = 0;
    const tl = createTimeline({ now: () => t });
    t = 2;
    const open = tl.span("sqliteOpen", () => { t = 4; return "ok"; });
    assert.strictEqual(open(), "ok");
    t = 4.5;
    assert.strictEqual(open(), "ok");
    t = 5;
    assert.strictEqual(tl.mark("authorityStart"), true);
    t = 25;
    tl.mark("authorityEnd");
    t = 26;
    assert.strictEqual(tl.mark("authorityStart"), false, "first mark wins");
    t = 30;
    tl.span("preload", () => { t = 60; })();
    t = 70;
    tl.mark("owners");
    t = 100;
    tl.mark("after_owners");
    t = 110;
    assert.strictEqual(tl.line(), "bootTimeline loadersS=5.0 sqliteOpenS=2.0 leaseS=- recoverS=- authorityS=20.0 preloadS=30.0" +
      " ownersS=30.0 totalS=110.0 unaccountedS=25.0");
    tl.reset();
    assert.strictEqual(tl.line(), "bootTimeline loadersS=110.0 sqliteOpenS=- leaseS=- recoverS=- authorityS=- preloadS=-" +
      " ownersS=- totalS=110.0 unaccountedS=0.0");
  });

  test("boot-timeline-throw: a throwing span rethrows, keeps this and name, and is still recorded once", () => {
    let t = 1;
    const tl = createTimeline({ now: () => t });
    const self = { tag: "store" };
    function recover() {
      assert.strictEqual(this, self);
      t += 2;
      throw new Error("boom");
    }
    const wrapped = tl.span("recover", recover);
    assert.strictEqual(wrapped.name, "recover");
    assert.strictEqual(wrapped[MARKER], recover);
    assert.strictEqual(tl.span("recover", wrapped), wrapped, "no double wrap");
    assert.throws(() => wrapped.call(self), /boom/);
    assert.throws(() => wrapped.call(self), /boom/);
    assert.strictEqual(tl.snapshot().recoverS, 2);
  });

  test("boot-timeline-vendor-facts: gameStore opens, leases and recovers through module fields in that order; preloadAll through the module", () => {
    const index = src("gameStore/index.js").replace(/\r\n/g, "\n");
    assert.ok(index.includes("const sqliteStore = require(\"./sqliteStore\");"));
    assert.ok(index.includes("const persistenceWorker = require(\"./persistenceWorker\");"));
    assert.ok(index.includes("function ensureSqliteReady() {\n  openSqliteForProcessRole();\n  if (!OWNS_PERSISTENCE) return;\n" +
      "  acquirePersistenceOwner();\n  recoverPersistenceOwnerOperations();\n}"), "open -> acquire -> recover");
    const open = index.slice(index.indexOf("function openSqliteForProcessRole() {"));
    assert.ok(open.indexOf("sqliteStore.init(SQLITE_DB_PATH, { readOnly });") > 0);
    const acquire = index.slice(index.indexOf("function acquirePersistenceOwner(options = {}) {"));
    const acquireAt = acquire.indexOf("persistenceOwnerFence = persistenceWorker.acquireOwner(");
    assert.ok(acquireAt > 0 && acquire.indexOf("persistenceOwnerFence = persistenceWorker.startOwnerLease(") > acquireAt);
    const recover = index.slice(index.indexOf("function recoverPersistenceOwnerOperations() {"));
    assert.ok(recover.indexOf("recovered = persistenceWorker.recover(SQLITE_DB_PATH);") > 0);
    assert.ok(/\nmodule\.exports = \{\n[\s\S]*\n {2}preloadAll,\n/.test(index));
    assert.ok(/\nmodule\.exports = \{\n {2}init,\n/.test(src("gameStore/sqliteStore.js").replace(/\r\n/g, "\n")));
    const worker = src("gameStore/persistenceWorker.js").replace(/\r\n/g, "\n");
    for (const name of ["acquireOwner", "startOwnerLease", "recover"]) {
      assert.ok(worker.includes(`\n  ${name}: controller.${name},\n`), name);
    }
    assert.ok(src("../bootstrap.js").includes("database.preloadAll();"));
  });

  test("boot-timeline-hook: flag off keeps the vendor exports; flag on times the first open, lease, recover and preload, one line at after_owners", () => {
    withStoreTree((tree) => {
      const before = Module._load;
      assert.strictEqual(loader.installBootTimelineHook({ bootTimeline: false }, { cache: {} }), null);
      assert.strictEqual(Module._load, before);
      const store = require(path.join(tree.dir, "index.js"));
      const sqlite = require(path.join(tree.dir, "sqliteStore.js"));
      const worker = require(path.join(tree.dir, "persistenceWorker.js"));
      for (const fn of [store.preloadAll, sqlite.init, worker.acquireOwner, worker.startOwnerLease, worker.recover]) {
        assert.strictEqual(fn[MARKER], undefined, fn.name);
      }
    });
    withStoreTree((tree) => {
      let t = 0;
      const lines = [];
      const handle = loader.installBootTimelineHook({ bootTimeline: true }, { cache: {}, log: (l) => lines.push(l), now: () => ++t });
      const store = require(path.join(tree.dir, "index.js"));
      const sqlite = require(path.join(tree.dir, "sqliteStore.js"));
      assert.strictEqual(store.preloadAll(), "loaded");
      assert.strictEqual(store.preloadAll(), "loaded");
      assert.deepStrictEqual(sqlite.calls.slice(0, 4), ["init:db", "acquire:db", "lease:db", "recover:db"]);
      handle.onPhase("owners");
      handle.onPhase("after_owners");
      handle.onPhase("after_owners");
      assert.deepStrictEqual(lines, ["bootTimeline loadersS=1.0 sqliteOpenS=1.0 leaseS=2.0 recoverS=1.0 authorityS=- preloadS=9.0" +
        " ownersS=1.0 totalS=13.0 unaccountedS=2.0"]);
    });
  });
}

module.exports = { register };
