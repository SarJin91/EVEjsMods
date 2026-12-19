"use strict";

const assert = require("node:assert/strict");
const { MODULES, REFUSAL_NOTICE, builtInsOf, recordBuiltIn, installBuiltInProtection } = require("../../lib/stations/builtIns");
const { createRpcGuards } = require("../../lib/adapter/rpcGuards");
const { createRuntime } = require("../../lib/runtime");
const { cfg } = require("../helpers");

const STATION = 1030000000001;
const SHIP = 3003;
const SERVICE_TYPE = 35892;
const BUILT_IN = 701;
const PLAYER_MODULE = 702;
const HANGAR = 4;
const SERVICE_SLOT = 164;

function createWorld() {
  const items = new Map([
    [BUILT_IN, { itemID: BUILT_IN, typeID: SERVICE_TYPE, locationID: STATION, flagID: SERVICE_SLOT }],
    [PLAYER_MODULE, { itemID: PLAYER_MODULE, typeID: 35881, locationID: STATION, flagID: SERVICE_SLOT + 1 }],
  ]);
  const structures = new Map([[STATION, { structureID: STATION, solarSystemID: 30000142, devFlags: {} }]]);
  const calls = { loot: [], unanchor: [], moves: [], strips: 0, logs: [] };
  const state = {
    getStructureByID: (id) => structures.get(Number(id)) || null,
    updateStructureRecord(id, updater) {
      const current = structures.get(Number(id));
      if (!current) return { success: false, errorMsg: "STRUCTURE_NOT_FOUND" };
      const next = updater(structuredClone(current));
      structures.set(Number(id), next);
      return { success: true, data: next };
    },
  };
  const itemStore = {
    findItemById: (id) => (items.has(Number(id)) ? { ...items.get(Number(id)) } : null),
    removeInventoryItem: (id) => (items.delete(Number(id)) ? { success: true } : { success: false, errorMsg: "ITEM_NOT_FOUND" }),
  };
  const contentsOf = (structure) => [...items.values()].filter((item) => item.locationID === structure.structureID)
    .map((item) => item.itemID).sort((a, b) => a - b);
  const loot = { handleStructureDestroyedLoot(structure) {
    calls.loot.push(contentsOf(structure));
    return { success: true };
  } };
  const assetSafety = { handleStructureUnanchored(structure) {
    calls.unanchor.push(contentsOf(structure));
    return { success: true };
  } };
  class Broker {
    _getBoundContext(session) {
      return { inventoryID: session.boundID };
    }
    _getShipInventoryRecord(_session, context) {
      const id = context.inventoryID;
      return structures.has(id) ? { itemID: id, locationID: 30000142 } : { itemID: id, locationID: STATION };
    }
    _listFittedItemsForFitHost(_session, host) {
      return [...items.values()].filter((item) => item.locationID === host.itemID && item.flagID !== HANGAR);
    }
    _moveSourceItemToDestination(_session, descriptor, destination) {
      calls.moves.push(descriptor.item.itemID);
      Object.assign(items.get(descriptor.item.itemID), destination);
      return { success: true };
    }
    Handle_StripFitting() {
      calls.strips += 1;
      return null;
    }
  }
  const exportsByPath = {
    [MODULES.state]: state,
    [MODULES.items]: itemStore,
    [MODULES.loot]: loot,
    [MODULES.assetSafety]: assetSafety,
    [MODULES.broker]: Broker,
    "common/machoErrors": {
      throwWrappedUserError: (name, values) => {
        const err = new Error(name);
        err.values = values;
        throw err;
      },
    },
  };
  const requireGame = (relPath) => (exportsByPath[relPath] ? { ok: true, exports: exportsByPath[relPath] }
    : { ok: false, reason: "file_not_found" });
  const logger = { log: (line) => calls.logs.push(line), logError: (line) => calls.logs.push(`error ${line}`),
    debug() {} };
  const vendorState = {
    destroy: (id) => loot.handleStructureDestroyedLoot(structures.get(id), { includeStructureContents: true }),
    unanchor: (id) => assetSafety.handleStructureUnanchored(structures.get(id), { session: null }),
  };
  return { items, structures, calls, state, loot, assetSafety, Broker, requireGame, logger, vendorState };
}

function protect(world) {
  const rpcGuards = createRpcGuards({ requireGame: world.requireGame, logger: world.logger });
  const result = installBuiltInProtection({ requireGame: world.requireGame, rpcGuards, logger: world.logger });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(recordBuiltIn(STATION, SERVICE_TYPE, BUILT_IN, world.state), { ok: true });
  return result;
}

module.exports = ({ test }) => {
  test("built-in modules are removed before destruction loot and the player module stays", () => {
    const world = createWorld();
    protect(world);
    world.vendorState.destroy(STATION);
    assert.deepEqual(world.calls.loot, [[PLAYER_MODULE]]);
    assert.deepEqual(builtInsOf(world.structures.get(STATION)), {});
    assert.ok(world.calls.logs.includes(`outlands built-ins: removed 1 from ${STATION} before loot`));
  });

  test("built-in modules are removed before unanchoring hands assets off", () => {
    const world = createWorld();
    const installed = protect(world);
    world.vendorState.unanchor(STATION);
    assert.deepEqual(world.calls.unanchor, [[PLAYER_MODULE]]);
    assert.ok(world.calls.logs.includes(`outlands built-ins: removed 1 from ${STATION} before unanchor`));
    world.vendorState.unanchor(STATION);
    assert.deepEqual(world.calls.unanchor[1], [PLAYER_MODULE]);
    installed.restore();
    assert.equal(world.assetSafety.handleStructureUnanchored.name, "handleStructureUnanchored");
  });

  test("built-in modules cannot be stripped or moved out of their slot", () => {
    const world = createWorld();
    protect(world);
    const broker = new world.Broker();
    const refused = (err) => err.message === "CustomNotify" && err.values.notify === REFUSAL_NOTICE;
    const toHangar = { locationID: STATION, flagID: HANGAR };

    assert.throws(() => broker.Handle_StripFitting([], { boundID: STATION }), refused);
    assert.throws(() => broker._moveSourceItemToDestination({}, { item: world.items.get(BUILT_IN) }, toHangar), refused);
    assert.deepEqual([world.calls.strips, world.calls.moves], [0, []]);
    assert.equal(world.items.get(BUILT_IN).flagID, SERVICE_SLOT);

    broker._moveSourceItemToDestination({}, { item: world.items.get(PLAYER_MODULE) }, toHangar);
    assert.deepEqual(world.calls.moves, [PLAYER_MODULE]);
    assert.equal(broker.Handle_StripFitting([], { boundID: SHIP }), null);
    assert.equal(world.calls.strips, 1);
  });

  test("station rules off install no built-in protection", () => {
    const world = createWorld();
    const loot = world.loot.handleStructureDestroyedLoot;
    const move = world.Broker.prototype._moveSourceItemToDestination;
    const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false }),
      logger: world.logger });
    runtime.start({ runProbe: () => ({ passed: true, problems: [], pillars: {} }), moduleCount: 1,
      requireGame: world.requireGame, pillarState: () => "ok" });
    assert.equal(runtime.stationRules, null);
    assert.equal(world.loot.handleStructureDestroyedLoot, loot);
    assert.equal(world.Broker.prototype._moveSourceItemToDestination, move);
  });
};
