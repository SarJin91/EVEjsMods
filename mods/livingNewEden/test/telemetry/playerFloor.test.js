"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { MODE } = require("../../lib/telemetry/loadGovernor");
const { createPlayerFloor, FLOOR_WINDOW_MS } = require("../../lib/telemetry/playerFloor");
const { startGovernor } = require("../../lib/telemetry/governorService");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const CONFIG = resolveConfig({ modDir: MOD_DIR }).config;

const OVERLOADED = Object.freeze({ mode: "OVERLOADED", overlay: null, p95Ms: 200 });

function floor(override = {}) {
  return createPlayerFloor({ enabled: true, perMinute: 2, maxP95Ms: 1000, ...override });
}

function fakeGovTelemetry() {
  const counters = {};
  let listener = null;
  return { counters, push: (s) => listener(s),
    getStatus: () => ({ tick: "ok" }),
    addTickListener(fn) { listener = fn; return { ok: true, remove() {} }; },
    count(name, n = 1) { counters[name] = (counters[name] || 0) + n; },
    gauge() {}, attachGovernor() {} };
}

module.exports = ({ test }) => {
  test("PF1 player floor grants perMinute items in OVERLOADED and base SHED, then FLOOR_BUDGET until the window passes", () => {
    const f = floor();
    assert.deepStrictEqual(f.admit("presence:30000145", 1000, OVERLOADED), { ok: true });
    assert.deepStrictEqual(f.admit("presence:30000146", 2000, { mode: "SHED", overlay: null, p95Ms: 700 }),
      { ok: true });
    assert.deepStrictEqual(f.admit("presence:30000145", 3000, OVERLOADED), { ok: false, reason: "FLOOR_BUDGET" });
    assert.deepStrictEqual(f.status(3000), { enabled: true, perMinute: 2, usedLastMinute: 2,
      lastGrant: { key: "presence:30000146", atMs: 2000 } });
    assert.deepStrictEqual(f.admit("presence:30000145", 1000 + FLOOR_WINDOW_MS, OVERLOADED), { ok: true });
  });

  test("PF2 player floor refusals: NOT_NEEDED, SPIKE, UNPLAYABLE, DISABLED, BAD_ARGUMENT", () => {
    const f = floor();
    for (const mode of ["NORMAL", "CONSTRAINED"]) {
      assert.deepStrictEqual(f.admit("presence:1", 0, { mode, overlay: null, p95Ms: 100 }),
        { ok: false, reason: "NOT_NEEDED" });
    }
    assert.deepStrictEqual(f.admit("presence:1", 0, { mode: "SHED", overlay: "EMERGENCY", p95Ms: 200 }),
      { ok: false, reason: "SPIKE" });
    assert.deepStrictEqual(f.admit("presence:1", 0, { mode: "SHED", overlay: null, p95Ms: 1000 }),
      { ok: false, reason: "UNPLAYABLE" });
    assert.deepStrictEqual(floor({ enabled: false }).admit("presence:1", 0, OVERLOADED),
      { ok: false, reason: "DISABLED" });
    assert.deepStrictEqual(floor({ perMinute: 0 }).admit("presence:1", 0, OVERLOADED),
      { ok: false, reason: "DISABLED" });
    assert.deepStrictEqual(f.admit("", 0, OVERLOADED), { ok: false, reason: "BAD_ARGUMENT" });
    assert.strictEqual(f.status(0).usedLastMinute, 0, "refusals use no budget");
  });

  test("PF3 governor service exposes admitsFloor, counts governor.floor.granted and refusals, reports floor status", () => {
    const config = { ...CONFIG, governor: { ...CONFIG.governor, signal: "p95" } };
    const t = fakeGovTelemetry();
    let now = 1000;
    const gov = startGovernor({ config, telemetry: t, logger: { log() {} }, now: () => now }).governor;
    assert.strictEqual(typeof gov.admitsFloor, "function");
    for (let i = 0; i < config.governor.sampleCount; i += 1) t.push({ intervalMs: 200, atMs: now + i });
    now += config.governor.sampleCount;
    assert.strictEqual(gov.evaluate(now).mode, MODE.OVERLOADED);
    assert.deepStrictEqual(gov.admitsFloor("presence:30000145"), { ok: true });
    assert.deepStrictEqual(gov.admitsFloor("presence:30000145"), { ok: true });
    assert.deepStrictEqual(gov.admitsFloor("presence:30000145"), { ok: false, reason: "FLOOR_BUDGET" });
    assert.strictEqual(t.counters["governor.floor.granted"], 2);
    assert.strictEqual(t.counters["governor.floor.refused.FLOOR_BUDGET"], 1);
    assert.strictEqual(t.counters["governor.floor.refused.SPIKE"], 0);
    const st = gov.getStatus().floor;
    assert.deepStrictEqual([st.enabled, st.perMinute, st.usedLastMinute, st.lastGrant.key],
      [true, 2, 2, "presence:30000145"]);
    gov.stop();
  });
};
