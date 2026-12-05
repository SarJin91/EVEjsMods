"use strict";

const assert = require("assert");
const path = require("path");

const { loadConfig } = require("../config");
const { createAnomalyListsPrewarm } = require("../lib/anomalyListsPrewarm");

function msClock(list) {
  let i = 0;
  return () => list[Math.min(i++, list.length - 1)];
}

function fakeCacheMgr(calls, order, options = {}) {
  class DungeonInstanceCacheMgrService {
    Handle_GetCombatAnomalyInstances(...args) {
      calls.push({ thisArg: this, args });
      if (order) order.push("handler");
      if (options.throws) throw new Error("boom");
      return { dict: true };
    }
  }
  if (options.invalidate !== false) {
    DungeonInstanceCacheMgrService._testing = {
      invalidateCache() {
        if (order) order.push("invalidate");
      },
    };
  }
  return DungeonInstanceCacheMgrService;
}

function fakeRuntimeExports(order, returned, throws = false) {
  const proto = {
    preloadStartupSolarSystems() {
      order.push("preload");
      if (throws) throw new Error("preload boom");
      return returned;
    },
  };
  return { proto, exportsValue: Object.create(proto) };
}

function register({ test, src, config, loader, createRecorder }) {
  const { createState, patchTarget, ANOMALY_PREWARM_POINTS, PREWARM_POINTS } = loader;
  const SYMBOLS = ANOMALY_PREWARM_POINTS.map((p) => p.symbol);
  const norm = (rel) => src(rel).replace(/\r\n/g, "\n");

  test("anomaly-prewarm-vendor-facts: handler without this, all buckets on first call, template view cloned once per record, invalidate hook, services before tcp", () => {
    const mgr = norm("services/dungeon/dungeonInstanceCacheMgrService.js");
    const start = mgr.indexOf("  Handle_GetCombatAnomalyInstances() {");
    assert.ok(start >= 0, "missing Handle_GetCombatAnomalyInstances()");
    const body = mgr.slice(start, mgr.indexOf("\n  }\n", start));
    assert.ok(!body.includes("this.") && !body.includes("this["), "handler uses this");
    assert.ok(body.includes('return buildGroupedEntryDict("combatAnomalies");'));
    assert.ok(/function getBuckets\(\) \{\n  ensureCacheListener\(\);\n  if \(!cachedBuckets\) \{\n    cachedBuckets = buildGroupedBuckets\(\);/.test(mgr), "lazy bucket build");
    assert.ok(mgr.includes("  for (const summary of listActiveSharedInstanceSummaries()) {\n    const hydrated = hydrateSummary(summary);"),
      "every active anomaly is hydrated");
    assert.ok(mgr.includes("const template = dungeonAuthority.getTemplateByIDReadOnly(templateID);"), "hydrate reads the read-only view");
    assert.ok(/_testing = \{[^}]*\binvalidateCache,/.test(mgr), "_testing.invalidateCache");
    assert.ok(/^module\.exports = DungeonInstanceCacheMgrService;$/m.test(mgr));
    const authority = norm("services/dungeon/dungeonAuthority.js");
    assert.ok(authority.includes("if (!readOnlyViews.has(record)) readOnlyViews.set(record, freezeDeep(clone(record)));"),
      "read-only view = deep clone + freeze on first access");
    const boot = src("../bootstrap.js").replace(/\r\n/g, "\n");
    const registerAt = boot.indexOf("    registerServices(serviceManager);");
    const tcpAt = boot.indexOf("world.tcpServer = await startTCPServer(serviceManager);");
    assert.ok(registerAt >= 0 && tcpAt > registerAt, "services registered before tcp start");
    const tcp = norm("network/tcp/index.js");
    const preloadAt = tcp.indexOf("spaceRuntime.preloadStartupSolarSystems(");
    assert.ok(preloadAt >= 0 && tcp.indexOf("server.listen(") > preloadAt, "preload before listen");
  });

  test("anomaly-prewarm-runs-once: after the original, cold and warm build, invalidate between, below the measurement", () => {
    const order = [];
    const calls = [];
    const lines = [];
    const prewarm = createAnomalyListsPrewarm({ log: (l) => lines.push(l), warn: () => assert.fail("warn"), now: msClock([10, 910.4, 920, 950]) });
    const Cls = fakeCacheMgr(calls, order);
    assert.strictEqual(prewarm.setCacheMgr({}), false);
    assert.strictEqual(prewarm.setCacheMgr(Cls), true);
    const recorder = createRecorder({ slowCallMs: 0 }, () => {});
    const { wrapProperty } = require("../lib/slowCalls");
    const name = "DungeonInstanceCacheMgrService.Handle_GetCombatAnomalyInstances";
    assert.ok(wrapProperty(Cls.prototype, "Handle_GetCombatAnomalyInstances", recorder, { name, before: () => recorder.nextCount(name) }));
    const returned = { preloaded: 1 };
    const { proto } = fakeRuntimeExports(order, returned);
    const wrapped = prewarm.wrapPreload(proto.preloadStartupSolarSystems);
    assert.ok(wrapped.__hotPathPerfAnomalyPrewarm);
    assert.strictEqual(wrapped.call(proto, {}), returned);
    assert.strictEqual(wrapped.call(proto, {}), returned);
    assert.deepStrictEqual(order, ["preload", "handler", "invalidate", "handler", "preload"]);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].thisArg, Cls.prototype);
    assert.deepStrictEqual(calls[0].args, []);
    assert.deepStrictEqual(lines, ["prewarm anomalyLists cold=900ms warm=30ms"]);
    assert.deepStrictEqual(prewarm.status(), { done: true, ok: true, coldMs: 900, warmMs: 30, reason: null });
    assert.strictEqual(recorder.counters.get(name), undefined, "pre-warm is not a client call");
    assert.deepStrictEqual(prewarm.runOnce(), { ok: false, reason: "ALREADY_DONE" });

    const lines2 = [];
    const noHook = createAnomalyListsPrewarm({ log: (l) => lines2.push(l), warn: () => assert.fail("warn"), now: msClock([0, 5]) });
    const calls2 = [];
    noHook.setCacheMgr(fakeCacheMgr(calls2, null, { invalidate: false }));
    assert.strictEqual(noHook.runOnce().ok, true);
    assert.strictEqual(calls2.length, 1);
    assert.deepStrictEqual(lines2, ["prewarm anomalyLists cold=5ms warm=-"]);
  });

  test("anomaly-prewarm-failures: handler error = WARN and startup continues; missing class = skipped; preload error = no pre-warm", () => {
    const warns = [];
    const prewarm = createAnomalyListsPrewarm({ log: () => assert.fail("log"), warn: (l) => warns.push(l), now: msClock([0, 7]) });
    prewarm.setCacheMgr(fakeCacheMgr([], null, { throws: true }));
    const returned = { ok: 1 };
    const { proto } = fakeRuntimeExports([], returned);
    assert.strictEqual(prewarm.wrapPreload(proto.preloadStartupSolarSystems).call(proto), returned);
    assert.deepStrictEqual(warns, ["prewarm anomalyLists failed after 7ms: boom"]);
    assert.strictEqual(prewarm.status().reason, "THREW");

    const warns2 = [];
    const noCls = createAnomalyListsPrewarm({ log: () => assert.fail("log"), warn: (l) => warns2.push(l) });
    const p = fakeRuntimeExports([], returned);
    assert.strictEqual(noCls.wrapPreload(p.proto.preloadStartupSolarSystems).call(p.proto), returned);
    assert.deepStrictEqual(warns2, ["prewarm anomalyLists skipped: CACHE_MGR_NOT_LOADED"]);

    const calls3 = [];
    const p3 = createAnomalyListsPrewarm({ log: () => {}, warn: () => {} });
    p3.setCacheMgr(fakeCacheMgr(calls3, null));
    const t = fakeRuntimeExports([], null, true);
    assert.throws(() => p3.wrapPreload(t.proto.preloadStartupSolarSystems).call(t.proto), /preload boom/);
    assert.strictEqual(calls3.length, 0);
    assert.strictEqual(p3.status().done, false);
  });

  test("anomaly-prewarm-loader: flag off = untouched; on = both points patched once, runs inside the index scope, next to the locations pre-warm; env", () => {
    const off = createState({ ...config, prewarmAnomalyLists: false }, createRecorder(config, () => {}));
    assert.strictEqual(off.anomalyPrewarm, null);
    for (const s of SYMBOLS) assert.ok(!off.expected.has(s), s);

    const lines = [];
    const on = createState({ ...config, prewarmAnomalyLists: true, dungeonIndex: true },
      createRecorder({ ...config, slowCallMs: 1e9 }, () => {}), { log: (l) => lines.push(l), warn: () => assert.fail("warn") });
    assert.ok(on.anomalyPrewarm && on.prewarm);
    for (const s of [...SYMBOLS, ...PREWARM_POINTS.map((p) => p.symbol)]) assert.ok(on.expected.has(s), s);
    const order = [];
    const depths = [];
    const Cls = fakeCacheMgr([], order);
    const inner = Cls.prototype.Handle_GetCombatAnomalyInstances;
    Cls.prototype.Handle_GetCombatAnomalyInstances = function Handle_GetCombatAnomalyInstances() {
      depths.push(on.index.status().depth);
      return inner.apply(this, arguments);
    };
    patchTarget("cacheMgr", Cls, on);
    class ConfigService {
      Handle_GetMultiLocationsEx() {
        order.push("locations");
        return [];
      }
    }
    patchTarget("configService", ConfigService, on);
    const rt = fakeRuntimeExports(order, { done: true });
    patchTarget("spaceRuntime", rt.exportsValue, on);
    for (const s of SYMBOLS) assert.ok(on.patched.has(s), s);
    const wrapped = rt.proto.preloadStartupSolarSystems;
    assert.ok(wrapped.__hotPathPerfAnomalyPrewarm);
    on.patched.delete("SpaceRuntime.preloadStartupSolarSystems#anomalyPrewarm");
    patchTarget("spaceRuntime", rt.exportsValue, on);
    assert.strictEqual(rt.proto.preloadStartupSolarSystems, wrapped, "a second patchTarget does not wrap again");
    assert.deepStrictEqual(rt.exportsValue.preloadStartupSolarSystems({}), { done: true });
    assert.deepStrictEqual(order, ["preload", "locations", "handler", "invalidate", "handler"]);
    assert.deepStrictEqual(depths, [1, 1], "the index scope is active during the pre-warm");
    assert.strictEqual(on.recorder.counters.get("DungeonInstanceCacheMgrService.Handle_GetCombatAnomalyInstances"), undefined);
    assert.ok(lines.some((l) => /^prewarm anomalyLists cold=\d+ms warm=\d+ms$/.test(l)), lines.join("|"));

    const missing = path.join(__dirname, "missing.json");
    assert.strictEqual(loadConfig({ env: {}, settingsPath: missing }).prewarmAnomalyLists, true);
    assert.strictEqual(loadConfig({ env: { HOTPATH_PREWARM_ANOMALY_LISTS: "0" }, settingsPath: missing }).prewarmAnomalyLists, false);
  });
}

module.exports = { register };
