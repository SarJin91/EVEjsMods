"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { createGrudgeScene, checkGrudgeSceneFrom, SEAM_METHODS, GRUDGE_ORDER_MARKER }
  = require("../../lib/adapter/grudgeScene");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { markConvoyShips, resetConvoyVictimsForTests } = require("../../lib/adapter/convoyVictims");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const SYSTEM = 30001984;
const OTHER = 30001985;
const CORP_A = 1000125;
const CORP_B = 1000126;
const SHIP = 9007;

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function functionBody(source, name) {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `function ${name} not found`);
  const next = source.indexOf("\nfunction ", start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

function exportBlock(source) {
  const start = source.search(/^module\.exports = \{/m);
  assert.ok(start >= 0, "module.exports block");
  const rest = source.slice(start);
  return rest.slice(0, rest.search(/^\};/m));
}

function normalize(order) {
  return order.type === "resume" ? null : { ...order, targetID: order.targetID || 0 };
}

function fakeGame() {
  const log = [];
  const entity = (id, extra) => ({ itemID: id, position: { x: id, y: 0, z: 0 }, ...extra });
  const entities = new Map([[1, entity(1, { ownerID: CORP_A, npcEntityType: "npc" })],
    [2, entity(2, { ownerID: CORP_A })], [3, entity(3, { ownerID: CORP_A })], [4, entity(4, { ownerID: CORP_B })],
    [5, entity(5, { corporationID: CORP_A, npcEntityType: "Concord" })], [SHIP, entity(SHIP)]]);
  const controllers = [
    { entityID: 1, manualOrder: null, operatorKind: "lneBounty", currentTargetID: 0 },
    { entityID: 2, manualOrder: { type: "attack", targetID: SHIP, [GRUDGE_ORDER_MARKER]: true },
      preferredTargetID: SHIP, currentTargetID: SHIP },
    { entityID: 3, manualOrder: { type: "attack", targetID: SHIP }, preferredTargetID: SHIP, currentTargetID: SHIP },
    { entityID: 4, manualOrder: null },
    { entityID: 5, manualOrder: null, controllerPaused: true, entityType: "npc" },
  ];
  const registryList = Object.freeze(controllers);
  const byId = new Map(controllers.map((c) => [c.entityID, c]));
  const scene = { getEntityByID: (id) => entities.get(id) || null };
  const runtime = { scenes: new Map([[SYSTEM, scene]]), isSolarSystemSceneLoaded: (id) => id === SYSTEM };
  const npc = {
    issueManualOrder(id, order) {
      log.push(["order", id, order]);
      const c = byId.get(id);
      if (!c) return { success: false, errorMsg: "NPC_NOT_FOUND" };
      c.manualOrder = normalize(order);
      if (c.manualOrder && c.manualOrder.targetID > 0) {
        c.currentTargetID = c.manualOrder.targetID;
        c.preferredTargetID = c.manualOrder.targetID;
      }
      return { success: true, data: c };
    },
    wakeNpcController(id, whenMs) {
      log.push(["wake", id, whenMs]);
      return byId.has(id) ? { success: true, data: byId.get(id) } : { success: false, errorMsg: "NPC_NOT_FOUND" };
    },
    getControllerByEntityID: (id) => byId.get(id) || null,
  };
  const registry = {
    listControllersBySystem(id) {
      log.push(["list", id]);
      return id === SYSTEM ? registryList : [];
    },
  };
  const modules = { "space/runtime": runtime, "space/npc/npcService": npc, "space/npc/npcRegistry": registry };
  const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false });
  return { requireGame, modules, log, byId, seam: createGrudgeScene({ requireGame }) };
}

