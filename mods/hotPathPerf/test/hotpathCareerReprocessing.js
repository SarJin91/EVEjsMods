"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const { createReprocessingReceiptRetire, FINGERPRINTS: RETIRE_FP, HOOK_NAME } = require("../lib/reprocessingReceiptRetire");
const { fingerprintFunctions } = require("../lib/blueprintOwnerRead");

const COMPOSE = path.resolve(__dirname, "../../../compose.yaml");

function functionBody(text, name) {
  const lf = String(text).replace(/\r\n/g, "\n");
  const at = lf.search(new RegExp(`^function ${name}\\(`, "m"));
  assert.ok(at >= 0, name);
  const end = lf.indexOf("\n}\n", at);
  assert.ok(end > at, `${name} end`);
  return lf.slice(at, end + 2);
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function retireTree(src) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpathRR-"));
  const srcRoot = path.join(root, "server", "src");
  writeFile(path.join(srcRoot, "gameStore", "index.js"), "\"use strict\";\nconst hooks = new Map();\n" +
    "function registerShutdownHook(name, fn) { hooks.set(name, fn); return () => hooks.delete(name); }\n" +
    "function isShutdownInProgress() { return false; }\nmodule.exports = { registerShutdownHook, isShutdownInProgress, hooks };\n");
  writeFile(path.join(srcRoot, "services", "inventory", "reprocessingItemCustody.js"), "\"use strict\";\nconst calls = [];\n" +
    "const itemCustody = { retireCommittedReceipts(keys) {\n  calls.push([...keys]);\n" +
    "  return { success: true, removed: keys.length, removedReceiptKeys: keys };\n} };\n" +
    functionBody(src("services/inventory/reprocessingItemCustody.js"), "retireReceipts") + "\n" +
    "module.exports = { retireReceipts, calls };\n");
  writeFile(path.join(srcRoot, "services", "reprocessing", "reprocessingSettlementState.js"),
    src("services/reprocessing/reprocessingSettlementState.js"));
  return { root, srcRoot };
}

function withTree(tree, fn) {
  const previous = Module._load;
  try {
    return fn(tree);
  } finally {
    Module._load = previous;
    for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
    fs.rmSync(tree.root, { recursive: true, force: true });
  }
}

