"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const {
  DEFAULT_RIG_RATIOS_PERMILLE,
  createRigCapacity,
} = require("../lib/rigCapacity");
const { EJECT_EXPORTS, createRigRuntime, installRigEjectExports, installRigHooks } = require("../lib/rigHooks");

const SERVER_SRC = path.resolve(__dirname, "../../../server/src");

const SMALL_T1 = 341650;
const MEDIUM_T1 = 341653;
const MEDIUM_T2 = 341654;
const CAPITAL_ELITE = 341661;

const VEXOR = Object.freeze({ typeID: 626, categoryID: 6, groupID: 26, volume: 115000 });
const ORCA = Object.freeze({ typeID: 28606, categoryID: 6, groupID: 941, volume: 10250000 });
const SHUTTLE = Object.freeze({ typeID: 672, categoryID: 6, groupID: 31, volume: 500 });
const RIFTER = Object.freeze({ typeID: 587, categoryID: 6, groupID: 25, volume: 27289 });
const TENGU = Object.freeze({ typeID: 29984, categoryID: 6, groupID: 963, volume: 92000 });
const STRATEGIC_CRUISER_GROUP_ID = 963;
const TRITANIUM = Object.freeze({ typeID: 34, categoryID: 4, groupID: 18, volume: 0.01 });
const TYPES = new Map([VEXOR, ORCA, SHUTTLE, RIFTER, TENGU, TRITANIUM].map((type) => [type.typeID, type]));
const TYPE_BAY = new Map([[ORCA.typeID, 400000]]);

function createWorld(extraDeps = {}) {
  const items = new Map();
  const counters = { listShipContents: 0 };
  let version = 1;
  const add = (row) => {
    items.set(row.itemID, { ...row });
    version += 1;
  };
  const remove = (itemID) => {
    items.delete(itemID);
    version += 1;
  };
  const rig = createRigCapacity({
    ratiosByTypeId: new Map(DEFAULT_RIG_RATIOS_PERMILLE),
    smb: { excludedGroupIds: [31], maxCapacityM3: 1000000 },
    resolveType: (typeID) => TYPES.get(Number(typeID)) || null,
    listShipContents: (shipItemId) => {
      counters.listShipContents += 1;
      return [...items.values()].filter((row) => row.locationID === shipItemId).map((row) => ({ ...row }));
    },
    itemVersion: () => version,
    typeBayCapacity: (typeID) => TYPE_BAY.get(Number(typeID)) || 0,
    ...extraDeps,
  });
  return {
    items,
    counters,
    rig,
    add,
    remove,
    findItemById: (itemID) => items.get(Number(itemID)) || null,
  };
}

function shipItem(itemID, type, extra = {}) {
  return { itemID, typeID: type.typeID, categoryID: 6, groupID: type.groupID, locationID: 30000142, flagID: 0,
    ...extra };
}

function keyVal(capacity, used) {
  return { type: "object", name: "util.KeyVal", args: { type: "dict", entries: [["capacity", capacity],
    ["used", used]] } };
}

function capacityOf(result) {
  return result.args.entries.find((entry) => entry[0] === "capacity")[1];
}

