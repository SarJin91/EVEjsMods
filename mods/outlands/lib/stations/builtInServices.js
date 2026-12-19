"use strict";

const { isStationType, STATION_TYPE_IDS } = require("./types");
const { builtInsOf, recordBuiltIn, forgetBuiltIns } = require("./builtIns");
const { idOf } = require("../hangar/usage");

const GENERATION_KEY = "outlandsBuiltInsGen";
const ONLINED_KEY = "outlandsBuiltInsOnlined";
const RECEIPT_PREFIX = "outlands-builtin";
const MS_PER_MINUTE = 60 * 1000;
const RECEIPT_MISMATCH = "IDEMPOTENCY_RECEIPT_MISMATCH";
const STRUCTURE_DAMAGED = "STRUCTURE_DAMAGED";
const HOURLY_FUEL_ATTRIBUTE = 2109;
const ONLINE_FUEL_ATTRIBUTE = 2110;
const SERVICE_FUEL_BONUS_ATTRIBUTE = 2339;
const NO_FUEL_BONUS = -100;
const FUEL_MODIFIER_DOMAIN = "structureID";
const FUEL_MODIFIER_FUNC = "LocationGroupModifier";
const FUEL_PACK_TEXT = "customTypes pack outlands-stations version 3 is not loaded";

const SPECS = Object.freeze([
  Object.freeze({ typeID: 35899, moduleGroupID: 1322, serviceKey: "REPROCESSING", setting: "stationBuiltInReprocessing",
    label: "reprocessing" }),
  Object.freeze({ typeID: 35878, moduleGroupID: 1415, serviceKey: "MANUFACTURING_BASIC",
    setting: "stationBuiltInManufacturing", label: "manufacturing" }),
  Object.freeze({ typeID: 35894, moduleGroupID: 1321, serviceKey: "MEDICAL", setting: "stationBuiltInCloneBay",
    label: "clone bay" }),
]);

const ONLINE_STATE_NAMES = Object.freeze(["SHIELD_VULNERABLE", "ARMOR_REINFORCE", "ARMOR_VULNERABLE", "HULL_REINFORCE",
  "HULL_VULNERABLE"]);

const MODULES = Object.freeze({
  state: "services/structure/structureState",
  items: "services/inventory/itemStore",
  serviceModules: "services/structure/structureServiceModules",
  constants: "services/structure/structureConstants",
  authority: "services/structure/structureServiceAuthority",
  fitting: "services/fitting/liveFittingState",
});

const FUNCTIONS = Object.freeze({
  state: ["listStructures", "getStructureByID", "updateStructureRecord", "registerStructureChangeListener"],
  items: ["grantItemToOwnerLocationIdempotent", "listContainerItems", "findItemById"],
  serviceModules: ["tryAutoOnlineFittedStructureServiceModule", "syncStructureServiceModuleState"],
  fitting: ["getTypeEffectRecords", "getTypeAttributeMap"],
});

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function specsFor(settings) {
  if (!settings || settings.stationBuiltInServices !== true) return [];
  return SPECS.filter((spec) => settings[spec.setting] === true);
}

function flagsOf(record) {
  return record && record.devFlags && typeof record.devFlags === "object" ? record.devFlags : {};
}

