"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { findCompose } = require("../config/composeKeys.test");
const { miningFleetSettingsOf } = require("../../lib/highsecLife/schema");
const { fleetActivityOf, spawnThresholdOf } = require("../../lib/highsecLife/traffic/fleetRhythm");
const esc = require("./trafficFleetEscort.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");

function facade(fn) {
  return { available: true, activityPermille: fn };
}

function fleetRun(o) {
  let draws = 0;
  const value = o.rng === undefined ? 0 : o.rng;
  const hookCalls = [];
  const feeds = o.hook ? { activityOf: (systemId, atMs) => {
    hookCalls.push([systemId, atMs]);
    return o.hook(systemId, atMs);
  } } : {};
  const h = esc.harness({ fleet: esc.F({ rhythmEnabled: o.rhythm === true, ...(o.fleet || {}) }), feeds,
    rng: () => {
      draws += 1;
      return value;
    } });
  const steps = o.steps || [0, 0];
  const seen = [];
  for (const ms of steps) {
    h.step(ms);
    seen.push(h.clock.t);
  }
  return { h, draws, hookCalls, seen, counters: h.mf().counters };
}

function summary(r) {
  const c = r.counters;
  return { draws: r.draws, spawned: c.spawned, checks: c.checks, rolledOut: c.rolledOut, calls: r.h.calls };
}

