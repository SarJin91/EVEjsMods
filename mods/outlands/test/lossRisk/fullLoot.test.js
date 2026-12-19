"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { FULL_LOOT, withFullDrop } = require("../../lib/lossRisk/fullLoot");
const { MODULE, PARENT, createFullLootHook, wrapModuleResolve,
  describeFullLoot } = require("../../lib/adapter/fullLootHook");
const { createRuntime } = require("../../lib/runtime");
const { buildHooks, installModuleHook, install } = require("../../loader");
const { cfg } = require("../helpers");

const RESOLVER_REQUEST = "../services/killmail/deathOutcomeResolver";
const DEATH_PARENT = Object.freeze({ filename: path.resolve("/srv/server/src/space/shipDestruction.js") });
const STRUCTURE_PARENT = Object.freeze({
  filename: path.resolve("/srv/server/src/services/structure/structureDestructionLootState.js") });
const QUIET_SETTINGS = Object.freeze({ industrySpeedOverride: "off", stationsEnabled: false, gateTollEnabled: false,
  empireMarketEnabled: false, sellTypeGuardEnabled: false, fogOfWarEnabled: false,
  iceAnomaliesEnabled: false, repairCostEnabled: false, insuranceBlockEnabled: false });
const SHIP_ID = 1000000321;
const ON_LINE = "full loot: on (player ship wrecks keep all modules and cargo)";

function capture() {
  const lines = [];
  return { lines, logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug: () => {} } };
}

function fakeResolver() {
  const calls = [];
  const record = (name) => function vendorDeathOutcome(locationID, options) {
    calls.push({ name, locationID, options });
    return { success: true, name };
  };
  const exportsObject = {
    prepareLocationDeathOutcome: record("prepare"),
    resolveLocationDeathOutcome: record("resolve"),
    applyPreparedLocationDeathOutcome: () => "applied",
    resolveStackDropCounts: () => "counts",
  };
  return { calls, exportsObject, originals: { ...exportsObject } };
}

function loadThroughHook(resolver, settings) {
  const ctx = { settings: cfg(settings), logger: capture().logger,
    moduleApi: { _cache: {}, _load: () => resolver.exportsObject } };
  const hooks = buildHooks(ctx).filter((hook) => hook.name === "fullLoot");
  installModuleHook(ctx.moduleApi, hooks, capture().logger);
  return { ctx, hooks, load: (parent) => ctx.moduleApi._load(RESOLVER_REQUEST, parent) };
}

