"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");

// Files of the game that need no database; every other dependency is an inert stand-in.
const REAL = new Set([
  "common/numbers.js",
  "common/vector.js",
  "space/destiny/constants.js",
  "space/destiny/simulation/evolve.js",
  "space/destiny/stream/ballEncoding.js",
  "space/destiny/batching/destinyHistory.js",
  "space/destiny/identity/entityID.js",
]);
const COMPILED = new Set([
  "space/runtime/destinyTick.js",
  "space/runtime/scene/evolve.js",
  "space/runtime/scene/movementQueue.js",
  "space/runtime/scene/destinyHistory.js",
  "space/runtime/scene/dynamicEntities.js",
  "space/destiny/commands/movementQueueing.js",
  "space/destiny/commands/subwarpCommands.js",
]);

function inert() {
  return new Proxy(function standIn() {}, {
    get: (target, key) => (key === "prototype" || typeof key === "symbol" ? target[key] : inert()),
    apply: () => undefined,
  });
}

const compiled = new Map();

function load(rel) {
  if (REAL.has(rel)) return require(path.join(SRC, rel));
  if (!COMPILED.has(rel)) return inert();
  if (compiled.has(rel)) return compiled.get(rel).exports;
  const file = path.join(SRC, rel);
  const native = createRequire(file);
  const mod = { exports: {} };
  compiled.set(rel, mod);
  const localRequire = (request) => {
    if (request === "path" || request.startsWith("node:")) return native(request);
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

function createSceneClass() {
  const numbers = load("common/numbers.js");
  const vector = load("common/vector.js");
  const noop = () => {};
  const commands = load("space/destiny/commands/subwarpCommands.js").createMovementSubwarpCommands({
    ...vector, toFiniteNumber: numbers.toFiniteNumber, toInt: numbers.toInt, roundNumber: numbers.roundNumber,
    armMovementTrace: noop, logMovementDebug: noop, persistShipEntity: noop, summarizeVector: noop,
    clearTrackingState: require(path.join(SRC, "space/destiny/simulation/motionState.js")).clearTrackingState,
  });
  class SolarSystemScene {
    constructor() {
      this.systemID = 30002086;
      this.dynamicEntities = new Map();
      this.droneEntityIDs = new Set();
      this.fighterEntityIDs = new Set();
      this.stamp = 100;
      this.positionAuthority = { unregisterEntity: noop };
    }
  }
  const proto = SolarSystemScene.prototype;
  for (const file of ["evolve", "movementQueue", "destinyHistory"]) {
    Object.assign(proto, load(`space/runtime/scene/${file}.js`));
  }
  proto.unregisterDynamicEntity = load("space/runtime/scene/dynamicEntities.js").unregisterDynamicEntity;
  Object.assign(proto, {
    getEntityByID(id) { return this.dynamicEntities.get(Number(id)) || null; },
    getCurrentSimTimeMs() { return this.stamp * 1000; },
    getGridBubbleIDForEntity: (entity) => entity.bubbleID,
    orbitShipEntity(...args) { return commands.orbitShipEntity(this, ...args); },
    isClientVisibleEntity: () => false,
    getGridBubbles: () => ({}),
    listDestinyBatchObservers: () => [],
    isGlobalBall: () => false,
    updateGridBubbles: noop,
    routeDestinyTickQueue: noop,
    sendDestinyTickOutput: noop,
    stopDronesOfDepartedControllers: noop,
    sendDueMidWarpTransmissions: noop,
    reboxBall: noop,
    queueBallHistory: noop,
    clearAllTargetingForEntity: noop,
    removeBallFromGridBubbles: noop,
    unindexDynamicEntityExpiry: noop,
    unindexCommandBurstExpiry: noop,
    broadcastRemoveBall: noop,
  });
  Object.defineProperty(proto, "nextDestinyStamp", { get() { return this.stamp + 1; } });
  return SolarSystemScene;
}

function runDestinyTicks(scene, count) {
  const { runDueDestinyTicks } = load("space/runtime/destinyTick.js");
  scene.destinyTickDriver = {
    get nextDestinyStamp() { return scene.nextDestinyStamp; },
    advance: () => ({ due: count, dropped: 0, evolveOnly: false,
      tickSimTimesMs: Array.from({ length: count }, (_v, i) => (scene.stamp + i + 1) * 1000) }),
    completeEvolve: () => { scene.stamp += 1; },
  };
  return runDueDestinyTicks(scene, (scene.stamp + count) * 1000);
}

module.exports = { createSceneClass, runDestinyTicks };