function fakeBroker(world) {
  const proto = {
    _calculateCapacity(session, boundContext, requestedFlag = null) {
      const flag = requestedFlag == null ? boundContext.flagID : requestedFlag;
      return keyVal(flag === 90 ? 7 : 3, 0);
    },
    _getShipInventoryRecord(session, boundContext) {
      return world.findItemById(boundContext.inventoryID);
    },
    _getBoundContext(session) {
      return session && session.bound ? session.bound : null;
    },
    _validateDestroyFittingHostAccess(session, boundContext, item) {
      return boundContext && boundContext.inventoryID === item.locationID
        ? { success: true }
        : { success: false, errorMsg: "FITTING_HOST_NOT_BOUND" };
    },
    Handle_DestroyFitting(args, session) {
      const item = world.findItemById(args[0]);
      if (!item || !this._validateDestroyFittingHostAccess(session, this._getBoundContext(session), item).success) {
        return null;
      }
      world.remove(args[0]);
      return "destroyed";
    },
    _isRigHeldBySlot(item) {
      if (!item || item.flagID < 92 || item.flagID > 99) return false;
      const host = world.findItemById(item.locationID);
      const hostType = host ? TYPES.get(host.typeID) : null;
      return !(hostType && hostType.groupID === STRATEGIC_CRUISER_GROUP_ID);
    },
    Handle_Add(args) {
      const item = world.findItemById(args[0]);
      if (!item) return null;
      if (this._isRigHeldBySlot(item)) return null;
      world.add({ ...item, locationID: 60003760, flagID: 4 });
      return "moved";
    },
    Handle_MultiAdd(args) {
      let moved = 0;
      for (const itemID of args[0]) {
        const item = world.findItemById(itemID);
        if (!item || this._isRigHeldBySlot(item)) continue;
        world.add({ ...item, locationID: 60003760, flagID: 4 });
        moved += 1;
      }
      return moved;
    },
  };
  return proto;
}

function boundTo(inventoryID) {
  return { bound: { inventoryID, flagID: 0 } };
}

function fakeEject(calls, read) {
  const exportsObject = {};
  for (const name of EJECT_EXPORTS) {
    exportsObject[name] = function vendorExport(session, sourceLocationID) {
      calls.push(name);
      if (sourceLocationID === "throw") throw new Error("vendor failure");
      return read();
    };
  }
  return exportsObject;
}

function userErrorThrower(key, args) {
  const error = new Error(args.notify);
  error.key = key;
  throw error;
}

function installAll(world, overrides = {}) {
  const calls = [];
  const logs = [];
  const vanillaRead = (typeID, name) => (name === "shipMaintenanceBayCapacity" ? TYPE_BAY.get(typeID) || 0 : 0);
  const runtime = createRigRuntime({ rig: world.rig, findItemById: world.findItemById,
    throwUserError: userErrorThrower, log: (message) => logs.push(message) });
  const readAttribute = runtime.wrapShipBaseAttribute(vanillaRead);
  const sourceType = { typeID: VEXOR.typeID };
  const ejectExports = fakeEject(calls, () => readAttribute(sourceType.typeID, "shipMaintenanceBayCapacity"));
  const invBrokerProto = fakeBroker(world);
  const gmExports = { getAttributeOverrides: (item) => (item && item.itemID === 1 ? { 12: 5 } : {}) };
  const deps = {
    invBrokerProto,
    ejectExports,
    gmDogmaView: gmExports,
    rig: world.rig,
    findItemById: world.findItemById,
    throwUserError: userErrorThrower,
    runtime,
    ...overrides,
  };
  const ejectResult = installRigEjectExports(deps.ejectExports, deps.runtime);
  const brokerResult = installRigHooks(deps);
  const result = ejectResult.ok ? brokerResult : ejectResult;
  return { result, ejectResult, brokerResult, deps, calls, logs, readAttribute, sourceType, runtime };
}

function vendorText(relative) {
  return fs.readFileSync(path.join(SERVER_SRC, ...relative.split("/")), "utf8");
}