function generationOf(record) {
  const value = Number(flagsOf(record)[GENERATION_KEY]);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function onlinedOf(record) {
  const raw = flagsOf(record)[ONLINED_KEY];
  const markers = {};
  if (!raw || typeof raw !== "object") return markers;
  for (const [typeID, itemID] of Object.entries(raw)) {
    if (idOf(typeID) > 0 && idOf(itemID) > 0) markers[String(idOf(typeID))] = idOf(itemID);
  }
  return markers;
}

function writeFlags(structureID, deps, change) {
  const result = deps.updateStructureRecord(structureID, (record) => {
    const devFlags = { ...flagsOf(record) };
    change(devFlags, record);
    return { ...record, devFlags };
  });
  return result && result.success === true ? { ok: true }
    : { ok: false, reason: (result && result.errorMsg) || "UPDATE_FAILED" };
}

function writeGeneration(structureID, generation, deps) {
  return writeFlags(structureID, deps, (devFlags, record) => {
    devFlags[GENERATION_KEY] = Math.max(generationOf(record), generation);
  });
}

function isEligible(structure, onlineStates) {
  return Boolean(structure) && !structure.destroyedAt && isStationType(structure.typeID)
    && onlineStates.has(Number(structure.state));
}

function fittedModule(deps, structureID, itemID, typeID) {
  const item = idOf(itemID) ? deps.findItemById(idOf(itemID)) : null;
  if (!item || idOf(item.locationID) !== structureID || idOf(item.typeID) !== typeID) return null;
  return deps.slotFlags.includes(Number(item.flagID)) ? item : null;
}

function receiptKeyOf(structureID, typeID, generation) {
  return `${RECEIPT_PREFIX}:${structureID}:${typeID}:${generation}`;
}

function grantedItemID(result) {
  const data = result && result.data ? result.data : {};
  const ids = Array.isArray(data.itemIDs) ? data.itemIDs : [];
  if (ids.length > 0) return idOf(ids[0]);
  const items = Array.isArray(data.items) ? data.items : [];
  return items.length > 0 ? idOf(items[0] && items[0].itemID) : 0;
}

function grantOnce(deps, ctx, flagID, generation) {
  return deps.grantItem(ctx.ownerID, ctx.structureID, flagID, ctx.spec.typeID, 1,
    { singleton: 1, moduleState: { online: false }, receiptKey: receiptKeyOf(ctx.structureID, ctx.spec.typeID, generation) });
}

function grantModule(deps, ctx, flagID, generation) {
  let result = grantOnce(deps, ctx, flagID, generation);
  if (result && result.success !== true && result.errorMsg === RECEIPT_MISMATCH) {
    const receipt = result.receipt || {};
    const receiptFlag = Number(receipt.flagID);
    if (receiptFlag !== flagID && deps.slotFlags.includes(receiptFlag) && idOf(receipt.typeID) === ctx.spec.typeID
      && idOf(receipt.locationID) === ctx.structureID) {
      result = grantOnce(deps, ctx, receiptFlag, generation);
    }
  }
  if (!result || result.success !== true) {
    return { ok: false, mismatch: Boolean(result && result.errorMsg === RECEIPT_MISMATCH),
      reason: (result && result.errorMsg) || "GRANT_FAILED" };
  }
  const item = fittedModule(deps, ctx.structureID, grantedItemID(result), ctx.spec.typeID);
  if (!item) return { ok: false, stale: result.duplicate === true, reason: "GRANTED_ITEM_MISSING" };
  return { ok: true, item };
}

function say(deps, level, line) {
  const logger = deps.logger;
  try {
    if (logger && typeof logger[level] === "function") logger[level](line);
    else if (logger && typeof logger.log === "function") logger.log(line);
  } catch (_ignored) {
  }
}

function sayOnce(deps, key, line) {
  if (!deps.warned || deps.warned.has(key)) return;
  deps.warned.add(key);
  say(deps, "log", line);
}

function skip(result, spec, reason) {
  result.skipped.push({ typeID: spec.typeID, reason });
}

function grantMissing(deps, ctx, result, live) {
  const occupied = new Set((deps.listContainerItems(null, ctx.structureID, null) || [])
    .map((item) => Number(item && item.flagID)).filter((flagID) => deps.slotFlags.includes(flagID)));
  const granted = [];
  for (const spec of deps.specs) {
    if (live.has(spec.typeID)) continue;
    const flagID = deps.slotFlags.find((flag) => !occupied.has(flag));
    if (flagID === undefined) {
      skip(result, spec, "NO_FREE_SLOT");
      sayOnce(deps, `${ctx.structureID}:${spec.typeID}:slot`,
        `stations: no free service slot for ${spec.typeID} at ${ctx.structureID}`);
      continue;
    }
    const specCtx = { ...ctx, spec };
    let outcome = grantModule(deps, specCtx, flagID, ctx.generation);
    if (!outcome.ok && (outcome.stale || outcome.mismatch)) {
      const bumped = writeGeneration(ctx.structureID, ctx.generation + 1, deps);
      if (!bumped.ok) {
        skip(result, spec, bumped.reason);
        continue;
      }
      ctx.generation += 1;
      if (outcome.mismatch) {
        result.retry = true;
        skip(result, spec, RECEIPT_MISMATCH);
        continue;
      }
      outcome = grantModule(deps, specCtx, flagID, ctx.generation);
    }
    if (!outcome.ok) {
      skip(result, spec, outcome.reason);
      sayOnce(deps, `${ctx.structureID}:${spec.typeID}:grant:${outcome.reason}`,
        `stations: built-in ${spec.label} not granted at ${ctx.structureID} - ${outcome.reason}`);
      continue;
    }
    occupied.add(Number(outcome.item.flagID));
    const recorded = recordBuiltIn(ctx.structureID, spec.typeID, outcome.item.itemID, deps);
    if (!recorded.ok) {
      result.retry = true;
      skip(result, spec, recorded.reason);
      say(deps, "logError", `stations: built-in ${spec.label} at ${ctx.structureID} not registered - ${recorded.reason}`);
      continue;
    }
    result.granted += 1;
    granted.push({ spec, itemID: idOf(outcome.item.itemID) });
  }
  return granted;
}

function onlineModules(deps, structureID, candidates, markers, result) {
  let changed = false;
  for (const { spec, itemID } of candidates) {
    const item = deps.findItemById(itemID);
    if (!item) continue;
    if (item.moduleState && item.moduleState.online === true) {
      markers[String(spec.typeID)] = itemID;
      changed = true;
      continue;
    }
    const outcome = deps.tryAutoOnline(structureID, item);
    if (outcome && outcome.success === true) {
      markers[String(spec.typeID)] = itemID;
      changed = true;
      result.onlined += 1;
    } else if (outcome && outcome.errorMsg === STRUCTURE_DAMAGED) {
      result.retry = true;
      skip(result, spec, STRUCTURE_DAMAGED);
    } else {
      const reason = (outcome && outcome.errorMsg) || "ONLINE_FAILED";
      skip(result, spec, reason);
      sayOnce(deps, `${structureID}:${spec.typeID}:online:${reason}`,
        `stations: built-in ${spec.label} at ${structureID} stays offline - ${reason}`);
    }
  }
  return changed;
}

function reconcileStation(structureID, deps) {
  const result = { ok: true, granted: 0, onlined: 0, retry: false, skipped: [] };
  const id = idOf(structureID);
  const structure = id ? deps.getStructureByID(id) : null;
  if (!isEligible(structure, deps.onlineStates)) return result;
  const ownerID = idOf(structure.ownerCorpID) || idOf(structure.ownerID);
  if (!ownerID) return result;

  const registry = builtInsOf(structure);
  const live = new Map();
  const dead = {};
  for (const spec of deps.specs) {
    const itemID = registry[String(spec.typeID)];
    if (!itemID) continue;
    if (fittedModule(deps, id, itemID, spec.typeID)) live.set(spec.typeID, itemID);
    else dead[String(spec.typeID)] = itemID;
  }
  const ctx = { structureID: id, ownerID, generation: generationOf(structure) };
  if (Object.keys(dead).length > 0) {
    const forgot = forgetBuiltIns(id, dead, deps);
    const bumped = forgot.ok ? writeGeneration(id, ctx.generation + 1, deps) : forgot;
    if (!bumped.ok) return { ...result, ok: false, reason: bumped.reason };
    ctx.generation += 1;
  }

  const granted = grantMissing(deps, ctx, result, live);
  const markers = onlinedOf(structure);
  const candidates = [...granted];
  for (const spec of deps.specs) {
    const itemID = live.get(spec.typeID);
    if (itemID && markers[String(spec.typeID)] !== itemID) candidates.push({ spec, itemID });
  }
  if (candidates.length > 0 && onlineModules(deps, id, candidates, markers, result)) {
    const marked = writeFlags(id, deps, (devFlags) => {
      devFlags[ONLINED_KEY] = { ...onlinedOf({ devFlags }), ...markers };
    });
    if (!marked.ok) say(deps, "logError", `stations: built-in services at ${id} online markers not saved - ${marked.reason}`);
  }
  if (result.granted > 0 || result.onlined > 0) {
    const synced = deps.syncServiceModules(id);
    if (!synced || synced.success !== true) {
      say(deps, "logError", `stations: service state sync failed at ${id} - ${(synced && synced.errorMsg) || "no result"}`);
    }
  }
  if (granted.length > 0) {
    say(deps, "log", `stations: built-in services on ${id}: ${granted.map((entry) => entry.spec.label).join(", ")}`);
  }
  return result;
}

function hasFuelModifier(effects, groupID, attributeID) {
  return effects.some((effect) => (effect && Array.isArray(effect.modifierInfo) ? effect.modifierInfo : [])
    .some((info) => info && String(info.domain || "") === FUEL_MODIFIER_DOMAIN
      && String(info.func || "") === FUEL_MODIFIER_FUNC && Number(info.groupID) === groupID
      && Number(info.modifyingAttributeID) === SERVICE_FUEL_BONUS_ATTRIBUTE
      && Number(info.modifiedAttributeID) === attributeID));
}

function fuelFree(stationTypeID, spec, fitting) {
  const effects = fitting.getTypeEffectRecords(stationTypeID);
  const attributes = fitting.getTypeAttributeMap(stationTypeID) || {};
  if (!Array.isArray(effects)) return false;
  return hasFuelModifier(effects, spec.moduleGroupID, ONLINE_FUEL_ATTRIBUTE)
    && hasFuelModifier(effects, spec.moduleGroupID, HOURLY_FUEL_ATTRIBUTE)
    && Number(attributes[SERVICE_FUEL_BONUS_ATTRIBUTE]) <= NO_FUEL_BONUS;
}

function checkFuel(specs, fitting, logger) {
  const needed = [];
  for (const spec of specs) {
    let missing = false;
    for (const stationTypeID of STATION_TYPE_IDS) {
      let free = false;
      try {
        free = fuelFree(stationTypeID, spec, fitting);
      } catch (err) {
        free = false;
        say({ logger }, "logError", `stations: fuel check of ${spec.label} at ${stationTypeID} failed - ${messageOf(err)}`);
      }
      if (free) continue;
      missing = true;
      say({ logger }, "logError", `stations: built-in ${spec.label} at ${stationTypeID} needs fuel - ${FUEL_PACK_TEXT}`);
    }
    if (missing) needed.push(spec.label);
  }
  return needed;
}

function loadVendor(requireGame, specs) {
  const loaded = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const result = typeof requireGame === "function" ? requireGame(relPath) : { ok: false, reason: "no_loader" };
    if (!result || result.ok !== true || result.exports === null || typeof result.exports !== "object") {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
    }
    loaded[key] = result.exports;
  }
  for (const [key, names] of Object.entries(FUNCTIONS)) {
    for (const name of names) {
      if (typeof loaded[key][name] !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE", detail: name };
    }
  }
  const slotFlags = loaded.serviceModules.STRUCTURE_SERVICE_SLOT_FLAGS;
  if (!Array.isArray(slotFlags) || slotFlags.length === 0 || !slotFlags.every((flag) => Number(flag) > 0)) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "STRUCTURE_SERVICE_SLOT_FLAGS" };
  }
  const states = loaded.constants.STRUCTURE_STATE || {};
  const onlineStates = new Set();
  for (const name of ONLINE_STATE_NAMES) {
    if (!(Number(states[name]) > 0)) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `STRUCTURE_STATE.${name}` };
    onlineStates.add(Number(states[name]));
  }
  const serviceIds = loaded.constants.STRUCTURE_SERVICE_ID || {};
  const byModule = loaded.authority.SERVICE_IDS_BY_MODULE_TYPE_ID || {};
  for (const spec of specs) {
    const services = byModule[spec.typeID];
    if (!(Number(serviceIds[spec.serviceKey]) > 0) || !Array.isArray(services)
      || !services.includes(serviceIds[spec.serviceKey])) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `SERVICE_IDS_BY_MODULE_TYPE_ID ${spec.typeID}` };
    }
  }
  return { ok: true, modules: loaded, slotFlags: Object.freeze(slotFlags.map(Number)), onlineStates };
}

