"use strict";

const assert = require("node:assert/strict");

const { loadConfig } = require("../config");
const planner = require("../lib/fleet/planner");
const { createRegistry } = require("../lib/fleet/registry");
const { createDriver } = require("../lib/driver");

const SYSTEM = 30000142;
const OTHER_SYSTEM = 30000144;
const REP_MODULE = 9051;

function ship(itemID, x, armorDamage = 0, extra = {}) {
  return {
    itemID, kind: "ship", position: { x, y: 0, z: 0 }, radius: 50, capacitorChargeRatio: 0.5,
    conditionState: { shieldCharge: 1, armorDamage, damage: 0 }, activeModuleEffects: new Map(), ...extra,
  };
}

function fakeScene(entities) {
  const byId = new Map(entities.map((entity) => [entity.itemID, entity]));
  const calls = { activate: [], deactivate: [], lock: [] };
  const scene = {
    systemID: SYSTEM,
    calls,
    getEntityByID: (entityId) => byId.get(entityId) || null,
    getTargetsForEntity: () => [],
    finalizeTargetLock(source, target) {
      calls.lock.push([source.itemID, target.itemID]);
      return { success: true };
    },
    activateGenericModule(session, moduleItem, effectName, options) {
      byId.get(session._space.shipID).activeModuleEffects.set(moduleItem.itemID, { targetID: options.targetID });
      calls.activate.push({ source: session._space.shipID, moduleID: moduleItem.itemID, targetID: options.targetID });
      return { success: true };
    },
    deactivateGenericModule(session, moduleID) {
      byId.get(session._space.shipID).activeModuleEffects.delete(moduleID);
      calls.deactivate.push({ source: session._space.shipID, moduleID });
      return { success: true };
    },
    getCurrentSimTimeMs: () => 1000,
  };
  return scene;
}

function fakeTools(scene) {
  const orders = [];
  const held = new Map();
  const tools = {
    orders,
    held,
    readiness: { ok: true },
    ready: () => tools.readiness,
    manualOrderOf: (entityId) => held.get(entityId) || null,
    sceneOf: (systemId) => (systemId === SYSTEM ? scene : null),
    assistanceModules: (entity) => entity.reps || [],
    assistanceRange: () => 20000,
    needRatio(entity, family) {
      if (family === "remoteShield") return 1 - entity.conditionState.shieldCharge;
      if (family === "remoteArmor") return entity.conditionState.armorDamage;
      return 0;
    },
    capRatio: (entity) => entity.capacitorChargeRatio,
    hpRatio: (entity) => 1 - entity.conditionState.armorDamage / 3,
    issueOrder(entityId, order) {
      orders.push({ entityId, ...order });
      held.set(entityId, { type: order.type, targetID: order.targetID });
      return { success: true };
    },
    wake: () => undefined,
  };
  return tools;
}

const repEntry = { moduleItem: { itemID: REP_MODULE }, effectName: "shipModuleRemoteArmorRepairer",
  definition: { family: "remoteArmor" } };

function world(limits = {}) {
  const base = loadConfig({ modDir: __dirname, env: {} });
  const config = { ...base, limits: { ...base.limits, ...limits } };
  const scene = fakeScene([
    ship(101, 0, 0.1), ship(102, 500, 0.1), ship(103, 1000, 0.3), ship(105, 700, 0, { reps: [repEntry] }),
    ship(201, 20000, 0.2), ship(202, 21000, 0.95),
  ]);
  const tools = fakeTools(scene);
  const registry = createRegistry({ enabled: true, limits: config.limits });
  registry.register({ key: "a", client: "test", systemId: SYSTEM, enemyIds: [201, 202],
    members: [{ entityId: 101, role: "dps" }, { entityId: 102, role: "dps" }, { entityId: 103, role: "dps" },
      { entityId: 105, role: "logistics" }] });
  registry.register({ key: "b", client: "test", systemId: SYSTEM, enemyIds: [101, 102, 103, 105],
    members: [{ entityId: 201, role: "dps" }, { entityId: 202, role: "dps" }] });
  const driver = createDriver({ registry, planner, tools, config });
  return { config, scene, tools, registry, driver };
}

const attackTarget = (orders, entityId) => (orders.find((order) => order.entityId === entityId && order.type === "attack")
  || {}).targetID;