function runTests({ test }) {
  test("rig capacity: best rig wins, permille ratio, no rig is vanilla", () => {
    const world = createWorld();
    const vexor = shipItem(100, VEXOR);
    world.add(vexor);
    assert.strictEqual(world.rig.capacityForShip(vexor), null);
    assert.strictEqual(world.rig.hasRig(vexor), false);
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    assert.strictEqual(world.rig.capacityForShip(vexor), 69000);
    world.add({ itemID: 102, typeID: MEDIUM_T2, locationID: 100, flagID: 93 });
    assert.strictEqual(world.rig.capacityForShip(vexor), 103500);
    assert.strictEqual(world.rig.capacityWithout(vexor, 102), 69000);
    assert.strictEqual(world.rig.hasRig(vexor), true);
    world.add({ itemID: 103, typeID: CAPITAL_ELITE, locationID: 100, flagID: 5 });
    assert.strictEqual(world.rig.capacityForShip(vexor), 103500);
    const rifter = shipItem(110, RIFTER);
    world.add(rifter);
    world.add({ itemID: 111, typeID: SMALL_T1, locationID: 110, flagID: 92 });
    assert.strictEqual(world.rig.capacityForShip(rifter), Math.floor((27289 * 500) / 1000));
  });

  test("rig capacity: type bay floor, max cap and excluded groups", () => {
    const world = createWorld();
    const orca = shipItem(200, ORCA);
    world.add(orca);
    world.add({ itemID: 201, typeID: SMALL_T1, locationID: 200, flagID: 92 });
    assert.strictEqual(world.rig.capacityForShip(orca), 1000000);
    const shuttle = shipItem(210, SHUTTLE);
    world.add(shuttle);
    world.add({ itemID: 211, typeID: MEDIUM_T2, locationID: 210, flagID: 92 });
    assert.strictEqual(world.rig.capacityForShip(shuttle), null);
    const orcaNoRig = shipItem(220, ORCA);
    world.add(orcaNoRig);
    assert.strictEqual(world.rig.capacityForShip(orcaNoRig), null);
    assert.strictEqual(world.rig.typeCapacity(orcaNoRig), 400000);
  });

  test("install is all or nothing per target", () => {
    const world = createWorld();
    const broken = installAll(world, { ejectExports: { ...fakeEject([], () => 0), scoopShipIntoActiveShipMaintenanceBay: null } });
    assert.strictEqual(broken.ejectResult.ok, false);
    assert.match(broken.ejectResult.reason, /scoopShipIntoActiveShipMaintenanceBay/u);
    assert.strictEqual(broken.deps.ejectExports.storeActiveShipInMaintenanceContainer.name, "vendorExport");
    const noAccessCheck = fakeBroker(world);
    delete noAccessCheck._validateDestroyFittingHostAccess;
    const brokenBroker = installAll(world, { invBrokerProto: noAccessCheck });
    assert.deepStrictEqual([brokenBroker.brokerResult.ok, brokenBroker.brokerResult.reason],
      [false, "InvBrokerService.prototype._validateDestroyFittingHostAccess missing"]);
    assert.strictEqual(Object.getOwnPropertySymbols(noAccessCheck).length, 0);
    assert.strictEqual(capacityOf(noAccessCheck._calculateCapacity({}, { inventoryID: 1, flagID: 90 })), 7);
    const ok = installAll(world);
    assert.deepStrictEqual([ok.result.ok, ok.result.reason], [true, null]);
    assert.deepStrictEqual(installRigHooks(ok.deps), { ok: false, reason: "rig hooks already installed" });
    assert.deepStrictEqual(installRigEjectExports(ok.deps.ejectExports, ok.runtime),
      { ok: false, reason: "rig hooks already installed" });
  });

  test("runtime.disable turns every rig seam back to vanilla", () => {
    const world = createWorld();
    world.add(shipItem(100, VEXOR));
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    world.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1 });
    const { result, deps, runtime } = installAll(world);
    assert.strictEqual(result.ok, true);
    const broker = Object.create(deps.invBrokerProto);
    runtime.disable("seam missing");
    runtime.disable("second reason");
    assert.strictEqual(runtime.disabledReason(), "seam missing");
    assert.strictEqual(capacityOf(broker._calculateCapacity({}, { inventoryID: 100, flagID: 90 })), 7);
    assert.strictEqual(deps.ejectExports.storeActiveShipInMaintenanceContainer({}, 100), 0);
    assert.deepStrictEqual(result.view.getAttributeOverrides({ itemID: 100, typeID: VEXOR.typeID }), {});
    assert.strictEqual(broker.Handle_DestroyFitting([101], boundTo(100)), "destroyed");
  });

  test("seam a: flag 90 capacity comes from the rig, other flags untouched", () => {
    const world = createWorld();
    world.add(shipItem(100, VEXOR));
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    const { result, deps } = installAll(world);
    assert.strictEqual(result.ok, true);
    const broker = Object.create(deps.invBrokerProto);
    assert.strictEqual(capacityOf(broker._calculateCapacity({}, { inventoryID: 100, flagID: 90 })), 69000);
    assert.strictEqual(capacityOf(broker._calculateCapacity({}, { inventoryID: 100, flagID: 5 })), 3);
    assert.strictEqual(capacityOf(broker._calculateCapacity({}, { inventoryID: 100, flagID: 5 }, 90)), 69000);
    world.remove(101);
    assert.strictEqual(capacityOf(broker._calculateCapacity({}, { inventoryID: 100, flagID: 90 })), 7);
  });

  test("seam b: source context per export, cleared in finally, vanilla elsewhere", () => {
    const world = createWorld();
    world.add(shipItem(100, VEXOR));
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    const { result, deps, readAttribute, sourceType, runtime } = installAll(world);
    assert.strictEqual(result.ok, true);
    const session = { _space: { shipID: 100 } };
    for (const name of EJECT_EXPORTS) {
      const location = name === "scoopShipIntoActiveShipMaintenanceBay" ? 999 : 100;
      assert.strictEqual(deps.ejectExports[name](session, location), 69000, name);
    }
    assert.strictEqual(runtime.currentSource(), null);
    assert.strictEqual(readAttribute(VEXOR.typeID, "shipMaintenanceBayCapacity"), 0);
    sourceType.typeID = RIFTER.typeID;
    assert.strictEqual(deps.ejectExports.storeActiveShipInMaintenanceContainer(session, 100), 0);
    assert.throws(() => deps.ejectExports.boardStoredShipFromMaintenanceContainer(session, "throw"), /vendor failure/u);
    assert.strictEqual(runtime.currentSource(), null);
    assert.strictEqual(readAttribute(VEXOR.typeID, "hasShipMaintenanceBay", "volume"), 0);
  });

  test("seam c: destroying the SMB rig of an overfull bay is refused", () => {
    const world = createWorld();
    world.add(shipItem(100, VEXOR));
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    world.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1 });
    world.add({ itemID: 103, typeID: 1236, locationID: 100, flagID: 92 });
    const { result, deps } = installAll(world);
    assert.strictEqual(result.ok, true);
    const broker = Object.create(deps.invBrokerProto);
    assert.strictEqual(broker.Handle_DestroyFitting([101], boundTo(555)), null, "no access: vanilla refusal first");
    assert.strictEqual(broker.Handle_DestroyFitting([101], {}), null, "no bound inventory: vanilla refusal first");
    assert.throws(() => broker.Handle_DestroyFitting([101], boundTo(100)),
      (error) => error.key === "CustomNotify" && /27289 m3.*room for 0 m3/u.test(error.message));
    assert.strictEqual(world.items.has(101), true);
    assert.strictEqual(broker.Handle_DestroyFitting([103], boundTo(100)), "destroyed");
    world.add({ itemID: 104, typeID: MEDIUM_T2, locationID: 100, flagID: 93 });
    assert.strictEqual(broker.Handle_DestroyFitting([104], boundTo(100)), "destroyed");
    world.remove(102);
    assert.strictEqual(broker.Handle_DestroyFitting([101], boundTo(100)), "destroyed");
  });

  test("seam e: moving the SMB rig off a strategic cruiser with an overfull bay is refused", () => {
    const world = createWorld();
    world.add(shipItem(300, TENGU));
    world.add({ itemID: 301, typeID: MEDIUM_T1, locationID: 300, flagID: 92 });
    world.add({ itemID: 302, typeID: RIFTER.typeID, locationID: 300, flagID: 90, singleton: 1 });
    world.add({ itemID: 303, typeID: 1236, locationID: 300, flagID: 93 });
    world.add(shipItem(100, VEXOR));
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    world.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1 });
    const { result, deps, logs } = installAll(world);
    assert.strictEqual(result.ok, true);
    const broker = Object.create(deps.invBrokerProto);
    const refused = (error) => error.key === "CustomNotify" && /27289 m3.*room for 0 m3/u.test(error.message);
    assert.throws(() => broker.Handle_Add([301, 300], boundTo(60003760)), refused);
    assert.throws(() => broker.Handle_MultiAdd([[303, 301], 300], boundTo(60003760)), refused);
    assert.deepStrictEqual([world.items.get(301).locationID, world.items.get(301).flagID], [300, 92]);
    assert.strictEqual(broker.Handle_Add([101, 100], boundTo(60003760)), null, "non-T3 hull: vanilla refusal");
    assert.strictEqual(broker._isRigHeldBySlot(world.items.get(101)), true);
    assert.strictEqual(broker.Handle_Add([303, 300], boundTo(60003760)), "moved");
    world.remove(302);
    assert.strictEqual(broker.Handle_Add([301, 300], boundTo(60003760)), "moved");
    assert.deepStrictEqual(logs, []);
  });

  test("seam e: missing unfit predicate logs once and keeps the other rig seams", () => {
    const world = createWorld();
    world.add(shipItem(300, TENGU));
    world.add({ itemID: 301, typeID: MEDIUM_T1, locationID: 300, flagID: 92 });
    world.add({ itemID: 302, typeID: RIFTER.typeID, locationID: 300, flagID: 90, singleton: 1 });
    const noPredicate = fakeBroker(world);
    delete noPredicate._isRigHeldBySlot;
    const { result, logs, runtime } = installAll(world, { invBrokerProto: noPredicate });
    assert.deepStrictEqual([result.ok, result.reason], [true, null]);
    assert.strictEqual(runtime.disabledReason(), null);
    assert.strictEqual(logs.length, 1);
    assert.match(logs[0], /_isRigHeldBySlot missing/u);
    assert.strictEqual(capacityOf(noPredicate._calculateCapacity({}, { inventoryID: 300, flagID: 90 })), 55200);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(noPredicate, "_isRigHeldBySlot"), false);
  });

  test("seam e: disabled runtime lets the vendor move the rig", () => {
    const world = createWorld();
    world.add(shipItem(300, TENGU));
    world.add({ itemID: 301, typeID: MEDIUM_T1, locationID: 300, flagID: 92 });
    world.add({ itemID: 302, typeID: RIFTER.typeID, locationID: 300, flagID: 90, singleton: 1 });
    const { result, deps, runtime } = installAll(world);
    assert.strictEqual(result.ok, true);
    runtime.disable("seam missing");
    assert.strictEqual(Object.create(deps.invBrokerProto).Handle_Add([301, 300], boundTo(60003760)), "moved");
  });

  test("seam d: dogma view adds 907/908 from the rig, cached per item version", () => {
    const world = createWorld();
    const vexor = shipItem(100, VEXOR);
    world.add(vexor);
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    const { result } = installAll(world);
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(result.view.getAttributeOverrides(vexor), { 907: 1, 908: 69000 });
    const calls = world.counters.listShipContents;
    assert.deepStrictEqual(result.view.getAttributeOverrides(vexor), { 907: 1, 908: 69000 });
    assert.strictEqual(world.counters.listShipContents, calls);
    world.remove(101);
    assert.deepStrictEqual(result.view.getAttributeOverrides(vexor), {});
    assert.strictEqual(world.counters.listShipContents, calls + 1, "a hull without a rig is read once");
    assert.deepStrictEqual(result.view.getAttributeOverrides({ itemID: 1, typeID: 34 }), { 12: 5 });
  });

  test("drain bay: ship without a rig shows its stored ships as a full bay", () => {
    const world = createWorld();
    const vexor = shipItem(100, VEXOR);
    world.add(vexor);
    world.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1 });
    world.add({ itemID: 103, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1 });
    assert.strictEqual(world.rig.capacityForShip(vexor), 54578);
    assert.strictEqual(world.rig.hasRig(vexor), false);
    const { result, deps, readAttribute, runtime } = installAll(world);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(runtime.runWithSource(vexor, () => readAttribute(VEXOR.typeID, "hasShipMaintenanceBay")), 1);
    assert.strictEqual(deps.ejectExports.launchShipFromMaintenanceContainer({}, 100), 54578);
    const broker = Object.create(deps.invBrokerProto);
    assert.strictEqual(capacityOf(broker._calculateCapacity({}, { inventoryID: 100, flagID: 90 })), 54578);
    assert.deepStrictEqual(result.view.getAttributeOverrides(vexor), { 907: 1, 908: 54578 });
    world.remove(102);
    assert.deepStrictEqual(result.view.getAttributeOverrides(vexor), { 907: 1, 908: 27289 });
  });

  test("drain bay: a hull is read once per capacity, a non-ship never", () => {
    const world = createWorld();
    const vexor = shipItem(100, VEXOR);
    world.add(vexor);
    world.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1 });
    world.add({ itemID: 104, typeID: TRITANIUM.typeID, locationID: 100, flagID: 5, quantity: 1000 });
    assert.strictEqual(world.rig.capacityForShip(vexor), 27289);
    assert.strictEqual(world.counters.listShipContents, 1);
    world.rig.capacityForShip({ itemID: 5, typeID: TRITANIUM.typeID });
    assert.strictEqual(world.counters.listShipContents, 1);
  });

  test("drain bay: an SMB rig on an excluded hull still lets the stored ships leave", () => {
    const world = createWorld();
    const shuttle = shipItem(210, SHUTTLE);
    world.add(shuttle);
    world.add({ itemID: 211, typeID: MEDIUM_T2, locationID: 210, flagID: 92 });
    assert.strictEqual(world.rig.capacityForShip(shuttle), null);
    world.add({ itemID: 212, typeID: RIFTER.typeID, locationID: 210, flagID: 90, singleton: 1 });
    assert.strictEqual(world.rig.hasRig(shuttle), true);
    assert.strictEqual(world.rig.capacityForShip(shuttle), 27289);
    assert.strictEqual(world.rig.capacityWithout(shuttle, 211), null);
  });

  test("drain bay: used volume follows the broker unit volume, not the item record", () => {
    const fallback = createWorld();
    const vexor = shipItem(100, VEXOR);
    fallback.add(vexor);
    fallback.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1, volume: 2500 });
    assert.strictEqual(fallback.rig.usedVolume(vexor), 27289, "type volume wins over the record");
    fallback.add({ itemID: 103, typeID: 999999, locationID: 100, flagID: 90, singleton: 1, volume: 700 });
    assert.strictEqual(fallback.rig.usedVolume(vexor), 27989, "record volume when the type has none");
    const seen = [];
    const broker = createWorld({ unitVolume: (item) => {
      seen.push(item.itemID);
      return item.typeID === RIFTER.typeID ? 2500 : null;
    } });
    broker.add(vexor);
    broker.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, quantity: 3 });
    broker.add({ itemID: 103, typeID: SHUTTLE.typeID, locationID: 100, flagID: 90, singleton: 1 });
    broker.add({ itemID: 104, typeID: RIFTER.typeID, locationID: 100, flagID: 5, singleton: 1 });
    assert.strictEqual(broker.rig.usedVolume(vexor), 2500 * 3 + 500);
    assert.deepStrictEqual(seen.sort(), [102, 103]);
  });

  test("drain bay: empty bay or a type bay that holds the ships stays vanilla", () => {
    const world = createWorld();
    const vexor = shipItem(100, VEXOR);
    world.add(vexor);
    assert.strictEqual(world.rig.capacityForShip(vexor), null);
    const orca = shipItem(200, ORCA);
    world.add(orca);
    world.add({ itemID: 202, typeID: RIFTER.typeID, locationID: 200, flagID: 90, singleton: 1, volume: 5000 });
    assert.strictEqual(world.rig.capacityForShip(orca), null);
    const { result } = installAll(world);
    assert.deepStrictEqual(result.view.getAttributeOverrides(vexor), {});
  });

  test("drain bay: a rig smaller than the stored ships keeps the rig capacity", () => {
    const world = createWorld();
    const rifter = shipItem(110, RIFTER);
    world.add(rifter);
    world.add({ itemID: 111, typeID: SMALL_T1, locationID: 110, flagID: 92 });
    world.add({ itemID: 112, typeID: RIFTER.typeID, locationID: 110, flagID: 90, singleton: 1, volume: 20000 });
    assert.strictEqual(world.rig.capacityForShip(rifter), Math.floor((27289 * 500) / 1000));
  });

  test("drain bay: an item that is not a ship never lists bay contents", () => {
    const world = createWorld();
    world.add({ itemID: 5, typeID: TRITANIUM.typeID, locationID: 60003760, flagID: 4 });
    world.add({ itemID: 6, typeID: RIFTER.typeID, locationID: 5, flagID: 90, singleton: 1, volume: 2500 });
    const { result } = installAll(world);
    assert.strictEqual(world.rig.capacityForShip(world.findItemById(5)), null);
    assert.deepStrictEqual(result.view.getAttributeOverrides({ itemID: 5, typeID: TRITANIUM.typeID }), {});
    assert.strictEqual(world.counters.listShipContents, 0);
  });

  test("drain bay: destroying the rig of an overfull bay is still refused", () => {
    const world = createWorld();
    const vexor = shipItem(100, VEXOR);
    world.add(vexor);
    world.add({ itemID: 101, typeID: MEDIUM_T1, locationID: 100, flagID: 92 });
    world.add({ itemID: 102, typeID: RIFTER.typeID, locationID: 100, flagID: 90, singleton: 1 });
    const { result, deps } = installAll(world);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(world.rig.capacityWithout(vexor, 101), null);
    const broker = Object.create(deps.invBrokerProto);
    assert.throws(() => broker.Handle_DestroyFitting([101], boundTo(100)),
      (error) => error.key === "CustomNotify" && /27289 m3.*room for 0 m3/u.test(error.message));
    world.remove(101);
    assert.strictEqual(world.rig.capacityForShip(vexor), 27289);
  });

  test("vendor fact: rig seams in server source", () => {
    if (!fs.existsSync(SERVER_SRC)) return "SKIP";
    const eject = vendorText("services/ship/ejectRuntime.js");
    for (const name of EJECT_EXPORTS) {
      assert.match(eject, new RegExp(`^function ${name}\\(`, "mu"), name);
      assert.doesNotMatch(eject, new RegExp(`async\\s+function\\s+${name}\\b`, "u"), name);
      assert.match(eject, new RegExp(`^  ${name},$`, "mu"), `${name} exported`);
    }
    assert.match(eject, /function scoopShipIntoActiveShipMaintenanceBay\(session, targetShipID\) \{[^]*?const spaceState = session && session\._space[^]*?toInt\(spaceState && spaceState\.shipID, 0\)/u);
    const destructured = (source) => {
      const match = /const \{([^}]*)\} = require\(path\.join\(__dirname, "\.\/ejectRuntime"\)\);/u.exec(source);
      return match ? match[1].split(",").map((part) => part.trim()).filter(Boolean) : [];
    };
    const shipNames = destructured(vendorText("services/ship/shipService.js"));
    for (const name of ["boardStoredShipFromMaintenanceContainer", "launchShipFromMaintenanceContainer",
      "scoopShipIntoActiveShipMaintenanceBay", "storeActiveShipInMaintenanceContainer"]) {
      assert.ok(shipNames.includes(name), `shipService ${name}`);
    }
    assert.ok(destructured(vendorText("services/ship/ejectService.js"))
      .includes("launchShipOrContainerFromWreckOrContainer"));
    const broker = vendorText("services/inventory/invBrokerService.js");
    assert.match(broker, /^  _calculateCapacity\(session, boundContext, requestedFlag = null\) \{/mu);
    assert.match(broker, /^  _getShipInventoryRecord\(session, boundContext\) \{/mu);
    assert.match(broker, /attachInvBrokerMethods\(require\(path\.join\(__dirname, "\.\/invBroker\/fittingOperations"\)\)\);/u);
    assert.match(broker, /Object\.defineProperty\(InvBrokerService\.prototype, name, \{\s*value: method,\s*writable: true,/u);
    const fitting = vendorText("services/inventory/invBroker/fittingOperations.js");
    assert.match(fitting, /^  Handle_DestroyFitting\(args, session\) \{/mu);
    assert.match(fitting, /^  _validateDestroyFittingHostAccess\(session, boundContext, item\) \{/mu);
    assert.match(fitting, /const boundContext = this\._getBoundContext\(session\);[^]*?this\._validateDestroyFittingHostAccess\(\s*session,\s*boundContext,\s*item,?\s*\)/u);
    assert.match(broker, /^  _getBoundContext\(session\) \{/mu);
    assert.match(broker, /^  _isRigHeldBySlot\(item\) \{[^]*?return !isStrategicCruiserType\(rigHostShipTypeID\);/mu);
    for (const handler of ["Handle_Add", "Handle_MultiAdd"]) {
      assert.match(broker, new RegExp(`^  ${handler}\\(args, session, kwargs\\) \\{[^]*?this\\._isRigHeldBySlot\\(item\\)`
        + "[^]*?this\\._resolveDestinationForMove\\(", "mu"), handler);
    }
    const store = vendorText("services/inventory/itemStore.js");
    assert.match(store, /^function getItemMutationVersion\(\) \{/mu);
    assert.match(store, /^function getInventoryItemUnitVolume\(item\) \{/mu);
    assert.match(store, /^  getInventoryItemUnitVolume,$/mu);
    assert.match(broker, /const volume = Math\.max\(0, getInventoryItemUnitVolume\(item\)\);/u);
    assert.match(store, /^function listContainerItems\(ownerId, locationId, flagId = null, typeIds = null\) \{/mu);
    assert.match(vendorText("common/machoErrors.js"), /^function throwWrappedUserError\(message = "", values = \{\}\) \{/mu);
    const smbReads = (source) => (source.match(
      /getShipBaseAttributeValue\(\s*[^()]*?"(?:shipMaintenanceBayCapacity|hasShipMaintenanceBay)"\s*,?\s*\)/gu) || []).length;
    assert.deepStrictEqual([smbReads(eject), smbReads(broker)], [3, 1],
      "a new SMB attribute read may need a rig source context");
    return undefined;
  });
}

module.exports = runTests;

if (require.main === module) {
  let failed = 0;
  let passed = 0;
  const started = Date.now();
  runTests({
    test(name, operation) {
      try {
        const outcome = operation();
        if (outcome === "SKIP") {
          console.log(`SKIP ${name}`);
          return;
        }
        passed += 1;
        console.log(`PASS ${name}`);
      } catch (error) {
        failed += 1;
        console.error(`FAIL ${name}\n     ${(error && error.stack) || error}`);
      }
    },
  });
  console.log(`${passed}/${passed + failed} PASS (${Date.now() - started} ms)`);
  process.exitCode = failed > 0 ? 1 : 0;
}
