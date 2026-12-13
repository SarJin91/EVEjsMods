"use strict";

const path = require("node:path");

const { createEquipmentView } = require("./equipmentView");

const SERVER_SRC_TAIL = "/server/src/";
const CONSUMER = "space/npc/npcBehaviorLoop";
const SOURCE = "space/npc/npcEquipment";
const PROBE_DELAY_MS = 60000;
const MS_PER_MINUTE = 60000;

const DEPENDENCIES = Object.freeze([
  Object.freeze({ name: "hostile", tail: "space/modules/hostileModuleRuntime",
    symbol: "collectWeaponModifierEntriesForTarget", takes: "module" }),
  Object.freeze({ name: "assistance", tail: "space/modules/assistanceModuleRuntime",
    symbol: "collectWeaponModifierEntriesForTarget", takes: "module" }),
  Object.freeze({ name: "applyModifierGroups", tail: "services/dogma/evaluator/arithmetic",
    symbol: "applyModifierGroups", takes: "symbol" }),
  Object.freeze({ name: "isMissileWeaponFamily", tail: "space/combat/weaponDogma",
    symbol: "isMissileWeaponFamily", takes: "symbol" }),
]);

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

function isServerFile(fullPath, tail) {
  return typeof fullPath === "string" && fullPath.endsWith(SERVER_SRC_TAIL + tail);
}

function cacheEntryOf(cache, file) {
  if (!cache || typeof cache !== "object" || typeof file !== "string") return null;
  for (const key of [file, `${file}.js`, path.join(file, "index.js")]) {
    const entry = cache[key];
    if (entry && typeof entry === "object") return entry;
  }
  return null;
}

function defaultSetTimer(fn, ms, repeat) {
  const timer = repeat ? setInterval(fn, ms) : setTimeout(fn, ms);
  if (timer && typeof timer.unref === "function") timer.unref();
  return timer;
}

function statsLine(stats) {
  return `missiles=${stats.missileAdjusted} ranges=${stats.rangeBuilds}/${stats.rangeCacheHits} ` +
    `depsMissing=${stats.depsMissing} errors=${stats.errors}`;
}

/**
 * @param {{moduleApi:object, config:object, log:{info:Function, warn:Function}, stats:object,
 *   setTimer?:(fn:Function, ms:number, repeat:boolean) => unknown}} deps
 * @returns {{state:() => ("pending"|"served"|"drift"|"missed"), probe:() => string}}
 */
function installHook(deps) {
  const { moduleApi, config, log, stats } = deps;
  const setTimer = typeof deps.setTimer === "function" ? deps.setTimer : defaultSetTimer;
  const cacheOf = () => (moduleApi._cache && typeof moduleApi._cache === "object" ? moduleApi._cache : null);
  let state = "pending";
  let driftMissing = [];
  let serverSrc = null;
  let resolvedDeps = null;
  let errorLogged = false;

  function readDeps() {
    if (resolvedDeps) return resolvedDeps;
    const cache = cacheOf();
    const found = {};
    const missing = [];
    for (const dep of DEPENDENCIES) {
      const entry = cache && serverSrc ? cache[path.resolve(serverSrc, `${dep.tail}.js`)] : null;
      const exported = entry && entry.loaded === true && entry.exports ? entry.exports : null;
      if (!exported || typeof exported[dep.symbol] !== "function") {
        missing.push(`${path.posix.basename(dep.tail)}.${dep.symbol}`);
        continue;
      }
      found[dep.name] = dep.takes === "module" ? exported : exported[dep.symbol];
    }
    if (missing.length > 0) return { ok: false, missing };
    resolvedDeps = { ok: true, ...found };
    return resolvedDeps;
  }

  function onError(error) {
    if (errorLogged) return;
    errorLogged = true;
    log.warn(`adjustment failed, EveJS result kept: ${(error && error.stack) || error}`);
  }

  function probe() {
    if (state === "missed") return "DRIFT: npcBehaviorLoop was loaded before the hook - fix inactive";
    if (state === "drift") return `DRIFT: missing ${driftMissing.join(", ")} - fix inactive`;
    if (state === "pending") return "probe: npcBehaviorLoop not loaded yet";
    const checked = readDeps();
    if (checked.ok) return "probe: passed";
    return `DRIFT: missing ${checked.missing.join(", ")} - adjustments pass through`;
  }

  function startTimers() {
    setTimer(() => {
      const message = probe();
      if (message.startsWith("DRIFT")) log.warn(message);
      else log.info(message);
    }, PROBE_DELAY_MS, false);
    const minutes = Number(config.statsLogMinutes) || 0;
    if (minutes <= 0) return;
    let last = statsLine(stats);
    setTimer(() => {
      const line = statsLine(stats);
      if (line === last) return;
      last = line;
      log.info(line);
    }, minutes * MS_PER_MINUTE, true);
  }

  function serve(result, fullPath) {
    serverSrc = fullPath.slice(0, fullPath.length - SOURCE.length);
    const made = createEquipmentView(result, { config, deps: readDeps, stats, onError });
    if (!made.ok) {
      state = "drift";
      driftMissing = made.missing;
      log.warn(probe());
      return result;
    }
    state = "served";
    log.info(`equipment view served to npcBehaviorLoop (missiles=${config.entityMissiles ? "on" : "off"}, ` +
      `rangeGate=${config.rangeGate ? "on" : "off"})`);
    startTimers();
    return made.view;
  }

  const cache = cacheOf();
  if (cache && Object.keys(cache).some((file) => isServerFile(normalizedPath(file), CONSUMER))) {
    state = "missed";
    log.warn(probe());
    return Object.freeze({ state: () => state, probe });
  }

  const previousLoad = moduleApi._load;
  moduleApi._load = function npcWeaponDisruptionLoad(request, parent) {
    const result = previousLoad.apply(this, arguments);
    if (state !== "pending") return result;
    try {
      const file = requestFile(request, parent && parent.filename);
      if (!file) return result;
      const fullPath = normalizedPath(file);
      if (isServerFile(fullPath, SOURCE) && isServerFile(normalizedPath(parent.filename), CONSUMER)) {
        return serve(result, fullPath);
      }
      if (isServerFile(fullPath, CONSUMER)) {
        const entry = cacheEntryOf(cacheOf(), file);
        if (!entry || entry.loaded === true) {
          state = "missed";
          log.warn(probe());
        }
      }
    } catch (error) {
      log.warn(`module hook failed: ${(error && error.message) || error}`);
    }
    return result;
  };

  return Object.freeze({ state: () => state, probe });
}

module.exports = { CONSUMER, SOURCE, DEPENDENCIES, requestFile, normalizedPath, isServerFile, statsLine, installHook };
