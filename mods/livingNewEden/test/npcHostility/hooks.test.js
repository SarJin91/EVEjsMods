"use strict";

const assert = require("node:assert");

const { createNpcHostilityScene } = require("../../lib/adapter/npcHostilityScene");
const { createNpcHostility } = require("../../lib/npcHostility/service");
const hooks = require("../../lib/adapter/npcHostilityHooks");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");

const SYSTEM = 30000142;
const CALDARI = 500001;
const GURISTAS = 500010;
const NAVY = 101;
const SITE_RAT = 201;
const BOUNTY_RAT = 202;
const FLAG = "allowFriendlyNpcTargets";
const SETTINGS = Object.freeze({ enabled: true, hostileBelowStanding: 0, vetoFriendlyTable: true,
  excludeKinds: Object.freeze([]), maxScanEntities: 2000, maxCandidates: 16, maxEngaged: 8, maxRepairs: 1,
  ledgerTtlMs: 10000, maxSweepPerCall: 4, repairQuarantineMs: 5000 });

function fakeWorld() {
  const controllers = new Map();
  const entities = new Map();
  const stored = new Map();
  const npc = {
    getControllerByEntityID: (id) => controllers.get(id) || null,
    setBehaviorOverrides(id, overrides) {
      const c = controllers.get(id);
      if (!c) return { success: false };
      c.behaviorOverrides = { ...overrides };
      return { success: true, data: c };
    },
    issueManualOrder(id, order) {
      const c = controllers.get(id);
      if (!c) return { success: false };
      const type = String(order.type || "").toLowerCase();
      c.manualOrder = type === "resume" ? null : { ...order };
      if (type === "attack") {
        c.currentTargetID = order.targetID;
        c.preferredTargetID = order.targetID;
      }
      return { success: true, data: c };
    },
    wakeNpcController: () => ({ success: true }),
  };
  const scene = { systemID: SYSTEM, sessions: new Map(), dynamicEntities: entities,
    getEntityByID: (id) => entities.get(id) || null };
  const mods = {
    "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM, scenes: new Map([[SYSTEM, scene]]) },
    "space/npc/npcService": npc,
    "space/destiny/identity/interactionScope": { canEntitiesInteractLocally: () => true },
    "services/character/factionKillStandingRuntime": { resolveVictimFactionID: (e) => e.warFactionID || 0 },
    "services/character/standingRuntime": { listNpcStandings: () => [] },
  };
  const store = {
    upsertNativeController(record) {
      stored.set(record.entityID, record);
      return { success: true };
    },
  };
  const dormancy = {
    dematerializeDormantCombatControllersForScene(s) {
      const out = [];
      for (const c of controllers.values()) {
        if (String(c.operatorKind || "").trim() === "" || c.manualOrder || s.sessions.size > 0) continue;
        store.upsertNativeController({ entityID: c.entityID, operatorKind: c.storedKind,
          behaviorOverrides: { ...c.behaviorOverrides }, manualOrder: c.manualOrder,
          preferredTargetID: c.preferredTargetID || 0 });
        entities.delete(c.entityID);
        controllers.delete(c.entityID);
        out.push(c.entityID);
      }
      return { success: true, data: { dematerialized: out } };
    },
  };
  const add = (id, faction, kind, extra = {}) => {
    entities.set(id, { itemID: id, nativeNpc: true, position: { x: id, y: 0, z: 0 }, warFactionID: faction });
    controllers.set(id, { entityID: id, operatorKind: kind, storedKind: kind, behaviorOverrides: {},
      manualOrder: null, ...extra });
  };
  return { scene, mods, store, dormancy, stored, controllers, entities, add,
    requireGame: (rel) => (mods[rel] ? { ok: true, exports: mods[rel] } : { ok: false }) };
}

function guardOf() {
  const ids = new Set();
  return { protect: (id) => ids.add(id), release: (id) => ids.delete(id), isProtected: (id) => ids.has(id) };
}

