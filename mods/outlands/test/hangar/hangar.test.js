"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { MODULES, TARGETS, installHangarGuards } = require("../../lib/hangar/guards");
const { usageOf } = require("../../lib/hangar/usage");
const { VOLUME_LIMIT_SETTINGS } = require("../../lib/hangar/limits");
const { startHangarLimits } = require("../../lib/stations/index");
const { createRuntime } = require("../../lib/runtime");
const { DEFAULTS, loadConfig } = require("../../config");
const { cfg, tempDir, removeDir } = require("../helpers");

const VOLUME_KEYS = [VOLUME_LIMIT_SETTINGS.mini, VOLUME_LIMIT_SETTINGS.standard, VOLUME_LIMIT_SETTINGS.huge];

const CHAR = 90000001;
const OTHER = 90000002;
const SHELTER = 1001;
const ASTRAHUS = 2002;
const SHIP = 3003;
const HANGAR = 4;
const DELIVERIES = 173;
const CARGO = 5;
const CONTAINER_GROUP = 12;
const CHARGE_CATEGORY = 8;
const RIG_FLAGS = [92, 93, 94, 95, 96, 97, 98, 99];
const isSlotFlag = (flagID) => flagID >= 11 && flagID <= 34;
const isFittingFlag = (flagID) => isSlotFlag(flagID) || RIG_FLAGS.includes(flagID);

function fittingFakes(itemStore, calls) {
  return {
    _getBoundContext: (session) => (session.boundShipID ? { inventoryID: session.boundShipID } : null),
    _getShipInventoryRecord: (_session, context) => (context ? itemStore.findItemById(context.inventoryID) : null),
    _listFittedItemsForFitHost: (session, ship) => itemStore.listOwnedItems(session.characterID,
      { locationID: ship.itemID }).filter((item) => isFittingFlag(item.flagID)),
    _normalizeFitFittingModulesByFlag: (value) => Object.entries(value || {})
      .map(([flagID, typeID]) => ({ flagID: Number(flagID), typeID: Number(typeID) })),
    _findFitFittingSlotOccupant(snapshot, flagID) {
      const inSlot = snapshot.filter((item) => item.flagID === flagID);
      const module = inSlot.find((item) => item.categoryID !== CHARGE_CATEGORY);
      return module ? { module, charges: inSlot.filter((item) => item !== module) } : null;
    },
    _canDisplaceFitFittingSlot: (session, ship, flagID) => isSlotFlag(flagID)
      && ship.locationID === session.structureID,
    Handle_StripFitting(_args, session) {
      const ship = this._getShipInventoryRecord(session, this._getBoundContext(session));
      const moved = [];
      for (const item of this._listFittedItemsForFitHost(session, ship)) {
        if (RIG_FLAGS.includes(item.flagID)) continue;
        this._moveSourceItemToDestination(session, { item }, { locationID: ship.locationID, flagID: HANGAR });
        moved.push(item.itemID);
      }
      calls.originals.push(["stripEmit", moved]);
      return true;
    },
    Handle_FitFitting(args, session) {
      const ship = itemStore.findItemById(args[0]);
      const snapshot = this._listFittedItemsForFitHost(session, ship);
      for (const entry of this._normalizeFitFittingModulesByFlag(args[4])) {
        if (snapshot.some((item) => item.flagID === entry.flagID && item.typeID === entry.typeID)) continue;
        const occupant = this._findFitFittingSlotOccupant(snapshot, entry.flagID);
        if (occupant && this._canDisplaceFitFittingSlot(session, ship, entry.flagID)) {
          for (const item of [...occupant.charges, occupant.module]) {
            this._moveSourceItemToDestination(session, { item }, { locationID: ship.locationID, flagID: HANGAR });
          }
        }
        const candidate = itemStore.findItemById((args[2][entry.typeID] || [])[0]);
        this._moveSourceItemToDestination(session, { item: candidate }, { locationID: ship.itemID,
          flagID: entry.flagID });
      }
      calls.originals.push(["fitEmit"]);
      return [];
    },
  };
}

