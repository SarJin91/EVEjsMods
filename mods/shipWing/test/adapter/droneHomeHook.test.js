"use strict";

const assert = require("node:assert");
const { createDroneHomeHook, installDroneHomeHookFromGame } = require("../../lib/adapter/droneHomeHook");
const { createDroneAccess } = require("../../lib/adapter/droneAccess");
const { createSceneClass, runDestinyTicks } = require("../vendor/realScene");

const SHIP = 1001;
const RAT = 2001;
const OTHER_RAT = 2002;
const MAX_SPEED = 6300;
const CRUISE = 900 / MAX_SPEED;
const PROFILE = Object.freeze({ cruiseFraction: CRUISE, fastSpeedFraction: 1, orbitDistance: 1000 });
const DRONES = Object.freeze({ resolveDroneMovementProfile: () => PROFILE, resolveDroneOrbitDistance: () => 1000 });
const ACCESS = createDroneAccess({ deps: DRONES, config: {} });

const distance = (a, b) => Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y,
  a.position.z - b.position.z);

function add(scene, entity) {
  const made = { mode: "STOP", speedFraction: 0, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
    direction: { x: 1, y: 0, z: 0 }, targetEntityID: null, mass: 3000, inertia: 1, radius: 30, maxVelocity: 200,
    bubbleID: 1, persistSpaceState: false, ...entity };
  scene.dynamicEntities.set(made.itemID, made);
  if (made.kind === "drone") scene.droneEntityIDs.add(made.itemID);
  return made;
}

function fight(hooked, droneCommand = null) {
  const Scene = createSceneClass();
  const hook = createDroneHomeHook({ proto: Scene.prototype, drones: DRONES });
  if (hooked) assert.deepStrictEqual(hook.install(), { ok: true });
  const scene = new Scene();
  const ship = add(scene, { itemID: SHIP, kind: "ship", mass: 1e8 });
  const rat = add(scene, { itemID: RAT, kind: "ship", mass: 1e8, position: { x: 25000, y: 0, z: 0 } });
  const drone = add(scene, { itemID: 3001, kind: "drone", controllerID: SHIP, controllerOwnerID: 90, droneCommand,
    maxVelocity: MAX_SPEED, position: { x: 24000, y: 300, z: 0 } });
  const engage = (targetId) => {
    if (droneCommand) {
      assert.strictEqual(ACCESS.orbit(scene, drone, targetId, 1000, { fast: true }), true);
    } else {
      drone.targetID = targetId;
      assert.strictEqual(scene.orbitShipEntity(drone, targetId, 1000, { speedFraction: 1 }), true);
    }
  };
  engage(RAT);
  runDestinyTicks(scene, 8);
  engage(RAT);
  assert.strictEqual(drone.mode, "ORBIT");
  assert.ok(Math.hypot(drone.velocity.x, drone.velocity.y, drone.velocity.z) > 2000, "the drone orbits fast");
  return { Scene, hook, scene, ship, rat, drone, engage };
}

