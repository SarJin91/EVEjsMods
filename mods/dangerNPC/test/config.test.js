"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { SCHEMA, loadConfig } = require("../config");

function tempModDir(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dangernpc-config-"));
  if (settings !== undefined) fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings));
  return dir;
}

module.exports = ({ test }) => {
  test("defaults match the schema", () => {
    const config = loadConfig({ modDir: tempModDir(), env: {} });
    assert.equal(config.enabled, true);
    assert.deepEqual(config.roles, { focusFire: true, tackle: true, neut: true, logistics: true });
    assert.equal(config.fits.dpsEnabled, false);
    assert.equal(config.driver.intervalMs, 2000);
    assert.equal(config.driver.sceneMissingExpireMs, 300000);
    assert.deepEqual(config.limits, { maxFleets: 32, maxMembersPerFleet: 40, maxFleetsPerPass: 16, maxOrdersPerPass: 64 });
    assert.deepEqual(config.planner, { primaryMaxRangeMeters: 150000, tackleLeashMeters: 30000, neutMinCapPermille: 100,
      logiMinNeedPermille: 50, logiFollowRangeMeters: 15000 });
    assert.deepEqual(config.strength, { horizonSec: 60, neutPermilleEach: 50, tacklePermilleEach: 25,
      maxSupportBonusPermille: 500 });
    assert.equal(config.telemetry.statsLogIntervalMs, 600000);
    assert.deepEqual(config.warnings, []);
    assert.equal(Object.keys(SCHEMA).length, 22);
  });

  test("env above range is clamped with a warning", () => {
    const config = loadConfig({ modDir: tempModDir(), env: { EVEJS_DANGERNPC_LIMITS_MAX_FLEETS: "999" } });
    assert.equal(config.limits.maxFleets, 256);
    assert.equal(config.warnings.length, 1);
    assert.match(config.warnings[0], /limits\.maxFleets: 999 outside 1-256; using 256/u);
  });

  test("env overrides settings.json which overrides defaults", () => {
    const dir = tempModDir({ roles: { tackle: false }, planner: { tackleLeashMeters: 20000 } });
    const config = loadConfig({ modDir: dir, env: { EVEJS_DANGERNPC_PLANNER_TACKLE_LEASH_METERS: "40000" } });
    assert.equal(config.roles.tackle, false);
    assert.equal(config.planner.tackleLeashMeters, 40000);
    assert.deepEqual(config.warnings, []);
  });

  test("unknown keys warn and are ignored", () => {
    const dir = tempModDir({ roles: { sniper: true } });
    const config = loadConfig({ modDir: dir, env: { EVEJS_DANGERNPC_NOT_A_KEY: "1" } });
    assert.equal(config.warnings.length, 2);
    assert.ok(config.warnings.some((line) => line.includes("unknown setting roles.sniper")));
    assert.ok(config.warnings.some((line) => line.includes("unknown key EVEJS_DANGERNPC_NOT_A_KEY")));
  });
};
