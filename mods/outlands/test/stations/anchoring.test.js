"use strict";

const assert = require("node:assert/strict");
const { startStations } = require("../../lib/stations/index");
const { createRuntime } = require("../../lib/runtime");
const { cfg } = require("../helpers");
const F = require("./stationFakes");

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const WINDOW = 15 * MINUTE;
const T0 = 1_800_000_000_000;
const ARMOR_REINFORCE = 111;

const VENDOR_LENGTH = { [F.ANCHOR_VULNERABLE_STATE]: WINDOW, [F.ANCHORING_STATE]: DAY,
  [F.ONLINING_VULNERABLE_STATE]: WINDOW };
const PHASES = [F.ANCHOR_VULNERABLE_STATE, F.ANCHORING_STATE, F.ONLINING_VULNERABLE_STATE];

function phase(structureID, typeID, state, startedAt = T0) {
  return { structureID, typeID, state, stateStartedAt: startedAt, stateEndsAt: startedAt + VENDOR_LENGTH[state] };
}

function anchoring(structureID, typeID, startedAt = T0) {
  return phase(structureID, typeID, F.ANCHORING_STATE, startedAt);
}

function start(world, settings = {}) {
  const result = startStations(world.adapter, cfg(settings), world.logger, () => {}, world.timers);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function enterPhase(world, structureID, state, startedAt) {
  const structure = world.structures.find((entry) => entry.structureID === structureID);
  Object.assign(structure, { state, stateStartedAt: startedAt, stateEndsAt: startedAt + VENDOR_LENGTH[state] });
  world.emitChange();
  world.timers.runDeferred();
  return structure;
}

function deployToOnline(world, structureID, deployedAt) {
  const lengths = [];
  let at = deployedAt;
  for (const state of PHASES) {
    const structure = enterPhase(world, structureID, state, at);
    assert.equal(structure.state, state);
    assert.equal(structure.stateStartedAt, at);
    lengths.push(structure.stateEndsAt - at);
    at = structure.stateEndsAt;
  }
  return { lengths, total: at - deployedAt };
}

module.exports = ({ test }) => {
  test("stations deployment to online of every outlands size lasts the configured minutes", () => {
    for (const minutes of [15, 30]) {
      const world = F.createStationWorld();
      start(world, minutes === 15 ? {} : { stationAnchoringMinutes: minutes });
      const deploy = world.deployExports.deployStructureFromInventoryItem;
      for (const [index, typeID] of [341700, 341702, 341704].entries()) {
        world.items[1].typeID = typeID;
        const { data } = deploy(F.session(), 1, {});
        const { lengths, total } = deployToOnline(world, data.structureID, T0 + index * MINUTE);
        assert.equal(total, minutes * MINUTE, `${typeID} at ${minutes} min`);
        assert.deepEqual(lengths, [1, 1, 1].map(() => (minutes / 3) * MINUTE), `${typeID} phases at ${minutes} min`);
      }
      world.emitChange();
      world.timers.runDeferred();
      assert.equal(world.calls.states.length, 9);
    }

    const long = F.createStationWorld();
    start(long, { stationAnchoringMinutes: 120 });
    const { data } = long.deployExports.deployStructureFromInventoryItem(F.session(), 1, {});
    const { lengths, total } = deployToOnline(long, data.structureID, T0);
    assert.deepEqual({ lengths, total }, { lengths: [WINDOW, 90 * MINUTE, WINDOW], total: 120 * MINUTE });
  });

  test("stations anchoring restart in every phase shortens the phase", () => {
    const booted = F.createStationWorld({ structures: PHASES.map((state, index) => phase(5 + index, 341702, state)) });
    start(booted);
    assert.deepEqual(booted.structures.map((s) => s.stateEndsAt - s.stateStartedAt), [5, 5, 5].map((m) => m * MINUTE));
    assert.deepEqual(booted.structures.map((s) => s.stateStartedAt), [T0, T0, T0]);
  });

  test("stations anchoring leaves other structures and other timers to evejs", () => {
    const reinforced = { ...anchoring(3, 341700), state: ARMOR_REINFORCE, unanchoring: T0 + DAY };
    const held = { ...phase(6, 341700, F.ANCHOR_VULNERABLE_STATE), stateEndsAt: T0 + 5 * MINUTE + 10_000 };
    const world = F.createStationWorld({ typeID: F.ASTRAHUS,
      structures: [anchoring(2, F.ASTRAHUS), reinforced, { ...anchoring(4, 341704), destroyedAt: T0 }, held,
        phase(7, F.ASTRAHUS, F.ONLINING_VULNERABLE_STATE)] });
    start(world);
    const { data } = world.deployExports.deployStructureFromInventoryItem(F.session(), 1, {});
    for (const state of PHASES) enterPhase(world, data.structureID, state, T0);
    world.emitChange();
    world.timers.runDeferred();
    assert.deepEqual(world.calls.states, []);
    assert.equal(world.structures.find((s) => s.structureID === 2).stateEndsAt, T0 + DAY);
    const { state, stateStartedAt, stateEndsAt, unanchoring } = world.structures.find((s) => s.structureID === 3);
    assert.deepEqual({ state, stateStartedAt, stateEndsAt, unanchoring },
      { state: ARMOR_REINFORCE, stateStartedAt: T0, stateEndsAt: T0 + DAY, unanchoring: T0 + DAY });
    assert.equal(world.structures.find((s) => s.structureID === 4).stateEndsAt, T0 + DAY);
    assert.equal(world.structures.find((s) => s.structureID === 6).stateEndsAt, T0 + 5 * MINUTE + 10_000);
    assert.equal(world.structures.find((s) => s.structureID === 7).stateEndsAt, T0 + WINDOW);

    const failing = F.createStationWorld({ setStateFails: "WRITE_FAILED" });
    start(failing);
    const deployed = failing.deployExports.deployStructureFromInventoryItem(F.session(), 1, {});
    const kept = enterPhase(failing, deployed.data.structureID, F.ANCHORING_STATE, T0);
    assert.equal(kept.stateEndsAt, T0 + DAY);
    const failLine = `stations: anchoring of ${deployed.data.structureID} keeps the EveJS time - WRITE_FAILED`;
    for (let change = 0; change < 3; change += 1) {
      failing.emitChange();
      failing.timers.runDeferred();
    }
    assert.equal(failing.calls.states.length, 1);
    assert.equal(failing.calls.logs.filter((line) => line.includes(failLine)).length, 1);
    Object.assign(kept, { state: ARMOR_REINFORCE });
    failing.emitChange();
    enterPhase(failing, deployed.data.structureID, F.ANCHORING_STATE, T0 + DAY);
    assert.equal(failing.calls.states.length, 2);
    enterPhase(failing, deployed.data.structureID, F.ONLINING_VULNERABLE_STATE, T0 + 2 * DAY);
    assert.equal(failing.calls.states.length, 3);
    assert.equal(kept.stateEndsAt, T0 + 2 * DAY + WINDOW);
  });

  test("stations anchoring write notifies listeners once and causes no second write", () => {
    const world = F.createStationWorld();
    start(world);
    const notified = [];
    world.listeners.add((payload) => notified.push(payload.nextRows.length));
    const { data } = world.deployExports.deployStructureFromInventoryItem(F.session(), 1, {});
    const structure = enterPhase(world, data.structureID, F.ANCHORING_STATE, T0);
    world.timers.runDeferred();
    assert.equal(structure.stateEndsAt, T0 + 5 * MINUTE);
    assert.equal(world.calls.states.length, 1);
    assert.equal(notified.length, 2);
  });

  test("stations anchoring untouched when stations are disabled", () => {
    const world = F.createStationWorld({ structures: [anchoring(5, 341700)] });
    const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false }),
      logger: world.logger, timers: world.timers });
    runtime.start({ runProbe: () => ({ passed: true, problems: [], pillars: {} }), moduleCount: 1,
      requireGame: world.requireGame, pillarState: () => "ok" });
    world.emitChange();
    world.timers.runDeferred();
    assert.equal(world.listeners.size, 0);
    assert.equal(world.structures[0].stateEndsAt, T0 + DAY);
  });
};