module.exports = ({ test }) => {
  test("fleet focuses one primary and logistics repairs only its own member", () => {
    const { scene, tools, driver } = world();
    assert.equal(driver.passOnce(1000).ok, true);
    assert.equal(attackTarget(tools.orders, 101), 202);
    assert.equal(attackTarget(tools.orders, 102), 202);
    assert.equal(attackTarget(tools.orders, 103), 202);
    assert.ok(scene.calls.activate.length > 0);
    for (const call of scene.calls.activate) {
      assert.equal(call.source, 105);
      assert.equal(call.targetID, 103);
    }
    assert.ok(scene.calls.lock.every(([, target]) => target === 103));
    assert.equal(driver.stats().repsStarted, 1);
  });

  test("second pass without changes issues no orders", () => {
    const { scene, tools, driver } = world();
    driver.passOnce(1000);
    const orders = tools.orders.length;
    const activations = scene.calls.activate.length;
    const issued = driver.stats().ordersIssued;
    driver.passOnce(3000);
    assert.equal(tools.orders.length, orders);
    assert.equal(scene.calls.activate.length, activations);
    assert.equal(driver.stats().ordersIssued, issued);
  });

  test("maxOrdersPerPass caps orders of one pass", () => {
    const { tools, driver } = world({ maxOrdersPerPass: 2 });
    driver.passOnce(1000);
    const stats = driver.stats();
    assert.ok(stats.ordersIssued + stats.ordersFailed <= 2);
    assert.ok(tools.orders.length <= 2);
    driver.passOnce(3000);
    assert.ok(driver.stats().ordersIssued + driver.stats().ordersFailed <= 4);
    assert.ok(driver.stats().ordersIssued > stats.ordersIssued);
  });

  test("fleet without a loaded scene is skipped", () => {
    const { tools, registry, driver } = world();
    registry.release("a");
    registry.release("b");
    registry.register({ key: "c", client: "test", systemId: OTHER_SYSTEM, members: [{ entityId: 301, role: "dps" }] });
    driver.passOnce(1000);
    assert.equal(driver.stats().sceneMissing, 1);
    assert.equal(tools.orders.length, 0);
    driver.passOnce(1000 + 299999);
    assert.equal(registry.list().length, 1);
    driver.passOnce(1000 + 300000);
    assert.equal(registry.list().length, 0);
    assert.equal(driver.stats().fleetsExpired, 1);
  });

  test("order the vendor dropped or replaced is issued again", () => {
    const { tools, driver } = world();
    driver.passOnce(1000);
    const orders = tools.orders.length;
    tools.held.delete(101);
    tools.held.set(102, { type: "attack", targetID: 201 });
    driver.passOnce(3000);
    const again = tools.orders.slice(orders);
    assert.deepEqual(again.map((order) => [order.entityId, order.type, order.targetID]),
      [[101, "attack", 202], [102, "attack", 202]]);
    assert.equal(driver.stats().ordersRenewed, 2);
  });

  test("held members get no attack or follow while another mod steers them; logistics keeps repairing", () => {
    const { scene, tools, registry, driver } = world();
    const members = (hold) => [101, 102, 103].map((entityId) => ({ entityId, role: "dps", hold }))
      .concat([{ entityId: 105, role: "logistics", hold }]);
    assert.equal(registry.update("a", { members: members(true) }).ok, true);
    const orders = tools.orders.length;
    for (let pass = 0; pass < 3; pass += 1) {
      tools.held.set(101, { type: "attack", targetID: 201 });
      tools.held.set(105, { type: "orbit", targetID: 9000 });
      driver.passOnce(3000 + pass * 2000);
    }
    assert.deepEqual(tools.orders.slice(orders).filter((order) => order.entityId < 200), []);
    assert.equal(driver.stats().ordersRenewed, 0);
    assert.deepEqual(scene.calls.deactivate, []);
    assert.equal(scene.getEntityByID(105).activeModuleEffects.get(REP_MODULE).targetID, 103);
    assert.equal(registry.update("a", { members: members(false) }).ok, true);
    driver.passOnce(9000);
    assert.equal(attackTarget(tools.orders.slice(orders), 101), 202);
    assert.ok(tools.orders.slice(orders).some((order) => order.entityId === 105 && order.type === "follow"));
    assert.equal(registry.update("a", { members: members(true) }).ok, true);
    const steered = tools.orders.length;
    tools.held.set(101, { type: "attack", targetID: 201 });
    tools.held.set(105, { type: "orbit", targetID: 9000 });
    driver.passOnce(11000);
    assert.deepEqual(tools.orders.slice(steered).filter((order) => order.entityId < 200), []);
    assert.equal(driver.stats().ordersRenewed, 0);
  });

  test("exception after some orders keeps the issued ones and retries the rest", () => {
    const { tools, driver } = world();
    const issue = tools.issueOrder;
    tools.issueOrder = (entityId, order) => {
      if (entityId === 102) throw new Error("boom");
      return issue(entityId, order);
    };
    driver.passOnce(1000);
    assert.equal(driver.stats().driverErrors, 1);
    const first = tools.orders.filter((order) => order.entityId === 101).length;
    tools.issueOrder = issue;
    driver.passOnce(3000);
    assert.equal(tools.orders.filter((order) => order.entityId === 101).length, first);
    assert.equal(attackTarget(tools.orders, 102), 202);
  });

  test("driver that lost a seam reports stopped and is unavailable", () => {
    const { tools, driver } = world();
    assert.equal(driver.canDrive(), true);
    assert.deepEqual(driver.availability(), { ok: true });
    tools.readiness = { ok: false, reason: "SEAMS_PENDING", missing: ["runtime"] };
    assert.equal(driver.canDrive(), false);
    assert.equal(driver.availability().ok, true);
    tools.readiness = { ok: false, reason: "SEAM_DRIFT", missing: ["service"] };
    assert.equal(driver.availability().reason, "DRIVER_UNAVAILABLE");
    assert.equal(driver.state(), "stopped");
  });
};
