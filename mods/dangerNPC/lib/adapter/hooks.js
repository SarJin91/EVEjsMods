"use strict";

const path = require("node:path");

const { SEAMS, TYPE_SEAMS, WRAP_CONSUMERS, HIDE, requestFile, normalizedPath, isServerFile, seamFor, cacheEntryOf,
  serverSrcOf, probe } = require("./seams");
const rows = require("./rows");
const assistanceHide = require("./assistanceHide");

const BAD_STATES = Object.freeze(["drift", "refused"]);

function createSeamMonitor(log, tag) {
  const names = [...SEAMS.map((seam) => seam.name), HIDE.name, "scene", "types"];
  const states = Object.fromEntries(names.map((name) => [name, "pending"]));
  const drift = {};
  const loadout = { built: false, rows: 0, invalid: new Set(), injected: false };

  function set(name, state) {
    states[name] = state;
  }

  function stateOf(name) {
    return states[name] || "pending";
  }

  function noteDrift(name, missing) {
    drift[name] = (drift[name] || 0) + 1;
    states[name] = "drift";
    log.warn(`${tag} seam ${name} drift: missing ${missing.join(", ")}; dependent part off`);
  }

  function noteMissed(name, file) {
    drift[name] = (drift[name] || 0) + 1;
    states[name] = "drift";
    log.warn(`${tag} seam ${name} drift: ${file} was loaded before the hook; dependent part off`);
  }

  function noteRows(outcome, detail) {
    if (outcome !== "built") {
      set("rows", "refused");
      log.warn(`${tag} loadout rows not injected: ${detail.reason}`);
      return;
    }
    loadout.built = true;
    loadout.rows = detail.rows;
    loadout.invalid = new Set(detail.invalid.map((entry) => entry.fitId));
    loadout.injected = detail.rows > 0;
    for (const entry of detail.invalid) log.warn(`${tag} fit ${entry.fitId} invalid: ${entry.detail}; row skipped`);
  }

  function loadoutState() {
    return Object.freeze({ built: loadout.built, injected: loadout.injected, invalid: loadout.invalid });
  }

  function status() {
    const values = Object.values(states);
    let summary = "ok";
    if (values.some((value) => BAD_STATES.includes(value))) summary = "drift";
    else if (values.includes("pending")) summary = "pending";
    return { summary, states: Object.freeze({ ...states }), loadoutsInjected: loadout.injected };
  }

  function stats() {
    return { fitInvalid: loadout.invalid.size, loadoutRows: loadout.rows, seamDrift: Object.freeze({ ...drift }) };
  }

  return Object.freeze({ set, stateOf, noteDrift, noteMissed, noteRows, loadoutState, status, stats });
}

function typeLookupOf(serverSrc, requireFn, monitor) {
  const registryModule = requireFn(path.join(serverSrc, TYPE_SEAMS.registry.file));
  const fittingModule = requireFn(path.join(serverSrc, TYPE_SEAMS.fitting.file));
  const resolveType = registryModule && registryModule[TYPE_SEAMS.registry.symbol];
  const hasEffect = fittingModule && fittingModule[TYPE_SEAMS.fitting.symbol];
  const missing = [];
  if (typeof resolveType !== "function") missing.push(TYPE_SEAMS.registry.symbol);
  if (typeof hasEffect !== "function") missing.push(TYPE_SEAMS.fitting.symbol);
  if (missing.length > 0) {
    monitor.noteDrift("types", missing);
    return null;
  }
  monitor.set("types", "ok");
  return Object.freeze({
    typeExists: (typeId) => Boolean(resolveType(typeId)),
    typeHasEffect: (typeId, effectName) => hasEffect(typeId, effectName) === true,
  });
}

const isLoaded = (entry) => !entry || entry.loaded === true;

/**
 * Wraps Module._load once. A seam is accepted when its symbols are present; partial exports of a module that is still
 * loading stay open and are probed again later. Modules already in the cache at install time are handled up front.
 * @param {{moduleApi:object, registry:object, catalog:object, monitor:object, log:object, tag:string,
 *   requireFn?:Function, isActive?:Function}} deps
 */