function engaged(w, svc, targetId) {
  const scan = svc.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 },
    rangeMeters: 100000, probeEntityId: NAVY, excludeIds: [NAVY] });
  assert.ok(scan.ok && scan.hostiles.some((h) => h.entityId === targetId), `${targetId} is a hostile`);
  const done = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: NAVY, targetId }] });
  assert.deepStrictEqual(done.engaged, [NAVY]);
}

module.exports = ({ test }) => {
  test("NH7 a borrowed kind never puts the target to sleep and the flag never reaches the store", () => {
    const w = fakeWorld();
    w.add(NAVY, CALDARI, null);
    w.add(SITE_RAT, GURISTAS, null);
    const scene = createNpcHostilityScene({ requireGame: w.requireGame, attackLock: null, dormancyGuard: guardOf() });
    const clock = { now: () => 1000000 };
    const svc = createNpcHostility({ scene, standingRows: [{ fromId: CALDARI, toId: GURISTAS, standing: -9 }],
      friendly: () => true, settings: SETTINGS, clock, nowMs: () => 0 });
    const sink = { current: svc };
    assert.deepStrictEqual(hooks.installDormancyRelease(w.dormancy, () => sink.current),
      { ok: true, alreadyInstalled: false });
    assert.deepStrictEqual(hooks.installStoreFlagStrip(w.store, () => sink.current),
      { ok: true, alreadyInstalled: false });
    assert.deepStrictEqual(hooks.installDormancyRelease(w.dormancy, () => sink.current),
      { ok: true, alreadyInstalled: true });

    engaged(w, svc, SITE_RAT);
    assert.strictEqual(w.controllers.get(SITE_RAT).operatorKind, "lneHostility", "kind borrowed");
    w.scene.sessions.set(1, {});
    w.dormancy.dematerializeDormantCombatControllersForScene(w.scene);
    assert.strictEqual(svc.getStatus().attackers, 1, "a scene with a pilot keeps the engagement");
    w.scene.sessions.clear();
    w.dormancy.dematerializeDormantCombatControllersForScene(w.scene);
    assert.ok(w.entities.has(SITE_RAT), "the site rat stays in the scene");
    const rat = w.controllers.get(SITE_RAT);
    assert.deepStrictEqual([rat.operatorKind, Object.prototype.hasOwnProperty.call(rat.behaviorOverrides, FLAG)],
      [null, false], "back to the vanilla state");
    assert.ok(w.entities.has(NAVY) && w.controllers.get(NAVY).operatorKind === null, "the navy ship is back too");
    assert.deepStrictEqual([svc.getStatus().attackers, svc.getStatus().targets], [0, 0]);
    assert.strictEqual(w.stored.size, 0, "nothing was dematerialized");

    w.scene.sessions.set(1, {});
    w.add(BOUNTY_RAT, GURISTAS, "lneBounty");
    engaged(w, svc, BOUNTY_RAT);
    w.store.upsertNativeController({ entityID: BOUNTY_RAT, behaviorOverrides: { [FLAG]: true, autoAggro: true } });
    assert.deepStrictEqual(w.stored.get(BOUNTY_RAT).behaviorOverrides, { autoAggro: true },
      "a persist during the engagement drops only the borrowed flag");
    const foreign = { entityID: 999, behaviorOverrides: { [FLAG]: true } };
    w.store.upsertNativeController(foreign);
    assert.strictEqual(w.stored.get(999), foreign, "a foreign record passes unchanged");
    w.scene.sessions.clear();
    w.dormancy.dematerializeDormantCombatControllersForScene(w.scene);
    assert.ok(!w.entities.has(BOUNTY_RAT), "a vanilla dormant kind still sleeps");
    assert.deepStrictEqual([w.stored.get(BOUNTY_RAT).operatorKind, w.stored.get(BOUNTY_RAT).behaviorOverrides],
      ["lneBounty", {}], "stored without the flag");

    sink.current = null;
    const plain = { entityID: 998, behaviorOverrides: { [FLAG]: true } };
    w.store.upsertNativeController(plain);
    assert.strictEqual(w.stored.get(998), plain, "no service = vendor behaviour");

    const syms = (path) => GAME_MODULES.find((e) => e.path === path).symbols;
    const loop = syms("space/npc/npcCombatDormancy").find((s) => s.name === hooks.LOOP_METHOD);
    const upsert = syms("space/npc/nativeNpcStore").find((s) => s.name === hooks.UPSERT_METHOD);
    assert.deepStrictEqual([loop.firstLoad, loop.wrap, [...loop.consumers]], [true, true, ["npcHostility"]]);
    assert.deepStrictEqual([upsert.wrap, [...upsert.consumers]], [true, ["npcHostility"]]);
  });

  test("NH11 a belt rat returning fire is released before dormancy and our order never reaches the store", () => {
    const w = fakeWorld();
    const BELT_RAT = 203;
    w.add(NAVY, CALDARI, null);
    w.add(BELT_RAT, GURISTAS, "asteroidBeltRat", { runtimeKind: "nativeCombat" });
    const scene = createNpcHostilityScene({ requireGame: w.requireGame, attackLock: null, dormancyGuard: guardOf() });
    const svc = createNpcHostility({ scene, standingRows: [{ fromId: CALDARI, toId: GURISTAS, standing: -9 }],
      friendly: () => true, settings: { ...SETTINGS, returnFireEnabled: true,
        responderKinds: ["asteroidBeltRat", "gateRats"], responderSiteContent: true,
        responderPriority: "attackerFirst", maxResponsesPerSync: 16 }, clock: { now: () => 1000000 }, nowMs: () => 0 });
    hooks.installDormancyRelease(w.dormancy, () => svc);
    hooks.installStoreFlagStrip(w.store, () => svc);

    w.scene.sessions.set(1, {});
    engaged(w, svc, BELT_RAT);
    const rat = w.controllers.get(BELT_RAT);
    assert.deepStrictEqual([rat.manualOrder.type, rat.manualOrder.targetID, rat.manualOrder.lneHostility,
      rat.operatorKind], ["attack", NAVY, true, "asteroidBeltRat"], "the rat fires back at the navy");
    assert.strictEqual(svc.getStatus().responders, 1);

    w.store.upsertNativeController({ entityID: BELT_RAT, manualOrder: { ...rat.manualOrder },
      preferredTargetID: NAVY, currentTargetID: NAVY, behaviorOverrides: { ...rat.behaviorOverrides } });
    assert.deepStrictEqual(w.stored.get(BELT_RAT), { entityID: BELT_RAT, manualOrder: null, preferredTargetID: 0,
      currentTargetID: 0, behaviorOverrides: {} }, "a persist during the fight drops our order and its target");
    const foreign = { entityID: 997, manualOrder: { type: "attack", targetID: 5 }, preferredTargetID: 5 };
    w.store.upsertNativeController(foreign);
    assert.strictEqual(w.stored.get(997), foreign, "a foreign order passes by reference");

    w.stored.clear();
    w.scene.sessions.clear();
    w.dormancy.dematerializeDormantCombatControllersForScene(w.scene);
    assert.ok(!w.entities.has(BELT_RAT), "the belt rat sleeps as in vanilla");
    assert.deepStrictEqual(w.stored.get(BELT_RAT), { entityID: BELT_RAT, operatorKind: "asteroidBeltRat",
      behaviorOverrides: {}, manualOrder: null, preferredTargetID: 0 }, "no order, no target, vendor kind, no flag");
    assert.deepStrictEqual([svc.getStatus().attackers, svc.getStatus().targets, svc.getStatus().responders], [0, 0, 0]);
  });
};
