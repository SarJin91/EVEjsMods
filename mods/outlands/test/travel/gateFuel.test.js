"use strict";

const assert = require("node:assert/strict");
const { quoteGateFuel, pickFuel, fuelRefusalText } = require("../../lib/travel/gateFuel");
const { installGateTravel, MODULES } = require("../../lib/adapter/gateTravelWrap");
const { createRuntime } = require("../../lib/runtime");
const { cfg, manualTimers } = require("../helpers");

const SOURCE_SYSTEM = 30000142;
const DESTINATION_SYSTEM = 30000144;
const CHAR_ID = 90000001;
const SHIP_ID = 1000000777;
const GATE_ID = 50001248;
const HELIUM = 16274;
const OXYGEN = 17887;
const NITROGEN = 17888;
const HYDROGEN = 17889;
const VENTURE = 32880;
const SHUTTLE = 11129;
const CORVETTE = 588;
const CAPSULE = 670;
const ENTRY_TYPE = 140;
const TYPES = new Map([
  [VENTURE, { typeID: VENTURE, groupID: 1283, mass: 1200000 }],
  [SHUTTLE, { typeID: SHUTTLE, groupID: 31, mass: 1600000 }],
  [CORVETTE, { typeID: CORVETTE, groupID: 237, mass: 1148000 }],
  [HELIUM, { typeID: HELIUM, groupID: 423, name: "Helium Isotopes" }],
  [OXYGEN, { typeID: OXYGEN, groupID: 423, name: "Oxygen Isotopes" }],
  [NITROGEN, { typeID: NITROGEN, groupID: 423, name: "Nitrogen Isotopes" }],
  [HYDROGEN, { typeID: HYDROGEN, groupID: 423, name: "Hydrogen Isotopes" }],
]);
const NO_FUEL_TEXT = "Stargate jump needs 3 isotopes (Helium, Oxygen, Nitrogen or Hydrogen Isotopes) in the fuel bay "
  + "or cargo hold. You have 0.";

function fakeBeyonce(outcome) {
  const calls = [];
  class BeyonceService {
    Handle_CmdStargateJump(args, session) {
      calls.push(args);
      if (outcome === "throw") throw new Error("TOO_FAR_FROM_STARGATE");
      if (outcome === "jump") session._transitionState = { kind: "stargate-jump", transitionID: "1" };
      return null;
    }
  }
  return { BeyonceService, calls };
}

function fakeFuel(cargo) {
  const calls = { consume: [], restore: [] };
  const stackOf = (typeID) => ({ itemID: typeID * 10, typeID, flagID: 5, quantity: cargo.get(typeID) || 0 });
  const fuel = {
    getFuelStacksForShipStorage(entity, typeID, callbacks) {
      assert.deepEqual(entity, { kind: "ship", itemID: SHIP_ID });
      assert.equal(callbacks.resolveCharacterID(entity), CHAR_ID);
      return cargo.get(typeID) ? [stackOf(typeID)] : [];
    },
    getFuelQuantityFromStacks: (stacks) => stacks.reduce((sum, stack) => sum + stack.quantity, 0),
    consumeFuelFromShipStorage(entity, typeID, quantity) {
      calls.consume.push({ entity, typeID, quantity });
      const before = stackOf(typeID);
      if (before.quantity < quantity) return { success: false, errorMsg: "NO_FUEL", changes: [] };
      cargo.set(typeID, before.quantity - quantity);
      return { success: true, errorMsg: null, consumedQuantity: quantity, rollbackKind: "inventory",
        changes: [{ item: stackOf(typeID), previousData: before }], rollbackChanges: [before] };
    },
    restoreFuelConsumption(entity, used) {
      calls.restore.push({ entity, used });
      const [snapshot] = used.rollbackChanges;
      const current = stackOf(snapshot.typeID);
      cargo.set(snapshot.typeID, snapshot.quantity);
      return { success: true, changes: [{ item: stackOf(snapshot.typeID), previousData: current }] };
    },
  };
  return { fuel, calls };
}

function fakeGame({ typeID = VENTURE, cargo = new Map(), balance = 5000 } = {}) {
  const synced = [];
  const debits = [];
  const record = { solarSystemID: SOURCE_SYSTEM };
  const { fuel, calls } = fakeFuel(cargo);
  const game = {
    wallet: {
      JOURNAL_ENTRY_TYPE: Object.freeze({ STRUCTURE_GATE_JUMP: ENTRY_TYPE }),
      getCharacterWallet: () => ({ balance }),
      async adjustCharacterBalanceAsync(charID, amount) {
        debits.push({ charID, amount });
        return { success: true };
      },
    },
    characters: {
      getActiveShipRecord: () => ({ itemID: SHIP_ID, typeID }),
      syncInventoryItemForSession: (session, item, previousData, options) => synced.push({ item, previousData,
        options }),
      peekCharacterRecord: (charID) => (charID === CHAR_ID ? record : null),
    },
    items: { isCapsuleTypeID: (id) => id === CAPSULE },
    types: { resolveItemByTypeID: (id) => TYPES.get(id) || null },
    errors: {
      throwWrappedUserError(message, values) {
        const err = new Error(message);
        err.values = values;
        throw err;
      },
    },
    fuel,
  };
  return { game, calls, synced, debits, cargo, record };
}