function startBuiltInServices({ requireGame, settings, logger, builtIns, timers }) {
  const off = (reason, detail) => ({ ok: false, reason, detail, stop() {} });
  const specs = specsFor(settings);
  if (specs.length === 0) return off("DISABLED");
  if (!builtIns || builtIns.ok !== true) return off("PROTECTION_OFF");
  const loaded = loadVendor(requireGame, specs);
  if (!loaded.ok) return off(loaded.reason, loaded.detail);
  const { state, items, serviceModules, fitting } = loaded.modules;
  const fuelNeeded = checkFuel(specs, fitting, logger);
  const deps = {
    specs,
    slotFlags: loaded.slotFlags,
    onlineStates: loaded.onlineStates,
    logger,
    warned: new Set(),
    getStructureByID: (id) => state.getStructureByID(id, { refresh: false }),
    updateStructureRecord: (id, updater) => state.updateStructureRecord(id, updater),
    findItemById: (id) => items.findItemById(id),
    listContainerItems: (owner, location, flag) => items.listContainerItems(owner, location, flag),
    grantItem: (...args) => items.grantItemToOwnerLocationIdempotent(...args),
    tryAutoOnline: (id, item) => serviceModules.tryAutoOnlineFittedStructureServiceModule(id, item),
    syncServiceModules: (id) => serviceModules.syncStructureServiceModuleState(id),
  };
  const clock = timers || { setInterval, clearInterval, setImmediate };
  const defer = typeof clock.setImmediate === "function" ? (fn) => clock.setImmediate(fn) : (fn) => setImmediate(fn);
  const now = typeof clock.now === "function" ? () => clock.now() : () => Date.now();
  const retryMs = settings.stationServicesRetryMinutes * MS_PER_MINUTE;
  const retries = new Map();
  const pending = new Set();
  let stopped = false;

  function run(structureID) {
    let outcome;
    try {
      outcome = reconcileStation(structureID, deps);
    } catch (err) {
      outcome = { ok: false, reason: messageOf(err), retry: false };
    }
    if (!outcome.ok) say(deps, "logError", `stations: built-in services failed at ${structureID} - ${outcome.reason}`);
    if (outcome.retry) retries.set(structureID, now() + retryMs);
    else retries.delete(structureID);
    return outcome;
  }

  function flush() {
    if (stopped) return;
    const ids = [...pending];
    pending.clear();
    for (const structureID of ids) run(structureID);
  }

  function onStructuresChanged(payload) {
    if (stopped) return;
    try {
      const rows = (payload && Array.isArray(payload.nextRows) ? payload.nextRows : []).filter((row) => row
        && !row.destroyedAt && isStationType(row.typeID) && deps.onlineStates.has(Number(row.state)));
      if (rows.length === 0) return;
      const previous = new Map((Array.isArray(payload.previousRows) ? payload.previousRows : [])
        .filter(Boolean).map((row) => [row.structureID, Number(row.state)]));
      const wasEmpty = pending.size === 0;
      for (const row of rows) {
        if (previous.get(row.structureID) !== Number(row.state)) pending.add(row.structureID);
      }
      if (wasEmpty && pending.size > 0) defer(flush);
    } catch (err) {
      say(deps, "logError", `stations: built-in services check failed - ${messageOf(err)}`);
    }
  }

  function sweep() {
    if (stopped) return;
    const at = now();
    for (const [structureID, dueAt] of [...retries]) {
      if (dueAt <= at) run(structureID);
    }
  }

  const unregister = state.registerStructureChangeListener(onStructuresChanged);
  const handle = clock.setInterval(sweep, retryMs);
  if (handle && typeof handle.unref === "function") handle.unref();
  try {
    for (const structure of state.listStructures({ refresh: false }) || []) {
      if (structure && !structure.destroyedAt && isStationType(structure.typeID)) run(structure.structureID);
    }
  } catch (err) {
    say(deps, "logError", `stations: built-in services check failed - ${messageOf(err)}`);
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    pending.clear();
    retries.clear();
    clock.clearInterval(handle);
    if (typeof unregister === "function") unregister();
  }

  return { ok: true, specs, fuelNeeded, retries, onStructuresChanged, sweep, stop };
}

module.exports = { SPECS, MODULES, GENERATION_KEY, ONLINED_KEY, specsFor, fuelFree, reconcileStation,
  startBuiltInServices };
