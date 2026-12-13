"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const { createSeamMonitor, installHooks } = require("../lib/adapter/hooks");
const { createRegistry } = require("../lib/fleet/registry");
const catalog = require("../lib/roles/catalog");

const SRC = path.resolve("/fake/server/src");
const fileOf = (tail) => path.join(SRC, `${tail}.js`);
const NPC_DIR_PARENT = { filename: fileOf("space/npc/npcSpawner") };
const quiet = { log: () => undefined, warn: () => undefined };

const repEntry = (itemID, family) => ({ moduleItem: { itemID }, definition: { family } });

function harness(cached = {}) {
  const cache = {};
  for (const [tail, exports] of Object.entries(cached)) cache[fileOf(tail)] = { exports, loaded: true };
  const served = new Map();
  const moduleApi = {
    _cache: cache,
    _load(request, parent) {
      const file = path.resolve(path.dirname(parent.filename), request);
      return served.get(file);
    },
  };
  const serve = (tail, exports, loaded) => {
    served.set(path.join(SRC, tail), exports);
    cache[fileOf(tail)] = { exports, loaded };
    return cache[fileOf(tail)];
  };
  const registry = createRegistry({ enabled: true, limits: { maxFleets: 4, maxMembersPerFleet: 8 } });
  const monitor = createSeamMonitor(quiet, "[test]");
  const hooks = installHooks({ moduleApi, registry, catalog, monitor, log: quiet, tag: "[test]", isActive: () => true });
  return { moduleApi, serve, registry, monitor, hooks };
}

module.exports = ({ test }) => {
  test("partial exports in a require cycle stay pending and resolve once the module is loaded", () => {
    const { moduleApi, serve, monitor, hooks } = harness();
    const exports = {};
    const entry = serve("space/npc/npcService", exports, false);
    assert.equal(moduleApi._load("./npcService", NPC_DIR_PARENT), exports);
    assert.equal(monitor.stateOf("service"), "pending");
    assert.equal(hooks.resolve("service"), null);
    exports.issueManualOrder = () => ({ success: true });
    exports.wakeNpcController = () => ({ success: true });
    entry.loaded = true;
    assert.equal(hooks.resolve("service"), exports);
    assert.equal(monitor.stateOf("service"), "ok");
    assert.deepEqual(monitor.stats().seamDrift, {});
  });

  test("a loaded module without the symbol is drift and only its part is off", () => {
    const { moduleApi, serve, monitor, hooks } = harness();
    serve("space/npc/npcService", { issueManualOrder: () => null }, true);
    serve("space/runtime/entityCapacitor", { getEntityCapacitorRatio: () => 0.5 }, true);
    moduleApi._load("./npcService", NPC_DIR_PARENT);
    moduleApi._load("../runtime/entityCapacitor", NPC_DIR_PARENT);
    assert.equal(monitor.stateOf("service"), "drift");
    assert.equal(monitor.stats().seamDrift.service, 1);
    assert.equal(hooks.resolve("service"), null);
    assert.equal(monitor.stateOf("capacitor"), "ok");
    assert.equal(monitor.status().summary, "drift");
  });

  test("brain consumer already in the module cache marks hide and rows as drift", () => {
    const { monitor } = harness({ "space/npc/npcBehaviorLoop": {}, "space/npc/npcData": {} });
    assert.equal(monitor.stateOf("hide"), "drift");
    assert.equal(monitor.stateOf("rows"), "drift");
    assert.notEqual(monitor.status().summary, "ok");
  });

  test("seam module already in the cache is accepted at install", () => {
    const service = { issueManualOrder: () => null, wakeNpcController: () => null };
    const { hooks, monitor } = harness({ "space/npc/npcService": service });
    assert.equal(hooks.resolve("service"), service);
    assert.equal(monitor.stateOf("service"), "ok");
  });

  test("only the brain sees hidden repairs; other consumers keep the real export", () => {
    const { moduleApi, serve, registry, monitor } = harness();
    const list = [repEntry(1, "remoteArmor"), repEntry(2, "remoteSensorBoost")];
    const real = { getNpcAssistanceModules: () => list, estimateNpcAssistanceEffectiveRange: () => 9000 };
    serve("space/npc/npcEquipment", real, true);
    registry.register({ key: "a", client: "test", systemId: 30000142,
      members: [{ entityId: 7, role: "logistics" }, { entityId: 8, role: "dps" }] });
    const other = moduleApi._load("./npcEquipment", NPC_DIR_PARENT);
    const brain = moduleApi._load("./npcEquipment", { filename: fileOf("space/npc/npcBehaviorLoop") });
    assert.equal(other, real);
    assert.notEqual(brain, real);
    assert.equal(monitor.stateOf("hide"), "ok");
    assert.deepEqual(brain.getNpcAssistanceModules({ itemID: 7 }).map((entry) => entry.definition.family), ["remoteSensorBoost"]);
    assert.equal(brain.estimateNpcAssistanceEffectiveRange(), 9000);
    assert.equal(real.getNpcAssistanceModules({ itemID: 7 }), list);
    assert.equal(brain.getNpcAssistanceModules({ itemID: 8 }), list);
  });
};