function createHangarWorld(itemList = []) {
  const calls = { list: 0, sizes: 0, originals: [] };
  const items = new Map();
  const add = (item) => {
    items.set(item.itemID, { flagID: HANGAR, ownerID: CHAR, singleton: 0, quantity: 1, categoryID: 4, groupID: 18,
      typeID: 34, volume: 1, ...item });
    return items.get(item.itemID);
  };
  itemList.forEach(add);
  const itemStore = {
    listOwnedItems: (ownerID, options) => {
      calls.list += 1;
      return [...items.values()].filter((item) => item.ownerID === ownerID
        && (options.locationID == null || item.locationID === options.locationID)
        && (options.categoryID == null || item.categoryID === options.categoryID)).map((item) => ({ ...item }));
    },
    findItemById: (id) => (items.has(Number(id)) ? { ...items.get(Number(id)) } : null),
    getInventoryItemUnitVolume: (item) => item.volume,
    isCargoContainerInventoryItem: (item) => item.categoryID === 2 && item.groupID === CONTAINER_GROUP,
  };
  const record = (name) => function original() {
    calls.originals.push([name, ...arguments]);
    return { success: true };
  };
  class Broker {}
  Broker.prototype._moveSourceItemToDestination = function original(session, descriptor, destination) {
    calls.originals.push(["move", descriptor.item.itemID]);
    const item = items.get(descriptor.item.itemID);
    item.locationID = destination.locationID;
    item.flagID = destination.flagID;
    return { success: true };
  };
  Object.assign(Broker.prototype, fittingFakes(itemStore, calls));
  class Deliveries {}
  Deliveries.prototype.Handle_Deliver = record("deliver");
  class Cargo {}
  Cargo.prototype.Handle_DropOffItems = record("dropOff");
  class Docking {}
  Docking.prototype.Handle_Dock = record("dock");
  class Ships {
    _extractShipIds(raw) {
      return (Array.isArray(raw) ? raw : [raw]).map(Number).filter((id) => id > 0);
    }
  }
  Ships.prototype.Handle_AssembleShip = record("assemble");
  const exportsByPath = {
    [MODULES.broker]: Broker,
    [MODULES.deliveries]: Deliveries,
    [MODULES.cargo]: Cargo,
    [MODULES.docking]: Docking,
    [MODULES.ships]: Ships,
    [MODULES.items]: itemStore,
    [MODULES.deposit]: { isDepositableHold: (flagID) => Number(flagID) === CARGO },
    [MODULES.helpers]: { unwrapMarshalValue: (value) => value },
    [MODULES.fitting]: { SLOT_FAMILY_FLAGS: { rig: RIG_FLAGS } },
    [MODULES.structures]: {
      getStructureByID: (structureID) => ({ structureID }),
      canCharacterDockAtStructure: (dockSession) => ({ success: dockSession.dockDenied !== true }),
    },
    [MODULES.errors]: {
      throwWrappedUserError: (name, values) => {
        const err = new Error(name);
        err.values = values;
        throw err;
      },
    },
  };
  const classes = { Broker, Deliveries, Cargo, Docking, Ships };
  const originals = Object.fromEntries(TARGETS.map((t) => [t.method, exportsByPath[MODULES[t.module]].prototype[t.method]]));
  const requireGame = (relPath) => (exportsByPath[relPath] ? { ok: true, exports: exportsByPath[relPath] }
    : { ok: false, reason: "file_not_found" });
  const logs = [];
  const logger = { log: (line) => logs.push(line), debug: (line) => logs.push(`debug ${line}`), logError() {} };
  const stationSizeOf = (id) => {
    calls.sizes += 1;
    return Number(id) === SHELTER ? "mini" : null;
  };
  const prototypes = () => Object.fromEntries(TARGETS.map((t) => [t.method,
    exportsByPath[MODULES[t.module]].prototype[t.method]]));
  return { calls, items, add, itemStore, classes, originals, prototypes, requireGame, logger, logs, stationSizeOf };
}

