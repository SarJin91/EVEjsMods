"use strict";

const assert = require("node:assert/strict");
const { KIND } = require("../../lib/core/usage");
const { WRAPPED, SCENE_MODULE, wrapActivations, unwrapActivations, buildActivationFact,
  installUsageFromGame } = require("../../lib/adapter/usageHook");
const { createRuntime } = require("../../lib/runtime");
const { cfg, tempDir, removeDir } = require("../helpers");

const CHAR = 90000001;
const SHIP_ID = 1000000101;
const NPC_ID = 1000000201;
const PLAYER_ID = 1000000301;
const ROCK_ID = 1000000401;
const GUN_ID = 7001;

function makeWorld() {
  const session = { characterID: CHAR };
  const ship = { itemID: SHIP_ID, typeID: 587, kind: "ship", session, activeModuleEffects: new Map() };
  const npc = { itemID: NPC_ID, kind: "ship", nativeNpc: true };
  const player = { itemID: PLAYER_ID, kind: "ship", session: { characterID: CHAR + 1 } };
  const rock = { itemID: ROCK_ID, kind: "asteroid" };
  const entities = new Map([[SHIP_ID, ship], [NPC_ID, npc], [PLAYER_ID, player], [ROCK_ID, rock]]);
  class Scene {
    getEntityByID(id) {
      return entities.get(id) || null;
    }

    activateGenericModule(sess, moduleItem, _effectName, options = {}) {
      const owner = sess && sess.owner ? sess.owner : ship;
      const effectState = { moduleID: moduleItem.itemID, typeID: moduleItem.typeID, startedAtMs: 1000,
        durationMs: 2000, targetID: options.targetID || 0, chargeTypeID: options.chargeTypeID || 0,
        weaponFamily: options.weaponFamily || null, bankModuleIDs: options.bank || null,
        miningEffect: options.mining === true };
      owner.activeModuleEffects.set(moduleItem.itemID, effectState);
      return { success: true, data: { entity: owner, effectState } };
    }

    activatePropulsionModule(sess, moduleItem) {
      const effectState = { moduleID: moduleItem.itemID, typeID: moduleItem.typeID, startedAtMs: 1000,
        durationMs: 10000 };
      ship.activeModuleEffects.set(moduleItem.itemID, effectState);
      return { success: true, data: { entity: ship, effectState } };
    }
  }
  return { Scene, scene: new Scene(), session, ship, entities };
}

function captureFacts(world, settings = {}) {
  const facts = [];
  const skipped = [];
  const wrapped = wrapActivations(world.Scene, (scene, session, result, moduleItem) => {
    const built = buildActivationFact(scene, session, result, cfg(settings), moduleItem);
    if (built.ok) facts.push(built.fact);
    else skipped.push(built.reason);
  });
  assert.equal(wrapped.ok, true);
  return { facts, skipped };
}

function gun(extra = {}) {
  return [{ itemID: GUN_ID, typeID: 2873 }, "projectileFired", { targetID: NPC_ID, weaponFamily: "hybridTurret",
    chargeTypeID: 178, bank: [GUN_ID, GUN_ID + 1], ...extra }];
}

function startRuntime(root, settings, world, timers) {
  const lines = [];
  const closed = [];
  const adapter = {
    runProbe: () => ({ passed: true, problems: [], pillars: { core: "ok", claim: "drift", discovery: "drift",
      market: "drift", noPoints: "drift", client: "drift", analysis: "drift", usage: "ok" } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (relPath === SCENE_MODULE ? { ok: true, exports: { SolarSystemScene: world.Scene } }
      : { ok: false, reason: "not_in_game_modules" }),
  };
  const store = { close: () => closed.push("close"), pruneUsageDaily: () => ({ ok: true, removed: 0 }) };
  const runtime = createRuntime({ settings: cfg({ discoveryEnabled: false, claimEnabled: false,
    marketFilterEnabled: false, noPointsEnabled: false, analysisEnabled: false, clientWindowEnabled: false,
    ...settings }), dataDir: root,
  logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} },
  resolveDriver: () => ({ ok: true, Database: null }), openStore: () => ({ ok: true, store }),
  bootId: "boot-usage", timers });
  runtime.start(adapter);
  return { runtime, lines, closed };
}

function fakeTimers() {
  const armed = [];
  return { armed, setInterval: (fn, ms) => {
    const handle = { fn, ms, cleared: false, unref() {} };
    armed.push(handle);
    return handle;
  }, clearInterval: (handle) => {
    handle.cleared = true;
  } };
}