module.exports = ({ test }) => {
  test("CPM23 grudgeScene: owner filter, marker and foreign order, scan window, frozen registry list, attack and "
    + "release orders, no vendor call without a loaded scene", () => {
    const { seam, log, byId, requireGame, modules } = fakeGame();
    const all = seam.readOwnedNpcs(SYSTEM, new Set([CORP_A]), { maxScan: 10 });
    assert.strictEqual(all.ok, true, JSON.stringify(all));
    assert.deepStrictEqual(all.npcs.map((n) => n.entityId), [1, 2, 3, 5]);
    assert.deepStrictEqual([all.truncated, all.nextOffset], [false, 0]);
    assert.deepStrictEqual(all.npcs[0], { entityId: 1, ownerId: CORP_A, operatorKind: "lneBounty",
      npcEntityType: "npc", paused: false, position: { x: 1, y: 0, z: 0 }, currentTargetId: 0, grudgeTargetId: 0,
      foreignOrder: false });
    assert.deepStrictEqual([all.npcs[1].grudgeTargetId, all.npcs[1].foreignOrder], [SHIP, false]);
    assert.deepStrictEqual([all.npcs[2].grudgeTargetId, all.npcs[2].foreignOrder], [0, true]);
    assert.deepStrictEqual([all.npcs[3].ownerId, all.npcs[3].npcEntityType, all.npcs[3].paused],
      [CORP_A, "concord", true]);
    const window = seam.readOwnedNpcs(SYSTEM, new Set([CORP_A]), { maxScan: 2, offset: 4 });
    assert.deepStrictEqual([window.npcs.map((n) => n.entityId), window.truncated, window.nextOffset],
      [[5, 1], true, 1]);

    log.length = 0;
    assert.deepStrictEqual(seam.orderAttack(SYSTEM, [{ entityId: 1, targetShipId: SHIP },
      { entityId: 3, targetShipId: SHIP }]), { ok: true, issued: [1], failed: [], foreign: [3] });
    assert.deepStrictEqual(log, [["order", 1, { type: "attack", targetID: SHIP, allowPodKill: false,
      [GRUDGE_ORDER_MARKER]: true }], ["wake", 1, 0]]);
    assert.strictEqual(byId.get(1).manualOrder[GRUDGE_ORDER_MARKER], true);

    log.length = 0;
    assert.deepStrictEqual(seam.orderRelease(SYSTEM, [{ entityId: 2, targetShipId: SHIP },
      { entityId: 3, targetShipId: SHIP }]), { ok: true, released: [2], untouched: [3], failed: [] });
    assert.deepStrictEqual(log, [["order", 2, { type: "resume" }], ["wake", 2, 0]]);
    assert.deepStrictEqual([byId.get(2).manualOrder, byId.get(2).preferredTargetID, byId.get(2).currentTargetID],
      [null, 0, 0]);
    assert.deepStrictEqual([byId.get(3).preferredTargetID, byId.get(3).currentTargetID], [SHIP, SHIP]);

    log.length = 0;
    assert.deepStrictEqual(seam.readOwnedNpcs(OTHER, new Set([CORP_A]), { maxScan: 10 }),
      { ok: false, reason: "SCENE_NOT_LOADED" });
    assert.deepStrictEqual(seam.orderAttack(OTHER, [{ entityId: 1, targetShipId: SHIP }]),
      { ok: false, reason: "SCENE_NOT_LOADED" });
    assert.deepStrictEqual(seam.orderRelease(OTHER, [{ entityId: 1, targetShipId: SHIP }]),
      { ok: false, reason: "SCENE_NOT_LOADED" });
    assert.deepStrictEqual(log, []);
    assert.deepStrictEqual(seam.readOwnedNpcs(SYSTEM, [CORP_A], { maxScan: 10 }), { ok: false,
      reason: "INVALID_INPUT" });

    assert.deepStrictEqual(Object.keys(seam), [...SEAM_METHODS]);
    assert.deepStrictEqual(checkGrudgeSceneFrom(requireGame), { ok: true });
    delete modules["space/npc/npcRegistry"].listControllersBySystem;
    assert.deepStrictEqual(checkGrudgeSceneFrom(requireGame), { ok: false, reason: "SEAM_UNAVAILABLE",
      missing: ["space/npc/npcRegistry.listControllersBySystem"] });
  });

  test("CPM28 grudgeScene: mining role, unarmed fit and convoy mark make an NPC noncombat; an armed NPC stays "
    + "combat; weapons are read once per entity", () => {
    const g = fakeGame();
    resetConvoyVictimsForTests();
    const weaponReads = [];
    g.modules["space/npc/npcEquipment"] = { getNpcWeaponModules(entity) {
      weaponReads.push(entity.itemID);
      return entity.itemID === 3 ? [] : [{ itemID: 1 }];
    } };
    g.byId.get(1).definitionSnapshot = { profile: { miningRole: "miner" } };
    assert.ok(markConvoyShips([4], { ownerFactionId: 500001, fleetId: "f1", cap: 8 }).ok);
    try {
      const r = g.seam.readOwnedNpcs(SYSTEM, new Set([CORP_A, CORP_B]), { maxScan: 10 });
      assert.ok(r.ok, JSON.stringify(r));
      const flags = Object.fromEntries(r.npcs.map((n) => [n.entityId, n.noncombat === true]));
      assert.deepStrictEqual(flags, { 1: true, 2: false, 3: true, 4: true, 5: false });
      g.seam.readOwnedNpcs(SYSTEM, new Set([CORP_A, CORP_B]), { maxScan: 10 });
      assert.deepStrictEqual(weaponReads.sort((a, b) => a - b), [2, 3, 5]);
    } finally {
      resetConvoyVictimsForTests();
    }
  });

  test("CPM25 vendor facts: listControllersBySystem cache, issueManualOrder target fields, normalizeManualOrder "
    + "keeps extra fields, passive NPC fires at preferredTargetID, vendor drops an attack order of a gone target", () => {
    const registry = readSource("space/npc/npcRegistry.js");
    assert.ok(exportBlock(registry).includes("  listControllersBySystem,"));
    assert.ok(functionBody(registry, "listControllersBySystem").includes("sortedControllersBySystemID.get("));
    const loop = readSource("space/npc/npcBehaviorLoop.js");
    assert.ok(functionBody(loop, "issueManualOrder").includes("controller.preferredTargetID = manualTargetID;"));
    const normalizeBody = functionBody(loop, "normalizeManualOrder");
    assert.ok(normalizeBody.includes("    ...order,"));
    assert.ok(normalizeBody.includes("normalizedType === \"resume\"") && normalizeBody.includes("return null;"));
    const behavior = functionBody(loop, "resolveBehaviorTarget");
    assert.ok(behavior.includes("behaviorProfile.autoAggro === false")
      && behavior.includes("controller.preferredTargetID"));
    const desired = functionBody(loop, "resolveDesiredTarget");
    assert.match(desired, /if \(!manualTarget\) \{\n\s+controller\.manualOrder = null;/);
    const service = exportBlock(readSource("space/npc/npcService.js"));
    assert.ok(service.includes("  issueManualOrder,") && service.includes("  wakeNpcController,"));
    for (const [p, name] of [["space/runtime", "scenes"], ["space/runtime", "isSolarSystemSceneLoaded"],
      ["space/npc/npcService", "issueManualOrder"], ["space/npc/npcService", "wakeNpcController"],
      ["space/npc/npcService", "getControllerByEntityID"], ["space/npc/npcRegistry", "listControllersBySystem"],
      ["space/npc/npcEquipment", "getNpcWeaponModules"]]) {
      const sym = GAME_MODULES.find((e) => e.path === p).symbols.find((s) => s.name === name);
      assert.ok(sym.consumers.includes("corpGrudgeAggro") && !sym.wrap, `${p}.${name}`);
    }
  });
};
