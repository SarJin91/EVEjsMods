"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const FILE = path.join(SRC, "services", "security", "crimewatchState.js");
const REAL = new Set(["common/numbers.js", "common/clone.js", "space/entityConstants.js"]);

function inert() {
  return new Proxy(function standIn() {}, {
    get: (target, key) => (key === "prototype" || typeof key === "symbol" ? target[key] : inert()),
    apply: () => undefined,
  });
}

// Runs the real crimewatchState.js on in-memory tables.
function createCrimewatch({ characterIds, nowMs }) {
  const known = new Set(characterIds);
  const states = new Map();
  const engagements = new Map();
  const world = { reads: 0, writes: 0, failWrites: false };
  const done = () => {
    world.writes += 1;
    return world.failWrites ? { success: false, errorMsg: "WRITE_ERROR" } : { success: true };
  };
  const keyOf = (a, b) => [a, b].sort((x, y) => x - y).join(":");
  const standIns = {
    "services/character/characterState.js": {
      getCharacterRecord(id) {
        world.reads += 1;
        return known.has(id) ? { characterID: id, securityStatus: 0 } : null;
      },
      updateCharacterRecord: done,
    },
    "services/security/crimewatchRuntimeState.js": {
      getCharacterState: (id) => states.get(id) || null,
      upsertCharacterState(state) {
        const result = done();
        if (result.success) states.set(state.characterID, structuredClone(state));
        return result;
      },
      removeCharacterState: done,
      getLimitedEngagement: (a, b) => engagements.get(keyOf(a, b)) || null,
      listLimitedEngagements: () => [...engagements.values()],
      upsertLimitedEngagement(row) {
        engagements.set(keyOf(row.firstCharacterID, row.secondCharacterID), structuredClone(row));
        return done();
      },
      removeLimitedEngagement: done,
      listCharacterStates: () => [...states.values()],
      getStoreVersion: () => 1,
    },
    "services/security/systemSecurity.js": {
      getSolarSystemPseudoSecurity: () => 1, isExordiumSystem: () => false,
      isHighSecuritySystem: () => true, isLowSecuritySystem: () => false,
    },
    "services/chat/sessionRegistry.js": { findSessionByCharacterID: () => null, getSessions: () => [] },
    "space/runtime/runtimeClock.js": { getWallclockNowMs: () => nowMs },
  };
  const native = createRequire(FILE);
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (request === "path" || request.startsWith("node:")) return native(request);
    const rel = path.relative(SRC, native.resolve(request)).split(path.sep).join("/");
    if (standIns[rel]) return standIns[rel];
    return REAL.has(rel) ? native(request) : inert();
  };
  vm.compileFunction(fs.readFileSync(FILE, "utf8"), ["exports", "require", "module", "__filename", "__dirname"],
    { filename: FILE })(mod.exports, localRequire, mod, FILE, path.dirname(FILE));
  world.api = mod.exports;
  return world;
}

module.exports = { createCrimewatch };