module.exports = ({ test }) => {
  test("DH1 real movement code: the target dies and several movement ticks run before any drone order. Without the "
    + "hook the drone flies straight on at full speed; with it the drone orbits its ship in the first tick, for the "
    + "pilot's drones and the twins' drones", () => {
    for (const command of [null, "shipWing"]) {
      const bare = fight(false, command);
      bare.scene.unregisterDynamicEntity(bare.rat, {});
      const from = { position: { ...bare.drone.position } };
      runDestinyTicks(bare.scene, 5);
      assert.strictEqual(bare.drone.mode, "GOTO");
      assert.ok(distance(bare.drone, from) > 15000, "the game alone: far away");

      const fixed = fight(true, command);
      fixed.scene.unregisterDynamicEntity(fixed.rat, {});
      const start = { position: { ...fixed.drone.position } };
      runDestinyTicks(fixed.scene, 1);
      assert.deepStrictEqual([fixed.drone.mode, fixed.drone.targetEntityID, fixed.drone.orbitDistance,
        fixed.drone.speedFraction], ["ORBIT", SHIP, 1000, CRUISE]);
      runDestinyTicks(fixed.scene, 4);
      assert.ok(distance(fixed.drone, start) < 10000);
      const before = distance(fixed.drone, fixed.ship);
      runDestinyTicks(fixed.scene, 5);
      assert.ok(distance(fixed.drone, fixed.ship) < before, "on the way home");
      assert.deepStrictEqual(fixed.hook.stats(), { ordered: 1, errors: 0 });
    }
  });

  test("DH2 a target killed inside Evolve leaves at the next tick: the order waits for the real removal", () => {
    const f = fight(true);
    f.scene.getDestinyPark().inEvolve = true;
    f.scene.unregisterDynamicEntity(f.rat, {});
    f.scene.getDestinyPark().inEvolve = false;
    assert.strictEqual(f.hook.stats().ordered, 0);
    runDestinyTicks(f.scene, 3);
    assert.deepStrictEqual([f.scene.getEntityByID(RAT), f.drone.mode, f.drone.targetEntityID], [null, "ORBIT", SHIP]);
  });

  test("DH3 no order over another one: a queued or later new target wins, a drone of another target, of a missing, "
    + "warping or far controller is left alone", () => {
    for (const command of [null, "shipWing"]) {
      const queued = fight(true, command);
      add(queued.scene, { itemID: OTHER_RAT, kind: "ship", mass: 1e8, position: { x: 27000, y: 0, z: 0 } });
      queued.engage(OTHER_RAT);
      queued.scene.unregisterDynamicEntity(queued.rat, {});
      runDestinyTicks(queued.scene, 1);
      assert.deepStrictEqual([queued.drone.targetEntityID, queued.hook.stats().ordered], [OTHER_RAT, 0]);

      const later = fight(true, command);
      add(later.scene, { itemID: OTHER_RAT, kind: "ship", mass: 1e8, position: { x: 27000, y: 0, z: 0 } });
      later.scene.unregisterDynamicEntity(later.rat, {});
      later.engage(OTHER_RAT);
      runDestinyTicks(later.scene, 1);
      assert.deepStrictEqual([later.drone.targetEntityID, later.drone.speedFraction], [OTHER_RAT, 1]);
    }

    for (const change of [(f) => { f.ship.mode = "WARP"; }, (f) => { f.ship.bubbleID = 2; },
      (f) => { f.drone.controllerID = 0; }, (f) => { f.drone.targetEntityID = OTHER_RAT; },
      (f) => { f.drone.targetID = null; }]) {
      const f = fight(true);
      change(f);
      f.scene.unregisterDynamicEntity(f.rat, {});
      assert.deepStrictEqual(f.hook.stats(), { ordered: 0, errors: 0 });
    }
  });

  test("DH4 install: the removal keeps its result and arguments, an error stays inside the hook, uninstall restores "
    + "the method, a second install and a missing seam are refused", () => {
    const f = fight(true);
    assert.strictEqual(f.scene.unregisterDynamicEntity(null), null);
    f.scene.orbitShipEntity = () => { throw new Error("boom"); };
    assert.strictEqual(f.scene.unregisterDynamicEntity(f.rat, {}), f.rat);
    assert.deepStrictEqual(f.hook.stats(), { ordered: 0, errors: 1 });
    assert.deepStrictEqual(createDroneHomeHook({ proto: f.Scene.prototype, drones: DRONES }).install(),
      { ok: false, reason: "DRONE_HOME_ALREADY_INSTALLED" });
    assert.strictEqual(f.hook.uninstall(), true);
    assert.strictEqual(f.hook.uninstall(), false);
    assert.strictEqual(createDroneHomeHook({ proto: f.Scene.prototype, drones: DRONES }).install().ok, true);
    assert.deepStrictEqual(createDroneHomeHook({ proto: {}, drones: DRONES }).install(),
      { ok: false, reason: "DRONE_HOME_SEAM_UNAVAILABLE" });
    assert.deepStrictEqual(installDroneHomeHookFromGame({ isConsumerAvailable: () => false }),
      { ok: false, reason: "probe_droneHome_unavailable" });
  });

  test("DH6 errors: the first one is logged with its cause, every one is counted; a removed missile does not read "
    + "the drones", () => {
    const Scene = createSceneClass();
    const logged = [];
    const hook = createDroneHomeHook({ proto: Scene.prototype, drones: DRONES,
      logError: (message, err) => logged.push([message, err.message]) });
    Scene.prototype.unregisterDynamicEntity = (entity) => entity;
    assert.deepStrictEqual(hook.install(), { ok: true });
    const scene = new Scene();
    Object.defineProperty(scene, "droneEntityIDs", { get() { throw new Error("drones read"); } });
    scene.unregisterDynamicEntity({ itemID: 1, kind: "missile" });
    assert.deepStrictEqual([hook.stats().errors, logged], [0, []]);
    scene.unregisterDynamicEntity({ itemID: 2, kind: "ship" });
    scene.unregisterDynamicEntity({ itemID: 3, kind: "ship" });
    assert.strictEqual(hook.stats().errors, 2);
    assert.deepStrictEqual(logged, [["drone home hook error - drones may fly on after a kill; later errors are only "
      + "counted", "drones read"]]);
  });

  test("DH7 real movement code: the target warps off or cloaks and several movement ticks run. Without the hook the "
    + "drone flies straight on; with it the drone orbits its ship, for the pilot's drones and the twins' drones", () => {
    const escapes = {
      warp(f) {
        Object.assign(f.rat, { mode: "WARP", targetPoint: { x: 1e12, y: 0, z: 0 }, effectStamp: -200, warpFactor: 3,
          warpMinRange: 0, warpDistance: 0, followRange: 0 });
      },
      cloak(f) {
        assert.strictEqual(f.scene.queueCloakChange(f.rat, () => {
          f.scene.stopAllFollowers(f.rat);
          f.rat.isCloaked = 1;
          f.rat.cloakMode = 1;
        }), true);
      },
    };
    for (const [name, escape] of Object.entries(escapes)) {
      for (const command of [null, "shipWing"]) {
        const bare = fight(false, command);
        escape(bare);
        const from = { position: { ...bare.drone.position } };
        runDestinyTicks(bare.scene, 5);
        assert.notStrictEqual(bare.drone.targetEntityID, SHIP, `${name}: the game alone does not send it home`);
        assert.ok(distance(bare.drone, from) > 15000, `${name}: the game alone: far away`);

        const fixed = fight(true, command);
        escape(fixed);
        runDestinyTicks(fixed.scene, 2);
        assert.deepStrictEqual([fixed.drone.mode, fixed.drone.targetEntityID, fixed.drone.orbitDistance,
          fixed.drone.speedFraction], ["ORBIT", SHIP, 1000, CRUISE], name);
        const before = distance(fixed.drone, fixed.ship);
        runDestinyTicks(fixed.scene, 5);
        assert.ok(distance(fixed.drone, fixed.ship) < before, `${name}: on the way home`);
        assert.deepStrictEqual(fixed.hook.stats(), { ordered: 1, errors: 0 }, name);
      }
    }
  });

  test("DH8 a warp or cloak of the drone's own ship, or of a target with no drone on it, gives no order", () => {
    const f = fight(true);
    f.scene.stopAllFollowers(f.ship);
    const other = add(f.scene, { itemID: OTHER_RAT, kind: "ship", mass: 1e8, position: { x: 27000, y: 0, z: 0 } });
    f.scene.stopAllFollowers(other);
    runDestinyTicks(f.scene, 1);
    assert.deepStrictEqual([f.drone.targetEntityID, f.hook.stats()], [RAT, { ordered: 0, errors: 0 }]);
    const home = fight(true);
    home.scene.orbitShipEntity(home.drone, SHIP, 1000, {});
    runDestinyTicks(home.scene, 1);
    home.ship.mode = "WARP";
    home.scene.stopAllFollowers(home.ship);
    assert.deepStrictEqual(home.hook.stats(), { ordered: 0, errors: 0 });
    const wrapped = home.Scene.prototype.stopAllFollowers;
    assert.strictEqual(home.hook.uninstall(), true);
    assert.notStrictEqual(home.Scene.prototype.stopAllFollowers, wrapped, "uninstall restores the follower stop");
  });

  test("DH9 uninstall while a later wrapper of another mod sits on top: both buried wrappers only pass the call on, "
    + "for a removal and for a warp", () => {
    for (const name of ["stopAllFollowers", "unregisterDynamicEntity"]) {
      const f = fight(true);
      const calls = [];
      for (const method of ["unregisterDynamicEntity", "stopAllFollowers"]) {
        const below = f.Scene.prototype[method];
        f.Scene.prototype[method] = function otherMod(...args) {
          calls.push(method);
          return below.apply(this, args);
        };
      }
      assert.strictEqual(f.hook.uninstall(), false, name);
      if (name === "stopAllFollowers") f.rat.mode = "WARP";
      const result = name === "stopAllFollowers" ? f.scene.stopAllFollowers(f.rat)
        : f.scene.unregisterDynamicEntity(f.rat, {});
      if (name === "unregisterDynamicEntity") assert.strictEqual(result, f.rat, name);
      runDestinyTicks(f.scene, 1);
      assert.ok(calls.includes(name), name);
      assert.deepStrictEqual([f.drone.targetEntityID === SHIP, f.hook.stats()], [false, { ordered: 0, errors: 0 }],
        name);
    }
  });

  test("DH5 lostOrbit: true only for a drone that moves otherwise with nothing queued, toward a target in space that "
    + "is not in warp", () => {
    const access = createDroneAccess({ deps: {}, config: {} });
    const f = fight(false);
    runDestinyTicks(f.scene, 1);
    assert.strictEqual(access.lostOrbit(f.scene, f.drone, RAT), false);
    assert.strictEqual(access.lostOrbit(f.scene, f.drone, SHIP), true);
    f.scene.orbitShipEntity(f.drone, SHIP, 1000, {});
    assert.strictEqual(access.lostOrbit(f.scene, f.drone, SHIP), false, "an order waits");
    runDestinyTicks(f.scene, 1);
    f.drone.mode = "GOTO";
    assert.strictEqual(access.lostOrbit(f.scene, f.drone, SHIP), true);
    f.ship.mode = "WARP";
    assert.strictEqual(access.lostOrbit(f.scene, f.drone, SHIP), false);
    assert.strictEqual(access.lostOrbit(f.scene, f.drone, 999), false);
  });
};