function installHooks(deps) {
  const { moduleApi, registry, catalog, monitor, log, tag } = deps;
  const requireFn = deps.requireFn || require;
  const isActive = typeof deps.isActive === "function" ? deps.isActive : () => false;
  const open = new Set([...SEAMS.map((seam) => seam.name), HIDE.name]);
  const partial = new Map();
  const resolved = {};
  let rowsEnsure = null;

  const cacheOf = () => (moduleApi && moduleApi._cache && typeof moduleApi._cache === "object" ? moduleApi._cache : null);

  function close(name) {
    open.delete(name);
    partial.delete(name);
  }

  function acceptRows(seam, exports, fullPath) {
    const serverSrc = serverSrcOf(fullPath, seam);
    const result = rows.install(exports, {
      build: () => rows.buildLoadoutRows({ fits: catalog.listFits(), loadoutRowOf: catalog.loadoutRowOf,
        lookup: typeLookupOf(serverSrc, requireFn, monitor) }),
      onOutcome: monitor.noteRows,
    });
    if (!result.ok) {
      monitor.set("rows", "refused");
      log.warn(`${tag} loadout rows wrap refused: ${result.reason}`);
      return;
    }
    const wrapped = exports[rows.METHOD];
    rowsEnsure = wrapped && wrapped[rows.WRAPPED] ? wrapped[rows.WRAPPED].ensure : null;
    monitor.set("rows", "ok");
  }

  function offer(seam, exports, fullPath, entry) {
    if (!open.has(seam.name)) return;
    const checked = probe(exports, seam);
    if (checked.ok) {
      close(seam.name);
      if (seam.name === "rows") {
        acceptRows(seam, exports, fullPath);
        return;
      }
      resolved[seam.name] = exports;
      monitor.set(seam.name, "ok");
      return;
    }
    if (isLoaded(entry)) {
      close(seam.name);
      monitor.noteDrift(seam.name, checked.missing);
      return;
    }
    partial.set(seam.name, { seam, entry, fullPath });
  }

  function settle() {
    if (partial.size === 0) return;
    for (const [name, item] of [...partial]) {
      if (item.entry.loaded !== true) continue;
      partial.delete(name);
      offer(item.seam, item.entry.exports, item.fullPath, item.entry);
    }
  }

  function noteConsumer(fullPath, entry) {
    if (!isLoaded(entry)) return;
    for (const [name, tail] of Object.entries(WRAP_CONSUMERS)) {
      if (open.has(name) && isServerFile(fullPath, tail)) {
        close(name);
        monitor.noteMissed(name, tail);
      }
    }
    if (open.has(HIDE.name) && isServerFile(fullPath, HIDE.consumer)) {
      close(HIDE.name);
      monitor.noteMissed(HIDE.name, HIDE.consumer);
    }
  }

  function hideFor(parentPath, fullPath, result) {
    if (!open.has(HIDE.name) || !isServerFile(parentPath, HIDE.consumer) || !isServerFile(fullPath, HIDE.source)) {
      return result;
    }
    close(HIDE.name);
    const made = assistanceHide.hiddenView(result, { roleOf: registry.roleOf, isActive });
    if (!made.ok) {
      monitor.noteDrift(HIDE.name, [assistanceHide.METHOD]);
      return result;
    }
    monitor.set(HIDE.name, "ok");
    return made.view;
  }

  const cache = cacheOf();
  if (cache) {
    const cached = Object.keys(cache).map((file) => ({ fullPath: normalizedPath(file), entry: cache[file] }))
      .filter((item) => item.entry && typeof item.entry === "object");
    for (const item of cached) noteConsumer(item.fullPath, item.entry);
    for (const item of cached) {
      const seam = seamFor(item.fullPath);
      if (seam) offer(seam, item.entry.exports, item.fullPath, item.entry);
    }
  }

  const originalLoad = moduleApi._load;
  moduleApi._load = function dangerNpcHookedLoad(request, parent) {
    const result = originalLoad.apply(this, arguments);
    if (open.size === 0) return result;
    try {
      const file = requestFile(request, parent && parent.filename);
      if (!file) return result;
      const fullPath = normalizedPath(file);
      const entry = cacheEntryOf(cacheOf(), file);
      const seam = seamFor(fullPath);
      if (seam) offer(seam, result, fullPath, entry);
      noteConsumer(fullPath, entry);
      return hideFor(normalizedPath(parent.filename), fullPath, result);
    } catch (error) {
      log.warn(`${tag} module hook failed: ${(error && error.message) || error}`);
      return result;
    }
  };

  function ensureRows() {
    if (typeof rowsEnsure !== "function") return;
    try {
      rowsEnsure();
    } catch (_error) {
      return;
    }
  }

  return Object.freeze({
    pending: () => [...open],
    settle,
    resolve(name) {
      settle();
      return resolved[name] || null;
    },
    stateOf: monitor.stateOf,
    ensureRows,
  });
}

module.exports = { createSeamMonitor, installHooks, typeLookupOf };
