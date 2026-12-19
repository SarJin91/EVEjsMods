"use strict";

const { MODULES } = require("../../lib/stations/index");
const { MODULES: SERVICE_MODULES, startBuiltInServices } = require("../../lib/stations/builtInServices");
const { REGISTRY_KEY } = require("../../lib/stations/builtIns");
const { cfg } = require("../helpers");

const CHAR = 90000001;
const CORP = 98000001;
const DEFAULT_PROFILE = 11;
const NULLSEC = 30000142;
const WORMHOLE = 31000005;
const ASTRAHUS = 35832;
const OFFICES = 3;
const ONLINE = 1;
const OFFLINE = 2;
const FULL_POWER = 1;
const LOW_POWER = 2;
const ANCHORING_STATE = 2;
const ANCHOR_VULNERABLE_STATE = 115;
const ONLINING_VULNERABLE_STATE = 102;

function createStationWorld(opts = {}) {
  const calls = { deploy: [], cores: [], services: [], abandon: [], groups: [], members: [], profiles: [],
    settings: [], logs: [], assigned: [], states: [] };
  const listeners = new Set();
  const structures = (opts.structures || []).map((entry) => ({ ...entry }));
  const items = { 1: { itemID: 1, typeID: opts.typeID || 341700 } };
  const profiles = [{ profileID: DEFAULT_PROFILE, corporationID: CORP, name: "Default Profile", isDefault: true }];
  const groups = [];
  let nextStructureID = 1030000000001;

  const serviceOriginal = function setStructureServiceState(structureID, serviceID, serviceState) {
    calls.services.push([structureID, serviceID, serviceState]);
    const structure = structures.find((entry) => entry.structureID === Number(structureID));
    if (structure) structure.serviceStates = { ...structure.serviceStates, [String(serviceID)]: serviceState };
    return { success: true };
  };
  const state = {
    listStructures: (options) => {
      if (!options || options.refresh !== false) throw new Error("refresh expected false");
      return structures.filter((entry) => !entry.destroyedAt).map((entry) => structuredClone(entry));
    },
    getStructureByID: (id) => structures.find((entry) => entry.structureID === Number(id)) || null,
    setStructureQuantumCoreInstalled: (id, installed) => {
      calls.cores.push([id, installed]);
      const structure = structures.find((entry) => entry.structureID === id);
      if (structure) structure.hasQuantumCore = installed === true;
      return { success: Boolean(structure) };
    },
    setStructureAbandonTimerRemaining: (id, seconds) => {
      calls.abandon.push([id, seconds]);
      return { success: true };
    },
    setStructureServiceState: serviceOriginal,
    setStructureState: (id, stateID, options) => {
      calls.states.push([id, stateID, options]);
      if (opts.setStateFails) return { success: false, errorMsg: opts.setStateFails };
      const structure = structures.find((entry) => entry.structureID === Number(id));
      if (!structure) return { success: false, errorMsg: "STRUCTURE_NOT_FOUND" };
      const previousRows = structures.map((entry) => structuredClone(entry));
      Object.assign(structure, { state: stateID, stateStartedAt: options.nowMs, stateEndsAt: options.stateEndsAt });
      const nextRows = structures.map((entry) => structuredClone(entry));
      for (const listener of [...listeners]) listener({ systemIDs: [NULLSEC], previousRows, nextRows });
      return { success: true, data: { ...structure } };
    },
    registerStructureChangeListener: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const deployOriginal = function deployStructureFromInventoryItem(session, itemID, options) {
    calls.deploy.push({ self: this, args: [...arguments], session, itemID, options });
    if (opts.deployThrows) throw new Error(opts.deployThrows);
    const structureID = nextStructureID;
    nextStructureID += 1;
    structures.push({ structureID, typeID: items[itemID].typeID, upkeepState: LOW_POWER, hasQuantumCore: false,
      devFlags: { ...(options && options.devFlags) } });
    return { success: true, data: { type: "generic_structure", solarSystemID: NULLSEC, structureID } };
  };
  const exportsByPath = {
    [MODULES.state]: state,
    [MODULES.constants]: {
      STRUCTURE_STATE: { ANCHORING: ANCHORING_STATE, ANCHOR_VULNERABLE: ANCHOR_VULNERABLE_STATE,
        ONLINING_VULNERABLE: ONLINING_VULNERABLE_STATE },
      STRUCTURE_REPAIR_SECONDS_BY_STATE: { [ANCHOR_VULNERABLE_STATE]: 900, [ONLINING_VULNERABLE_STATE]: 900 },
      STRUCTURE_SERVICE_ID: { DOCKING: 1, OFFICES },
      STRUCTURE_SERVICE_STATE: { ONLINE, OFFLINE },
      STRUCTURE_UPKEEP_STATE: { FULL_POWER, LOW_POWER },
    },
    [MODULES.assetSafety]: { isAssetSafetyDisabledSolarSystem: (id) => Number(id) >= 31000000 },
    [MODULES.profiles]: {
      listProfilesForCorporation: (corp) => profiles.filter((p) => p.corporationID === corp).map((p) => ({ ...p })),
      createProfileForCorporation: (corp, name, description) => {
        const profile = { profileID: 100 + profiles.length, corporationID: corp, name, description, isDefault: false };
        profiles.push(profile);
        calls.profiles.push(profile);
        return { ...profile };
      },
      saveProfileSettingsForCorporation: (corp, profileID, settings) => {
        calls.settings.push([corp, profileID, settings]);
        const profile = profiles.find((p) => p.profileID === profileID);
        if (profile) {
          profile.settingsBySettingID = Object.fromEntries(settings.map(([settingID, value, groupID]) =>
            [String(settingID), [{ groupID, value }]]));
        }
        return { profileID };
      },
      resolveUsableProfileIDForCorporation: (corp, requested) => (requested ? requested : DEFAULT_PROFILE),
      assignProfileToStructuresForCorporation: (corp, profileID, structureIDs) => {
        calls.assigned.push([corp, profileID, structureIDs]);
        for (const id of structureIDs) {
          const structure = structures.find((entry) => entry.structureID === id);
          if (structure) structure.profileID = profileID;
        }
        return { profileID, structureIDs: structureIDs.filter((id) => structures.some((s) => s.structureID === id)) };
      },
    },
    [MODULES.authority]: { STRUCTURE_SETTING_ID: { HOUSING_CAN_DOCK: 19 } },
    [MODULES.groups]: {
      MEMBERSHIP_TYPE_MEMBER: 0,
      getMyGroups: (charID) => groups.filter((g) => g.creatorID === charID).map((g) => ({ ...g })),
      createGroup: (creatorID, name, description) => {
        const group = { groupID: 500 + groups.length, creatorID, name, description, members: [] };
        groups.push(group);
        calls.groups.push(group);
        return { ...group };
      },
      addMembers: (groupID, byMember) => {
        calls.members.push([groupID, byMember]);
        return [];
      },
    },
    [MODULES.items]: { findItemById: (id) => items[id] || null },
    [MODULES.errors]: {
      throwWrappedUserError: (name, values) => {
        const err = new Error(name);
        err.values = values;
        throw err;
      },
    },
  };
  const deployExports = { deployStructureFromInventoryItem: deployOriginal };
  const requireGame = (relPath) => (exportsByPath[relPath] ? { ok: true, exports: exportsByPath[relPath] }
    : { ok: false, reason: "file_not_found" });
  const logger = { log: (line) => calls.logs.push(line), logError: (line) => calls.logs.push(line),
    debug: (line) => calls.logs.push(`debug ${line}`) };
  const timers = { started: [], cleared: [] };
  timers.setInterval = (fn, ms) => {
    const handle = { fn, ms, unrefed: false, unref() { this.unrefed = true; } };
    timers.started.push(handle);
    return handle;
  };
  timers.clearInterval = (handle) => timers.cleared.push(handle);
  timers.deferred = [];
  timers.setImmediate = (fn) => timers.deferred.push(fn);
  timers.runDeferred = () => {
    while (timers.deferred.length > 0) timers.deferred.shift()();
  };
  const emitChange = () => {
    const nextRows = structures.map((entry) => structuredClone(entry));
    for (const listener of listeners) listener({ systemIDs: [NULLSEC], previousRows: [], nextRows });
  };
  return { calls, structures, items, profiles, groups, state, serviceOriginal, deployOriginal, deployExports,
    requireGame, logger, timers, listeners, emitChange, adapter: { requireGame } };
}

function session(systemID = NULLSEC) {
  return { characterID: CHAR, corporationID: CORP, _space: { systemID, shipID: 1 } };
}

const SERVICE_STATION = 1030000000001;
const SHIELD_VULNERABLE = 110;
const SLOTS = [164, 165, 166, 167, 168, 169, 170, 171];
const REPROCESSING = 35899;
const MANUFACTURING = 35878;
const CLONE_BAY = 35894;
const SERVICE_ID = { REPROCESSING: 4, MEDICAL: 6, MANUFACTURING_BASIC: 22 };
const SERVICES_BY_MODULE = { [REPROCESSING]: [4], [MANUFACTURING]: [22], [CLONE_BAY]: [6] };
const STATION_TYPES = [341700, 341702, 341704];

function fuelEffect(groupID) {
  const modifier = (modifiedAttributeID) => ({ domain: "structureID", func: "LocationGroupModifier", groupID,
    modifiedAttributeID, modifyingAttributeID: 2339, operation: 6 });
  return { effectID: groupID, modifierInfo: [modifier(2109), modifier(2110)] };
}

function createServiceWorld(opts = {}) {
  const structures = new Map([[SERVICE_STATION, { structureID: SERVICE_STATION, typeID: 341700,
    state: SHIELD_VULNERABLE, ownerCorpID: CORP, devFlags: {}, serviceStates: {}, ...opts.structure }]]);
  const items = new Map();
  const receipts = new Map();
  const calls = { grants: [], online: [], sync: [], writes: 0, logs: [], failRegistryWrites: opts.failRegistryWrites || 0 };
  let nextItemID = 9000;
  const listeners = new Set();
  const addItem = (typeID, flagID, extra = {}) => {
    nextItemID += 1;
    const item = { itemID: nextItemID, typeID, locationID: SERVICE_STATION, flagID, ownerID: CORP, ...extra };
    items.set(item.itemID, item);
    return item;
  };
  const state = {
    listStructures: () => [...structures.values()].map((row) => structuredClone(row)),
    getStructureByID: (id) => (structures.has(Number(id)) ? structuredClone(structures.get(Number(id))) : null),
    updateStructureRecord(id, updater) {
      calls.writes += 1;
      const next = updater(structuredClone(structures.get(Number(id))));
      if (calls.failRegistryWrites > 0 && next.devFlags && next.devFlags[REGISTRY_KEY]) {
        calls.failRegistryWrites -= 1;
        return { success: false, errorMsg: "UPDATE_FAILED" };
      }
      structures.set(Number(id), next);
      return { success: true, data: next };
    },
    registerStructureChangeListener(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const itemStore = {
    findItemById: (id) => (items.has(Number(id)) ? structuredClone(items.get(Number(id))) : null),
    listContainerItems: (_owner, location, flag) => [...items.values()]
      .filter((item) => item.locationID === location && (flag === null || item.flagID === flag)),
    grantItemToOwnerLocationIdempotent(owner, location, flag, typeID, quantity, options) {
      calls.grants.push([flag, typeID, options.receiptKey]);
      const prior = receipts.get(options.receiptKey);
      if (prior) {
        if (prior.flagID !== flag) return { success: false, errorMsg: "IDEMPOTENCY_RECEIPT_MISMATCH", receipt: { ...prior } };
        return { success: true, duplicate: true, data: { itemIDs: [...prior.itemIDs] } };
      }
      const item = addItem(typeID, flag, { ownerID: owner, singleton: options.singleton, moduleState: options.moduleState });
      receipts.set(options.receiptKey, { locationID: location, flagID: flag, typeID, quantity, itemIDs: [item.itemID] });
      return { success: true, duplicate: false, data: { itemIDs: [item.itemID] } };
    },
  };
  const serviceModules = {
    STRUCTURE_SERVICE_SLOT_FLAGS: SLOTS,
    tryAutoOnlineFittedStructureServiceModule(id, moduleItem) {
      calls.online.push(moduleItem.itemID);
      if (structures.get(id).damaged) return { success: false, errorMsg: "STRUCTURE_DAMAGED" };
      items.get(moduleItem.itemID).moduleState = { online: true };
      return { success: true, changed: true };
    },
    syncStructureServiceModuleState(id) {
      calls.sync.push(id);
      const serviceStates = {};
      for (const item of items.values()) {
        for (const serviceID of SERVICES_BY_MODULE[item.typeID] || []) {
          serviceStates[String(serviceID)] = item.moduleState && item.moduleState.online ? ONLINE : OFFLINE;
        }
      }
      structures.get(id).serviceStates = serviceStates;
      return { success: true };
    },
  };
  const exportsByPath = {
    [SERVICE_MODULES.state]: state,
    [SERVICE_MODULES.items]: itemStore,
    [SERVICE_MODULES.serviceModules]: serviceModules,
    [SERVICE_MODULES.constants]: { STRUCTURE_STATE: { ONLINING_VULNERABLE: ONLINING_VULNERABLE_STATE, SHIELD_VULNERABLE,
      ARMOR_REINFORCE: 111, ARMOR_VULNERABLE: 112, HULL_REINFORCE: 113, HULL_VULNERABLE: 114 },
    STRUCTURE_SERVICE_ID: SERVICE_ID },
    [SERVICE_MODULES.authority]: { SERVICE_IDS_BY_MODULE_TYPE_ID: SERVICES_BY_MODULE,
      structureHasOnlineService: (structure, serviceID) => Boolean(structure && structure.serviceStates)
        && Number(structure.serviceStates[String(serviceID)]) === ONLINE },
    [SERVICE_MODULES.fitting]: {
      getTypeEffectRecords: (typeID) => (STATION_TYPES.includes(typeID)
        ? (opts.fuelGroups || [1321, 1322, 1415]).map(fuelEffect) : []),
      getTypeAttributeMap: (typeID) => (STATION_TYPES.includes(typeID) ? { 2339: -100 } : {}),
    },
  };
  const requireGame = (relPath) => (exportsByPath[relPath] ? { ok: true, exports: exportsByPath[relPath] }
    : { ok: false, reason: "file_not_found" });
  const logger = { log: (line) => calls.logs.push(line), logError: (line) => calls.logs.push(`error ${line}`),
    debug() {} };
  const timers = { at: 0, deferred: [], intervals: [] };
  Object.assign(timers, {
    now: () => timers.at,
    setImmediate: (fn) => timers.deferred.push(fn),
    setInterval: (fn, ms) => {
      const handle = { fn, ms, unref() { this.unrefed = true; } };
      timers.intervals.push(handle);
      return handle;
    },
    clearInterval() {},
  });
  const emit = (previousRows) => {
    const nextRows = [...structures.values()].map((row) => structuredClone(row));
    for (const listener of [...listeners]) listener({ previousRows, nextRows });
    while (timers.deferred.length > 0) timers.deferred.shift()();
  };
  const start = (settings = {}, builtIns = { ok: true }) => startBuiltInServices({ requireGame,
    settings: cfg(settings), logger, builtIns, timers });
  const station = () => structures.get(SERVICE_STATION);
  const fitted = () => [...items.values()].filter((item) => item.locationID === SERVICE_STATION)
    .map((item) => [item.typeID, item.flagID, Boolean(item.moduleState && item.moduleState.online)]);
  return { structures, items, calls, state, timers, emit, start, station, fitted, addItem, receipts, requireGame };
}

module.exports = { CHAR, CORP, DEFAULT_PROFILE, NULLSEC, WORMHOLE, ASTRAHUS, OFFICES, ONLINE, OFFLINE, FULL_POWER,
  LOW_POWER, ANCHORING_STATE, ANCHOR_VULNERABLE_STATE, ONLINING_VULNERABLE_STATE, createStationWorld, session,
  SERVICE_STATION, SHIELD_VULNERABLE, SLOTS, REPROCESSING, MANUFACTURING, CLONE_BAY, STATION_TYPES, createServiceWorld };