function install(outcome, gameOptions, settings = {}) {
  const beyonce = fakeBeyonce(outcome);
  const world = fakeGame(gameOptions);
  const timers = manualTimers();
  const lines = [];
  const logger = { log: (line) => lines.push(line), debug() {} };
  const travel = installGateTravel(beyonce.BeyonceService, { game: world.game, settings: cfg(settings), logger,
    timers });
  assert.equal(travel.ok, true);
  const arrive = (session) => {
    world.record.solarSystemID = DESTINATION_SYSTEM;
    session._transitionState = null;
    timers.fire();
  };
  return { jumps: beyonce.calls, ...world, lines, travel, timers, arrive, service: new beyonce.BeyonceService() };
}

module.exports = ({ test }) => {
  test("gate fuel quote by hull mass", () => {
    const settings = cfg();
    assert.deepEqual(quoteGateFuel({ groupID: 1283, capsule: false, massKg: 1200000 }, settings),
      { ok: true, units: 3, free: false });
    assert.deepEqual(quoteGateFuel({ groupID: 485, capsule: false, massKg: 1650000000 }, settings),
      { ok: true, units: 3300, free: false });
    assert.deepEqual(quoteGateFuel({ groupID: 0, capsule: true, massKg: null }, settings),
      { ok: true, units: 0, free: true });
    assert.deepEqual(quoteGateFuel({ groupID: 237, capsule: false, massKg: 1148000 }, settings),
      { ok: true, units: 0, free: true });
    assert.deepEqual(quoteGateFuel({ groupID: 1283, capsule: false, massKg: null }, settings),
      { ok: false, reason: "NO_MASS" });
    assert.deepEqual(quoteGateFuel({ groupID: 30, capsule: false, massKg: 20000000000 }, settings),
      { ok: true, units: 10000, free: false });
    assert.deepEqual(quoteGateFuel({ groupID: 25, capsule: false, massKg: 1000 }, settings),
      { ok: true, units: 1, free: false });
    const names = [HELIUM, OXYGEN, NITROGEN, HYDROGEN].map((id) => TYPES.get(id).name);
    assert.equal(fuelRefusalText(3, 0, names), NO_FUEL_TEXT);
    assert.equal(fuelRefusalText(3300, 1200, ["Helium Isotopes"]),
      "Stargate jump needs 3,300 isotopes (Helium Isotopes) in the fuel bay or cargo hold. You have 1,200.");
  });

  test("gate fuel picks the first type with enough units", () => {
    const ids = [HELIUM, OXYGEN, NITROGEN, HYDROGEN];
    assert.deepEqual(pickFuel(new Map([[HELIUM, 2], [NITROGEN, 5], [HYDROGEN, 9]]), 3, ids),
      { ok: true, typeID: NITROGEN });
    assert.deepEqual(pickFuel(new Map(ids.map((id) => [id, 2])), 3, ids), { ok: false, have: 2 });
    assert.deepEqual(pickFuel(new Map(), 3, ids), { ok: false, have: 0 });
  });

  test("gate fuel refuses an empty ship before anything changes and lets free hulls through", async () => {
    const run = install("jump", { cargo: new Map([[HELIUM, 2], [OXYGEN, 2]]) });
    const session = { characterID: CHAR_ID };
    await assert.rejects(run.service.Handle_CmdStargateJump([GATE_ID], session), (err) => {
      assert.equal(err.message, "CustomInfo");
      assert.equal(err.values.info, "Stargate jump needs 3 isotopes (Helium, Oxygen, Nitrogen or Hydrogen Isotopes) "
        + "in the fuel bay or cargo hold. You have 2.");
      return true;
    });
    const empty = install("jump");
    await assert.rejects(empty.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID }),
      (err) => err.values.info === NO_FUEL_TEXT);
    for (const refused of [run, empty]) {
      assert.deepEqual([refused.jumps.length, refused.calls.consume.length, refused.synced.length], [0, 0, 0]);
      assert.equal(refused.travel.stats().refusedFuel, 1);
    }
    assert.deepEqual([...run.cargo], [[HELIUM, 2], [OXYGEN, 2]]);
    assert.equal(session._transitionState, undefined);

    for (const typeID of [CAPSULE, SHUTTLE, CORVETTE]) {
      const free = install("jump", { typeID });
      await free.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID });
      assert.deepEqual([free.jumps.length, free.calls.consume.length, free.travel.stats().free], [1, 0, 1]);
    }
  });

  test("gate fuel burns on a jump and comes back when the jump does not happen", async () => {
    const jumped = install("jump", { cargo: new Map([[HELIUM, 3]]) });
    assert.equal(await jumped.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID }), null);
    assert.deepEqual(jumped.calls.consume, [{ entity: { kind: "ship", itemID: SHIP_ID }, typeID: HELIUM, quantity: 3 }]);
    assert.deepEqual([jumped.cargo.get(HELIUM), jumped.calls.restore.length, jumped.synced.length], [0, 0, 1]);
    assert.deepEqual(jumped.synced[0].options, { emitCfgLocation: false });
    assert.equal(jumped.synced[0].item.quantity, 0);
    assert.deepEqual([jumped.travel.stats().burned, jumped.travel.stats().units], [1, 3]);

    const thrown = install("throw", { cargo: new Map([[HELIUM, 5]]) });
    await assert.rejects(thrown.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID }),
      /TOO_FAR_FROM_STARGATE/);
    const declined = install("decline", { cargo: new Map([[HELIUM, 5]]) });
    assert.equal(await declined.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID }), null);
    for (const failed of [thrown, declined]) {
      assert.deepEqual([failed.calls.consume.length, failed.calls.restore.length], [1, 1]);
      assert.equal(failed.cargo.get(HELIUM), 5);
      assert.equal(failed.synced.length, 2);
      assert.equal(failed.travel.stats().restored, 1);
    }

    const both = install("jump", { cargo: new Map([[OXYGEN, 4]]), balance: 5000 }, { gateTollEnabled: true });
    const bothSession = { characterID: CHAR_ID };
    await both.service.Handle_CmdStargateJump([GATE_ID], bothSession);
    both.arrive(bothSession);
    await new Promise(setImmediate);
    assert.equal(both.cargo.get(OXYGEN), 1);
    assert.deepEqual(both.debits, [{ charID: CHAR_ID, amount: -1200 }]);
    const broke = install("jump", { cargo: new Map([[OXYGEN, 4]]), balance: 10 }, { gateTollEnabled: true });
    await assert.rejects(broke.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID }), /CustomInfo/);
    assert.deepEqual([broke.cargo.get(OXYGEN), broke.calls.consume.length, broke.jumps.length], [4, 0, 0]);
  });

  test("gate fuel and toll settle on the handoff outcome, not on its start", async () => {
    const cancelled = install("jump", { cargo: new Map([[HELIUM, 5]]) }, { gateTollEnabled: true });
    const session = { characterID: CHAR_ID, socket: { destroyed: false } };
    await cancelled.service.Handle_CmdStargateJump([GATE_ID], session);
    assert.deepEqual([cancelled.cargo.get(HELIUM), cancelled.travel.stats().pending], [2, 1]);
    cancelled.timers.fire();
    assert.deepEqual([cancelled.cargo.get(HELIUM), cancelled.timers.queue.length], [2, 1]);
    session.socket.destroyed = true;
    session._transitionState = null;
    cancelled.timers.fire();
    cancelled.timers.fire();
    await new Promise(setImmediate);
    assert.deepEqual([cancelled.cargo.get(HELIUM), cancelled.calls.restore.length, cancelled.debits.length], [5, 1, 0]);
    assert.deepEqual([cancelled.travel.stats().cancelled, cancelled.travel.stats().pending], [1, 0]);

    const arrived = install("jump", { cargo: new Map([[HELIUM, 5]]) }, { gateTollEnabled: true });
    const pilot = { characterID: CHAR_ID };
    await arrived.service.Handle_CmdStargateJump([GATE_ID], pilot);
    assert.equal(arrived.debits.length, 0);
    arrived.arrive(pilot);
    arrived.timers.fire();
    await new Promise(setImmediate);
    assert.deepEqual([arrived.cargo.get(HELIUM), arrived.calls.restore.length], [2, 0]);
    assert.deepEqual(arrived.debits, [{ charID: CHAR_ID, amount: -1200 }]);
    assert.deepEqual([arrived.travel.stats().arrived, arrived.travel.stats().charged], [1, 1]);
  });

  test("gate fuel pillar on by default wraps the jump", () => {
    const beyonce = fakeBeyonce("jump");
    const original = beyonce.BeyonceService.prototype.Handle_CmdStargateJump;
    const { game } = fakeGame();
    const requireGame = (rel) => {
      if (rel === MODULES.beyonce) return { ok: true, exports: beyonce.BeyonceService };
      const key = Object.keys(MODULES).find((name) => MODULES[name] === rel);
      return { ok: true, exports: game[key] };
    };
    const lines = [];
    const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false,
      iceBuyOrdersEnabled: false }), logger: { log: (line) => lines.push(line), logError() {}, debug() {} } });
    runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1,
      pillarState: () => "ok", requireGame });
    assert.deepEqual(lines.filter((line) => line.startsWith("gate ")),
      ["gate fuel: on (1 isotope per 500 t, 1 - 10000 per jump)", "gate toll: off - disabled"]);
    assert.notEqual(beyonce.BeyonceService.prototype.Handle_CmdStargateJump, original);
    assert.equal(runtime.gateTravel.restore(), true);
    assert.equal(beyonce.BeyonceService.prototype.Handle_CmdStargateJump, original);
  });
};
