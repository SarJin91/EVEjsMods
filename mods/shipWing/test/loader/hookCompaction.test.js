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
};
