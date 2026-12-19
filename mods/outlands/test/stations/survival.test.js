"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startStations } = require("../../lib/stations/index");
const { createAbandonGuard } = require("../../lib/stations/abandonGuard");
const { STATION_FAMILY } = require("../../lib/stations/types");
const { loadConfig } = require("../../config");
const { cfg } = require("../helpers");
const F = require("./stationFakes");

const LNE_DIR = path.resolve(__dirname, "..", "..", "..", "livingNewEden");
const LNE_MACHINE = path.join(LNE_DIR, "lib", "stations", "playerSiege", "machine.js");
const LNE_SCHEMA = path.join(LNE_DIR, "lib", "stations", "playerSiege", "schema.js");
const LNE_CONFIG = path.join(LNE_DIR, "config.js");

function structure(structureID, typeID, upkeepState, extra = {}) {
  return { structureID, typeID, upkeepState, hasQuantumCore: true, ...extra };
}

module.exports = ({ test }) => {
  test("stations offices cannot be brought online on outlands types", () => {
    const world = F.createStationWorld({ structures: [structure(1, 341700, F.LOW_POWER),
      structure(2, F.ASTRAHUS, F.LOW_POWER)] });
    const started = startStations(world.adapter, cfg(), world.logger, () => {}, world.timers);
    assert.equal(started.ok, true);
    const set = world.state.setStructureServiceState;
    assert.notEqual(set, world.serviceOriginal);
    assert.deepEqual(set(1, F.OFFICES, F.ONLINE), { success: false, errorMsg: "SERVICE_NOT_AVAILABLE" });
    assert.deepEqual(world.calls.services, []);
    assert.deepEqual(set(2, F.OFFICES, F.ONLINE), { success: true });
    assert.deepEqual(set(1, F.OFFICES, F.OFFLINE), { success: true });
    assert.deepEqual(set(1, 1, F.ONLINE), { success: true });
    assert.deepEqual(world.calls.services, [[2, F.OFFICES, F.ONLINE], [1, F.OFFICES, F.OFFLINE], [1, 1, F.ONLINE]]);
    assert.equal(started.restoreServiceGuard(), true);
    assert.equal(world.state.setStructureServiceState, world.serviceOriginal);
  });

  test("stations abandon guard refreshes low power outlands stations only", () => {
    const world = F.createStationWorld({ structures: [
      structure(1, 341700, F.LOW_POWER, { hasQuantumCore: false }),
      structure(2, 341702, F.FULL_POWER),
      structure(3, F.ASTRAHUS, F.LOW_POWER, { hasQuantumCore: false }),
      structure(4, 341704, F.LOW_POWER, { destroyedAt: 1 }),
    ] });
    const settings = cfg();
    const guard = createAbandonGuard({ vendor: { ...world.state, LOW_POWER: F.LOW_POWER }, settings,
      logger: world.logger, timers: world.timers });
    assert.deepEqual(guard.sweep(), { ok: true, refreshed: 1, skipped: 1 });
    assert.deepEqual(world.calls.abandon, [[1, settings.stationAbandonHoldHours * 3600]]);
    assert.deepEqual(world.calls.cores, [[1, true]]);
    assert.ok(world.calls.logs.includes("debug stations: abandon guard refreshed 1"));

    assert.equal(guard.start(), true);
    assert.equal(world.calls.abandon.length, 2);
    const [timer] = world.timers.started;
    assert.deepEqual([timer.ms, timer.unrefed, world.timers.started.length], [360 * 60000, true, 1]);
    assert.equal(guard.start(), false);
    assert.equal(guard.stop(), true);
    assert.deepEqual(world.timers.cleared, [timer]);

    const off = F.createStationWorld({ structures: [structure(1, 341700, F.LOW_POWER, { hasQuantumCore: false })] });
    const coresOnly = createAbandonGuard({ vendor: { ...off.state, LOW_POWER: F.LOW_POWER },
      settings: cfg({ stationAbandonGuard: false }), logger: off.logger, timers: off.timers });
    assert.deepEqual(coresOnly.sweep(), { ok: true, refreshed: 0, skipped: 1 });
    assert.deepEqual([off.calls.abandon.length, off.calls.cores.length], [0, 1]);
  });

  test("stations abandon guard sets online offices of outlands stations offline", () => {
    const online = { serviceStates: { [String(F.OFFICES)]: F.ONLINE } };
    const world = F.createStationWorld({ structures: [structure(1, 341700, F.FULL_POWER, online),
      structure(2, F.ASTRAHUS, F.FULL_POWER, online), structure(3, 341702, F.FULL_POWER,
        { serviceStates: { [String(F.OFFICES)]: F.OFFLINE } })] });
    const guard = createAbandonGuard({ vendor: { ...world.state, LOW_POWER: F.LOW_POWER, OFFICES_SERVICE_ID: F.OFFICES,
      SERVICE_ONLINE: F.ONLINE, SERVICE_OFFLINE: F.OFFLINE }, settings: cfg(), logger: world.logger,
    timers: world.timers });
    guard.sweep();
    assert.deepEqual(world.calls.services, [[1, F.OFFICES, F.OFFLINE]]);
    assert.ok(world.calls.logs.includes("stations: offices set offline on 1 station(s)"));
    guard.sweep();
    assert.equal(world.calls.services.length, 1);
  });

  test("stations config refuses a hold that lets the evejs warnings start", () => {
    const none = path.join(__dirname, "none");
    const bad = loadConfig({ env: { EVEJS_OUTLANDS_STATION_ABANDON_HOLD_HOURS: "96",
      EVEJS_OUTLANDS_STATION_ABANDON_REFRESH_MINUTES: "1440", EVEJS_OUTLANDS_STATION_MINI_PER_PILOT: "2.5" },
    overrideFilePath: none });
    assert.deepEqual([bad.settings.stationAbandonHoldHours, bad.settings.stationAbandonRefreshMinutes,
      bad.settings.stationMiniPerPilot], [168, 360, 2]);
    assert.ok(bad.warnings.some((line) => line.startsWith("stationAbandonHoldHours must exceed 72 hours")));
    assert.ok(bad.warnings.includes("EVEJS_OUTLANDS_STATION_MINI_PER_PILOT must be an integer >= 0 - kept 2"));
  });

  test("stations outlands structure is a living new eden player siege target", () => {
    if (!fs.existsSync(LNE_MACHINE) || !fs.existsSync(LNE_CONFIG)) return { skip: "livingNewEden not present" };
    const { targetOf } = require(LNE_MACHINE);
    const S = require(LNE_SCHEMA);
    const source = fs.readFileSync(LNE_CONFIG, "utf8");
    const match = /key: "playerSiege\.targetFamilies", type: "string", default: "([^"]*)"/.exec(source);
    assert.ok(match, "playerSiege.targetFamilies default");
    const targetFamilies = match[1].split(",");
    const view = { state: S.V.SHIELD_VULNERABLE, destroyedAt: null, family: STATION_FAMILY, assetSafety: true };
    assert.equal(targetOf(view, { targetFamilies }), true);
    return undefined;
  });
};