module.exports = ({ test }) => {
  test("spawn-threshold-scales-by-rhythm-and-never-exceeds-base", () => {
    assert.deepStrictEqual([spawnThresholdOf(500, null), spawnThresholdOf(500, 1000), spawnThresholdOf(500, 0),
      spawnThresholdOf(500, 401), spawnThresholdOf(500, 5000), spawnThresholdOf(500, -3)], [500, 500, 0, 200, 500, 0]);

    assert.strictEqual(fleetActivityOf(null), null);
    let fallbacks = 0;
    const sink = { fallback: () => {
      fallbacks += 1;
    } };
    assert.strictEqual(fleetActivityOf(() => null, sink)(1, 2), null);
    assert.strictEqual(fleetActivityOf(() => ({ available: false, activityPermille: () => 1000 }), sink)(1, 2), null);
    assert.strictEqual(fallbacks, 0);
    assert.strictEqual(fleetActivityOf(() => facade(() => {
      throw new Error("boom");
    }), sink)(1, 2), null);
    assert.strictEqual(fleetActivityOf(() => {
      throw new Error("boom");
    }, sink)(1, 2), null);
    assert.strictEqual(fleetActivityOf(() => facade(() => NaN), sink)(1, 2), null);
    assert.strictEqual(fallbacks, 3);
    assert.strictEqual(fleetActivityOf(() => facade(() => 742.6))(1, 2), 743);
    assert.strictEqual(fleetActivityOf(() => facade(() => 4000))(1, 2), 1000);

    let current = facade(() => 300);
    const seenArgs = [];
    const of = fleetActivityOf(() => current);
    assert.strictEqual(of(7, 9), 300);
    current = facade((systemId, atMs) => {
      seenArgs.push([systemId, atMs]);
      return 600;
    });
    assert.strictEqual(of(7, 9), 600);
    assert.deepStrictEqual(seenArgs, [[7, 9]]);
  });

  test("rhythm-off-or-missing-keeps-rolls-and-rng-draws-bit-for-bit", () => {
    const steps = [0, 0, 1000, 400000, 400000];
    const base = fleetRun({ steps });
    const offWithHook = fleetRun({ steps, hook: () => 0 });
    const onNoHook = fleetRun({ steps, rhythm: true });
    const onFull = fleetRun({ steps, rhythm: true, hook: () => 1000 });
    assert.ok(base.counters.spawned > 0);
    for (const r of [offWithHook, onNoHook, onFull]) assert.deepStrictEqual(summary(r), summary(base));
    assert.deepStrictEqual(offWithHook.hookCalls, []);
    assert.ok(onFull.hookCalls.length > 0);
    assert.strictEqual(onFull.counters.rhythmCut, 0);
    assert.strictEqual(onFull.counters.rhythmFallback, 0);
  });

  test("rhythm-cuts-spawns-at-night", () => {
    const fleet = { spawnPermille: 1000 };
    const interval = esc.F().checkIntervalMs;
    const steps = [0, interval];
    const day = fleetRun({ steps, rhythm: true, fleet, rng: 0.6, hook: () => 1000 });
    assert.strictEqual(day.counters.spawned, 1);
    assert.strictEqual(day.counters.rhythmCut, 0);

    const dusk = fleetRun({ steps, rhythm: true, fleet, rng: 0.6, hook: () => 500 });
    assert.strictEqual(dusk.counters.spawned, 0);
    assert.strictEqual(dusk.counters.rolledOut, 1);
    assert.strictEqual(dusk.counters.rhythmCut, 1);
    assert.deepStrictEqual(dusk.hookCalls, [[esc.SYS, dusk.seen[1]]]);

    const night = fleetRun({ steps, rhythm: true, fleet, rng: 0.6, hook: () => 0 });
    assert.strictEqual(night.counters.spawned, 0);
    assert.strictEqual(night.counters.rhythmCut, 1);
  });

  test("rhythm-hook-failure-falls-back-to-base-and-counts", () => {
    const fleet = { spawnPermille: 1000 };
    const interval = esc.F().checkIntervalMs;
    const steps = [0, interval];
    const thrown = fleetRun({ steps, rhythm: true, fleet, rng: 0.6, hook: () => {
      throw new Error("boom");
    } });
    const empty = fleetRun({ steps, rhythm: true, fleet, rng: 0.6, hook: () => null });
    for (const r of [thrown, empty]) {
      assert.strictEqual(r.counters.spawned, 1);
      assert.strictEqual(r.counters.rhythmFallback, 1);
      assert.strictEqual(r.counters.rhythmCut, 0);
      assert.strictEqual(r.counters.failed, 0);
    }
  });

  test("config-rhythm-enabled-default-env-compose-and-w306", () => {
    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const K = "EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_";
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    assert.strictEqual(def.config.highsecLife.traffic.miningFleet.rhythmEnabled, false);
    assert.ok(!def.warnings.some((w) => /miningFleet\.rhythmEnabled/.test(w)));
    const w306 = (extra) => resolveConfig({ modDir: MOD_DIR, env: { ...env0, ...extra } }).warnings
      .filter((w) => /miningFleet\.rhythmEnabled.*W306/.test(w));
    const on = { [`${K}RHYTHM_ENABLED`]: "1" };
    const alone = w306(on);
    assert.strictEqual(alone.length, 2, alone.join(" | "));
    assert.ok(alone.some((w) => /without highsecLife\.traffic\.miningFleet\.enabled - no effect/.test(w)));
    assert.ok(alone.some((w) => /without rhythm\.enabled - no effect/.test(w)));
    const full = resolveConfig({ modDir: MOD_DIR, env: { ...env0, ...on, [`${K}ENABLED`]: "1",
      EVEJS_LNE_RHYTHM_ENABLED: "1" } });
    assert.deepStrictEqual(full.warnings.filter((w) => /miningFleet\.rhythmEnabled.*W306/.test(w)), []);
    assert.strictEqual(full.config.highsecLife.traffic.miningFleet.rhythmEnabled, true);
    const settingsOn = miningFleetSettingsOf(full.config, undefined);
    assert.strictEqual(settingsOn.ok, true, JSON.stringify(settingsOn));
    assert.strictEqual(settingsOn.settings.rhythm, true);
    const settingsOff = miningFleetSettingsOf(def.config, undefined);
    assert.strictEqual(settingsOff.ok, true, JSON.stringify(settingsOff));
    assert.strictEqual(settingsOff.settings.rhythm, false);
    const composeFile = findCompose();
    if (!composeFile) return;
    const name = `${K}RHYTHM_ENABLED`;
    assert.ok(fs.readFileSync(composeFile, "utf8").includes(`${name}: \${${name}:-}`), "no compose line");
  });
};