function install(world, settings = {}) {
  const result = installHangarGuards({ requireGame: world.requireGame, settings: cfg(settings), logger: world.logger,
    stationSizeOf: world.stationSizeOf });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function session(extra = {}) {
  return { characterID: CHAR, ...extra };
}

function refusedWith(notify) {
  return (err) => err.message === "CustomNotify" && err.values.notify === notify;
}

function shipsInShelter(count, ownerID = CHAR) {
  return Array.from({ length: count }, (_, index) => ({ itemID: 500 + index, ownerID, locationID: SHELTER,
    categoryID: 6, groupID: 25, singleton: 1, volume: 27289 }));
}

const SHIP_NOTICE = "Outlands Shelter hangar: 5 ships per pilot.";
const VOLUME_NOTICE = "Outlands Shelter hangar: 10,000 m3 per pilot.";

module.exports = ({ test }) => {
  test("hangar usage counts assembled ships, packaged volume and container contents", () => {
    const world = createHangarWorld([
      ...shipsInShelter(2),
      { itemID: 10, locationID: SHELTER, categoryID: 6, groupID: 29, singleton: 1, volume: 500 },
      { itemID: 11, locationID: SHELTER, categoryID: 6, groupID: 25, singleton: 0, quantity: 1, volume: 2500 },
      { itemID: 12, locationID: SHELTER, categoryID: 2, groupID: CONTAINER_GROUP, singleton: 1, volume: 120 },
      { itemID: 13, locationID: 12, flagID: 0, quantity: 100, volume: 10 },
      { itemID: 14, locationID: SHELTER, typeID: 60, singleton: 1, volume: 1000000 },
      { itemID: 15, locationID: SHELTER, flagID: DELIVERIES, quantity: 3, volume: 2 },
      { itemID: 16, locationID: SHELTER, ownerID: OTHER, quantity: 1, volume: 99999 },
    ]);
    assert.deepEqual(usageOf(world.itemStore, CHAR, SHELTER), { ships: 2, volume: 2500 + 120 + 1000 + 6 });
  });

  test("hangar drag over the volume limit is refused and the item stays", () => {
    const world = createHangarWorld([
      { itemID: 1, locationID: SHELTER, quantity: 1, volume: 4000 },
      { itemID: 2, locationID: SHIP, flagID: CARGO, quantity: 200, volume: 10 },
      { itemID: 3, locationID: SHELTER, quantity: 500, volume: 10 },
      { itemID: 4, locationID: SHELTER, categoryID: 2, groupID: CONTAINER_GROUP, singleton: 1, volume: 100 },
    ]);
    install(world, { stationMiniHangarVolumeLimit: 10000 });
    const broker = new world.classes.Broker();
    const move = (itemID, destination, quantity = null) => broker._moveSourceItemToDestination(session(),
      { item: world.itemStore.findItemById(itemID) }, destination, quantity);

    assert.throws(() => move(2, { locationID: SHELTER, flagID: HANGAR }), refusedWith(VOLUME_NOTICE));
    assert.throws(() => move(2, { locationID: 4, flagID: 0 }), refusedWith(VOLUME_NOTICE));
    assert.deepEqual(world.calls.originals, []);
    assert.equal(world.itemStore.findItemById(2).locationID, SHIP);

    move(2, { locationID: SHELTER, flagID: HANGAR }, 50);
    assert.deepEqual(world.calls.originals, [["move", 2]]);
    move(3, { locationID: 4, flagID: 0 });
    move(3, { locationID: SHELTER, flagID: HANGAR }, 10);
    assert.deepEqual(world.calls.originals.map((c) => c[1]), [2, 3, 3]);
    assert.ok(world.logs.some((line) => line.startsWith("debug hangar: move refused for 90000001 at 1001")));
  });

  test("hangar volume limit is set per station size", () => {
    const STATION = 1002;
    const world = createHangarWorld([{ itemID: 80, locationID: SHIP, flagID: CARGO, quantity: 1, volume: 1500 }]);
    world.stationSizeOf = (id) => ({ [SHELTER]: "mini", [STATION]: "standard" })[Number(id)] || null;
    install(world, { stationMiniHangarVolumeLimit: 1000 });
    const broker = new world.classes.Broker();
    const move = (locationID) => broker._moveSourceItemToDestination(session(),
      { item: world.itemStore.findItemById(80) }, { locationID, flagID: HANGAR });
    assert.throws(() => move(SHELTER), refusedWith("Outlands Shelter hangar: 1,000 m3 per pilot."));
    move(STATION);
    assert.deepEqual(world.calls.originals, [["move", 80]]);
  });

  test("hangar volume alias sets the per-size keys it does not meet in the same layer", () => {
    const dir = tempDir("alias");
    const load = (doc, env = {}) => {
      fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(doc));
      return loadConfig({ env, modDir: dir, overrideFilePath: path.join(dir, "none") });
    };
    const volumes = (settings) => VOLUME_KEYS.map((key) => settings[key]);
    try {
      const alias = load({ stationHangarVolumeLimit: 10000 });
      assert.deepEqual(volumes(alias.settings), [10000, 10000, 10000]);
      assert.deepEqual(alias.warnings, ["settings.json stationHangarVolumeLimit is replaced by the per-size keys - "
        + "applied to mini, standard and huge"]);
      const mixed = load({ stationHangarVolumeLimit: 10000, stationHugeHangarVolumeLimit: 50 });
      assert.deepEqual(volumes(mixed.settings), [10000, 10000, 50]);
      assert.ok(mixed.warnings[0].endsWith("applied to mini and standard"));
      const env = load({ stationMiniHangarVolumeLimit: 5 }, { EVEJS_OUTLANDS_STATION_HANGAR_VOLUME_LIMIT: "7",
        EVEJS_OUTLANDS_STATION_HUGE_HANGAR_VOLUME_LIMIT: "3" });
      assert.deepEqual(volumes(env.settings), [7, 7, 3]);
      assert.equal(DEFAULTS.stationHangarVolumeLimit, undefined);
    } finally {
      removeDir(dir);
    }
  });

  test("hangar sixth ship refused on drag, dock and assembly while a capsule docks", () => {
    const world = createHangarWorld([...shipsInShelter(5),
      { itemID: 20, locationID: SHIP, flagID: CARGO, categoryID: 6, groupID: 25, singleton: 1, volume: 1 },
      { itemID: 21, locationID: SHELTER, categoryID: 6, groupID: 25, singleton: 0, volume: 2500 },
      { itemID: 22, locationID: 30000142, categoryID: 6, groupID: 25, singleton: 1, volume: 1 },
      { itemID: 23, locationID: 30000142, categoryID: 6, groupID: 29, singleton: 1, volume: 1 },
    ]);
    install(world);
    const broker = new world.classes.Broker();
    assert.throws(() => broker._moveSourceItemToDestination(session(), { item: world.itemStore.findItemById(20) },
      { locationID: SHELTER, flagID: HANGAR }), refusedWith(SHIP_NOTICE));
    const docking = new world.classes.Docking();
    assert.throws(() => docking.Handle_Dock([SHELTER], session({ _space: { shipID: 22 } })), refusedWith(SHIP_NOTICE));
    docking.Handle_Dock([SHELTER], session({ _space: { shipID: 23 } }));
    docking.Handle_Dock([SHELTER], session({ _space: { shipID: 22 }, dockDenied: true }));
    const ships = new world.classes.Ships();
    assert.throws(() => ships.Handle_AssembleShip([[21]], session({ structureID: SHELTER }), {}),
      refusedWith(SHIP_NOTICE));
    assert.deepEqual(world.calls.originals.map((c) => c[0]), ["dock", "dock"]);

    world.items.delete(500);
    ships.Handle_AssembleShip([[21]], session({ structureID: SHELTER }), {});
    docking.Handle_Dock([SHELTER], session({ _space: { shipID: 22 } }));
    assert.deepEqual(world.calls.originals.map((c) => c[0]), ["dock", "dock", "assemble", "dock"]);
  });

  test("hangar delivery and cargo deposit over the recipient volume are refused before the vendor", () => {
    const world = createHangarWorld([
      { itemID: 30, locationID: SHELTER, ownerID: OTHER, quantity: 1, volume: 9990 },
      { itemID: 31, locationID: SHELTER, quantity: 2, volume: 10 },
      { itemID: 32, locationID: SHIP, flagID: CARGO, quantity: 1, volume: 20000 },
      { itemID: 33, locationID: SHIP, flagID: 87, quantity: 1, volume: 20000 },
      { itemID: 34, locationID: ASTRAHUS, quantity: 1, volume: 1e9 },
    ]);
    install(world, { stationMiniHangarVolumeLimit: 10000 });
    const deliveries = new world.classes.Deliveries();
    const inside = session({ structureID: SHELTER });
    assert.throws(() => deliveries.Handle_Deliver([SHELTER, OTHER, [31]], inside), refusedWith(VOLUME_NOTICE));
    deliveries.Handle_Deliver([SHELTER, CHAR, [31]], inside);
    deliveries.Handle_Deliver([SHELTER, OTHER, [31]], session());
    const cargo = new world.classes.Cargo();
    assert.throws(() => cargo.Handle_DropOffItems([[32], SHIP, SHELTER], session()), refusedWith(VOLUME_NOTICE));
    cargo.Handle_DropOffItems([[33], SHIP, SHELTER], session());
    assert.deepEqual(world.calls.originals.map((c) => c[0]), ["deliver", "deliver", "dropOff"]);

    const listed = world.calls.list;
    deliveries.Handle_Deliver([ASTRAHUS, OTHER, [34]], session({ structureID: ASTRAHUS }));
    cargo.Handle_DropOffItems([[32], SHIP, ASTRAHUS], session());
    new world.classes.Docking().Handle_Dock([ASTRAHUS], session({ _space: { shipID: 500 } }));
    assert.equal(world.calls.list, listed);
    assert.equal(world.calls.originals.length, 6);
  });

  test("hangar asset safety wrap and a failed count let the move through", () => {
    const world = createHangarWorld([
      { itemID: 40, locationID: SHELTER, typeID: 60, singleton: 1, volume: 1e12 },
      { itemID: 41, locationID: SHIP, flagID: CARGO, quantity: 1, volume: 1 },
    ]);
    install(world, { stationMiniHangarVolumeLimit: 10 });
    const broker = new world.classes.Broker();
    const move = (item) => broker._moveSourceItemToDestination(session(), { item }, { locationID: SHELTER,
      flagID: HANGAR });
    move(world.itemStore.findItemById(41));
    move({ ...world.itemStore.findItemById(40), locationID: SHIP, flagID: CARGO });
    const listed = world.calls.list;
    world.add({ itemID: 42, locationID: SHIP, flagID: CARGO, quantity: 1, volume: 1e6 });
    assert.throws(() => move(world.itemStore.findItemById(42)), /CustomNotify/);
    assert.ok(world.calls.list > listed);
    world.itemStore.listOwnedItems = () => { throw new Error("index gone"); };
    move(world.itemStore.findItemById(42));
    assert.deepEqual(world.calls.originals, [["move", 41], ["move", 40], ["move", 42]]);
    assert.ok(world.logs.includes("hangar: move not checked - index gone"));
  });

  test("hangar strip fitting is checked once: refused before the first move or every module moves", () => {
    const world = createHangarWorld([
      { itemID: 60, locationID: SHELTER, quantity: 1, volume: 9990 },
      { itemID: SHIP, locationID: SHELTER, categoryID: 6, groupID: 25, singleton: 1, volume: 1 },
      { itemID: 61, locationID: SHIP, flagID: 27, singleton: 1, volume: 5 },
      { itemID: 62, locationID: SHIP, flagID: 28, singleton: 1, volume: 5 },
      { itemID: 63, locationID: SHIP, flagID: 19, singleton: 1, volume: 5 },
      { itemID: 64, locationID: SHIP, flagID: 92, singleton: 1, volume: 5000 },
      { itemID: 65, locationID: SHIP, flagID: CARGO, quantity: 1, volume: 50 },
    ]);
    install(world, { stationMiniHangarVolumeLimit: 10000 });
    const broker = new world.classes.Broker();
    const strip = () => broker.Handle_StripFitting([], session({ boundShipID: SHIP, structureID: SHELTER }));

    assert.throws(strip, refusedWith(VOLUME_NOTICE));
    assert.deepEqual(world.calls.originals, []);
    assert.deepEqual([61, 62, 63].map((id) => world.itemStore.findItemById(id).locationID), [SHIP, SHIP, SHIP]);

    world.items.get(60).volume = 9985;
    assert.equal(strip(), true);
    assert.deepEqual(world.calls.originals, [["move", 61], ["move", 62], ["move", 63], ["stripEmit", [61, 62, 63]]]);
    assert.equal(world.itemStore.findItemById(64).locationID, SHIP);
    assert.throws(() => broker._moveSourceItemToDestination(session(), { item: world.itemStore.findItemById(65) },
      { locationID: SHELTER, flagID: HANGAR }), refusedWith(VOLUME_NOTICE));
  });

  test("hangar strip without a plan checks each move and a failed strip leaves no free pass", () => {
    const world = createHangarWorld([
      { itemID: 60, locationID: SHELTER, quantity: 1, volume: 9990 },
      { itemID: SHIP, locationID: SHELTER, categoryID: 6, groupID: 25, singleton: 1, volume: 1 },
      { itemID: 61, locationID: SHIP, flagID: 27, singleton: 1, volume: 5 },
      { itemID: 62, locationID: SHIP, flagID: 28, singleton: 1, volume: 5 },
      { itemID: 63, locationID: SHIP, flagID: 19, singleton: 1, volume: 5 },
      { itemID: 65, locationID: SHIP, flagID: CARGO, quantity: 1, volume: 50 },
    ]);
    install(world, { stationMiniHangarVolumeLimit: 10000 });
    const broker = new world.classes.Broker();
    const pilot = session({ boundShipID: SHIP, structureID: SHELTER });
    const listFitted = broker._listFittedItemsForFitHost;
    let calls = 0;
    broker._listFittedItemsForFitHost = function failFirst(...args) {
      calls += 1;
      if (calls === 1) throw new Error("plan read failed");
      return listFitted.apply(this, args);
    };
    assert.throws(() => broker.Handle_StripFitting([], pilot), refusedWith(VOLUME_NOTICE));
    assert.deepEqual(world.calls.originals, [["move", 61], ["move", 62]]);
    assert.ok(world.logs.includes("hangar: strip not checked - plan read failed"));

    world.items.get(60).volume = 9000;
    broker._listFittedItemsForFitHost = function failInside(...args) {
      if (args[1] && args[1].itemID === SHIP && failInside.planned) throw new Error("vendor failed");
      failInside.planned = true;
      return listFitted.apply(this, args);
    };
    assert.throws(() => broker.Handle_StripFitting([], pilot), /vendor failed/);
    world.items.get(60).volume = 9990;
    assert.throws(() => broker._moveSourceItemToDestination(pilot, { item: world.itemStore.findItemById(65) },
      { locationID: SHELTER, flagID: HANGAR }), refusedWith(VOLUME_NOTICE));
  });

  test("hangar fit fitting counts every displaced module and charge before the first move", () => {
    const world = createHangarWorld([
      { itemID: 60, locationID: SHELTER, quantity: 1, volume: 9985 },
      { itemID: 70, locationID: SHELTER, typeID: 999, singleton: 1, volume: 5 },
      { itemID: SHIP, locationID: SHELTER, categoryID: 6, groupID: 25, singleton: 1, volume: 1 },
      { itemID: 61, locationID: SHIP, flagID: 27, typeID: 101, singleton: 1, volume: 5 },
      { itemID: 66, locationID: SHIP, flagID: 27, typeID: 201, categoryID: CHARGE_CATEGORY, quantity: 1, volume: 6 },
      { itemID: 62, locationID: SHIP, flagID: 28, typeID: 102, singleton: 1, volume: 5 },
    ]);
    install(world, { stationMiniHangarVolumeLimit: 10000 });
    const broker = new world.classes.Broker();
    const fit = () => broker.Handle_FitFitting([SHIP, null, { 999: [70] }, SHELTER, { 27: 999, 28: 102 }],
      session({ structureID: SHELTER }));

    assert.throws(fit, refusedWith(VOLUME_NOTICE));
    assert.deepEqual(world.calls.originals, []);

    world.items.get(60).volume = 9979;
    fit();
    assert.deepEqual(world.calls.originals, [["move", 66], ["move", 61], ["move", 70], ["fitEmit"]]);
    assert.equal(world.itemStore.findItemById(62).locationID, SHIP);
  });

  test("hangar limits off leave the vendor prototypes untouched", () => {
    const world = createHangarWorld();
    const vendor = { getStructureByID: () => null };
    const adapter = { requireGame: world.requireGame };
    assert.deepEqual(startHangarLimits(adapter, cfg({ hangarLimitsEnabled: false }), world.logger, vendor),
      { ok: false, reason: "DISABLED" });
    assert.deepEqual(world.prototypes(), world.originals);

    const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false }),
      logger: world.logger });
    runtime.start({ runProbe: () => ({ passed: true, problems: [], pillars: {} }), moduleCount: 1,
      requireGame: world.requireGame, pillarState: () => "ok" });
    assert.equal(runtime.hangar, null);
    assert.deepEqual(world.prototypes(), world.originals);

    const on = startHangarLimits(adapter, cfg(), world.logger, vendor);
    assert.deepEqual(on.wrapped, TARGETS.map((t) => t.method));
    assert.ok(Object.entries(world.prototypes()).every(([name, fn]) => fn !== world.originals[name]));
    on.restore();
    assert.deepEqual(world.prototypes(), world.originals);
  });
};
