"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const PILOT = 2001;
const PLAYER = 1001;
const WEAPON = 9001;
const THINK_BEFORE_LOCK_MS = 250;
const THINK_LOCKED_MS = 4000;

// Files of the game that run without a database; every other dependency is an inert stand-in.
const REAL = new Set([
  "common/numbers.js",
  "common/vector.js",
  "space/destiny/constants.js",
  "space/destiny/simulation/evolve.js",
  "space/destiny/stream/ballEncoding.js",
  "space/destiny/batching/destinyHistory.js",
  "space/destiny/identity/entityID.js",
  "space/destiny/commands/npc.js",
]);
const COMPILED = new Set([
  "space/npc/npcBehaviorLoop.js",
  "space/runtime/destinyTick.js",
  "space/runtime/scene/evolve.js",
  "space/runtime/scene/movementQueue.js",
  "space/runtime/scene/destinyHistory.js",
  "space/destiny/commands/movementQueueing.js",
  "space/destiny/commands/subwarpCommands.js",
]);

function inert() {
  return new Proxy(function standIn() {}, {
    get: (target, key) => (key === "prototype" || typeof key === "symbol" ? target[key] : inert()),
    apply: () => undefined,
  });
}

const STAND_INS = Object.freeze({
  "space/npc/npcEquipment.js": {
    getNpcWeaponModules: (entity) => entity.weapons || [],
    getNpcWeaponBankGroupForModule: () => null,
    getNpcEntityMissileWeaponSource: () => null,
    estimateNpcWeaponEffectiveRange: (_entity, moduleItem) => moduleItem.range,
    getNpcPropulsionModules: () => [],
    getNpcInitialModuleCycleDelayMs: () => 0,
  },
  "space/npc/npcChaseSpeedModifiers.js": { resolveNpcChaseMaxVelocity: (speed) => speed },
  "space/modules/hostileModuleRuntime.js": { collectModifierEntriesForTarget: () => [] },
  "abyssal/index.js": { weatherPolicy: { collectAbyssalNpcShipAttributeModifierEntriesForEntity: () => [] } },
});

const compiled = new Map();

function load(rel) {
  if (Object.prototype.hasOwnProperty.call(STAND_INS, rel)) return STAND_INS[rel];
  if (REAL.has(rel)) return require(path.join(SRC, rel));
  if (!COMPILED.has(rel)) return inert();
  if (compiled.has(rel)) return compiled.get(rel).exports;
  const file = path.join(SRC, rel);
  const native = createRequire(file);
  const mod = { exports: {} };
  compiled.set(rel, mod);
  const localRequire = (request) => {
    if (request === "path" || request === "perf_hooks" || request.startsWith("node:")) return native(request);
    let resolved;
    try {
      resolved = native.resolve(request);
    } catch (_err) {
      return inert();
    }
    return load(path.relative(SRC, resolved).split(path.sep).join("/"));
  };
  vm.compileFunction(fs.readFileSync(file, "utf8"), ["exports", "require", "module", "__filename", "__dirname"],
    { filename: file })(mod.exports, localRequire, mod, file, path.dirname(file));
  return mod.exports;
}

function createScene() {
  const numbers = load("common/numbers.js");
  const vector = load("common/vector.js");
  const noop = () => {};
  const commands = load("space/destiny/commands/subwarpCommands.js").createMovementSubwarpCommands({
    ...vector, toFiniteNumber: numbers.toFiniteNumber, toInt: numbers.toInt, roundNumber: numbers.roundNumber,
    armMovementTrace: noop, logMovementDebug: noop, persistShipEntity: noop, summarizeVector: noop,
    clearTrackingState: require(path.join(SRC, "space/destiny/simulation/motionState.js")).clearTrackingState,
    getTargetMotionPosition: (target) => ({ ...target.position }),
  });
  const scene = { systemID: 30000142, dynamicEntities: new Map(), droneEntityIDs: new Set(),
    fighterEntityIDs: new Set(), stamp: 100, shots: [] };
  for (const file of ["evolve", "movementQueue", "destinyHistory"]) {
    Object.assign(scene, load(`space/runtime/scene/${file}.js`));
  }
  for (const name of ["updateGridBubbles", "routeDestinyTickQueue", "sendDestinyTickOutput",
    "stopDronesOfDepartedControllers", "sendDueMidWarpTransmissions", "reboxBall", "queueBallHistory",
    "queueBubbleHistory", "clearAllTargetingForEntity", "broadcastShipPrimeUpdates"]) scene[name] = noop;
  Object.assign(scene, {
    getEntityByID: (id) => scene.dynamicEntities.get(Number(id)) || null,
    getShipEntityForSession: () => scene.getEntityByID(PILOT),
    getCurrentSimTimeMs: () => scene.stamp * 1000,
    getGridBubbleIDForEntity: () => 1,
    isClientVisibleEntity: () => false,
    getGridBubbles: () => ({}),
    listDestinyBatchObservers: () => [],
    isGlobalBall: () => false,
    followShipEntity: (...args) => commands.followShipEntity(scene, ...args),
    followBall: (...args) => commands.followBall(scene, ...args),
    orbitShipEntity: (...args) => commands.orbitShipEntity(scene, ...args),
    orbit: (...args) => commands.orbit(scene, ...args),
    activateGenericModule: (_session, moduleItem) => {
      scene.shots.push(moduleItem.itemID);
      return { success: true };
    },
  });
  Object.defineProperty(scene, "nextDestinyStamp", { get: () => scene.stamp + 1 });
  scene.destinyTickDriver = {
    get nextDestinyStamp() { return scene.nextDestinyStamp; },
    advance: () => ({ due: 1, dropped: 0, evolveOnly: false, tickSimTimesMs: [(scene.stamp + 1) * 1000] }),
    completeEvolve: () => { scene.stamp += 1; },
  };
  return scene;
}

