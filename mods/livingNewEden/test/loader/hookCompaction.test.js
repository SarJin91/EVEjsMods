"use strict";

const assert = require("node:assert");
const { installModuleHook } = require("../../loader");

const PARENT = { filename: "x" };

function spyHook(name, pattern, calls, run) {
  return {
    name,
    match(request) {
      calls.push(name);
      return request === pattern;
    },
    run: run || (() => {}),
  };
}

function silentLogger() {
  const errors = [];
  return { errors, debug() {}, log() {}, logError: (message) => errors.push(message) };
}

module.exports = ({ test }) => {
  test("hook-compaction: finished hook leaves the match loop, others keep their order", () => {
    const calls = [];
    const moduleApi = { _load: (request) => ({ request }) };
    const hooks = [spyHook("first", "a", calls), spyHook("second", "never", calls), spyHook("third", "never", calls)];
    const pending = installModuleHook(moduleApi, hooks, silentLogger());

    moduleApi._load("a", PARENT);
    for (let i = 0; i < 100; i += 1) moduleApi._load("b", PARENT);

    assert.strictEqual(calls.filter((n) => n === "first").length, 1);
    assert.strictEqual(calls.filter((n) => n === "second").length, 101);
    assert.strictEqual(calls.filter((n) => n === "third").length, 101);
    assert.deepStrictEqual(calls.slice(-2), ["second", "third"]);
    assert.strictEqual(pending.length, 3);
    assert.deepStrictEqual(pending.map((e) => e.done), [true, false, false]);
    assert.deepStrictEqual(pending.map((e) => e.hook.name), ["first", "second", "third"]);
  });

  test("hook-compaction: hook whose run throws leaves the match loop", () => {
    const calls = [];
    const logger = silentLogger();
    const moduleApi = { _load: (request) => ({ request }) };
    const hooks = [
      spyHook("broken", "boom", calls, () => { throw new Error("run failed"); }),
      spyHook("other", "never", calls),
    ];
    const pending = installModuleHook(moduleApi, hooks, logger);

    const result = moduleApi._load("boom", PARENT);
    for (let i = 0; i < 10; i += 1) moduleApi._load("b", PARENT);

    assert.deepStrictEqual(result, { request: "boom" });
    assert.strictEqual(calls.filter((n) => n === "broken").length, 1);
    assert.strictEqual(calls.filter((n) => n === "other").length, 11);
    assert.deepStrictEqual(pending.map((e) => e.done), [true, false]);
    assert.strictEqual(logger.errors.length, 1);
  });

  test("missed-hooks: a target compiled by an outer transform is reported once, applied hooks never", () => {
    const { reportMissedHooks, scheduleMissedHookRecheck } = require("../../loader");
    const target = "/srv/server/src/services/ship/beyonceService.js";
    const Beyonce = function BeyonceService() {};
    Beyonce.prototype.Handle_CmdWarpToStuff = function warp() {};
    const moduleApi = { _load: (request) => ({ request }), _cache: {} };
    const hooks = [
      spyHook("applied", "a", []),
      { name: "bookmarkSiteWarp", match: (request, exports) => request.includes("beyonceService")
        && typeof exports === "function" && typeof exports.prototype.Handle_CmdWarpToStuff === "function", run() {} },
      { name: "unloaded", match: (request) => request.includes("neverLoaded"), run() {} },
      { name: "throwing", match: () => { throw new Error("bad match"); }, run() {} },
    ];
    const pending = installModuleHook(moduleApi, hooks, silentLogger());
    moduleApi._load("a", PARENT);
    moduleApi._cache["/srv/a.js"] = { loaded: true, exports: { request: "a" } };
    moduleApi._cache["/srv/partial.js"] = { loaded: false, exports: {} };
    const outer = moduleApi._load;
    moduleApi._load = function outerTransform(request) {
      if (request.includes("beyonceService")) {
        moduleApi._cache[target] = { loaded: true, exports: Beyonce };
        return Beyonce;
      }
      return outer.apply(this, arguments);
    };
    moduleApi._load("./beyonceService", PARENT);
    moduleApi._load("b", PARENT);
    assert.deepStrictEqual(pending.map((e) => e.done), [true, false, false, true]);

    const lines = [];
    const ctx = { moduleApi, moduleHooks: pending, logger: { log: (m) => lines.push(m), logError: (m) => lines.push(m) } };
    const missed = reportMissedHooks(ctx);
    assert.deepStrictEqual(missed, [{ name: "bookmarkSiteWarp", filename: target }]);
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /^hook "bookmarkSiteWarp" not installed: beyonceService\.js is loaded/);
    assert.match(lines[0], /load livingNewEden after autopilotjumpzero, moonoreanomalies, soloprogressionbalance$/);
    assert.deepStrictEqual(reportMissedHooks(ctx), []);
    assert.strictEqual(lines.length, 1);

    let armed = null;
    scheduleMissedHookRecheck(ctx, (fn, ms) => { armed = { fn, ms }; return { cancel() {} }; });
    assert.strictEqual(armed.ms, 60000);
    armed.fn();
    assert.strictEqual(lines.length, 1);
  });
};
