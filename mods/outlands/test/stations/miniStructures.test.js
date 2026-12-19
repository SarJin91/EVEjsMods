"use strict";

const assert = require("node:assert/strict");
const { builtInsOf } = require("../../lib/stations/builtIns");
const { loadCloneBaySeams } = require("../../lib/adapter/medicalCloneWrap");
const { createClonePolicy } = require("../../lib/lossRisk/medicalClone");
const { STATION_FREE } = require("../../lib/market/policy");
const { createServiceWorld, SERVICE_STATION, REPROCESSING, MANUFACTURING, CLONE_BAY } = require("./stationFakes");

const SORT = (a, b) => a - b;

function clonePolicyOf(world) {
  const bay = loadCloneBaySeams(world.requireGame);
  assert.equal(bay.ok, true, JSON.stringify(bay));
  return createClonePolicy(() => STATION_FREE, bay.structures);
}

module.exports = ({ test }) => {
  test("outlands shelter offers refinery, printer and clone point", () => {
    const world = createServiceWorld();
    assert.equal(world.start().ok, true);
    assert.deepEqual(Object.keys(builtInsOf(world.station())).map(Number).sort(SORT),
      [REPROCESSING, MANUFACTURING, CLONE_BAY].sort(SORT));
    assert.deepEqual(world.station().serviceStates, { 4: 1, 6: 1, 22: 1 });
    const policy = clonePolicyOf(world);
    assert.equal(policy.allows(SERVICE_STATION), true);
    assert.equal(policy.reasonOf(SERVICE_STATION), null);
  });

  test("a structure without a clone bay is not a clone point", () => {
    const world = createServiceWorld();
    world.start({ stationBuiltInCloneBay: false });
    assert.deepEqual(Object.keys(builtInsOf(world.station())).map(Number).sort(SORT),
      [REPROCESSING, MANUFACTURING].sort(SORT));
    const policy = clonePolicyOf(world);
    assert.equal(policy.allows(SERVICE_STATION), false);
    assert.equal(policy.reasonOf(SERVICE_STATION), "NO_CLONE_BAY");
  });

  test("built-in services off leave stations as they are", () => {
    const world = createServiceWorld();
    world.start();
    const station = structuredClone(world.station());
    const items = structuredClone([...world.items.values()]);
    const grants = world.calls.grants.length;
    const writes = world.calls.writes;
    assert.equal(world.start({ stationBuiltInServices: false }).reason, "DISABLED");
    assert.equal(world.calls.grants.length, grants);
    assert.equal(world.calls.writes, writes);
    assert.deepEqual(world.station(), station);
    assert.deepEqual([...world.items.values()], items);
  });
};
