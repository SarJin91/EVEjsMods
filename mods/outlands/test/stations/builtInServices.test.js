"use strict";

const assert = require("node:assert/strict");
const { GENERATION_KEY, ONLINED_KEY, specsFor } = require("../../lib/stations/builtInServices");
const { REGISTRY_KEY, builtInsOf, recordBuiltIn } = require("../../lib/stations/builtIns");
const { startStations, describeStations } = require("../../lib/stations/index");
const { createStationWorld, createServiceWorld: createWorld, SERVICE_STATION: STATION, SLOTS, REPROCESSING,
  MANUFACTURING, CLONE_BAY, STATION_TYPES } = require("./stationFakes");
const { cfg } = require("../helpers");

const RETRY_MS = 10 * 60 * 1000;

module.exports = ({ test }) => {
  test("built-in services grant reprocessing, manufacturing and clone bay online in free service slots", () => {
    const world = createWorld();
    world.addItem(35892, 164);
    const started = world.start();
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.deepEqual(world.fitted().slice(1), [[REPROCESSING, 165, true], [MANUFACTURING, 166, true],
      [CLONE_BAY, 167, true]]);
    const registry = builtInsOf(world.station());
    assert.deepEqual(Object.keys(registry).map(Number).sort((a, b) => a - b), [MANUFACTURING, CLONE_BAY, REPROCESSING]);
    assert.deepEqual(world.station().devFlags[ONLINED_KEY], registry);
    assert.deepEqual(world.station().serviceStates, { 4: 1, 6: 1, 22: 1 });
    assert.deepEqual(world.calls.sync, [STATION]);
    assert.deepEqual(world.calls.grants.map((grant) => grant[2]), [REPROCESSING, MANUFACTURING, CLONE_BAY]
      .map((typeID) => `outlands-builtin:${STATION}:${typeID}:0`));
    assert.ok(world.calls.logs.includes(`stations: built-in services on ${STATION}: reprocessing, manufacturing, clone bay`));
    assert.equal(world.timers.intervals[0].ms, RETRY_MS);
    assert.equal(world.timers.intervals[0].unrefed, true);

    const before = { grants: world.calls.grants.length, writes: world.calls.writes, sync: world.calls.sync.length };
    world.emit([]);
    assert.deepEqual({ grants: world.calls.grants.length, writes: world.calls.writes, sync: world.calls.sync.length },
      before, "second pass changes nothing");
  });

  test("built-in services resume a grant made before a restart without a second module", () => {
    const world = createWorld();
    world.start({ stationBuiltInManufacturing: false, stationBuiltInCloneBay: false }).stop();
    const [registered] = Object.values(builtInsOf(world.station()));
    world.station().devFlags = {};
    world.start({ stationBuiltInManufacturing: false, stationBuiltInCloneBay: false });
    assert.deepEqual(world.fitted(), [[REPROCESSING, 164, true]]);
    assert.deepEqual(builtInsOf(world.station()), { [REPROCESSING]: registered });
    assert.equal(world.items.size, 1);
  });

  test("a damaged station retries onlining later and a module turned offline by the player stays offline", () => {
    const world = createWorld({ structure: { damaged: true } });
    const started = world.start();
    assert.equal(world.fitted().every(([, , online]) => online === false), true);
    assert.equal(started.retries.get(STATION), RETRY_MS);
    world.timers.at = RETRY_MS - 1;
    world.timers.intervals[0].fn();
    assert.equal(world.calls.online.length, 3, "not retried before the delay");
    world.station().damaged = false;
    world.timers.at = RETRY_MS;
    world.timers.intervals[0].fn();
    assert.equal(world.fitted().every(([, , online]) => online === true), true);
    assert.equal(started.retries.has(STATION), false);

    const reprocessing = world.items.get(builtInsOf(world.station())[REPROCESSING]);
    reprocessing.moduleState = { online: false };
    const onlineCalls = world.calls.online.length;
    world.emit([]);
    world.timers.at += RETRY_MS;
    world.timers.intervals[0].fn();
    assert.equal(world.calls.online.length, onlineCalls);
    assert.equal(world.items.get(reprocessing.itemID).moduleState.online, false);
  });

  test("full service slots skip a module with one log; a missing registered module is granted again", () => {
    const world = createWorld();
    for (const flag of SLOTS.slice(0, 7)) world.addItem(35892, flag);
    world.start();
    assert.deepEqual(world.fitted().slice(7), [[REPROCESSING, 171, true]]);
    world.emit([]);
    world.emit([]);
    const noSlot = world.calls.logs.filter((line) => line.startsWith("stations: no free service slot"));
    assert.deepEqual(noSlot, [`stations: no free service slot for ${MANUFACTURING} at ${STATION}`,
      `stations: no free service slot for ${CLONE_BAY} at ${STATION}`]);

    const lost = builtInsOf(world.station())[REPROCESSING];
    world.items.delete(lost);
    world.emit([]);
    const registry = builtInsOf(world.station());
    assert.notEqual(registry[REPROCESSING], lost);
    assert.equal(world.station().devFlags[GENERATION_KEY], 1);
    assert.equal(world.calls.grants.at(-1)[2], `outlands-builtin:${STATION}:${REPROCESSING}:1`);
    assert.deepEqual(world.fitted().slice(7), [[REPROCESSING, 171, true]]);
  });

  test("built-in service switches and protection off grant nothing, existing entries stay", () => {
    assert.deepEqual(specsFor(cfg({ stationBuiltInReprocessing: false })).map((spec) => spec.typeID),
      [MANUFACTURING, CLONE_BAY]);
    const partial = createWorld();
    partial.start({ stationBuiltInReprocessing: false });
    assert.deepEqual(partial.fitted().map(([typeID]) => typeID), [MANUFACTURING, CLONE_BAY]);

    const world = createWorld();
    world.start();
    const registry = builtInsOf(world.station());
    const grants = world.calls.grants.length;
    for (const typeID of [REPROCESSING, MANUFACTURING]) world.items.delete(registry[typeID]);
    assert.deepEqual(world.start({ stationBuiltInServices: false }).reason, "DISABLED");
    assert.deepEqual(world.start({}, { ok: false, reason: "SEAM_UNAVAILABLE" }).reason, "PROTECTION_OFF");
    assert.equal(world.calls.grants.length, grants);
    assert.deepEqual(builtInsOf(world.station()), registry);
  });

  test("a station type without the fuel bonus for a module logs needs fuel once per type and service, grants go on", () => {
    const world = createWorld({ fuelGroups: [1321] });
    const started = world.start();
    const fuelLines = world.calls.logs.filter((line) => line.includes("needs fuel"));
    assert.deepEqual(fuelLines, ["reprocessing", "manufacturing"].flatMap((label) => STATION_TYPES.map((typeID) =>
      `error stations: built-in ${label} at ${typeID} needs fuel - customTypes pack outlands-stations version 3 is not loaded`)));
    assert.deepEqual(started.fuelNeeded, ["reprocessing", "manufacturing"]);
    assert.equal(world.fitted().length, 3);
    assert.match(describeStations({ ok: true, builtIns: { ok: true }, builtInServices: started }),
      /built-in services on \(reprocessing, manufacturing, clone bay\), fuel needed \(reprocessing, manufacturing\)\)$/);

    const full = createWorld();
    const fullStart = full.start();
    assert.deepEqual(fullStart.fuelNeeded, []);
    assert.equal(full.calls.logs.some((line) => line.includes("needs fuel")), false);
  });

  test("a failed registry write after a grant keeps the station on the retry list and registers the same module", () => {
    const world = createWorld({ failRegistryWrites: 1 });
    const started = world.start({ stationBuiltInManufacturing: false, stationBuiltInCloneBay: false });
    assert.equal(started.retries.get(STATION), RETRY_MS);
    assert.deepEqual(builtInsOf(world.station()), {});
    const [granted] = [...world.items.keys()];
    world.timers.at = RETRY_MS;
    world.timers.intervals[0].fn();
    assert.equal(world.items.size, 1);
    assert.deepEqual(builtInsOf(world.station()), { [REPROCESSING]: granted });
    assert.deepEqual(world.fitted(), [[REPROCESSING, 164, true]]);
    assert.equal(started.retries.has(STATION), false);
  });

  test("recordBuiltIn keeps the module already registered for the type", () => {
    const world = createWorld();
    assert.deepEqual(recordBuiltIn(STATION, REPROCESSING, 501, world.state), { ok: true });
    assert.deepEqual(recordBuiltIn(STATION, REPROCESSING, 502, world.state), { ok: false, reason: "ENTRY_EXISTS" });
    assert.deepEqual(world.station().devFlags[REGISTRY_KEY], { [REPROCESSING]: 501 });
  });

  test("station rules with built-in protection off start no built-in services and say so", () => {
    const world = createStationWorld();
    const result = startStations(world.adapter, cfg(), world.logger, () => {}, world.timers);
    assert.equal(result.builtIns.ok, false);
    assert.deepEqual(result.builtInServices, { ok: false, reason: "PROTECTION_OFF" });
    assert.ok(world.calls.logs.includes(
      "stations: built-in services off - built-in protection is off, no service modules are granted"));
    assert.match(describeStations(result),
      /^station rules: on \(built-in protection off - SEAM_UNAVAILABLE: .+, built-in services off - PROTECTION_OFF\)$/);
    assert.equal(describeStations({ ok: true, builtIns: { ok: true }, builtInServices: { ok: true,
      specs: specsFor(cfg()) } }), "station rules: on (built-in protection on, built-in services on (reprocessing, "
      + "manufacturing, clone bay))");
  });
};