module.exports = ({ test }) => {
  test("activation hook builds a fact for a pilot ship and passes results through", () => {
    const world = makeWorld();
    const originalGeneric = world.Scene.prototype.activateGenericModule;
    const { facts, skipped } = captureFacts(world);
    const result = world.scene.activateGenericModule(world.session, ...gun());
    assert.equal(result.success, true);
    assert.equal(facts.length, 1);
    const fact = facts[0];
    assert.deepEqual({ ...fact, probe: typeof fact.probe }, { characterId: CHAR, shipId: SHIP_ID, shipTypeId: 587,
      moduleId: GUN_ID, typeId: 2873, chargeTypeId: 178, bankSize: 2, kind: KIND.OFFENSIVE, startedAtMs: 1000,
      durationMs: 2000, probe: "function" });
    assert.deepEqual(fact.probe(), { alive: true, startedAtMs: 1000, durationMs: 2000 });

    world.scene.activateGenericModule({ characterID: 0, owner: world.ship }, ...gun());
    const npcShip = { itemID: NPC_ID + 5, kind: "ship", nativeNpc: true, activeModuleEffects: new Map() };
    world.scene.activateGenericModule({ characterID: CHAR, owner: npcShip }, ...gun());
    assert.equal(facts.length, 1);
    assert.deepEqual(skipped, ["NO_CHARACTER", "NOT_PILOT_SHIP"]);

    world.scene.activatePropulsionModule(world.session, { itemID: 7100, typeID: 438 });
    assert.equal(facts[1].kind, KIND.LOCAL);
    assert.equal(facts[1].bankSize, 1);

    assert.deepEqual(wrapActivations(world.Scene, () => {}), { ok: false, reason: "ALREADY_WRAPPED" });
    unwrapActivations(world.Scene);
    assert.equal(world.Scene.prototype.activateGenericModule, originalGeneric);

    const throwing = makeWorld();
    wrapActivations(throwing.Scene, () => {
      throw new Error("handler broke");
    }, () => {});
    const passed = throwing.scene.activateGenericModule(throwing.session, ...gun());
    assert.equal(passed.success, true);
    assert.equal(passed.data.entity, throwing.ship);
  });

  test("re-activation ends the previous record through effect identity", () => {
    const world = makeWorld();
    const { facts } = captureFacts(world);
    world.scene.activateGenericModule(world.session, ...gun());
    const first = facts[0];
    world.scene.activateGenericModule(world.session, ...gun());
    assert.equal(first.probe().alive, false);
    assert.equal(facts[1].probe().alive, true);
    world.ship.session = { characterID: CHAR + 9 };
    world.ship.pilotCharacterID = CHAR + 9;
    assert.equal(facts[1].probe().alive, false);
  });

  test("player target refused unless usageCountPlayerTargets", () => {
    const world = makeWorld();
    const off = captureFacts(world);
    world.scene.activateGenericModule(world.session, ...gun({ targetID: PLAYER_ID }));
    world.scene.activateGenericModule(world.session, ...gun({ targetID: 999 }));
    assert.deepEqual(off.skipped, ["PLAYER_TARGET", "NO_TARGET"]);
    unwrapActivations(world.Scene);
    const on = captureFacts(world, { usageCountPlayerTargets: true });
    world.scene.activateGenericModule(world.session, ...gun({ targetID: PLAYER_ID }));
    assert.equal(on.facts[0].kind, KIND.OFFENSIVE);
  });

  test("weapon on a non-npc object is not combat; mining is utility", () => {
    const world = makeWorld();
    const { facts, skipped } = captureFacts(world);
    world.scene.activateGenericModule(world.session, ...gun({ targetID: ROCK_ID }));
    world.scene.activateGenericModule(world.session, { itemID: 7200, typeID: 483 }, "miningLaser",
      { targetID: ROCK_ID, mining: true });
    assert.deepEqual(skipped, ["NOT_COMBAT"]);
    assert.equal(facts[0].kind, KIND.UTILITY);
  });

  test("usage pillar off installs nothing", () => {
    const root = tempDir("usage-off");
    try {
      for (const settings of [{ usageEnabled: false },
        { usageModulesEnabled: false, usageChargesEnabled: false, usageHullsEnabled: false }]) {
        const world = makeWorld();
        const generic = world.Scene.prototype.activateGenericModule;
        const timers = fakeTimers();
        const { runtime, lines } = startRuntime(root, settings, world, timers);
        assert.equal(world.Scene.prototype.activateGenericModule, generic);
        assert.equal(world.Scene.prototype.activateGenericModule[WRAPPED], undefined);
        assert.equal(timers.armed.length, 0);
        assert.equal(runtime.pillars.usage, "off");
        assert.ok(lines.some((line) => / usage=off /.test(line)), lines.join("\n"));
        runtime.stop();
      }
      const world = makeWorld();
      const timers = fakeTimers();
      const { runtime, lines } = startRuntime(root, {}, world, timers);
      assert.equal(runtime.pillars.usage, "on");
      assert.ok(lines.some((line) => / usage=on /.test(line)), lines.join("\n"));
      assert.equal(typeof world.Scene.prototype.activateGenericModule[WRAPPED], "object");
      assert.equal(timers.armed.length, 1);
      assert.equal(timers.armed[0].ms, cfg().usageSampleMs);
      runtime.stop();
    } finally {
      removeDir(root);
    }
  });

  test("stop flushes before closing the store", () => {
    const root = tempDir("usage-stop");
    try {
      const world = makeWorld();
      const generic = world.Scene.prototype.activateGenericModule;
      const timers = fakeTimers();
      const { runtime, closed } = startRuntime(root, {}, world, timers);
      const order = closed;
      runtime.usage = { flush: () => {
        order.push(`flush wrapped=${world.Scene.prototype.activateGenericModule !== generic}`);
        return { ok: true, rows: 0, characters: 0, points: 0, capped: 0, errors: 0 };
      } };
      runtime.stop();
      assert.deepEqual(order, ["flush wrapped=true", "close"]);
      assert.equal(timers.armed[0].cleared, true);
      assert.equal(world.Scene.prototype.activateGenericModule, generic);
    } finally {
      removeDir(root);
    }
  });
};