function register(ctx) {
  const { test, src, listJs, loader, config, SERVER_SRC } = ctx;
  const quiet = Object.fromEntries(loader.POINTS.map((p) => [p.flag, false]));
  const base = { ...config, ...quiet, prewarmLocations: false };

  test("hotpathCareerReprocessing RR1 deferral: 3 retires = 0 vendor calls and success, timer = 1 call with the union without duplicates", () => {
    const run = (flag) => withTree(retireTree(src), (tree) => {
      const lines = [];
      const timers = [];
      const state = loader.createState({ ...base, reprocessingReceiptRetireDefer: flag }, null, {
        log: (l) => lines.push(l), receiptRetireSetTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        receiptRetireClearTimer: () => {},
      });
      loader.installHook(state);
      const store = require(path.join(tree.srcRoot, "gameStore", "index.js"));
      const custody = require(path.join(tree.srcRoot, "services", "inventory", "reprocessingItemCustody.js"));
      const results = [["a", "b"], ["b", "c"], ["c", "d"]].map((keys) => custody.retireReceipts(keys));
      const before = custody.calls.length;
      if (timers.length > 0) timers[0].fn();
      return { state, lines, timers, store, custody, results, before };
    });
    const off = run(false);
    assert.strictEqual(off.state.receiptRetire, null);
    assert.strictEqual(off.before, 3, "flag off: vendor on every call");
    assert.strictEqual(off.results[0].removed, 2);
    assert.strictEqual(loader.receiptRetireStateText(off.state), "off");

    const on = run(true);
    assert.ok(on.custody.retireReceipts.__hotPathPerfReceiptRetire, "retireReceipts wrapped");
    assert.strictEqual(on.before, 0, "original 0× before the timer");
    for (const r of on.results) assert.strictEqual(r.success, true);
    assert.deepStrictEqual(on.results[1], { success: true, removed: 0, removedReceiptKeys: [], deferred: 2 });
    assert.strictEqual(on.timers.length, 1, "one timer per window");
    assert.strictEqual(on.timers[0].ms, 30000);
    assert.deepStrictEqual(on.custody.calls, [["a", "b", "c", "d"]], "1× with the union without duplicates");
    assert.deepStrictEqual(on.state.receiptRetire.flush("timer"), { success: true, keys: 0 }, "empty flush = no-op");
    assert.strictEqual(on.custody.calls.length, 1);
    assert.ok(on.store.hooks.has(HOOK_NAME), "shutdown hook registered");
    const stats = on.state.receiptRetire.takeStats();
    assert.strictEqual(stats.deferredCalls, 3);
    assert.strictEqual(stats.keys, 6);
    assert.strictEqual(stats.flushes, 1);
    assert.strictEqual(stats.flushFailures, 0);
    assert.strictEqual(stats.pending, 0);
    for (const symbol of loader.RECEIPT_RETIRE_REQUIRED) assert.ok(on.state.patched.has(symbol), symbol);
    on.state.gameSeen = true;
    assert.strictEqual(loader.checkCareerReprocessingDrift(on.state), false);
    assert.strictEqual(loader.receiptRetireStateText(on.state), "on");
    assert.ok(/^probe: passed \(2 /.test(loader.probeMessage(on.state)), loader.probeMessage(on.state));
  });

  test("hotpathCareerReprocessing RR2 limit, shutdown and failure: limit flush at once, the hook flushes the rest, exception = dropped without retry", () => {
    const lines = [];
    const timers = [];
    const hooks = new Map();
    const retire = createReprocessingReceiptRetire({
      config: { reprocessingReceiptRetireDelayMs: 1000, reprocessingReceiptRetireMaxPendingKeys: 100 },
      log: (l) => lines.push(l), setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {},
    });
    assert.strictEqual(retire.setStoreDeps({ registerShutdownHook: (name, fn) => hooks.set(name, fn), isShutdownInProgress: () => false }), true);
    const calls = [];
    let fail = false;
    const wrapped = retire.wrapRetire(function retireReceipts(keys) {
      calls.push(keys.length);
      if (fail) throw new Error("boom");
      return { success: true, removed: keys.length };
    });
    const many = Array.from({ length: 101 }, (_, i) => `k${i}`);
    assert.strictEqual(wrapped(many).success, true);
    assert.deepStrictEqual(calls, [101], "limit: flush at once");
    assert.strictEqual(retire.status().pending, 0);
    wrapped(["x", "y"]);
    assert.deepStrictEqual(calls, [101], "below the limit: deferred");
    hooks.get(HOOK_NAME)();
    assert.deepStrictEqual(calls, [101, 2], "shutdown flushes the rest");
    fail = true;
    wrapped(["z"]);
    timers[timers.length - 1]();
    assert.deepStrictEqual(calls, [101, 2, 1]);
    const stats = retire.takeStats();
    assert.strictEqual(stats.flushFailures, 1);
    assert.strictEqual(stats.pending, 0);
    assert.strictEqual(lines.filter((l) => l.startsWith("WARN reprocessingReceiptRetireDefer flush failed")).length, 1, lines.join("|"));
    assert.deepStrictEqual(retire.flush("timer"), { success: true, keys: 0 }, "no retry");
    assert.deepStrictEqual(calls, [101, 2, 1]);
    fail = false;
    wrapped("not-an-array");
    assert.deepStrictEqual(calls, [101, 2, 1, "not-an-array".length]);
  });

  test("hotpathCareerReprocessing VF vendor facts: one retire call, boot prune, fingerprints, compose", () => {
    const settlement = src("services/reprocessing/reprocessingSettlementState.js").replace(/\r\n/g, "\n");
    assert.strictEqual(settlement.split("reprocessingItemCustody.retireReceipts(").length - 1, 1, "one retire call");
    const reconcile = functionBody(settlement.replace(/^async function reconcileDurable/m, "function reconcileDurable"),
      "reconcileDurableReprocessingSettlements");
    assert.ok(reconcile.includes("pruneFinishedOperationReceipts()"), "boot prune in reconcile");
    const files = listJs(SERVER_SRC);
    const users = files.filter((f) => fs.readFileSync(f, "utf8").includes("retireReceipts"))
      .map((f) => path.relative(SERVER_SRC, f).replace(/\\/g, "/")).sort();
    assert.deepStrictEqual(users, ["services/inventory/reprocessingItemCustody.js", "services/reprocessing/reprocessingSettlementState.js"]);
    for (const f of files) assert.ok(!fs.readFileSync(f, "utf8").includes("{ retireReceipts"), f);
    assert.strictEqual(fingerprintFunctions(src("services/inventory/reprocessingItemCustody.js"), ["retireReceipts"])
      .get("retireReceipts"), RETIRE_FP.custody.retireReceipts);
    const st = fingerprintFunctions(settlement, Object.keys(RETIRE_FP.settlement));
    for (const [name, sha] of Object.entries(RETIRE_FP.settlement)) assert.strictEqual(st.get(name), sha, name);
    const compose = fs.readFileSync(COMPOSE, "utf8");
    for (const line of [
      "      HOTPATH_REPROCESSING_RECEIPT_RETIRE_DEFER: ${HOTPATH_REPROCESSING_RECEIPT_RETIRE_DEFER:-0}",
      "      HOTPATH_REPROCESSING_RECEIPT_RETIRE_DELAY_MS: ${HOTPATH_REPROCESSING_RECEIPT_RETIRE_DELAY_MS:-}",
      "      HOTPATH_REPROCESSING_RECEIPT_RETIRE_MAX_PENDING_KEYS: ${HOTPATH_REPROCESSING_RECEIPT_RETIRE_MAX_PENDING_KEYS:-}",
    ]) assert.ok(compose.includes(line), line);
  });
}

module.exports = { register };