module.exports = ({ test }) => {
  test("full loot adds forceAllDropped unless everything is destroyed", () => {
    const seen = [];
    const wrapped = withFullDrop((locationID, options) => {
      seen.push({ locationID, options });
      return "result";
    });
    assert.equal(wrapped[FULL_LOOT], true);
    assert.equal(wrapped(SHIP_ID), "result");
    assert.deepEqual(seen[0], { locationID: SHIP_ID, options: { forceAllDropped: true } });
    const options = Object.freeze({ seed: "ship:1", rootLootLocationID: 77 });
    wrapped(SHIP_ID, options);
    assert.deepEqual(seen[1].options, { seed: "ship:1", rootLootLocationID: 77, forceAllDropped: true });
    assert.deepEqual(options, { seed: "ship:1", rootLootLocationID: 77 });
    const destroyed = { forceAllDestroyed: true, seed: "pod:1" };
    wrapped(SHIP_ID, destroyed);
    assert.equal(seen[2].options, destroyed);
    assert.deepEqual(destroyed, { forceAllDestroyed: true, seed: "pod:1" });
  });

  test("full loot view only for ship destruction, original for other parents", () => {
    const resolver = fakeResolver();
    const { ctx, hooks, load } = loadThroughHook(resolver, {});
    assert.equal(hooks.length, 1);
    assert.ok(PARENT.test(DEATH_PARENT.filename));
    const other = load(STRUCTURE_PARENT);
    assert.equal(other, resolver.exportsObject);
    const view = load(DEATH_PARENT);
    assert.notEqual(view, resolver.exportsObject);
    assert.equal(Object.getPrototypeOf(view), resolver.exportsObject);
    assert.deepEqual(ctx.fullLoot.state(), { applied: true, reason: null });
    view.prepareLocationDeathOutcome(SHIP_ID, { seed: "k", forceAllDestroyed: false });
    view.resolveLocationDeathOutcome(SHIP_ID, { seed: "s", rootLootLocationID: 5 });
    view.resolveLocationDeathOutcome(SHIP_ID, { seed: "p", forceAllDestroyed: true });
    assert.deepEqual(resolver.calls.map((call) => [call.name, call.options]), [
      ["prepare", { seed: "k", forceAllDestroyed: false, forceAllDropped: true }],
      ["resolve", { seed: "s", rootLootLocationID: 5, forceAllDropped: true }],
      ["resolve", { seed: "p", forceAllDestroyed: true }],
    ]);
    assert.equal(view.applyPreparedLocationDeathOutcome(), "applied");
    assert.equal(view.resolveStackDropCounts(), "counts");
    assert.deepEqual(resolver.exportsObject, resolver.originals);
    assert.equal(ctx.fullLoot.release(), true);
    view.resolveLocationDeathOutcome(SHIP_ID, { seed: "r" });
    assert.deepEqual(resolver.calls[3].options, { seed: "r" });
    assert.deepEqual(ctx.fullLoot.state(), { applied: false, reason: "RELEASED" });

    const broken = { resolveLocationDeathOutcome: () => null };
    const hook = createFullLootHook();
    assert.equal(hook.replace(broken), broken);
    assert.deepEqual(hook.state(), { applied: false, reason: "EXPORT_MISSING" });
  });

  test("full loot off, first load missed and boot failure", () => {
    assert.equal(loadThroughHook(fakeResolver(), { fullLootEnabled: false }).hooks.length, 0);
    const cachedFile = path.resolve("/srv/server/src/space/shipDestruction.js");
    const cached = { settings: cfg(), logger: capture().logger, moduleApi: { _cache: { [cachedFile]: {} } } };
    assert.equal(buildHooks(cached).some((hook) => hook.name === "fullLoot"), false);
    assert.deepEqual(cached.fullLoot.state(), { applied: false, reason: "FIRST_LOAD_MISSED" });
    assert.equal(describeFullLoot({ ok: false, reason: cached.fullLoot.state().reason }),
      "full loot: off - FIRST_LOAD_MISSED");

    const resolver = fakeResolver();
    const exportsBy = { [RESOLVER_REQUEST]: resolver.exportsObject, "../server/bootstrap": { bootWorld: () => null } };
    const moduleApi = { _cache: {}, _load: (request) => exportsBy[request] };
    const { lines, logger } = capture();
    assert.equal(install({ env: {}, logger, isMainThread: true, globalObj: {}, moduleApi,
      settings: cfg(QUIET_SETTINGS) }).ok, true);
    const view = moduleApi._load(RESOLVER_REQUEST, DEATH_PARENT);
    moduleApi._load("../server/bootstrap", { filename: "/srv/server/index.js" }).bootWorld();
    assert.ok(lines.includes("boot: not starting - boot_not_promise"));
    view.resolveLocationDeathOutcome(SHIP_ID, { seed: "s" });
    assert.deepEqual(resolver.calls[0].options, { seed: "s" });
  });

  test("full loot wraps the module export once and restores it", () => {
    const resolver = fakeResolver();
    const original = resolver.exportsObject.resolveLocationDeathOutcome;
    const wrapped = wrapModuleResolve(resolver.exportsObject);
    assert.equal(wrapped.ok, true);
    resolver.exportsObject.resolveLocationDeathOutcome(SHIP_ID, { rootLootLocationID: 9 });
    assert.deepEqual(resolver.calls[0].options, { rootLootLocationID: 9, forceAllDropped: true });
    assert.deepEqual(wrapModuleResolve(resolver.exportsObject), { ok: false, reason: "already_wrapped" });
    wrapped.restore();
    assert.equal(resolver.exportsObject.resolveLocationDeathOutcome, original);
    assert.deepEqual(wrapModuleResolve({}), { ok: false, reason: "EXPORT_MISSING" });
  });

  test("full loot pillar at start: on, probe drift, no hook and disabled", () => {
    const startWith = (resolver, hook, settings, pillarState) => {
      const run = capture();
      const runtime = createRuntime({ settings: cfg({ ...QUIET_SETTINGS, ...settings }), logger: run.logger,
        fullLoot: () => hook });
      runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1, pillarState,
        requireGame: (relPath) => (relPath === MODULE ? { ok: true, exports: resolver.exportsObject }
          : { ok: false, reason: "file_not_found" }) });
      return { runtime, lines: run.lines.filter((line) => line.startsWith("full loot")) };
    };

    const live = fakeResolver();
    const liveHook = loadThroughHook(live, {});
    const liveView = liveHook.load(DEATH_PARENT);
    const on = startWith(live, liveHook.ctx.fullLoot, {}, () => "ok");
    assert.deepEqual(on.lines, [ON_LINE]);
    live.exportsObject.resolveLocationDeathOutcome(SHIP_ID, {});
    liveView.resolveLocationDeathOutcome(SHIP_ID, {});
    assert.deepEqual(live.calls.map((call) => call.options), [{ forceAllDropped: true }, { forceAllDropped: true }]);
    on.runtime.fullLoot.restore();
    assert.equal(live.exportsObject.resolveLocationDeathOutcome, live.originals.resolveLocationDeathOutcome);

    const drifted = fakeResolver();
    const driftHook = loadThroughHook(drifted, {});
    const driftView = driftHook.load(DEATH_PARENT);
    const drift = startWith(drifted, driftHook.ctx.fullLoot, {},
      (pillar) => (pillar === "fullLoot" ? "drift" : "ok"));
    assert.deepEqual(drift.lines, ["full loot: off - SEAM_UNAVAILABLE: probe"]);
    driftView.resolveLocationDeathOutcome(SHIP_ID, {});
    assert.deepEqual(drifted.calls[0].options, {});
    assert.equal(drifted.exportsObject.resolveLocationDeathOutcome, drifted.originals.resolveLocationDeathOutcome);

    const unloaded = fakeResolver();
    const idle = startWith(unloaded, createFullLootHook(), {}, () => "ok");
    assert.deepEqual(idle.lines, ["full loot: off - NOT_LOADED"]);
    assert.equal(unloaded.exportsObject.resolveLocationDeathOutcome, unloaded.originals.resolveLocationDeathOutcome);

    const disabled = startWith(fakeResolver(), null, { fullLootEnabled: false }, () => "ok");
    assert.deepEqual(disabled.lines, ["full loot: off - DISABLED"]);
  });
};