function addShip(scene, fields) {
  const ship = { kind: "ship", mode: "STOP", speedFraction: 1, position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 }, targetEntityID: null, radius: 40, bubbleID: 1,
    persistSpaceState: false, activeModuleEffects: new Map(), ...fields };
  scene.dynamicEntities.set(ship.itemID, ship);
  return ship;
}

function surfaceDistance(a, b) {
  return Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z)
    - a.radius - b.radius;
}

/**
 * Runs the game's own NPC movement, chase speed and weapon range gate against a player ship.
 * @param {{profile:object, weaponRange:number, startMeters:number, seconds:number, pilot?:object,
 *   lockMeters?:number, playerSpeed?:number}} input  player flies straight away from the pilot at playerSpeed
 * @returns {{firstShotAt:number|null, samples:{second:number, distance:number, speed:number, inRange:boolean}[]}}
 */
function runChase(input) {
  const { syncNpcChaseVelocity, syncNpcMovement, syncNpcPropulsion, syncNpcWeapons } =
    load("space/npc/npcBehaviorLoop.js").__testing;
  const { runDueDestinyTicks } = load("space/runtime/destinyTick.js");
  const scene = createScene();
  const playerSpeed = input.playerSpeed || 0;
  const player = addShip(scene, { itemID: PLAYER, mass: 1e7, inertia: 0.5, maxVelocity: Math.max(playerSpeed, 1),
    mode: playerSpeed > 0 ? "GOTO" : "STOP", direction: { x: 1, y: 0, z: 0 }, targetPoint: { x: 1e12, y: 0, z: 0 },
    velocity: { x: playerSpeed, y: 0, z: 0 } });
  const pilot = addShip(scene, { itemID: PILOT, nativeNpc: true, mass: 1.1e6, inertia: 3.2, maxVelocity: 360,
    position: { x: -(input.startMeters + 80), y: 0, z: 0 },
    weapons: [{ itemID: WEAPON, range: input.weaponRange, npcEffectName: "" }], ...input.pilot });
  const controller = {};
  const { profile } = input;
  const directive = { movementMode: profile.movementMode || "orbit", orbitDistanceMeters: profile.orbitDistanceMeters,
    followRangeMeters: profile.followRangeMeters };
  const samples = [];
  let firstShotAt = null;
  let nextThinkMs = 0;
  for (let second = 0; second < input.seconds; second += 1) {
    const now = scene.getCurrentSimTimeMs();
    if (now >= nextThinkMs) {
      syncNpcChaseVelocity(scene, pilot, controller, profile, player);
      syncNpcMovement(scene, pilot, player, directive);
      syncNpcPropulsion(scene, pilot, player, profile);
      const locked = surfaceDistance(pilot, player) <= (input.lockMeters || Infinity);
      if (locked) syncNpcWeapons(scene, pilot, player);
      nextThinkMs = now + (locked ? THINK_LOCKED_MS : THINK_BEFORE_LOCK_MS);
      if (firstShotAt === null && scene.shots.length > 0) firstShotAt = second;
    }
    runDueDestinyTicks(scene, (scene.stamp + 1) * 1000);
    const distance = surfaceDistance(pilot, player);
    samples.push({ second, distance, speed: Math.hypot(pilot.velocity.x, pilot.velocity.y, pilot.velocity.z),
      inRange: distance <= input.weaponRange });
  }
  return { firstShotAt, samples };
}

/** The profile the game fights with: the base profile of the controller under its normalized overrides. */
function effectiveProfile(controller) {
  const { normalizeBehaviorOverrides } = load("space/npc/npcBehaviorLoop.js");
  return { ...controller.behaviorProfile, ...normalizeBehaviorOverrides(controller.behaviorOverrides) };
}

module.exports = { SRC, runChase, effectiveProfile };
