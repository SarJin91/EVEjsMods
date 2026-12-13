"use strict";

const path = require("node:path");

const isMap = (value) => value instanceof Map;
const isFunction = (value) => typeof value === "function";

const SEAMS = Object.freeze([
  Object.freeze({ name: "rows", tail: "space/npc/capitals/capitalNpcCatalog",
    symbols: Object.freeze({ getCapitalNpcGeneratedRows: isFunction }) }),
  Object.freeze({ name: "equipment", tail: "space/npc/npcEquipment",
    symbols: Object.freeze({ getNpcAssistanceModules: isFunction, estimateNpcAssistanceEffectiveRange: isFunction }) }),
  Object.freeze({ name: "behavior", tail: "space/npc/npcBehaviorLoop",
    symbols: Object.freeze({ resolveNpcAssistanceNeedRatio: isFunction }) }),
  Object.freeze({ name: "service", tail: "space/npc/npcService",
    symbols: Object.freeze({ issueManualOrder: isFunction, wakeNpcController: isFunction }) }),
  Object.freeze({ name: "runtime", tail: "space/runtime", symbols: Object.freeze({ scenes: isMap }) }),
  Object.freeze({ name: "capacitor", tail: "space/runtime/entityCapacitor",
    symbols: Object.freeze({ getEntityCapacitorRatio: isFunction }) }),
  Object.freeze({ name: "damage", tail: "space/combat/damage",
    symbols: Object.freeze({ getEntityMaxHealthLayers: isFunction, getEntityCurrentHealthLayers: isFunction }) }),
]);

const SCENE_METHODS = Object.freeze(["getEntityByID", "getTargetsForEntity", "finalizeTargetLock",
  "activateGenericModule", "deactivateGenericModule", "getCurrentSimTimeMs"]);

const TYPE_SEAMS = Object.freeze({
  registry: Object.freeze({ file: "services/inventory/itemTypeRegistry", symbol: "resolveItemByTypeID" }),
  fitting: Object.freeze({ file: "services/fitting/liveFittingState", symbol: "typeHasEffectName" }),
});

const WRAP_CONSUMERS = Object.freeze({ rows: "space/npc/npcData" });

const HIDE = Object.freeze({ name: "hide", source: "space/npc/npcEquipment", consumer: "space/npc/npcBehaviorLoop" });

const SERVER_SRC_TAIL = "/server/src/";

/** Absolute platform path of a relative or absolute request; null for bare names. */
function requestFile(request, parentFilename) {
  if (typeof request !== "string" || typeof parentFilename !== "string") return null;
  if (!request.startsWith(".") && !path.isAbsolute(request)) return null;
  return path.resolve(path.dirname(parentFilename), request);
}

/** Slash-normalized path without `.js` and `/index`. */
function normalizedPath(file) {
  if (typeof file !== "string") return null;
  let full = file.replace(/\\/gu, "/");
  if (full.endsWith(".js")) full = full.slice(0, -3);
  if (full.endsWith("/index")) full = full.slice(0, -6);
  return full;
}

function resolvedRequest(request, parentFilename) {
  return normalizedPath(requestFile(request, parentFilename));
}

function isServerFile(fullPath, tail) {
  return typeof fullPath === "string" && fullPath.endsWith(SERVER_SRC_TAIL + tail);
}

function seamFor(fullPath) {
  if (typeof fullPath !== "string") return null;
  return SEAMS.find((seam) => isServerFile(fullPath, seam.tail)) || null;
}

/** Module cache entry of a resolved request file (`x`, `x.js` or `x/index.js`). */
function cacheEntryOf(cache, file) {
  if (!cache || typeof cache !== "object" || typeof file !== "string") return null;
  for (const key of [file, `${file}.js`, path.join(file, "index.js")]) {
    const entry = cache[key];
    if (entry && typeof entry === "object") return entry;
  }
  return null;
}

function serverSrcOf(fullPath, seam) {
  return fullPath.slice(0, fullPath.length - seam.tail.length);
}

/** @returns {{ok:true}|{ok:false, reason:"DRIFT", missing:string[]}} */
function probe(exports, seam) {
  const missing = [];
  for (const [symbol, check] of Object.entries(seam.symbols)) {
    if (!exports || (typeof exports !== "object" && typeof exports !== "function") || !check(exports[symbol])) {
      missing.push(symbol);
    }
  }
  return missing.length === 0 ? { ok: true } : { ok: false, reason: "DRIFT", missing };
}

function missingSceneMethods(scene) {
  if (!scene || typeof scene !== "object") return [...SCENE_METHODS];
  return SCENE_METHODS.filter((method) => typeof scene[method] !== "function");
}

module.exports = { SEAMS, SCENE_METHODS, TYPE_SEAMS, WRAP_CONSUMERS, HIDE, requestFile, normalizedPath, resolvedRequest,
  isServerFile, seamFor, cacheEntryOf, serverSrcOf, probe, missingSceneMethods };
