"use strict";

const { isStationType, sizeOfType } = require("./types");
const { installHangarGuards } = require("../hangar/guards");
const { installIndustryGuard } = require("../hangar/industryGuard");
const { createDeployPolicy } = require("./deployPolicy");
const { wrapServiceStateExport } = require("./serviceGuard");
const { createAbandonGuard } = require("./abandonGuard");
const { createAnchoringClock } = require("./anchoringClock");
const { installBuiltInProtection } = require("./builtIns");
const { specsFor, startBuiltInServices } = require("./builtInServices");
const { createRpcGuards } = require("../adapter/rpcGuards");
const { PILLARS } = require("../adapter/gameModules");

const PILLAR_OK = "ok";

const MODULES = Object.freeze({
  state: "services/structure/structureState",
  constants: "services/structure/structureConstants",
  assetSafety: "services/structure/structureAssetSafetyState",
  profiles: "services/structure/structureProfilesState",
  authority: "services/structure/structureServiceAuthority",
  groups: "services/character/accessGroupStore",
  items: "services/inventory/itemStore",
  errors: "common/machoErrors",
});

const CALLS = Object.freeze({
  state: ["listStructures", "getStructureByID", "setStructureQuantumCoreInstalled", "setStructureAbandonTimerRemaining",
    "setStructureServiceState", "setStructureState", "registerStructureChangeListener"],
  assetSafety: ["isAssetSafetyDisabledSolarSystem"],
  profiles: ["listProfilesForCorporation", "createProfileForCorporation", "saveProfileSettingsForCorporation",
    "resolveUsableProfileIDForCorporation", "assignProfileToStructuresForCorporation"],
  groups: ["getMyGroups", "createGroup", "addMembers"],
  items: ["findItemById"],
  errors: ["throwWrappedUserError"],
});

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function loadModules(requireGame) {
  const loaded = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const result = typeof requireGame === "function" ? requireGame(relPath) : { ok: false, reason: "no_loader" };
    if (!result || result.ok !== true || result.exports === null || typeof result.exports !== "object") {
      const reason = (result && result.reason) || "not_loaded";
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${reason}` };
    }
    loaded[key] = result.exports;
  }
  return { ok: true, modules: loaded };
}

function buildVendor(modules) {
  const vendor = {};
  for (const [key, names] of Object.entries(CALLS)) {
    for (const name of names) {
      if (typeof modules[key][name] !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE", detail: name };
      vendor[name] = (...args) => modules[key][name](...args);
    }
  }
  const constants = modules.constants;
  const serviceIds = constants.STRUCTURE_SERVICE_ID || {};
  const serviceStates = constants.STRUCTURE_SERVICE_STATE || {};
  const upkeep = constants.STRUCTURE_UPKEEP_STATE || {};
  const settingIds = modules.authority.STRUCTURE_SETTING_ID || {};
  const structureStates = constants.STRUCTURE_STATE || {};
  Object.assign(vendor, {
    ANCHORING_STATE: structureStates.ANCHORING,
    ANCHOR_VULNERABLE_STATE: structureStates.ANCHOR_VULNERABLE,
    ONLINING_VULNERABLE_STATE: structureStates.ONLINING_VULNERABLE,
    REPAIR_SECONDS_BY_STATE: constants.STRUCTURE_REPAIR_SECONDS_BY_STATE,
    OFFICES_SERVICE_ID: serviceIds.OFFICES,
    SERVICE_ONLINE: serviceStates.ONLINE,
    SERVICE_OFFLINE: serviceStates.OFFLINE,
    LOW_POWER: upkeep.LOW_POWER,
    HOUSING_CAN_DOCK: settingIds.HOUSING_CAN_DOCK,
    MEMBERSHIP_TYPE_MEMBER: modules.groups.MEMBERSHIP_TYPE_MEMBER,
  });
  for (const name of ["ANCHORING_STATE", "OFFICES_SERVICE_ID", "SERVICE_ONLINE", "SERVICE_OFFLINE", "LOW_POWER",
    "HOUSING_CAN_DOCK"]) {
    if (!(Number(vendor[name]) > 0)) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: name };
  }
  if (!Number.isInteger(vendor.MEMBERSHIP_TYPE_MEMBER)) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "MEMBERSHIP_TYPE_MEMBER" };
  }
  return { ok: true, vendor };
}

function startStations(adapter, settings, logger, setStationPolicy, timers, rpcGuards) {
  const loaded = loadModules(adapter && adapter.requireGame);
  if (!loaded.ok) return loaded;
  const built = buildVendor(loaded.modules);
  if (!built.ok) return built;
  const vendor = built.vendor;
  const isStationStructure = (structureID) => {
    const structure = vendor.getStructureByID(structureID, { refresh: false });
    return Boolean(structure && isStationType(structure.typeID));
  };
  const guard = wrapServiceStateExport(loaded.modules.state, isStationStructure,
    { officesServiceID: vendor.OFFICES_SERVICE_ID, onlineState: vendor.SERVICE_ONLINE });
  if (!guard.ok) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `setStructureServiceState: ${guard.reason}` };
  let abandon;
  try {
    setStationPolicy(createDeployPolicy({ vendor, settings, logger }));
    abandon = createAbandonGuard({ vendor, settings, logger, timers });
    abandon.start();
  } catch (err) {
    setStationPolicy(null);
    guard.restore();
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
  let anchoring = null;
  try {
    anchoring = createAnchoringClock({ vendor, settings, logger, timers });
    anchoring.start();
  } catch (err) {
    anchoring = null;
    logger.log(`stations: anchoring keeps the EveJS time - ${messageOf(err)}`);
  }
  let builtIns;
  try {
    builtIns = installBuiltInProtection({ requireGame: adapter.requireGame,
      rpcGuards: rpcGuards || createRpcGuards({ requireGame: adapter.requireGame, logger }), logger });
  } catch (err) {
    builtIns = { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
  if (!builtIns.ok) logger.log(`stations: built-in protection off - ${reasonText(builtIns)}`);
  const builtInServices = startServicesPart(adapter, settings, logger, builtIns, timers);
  return { ok: true, vendor, abandon, anchoring, builtIns, builtInServices, restoreServiceGuard: guard.restore };
}

function startServicesPart(adapter, settings, logger, builtIns, timers) {
  if (specsFor(settings).length === 0) return { ok: false, reason: "DISABLED" };
  if (!builtIns || builtIns.ok !== true) {
    const line = "stations: built-in services off - built-in protection is off, no service modules are granted";
    if (typeof logger.logError === "function") logger.logError(line);
    else logger.log(line);
    return { ok: false, reason: "PROTECTION_OFF" };
  }
  if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.BUILT_IN_SERVICES) !== PILLAR_OK) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
  }
  try {
    return startBuiltInServices({ requireGame: adapter.requireGame, settings, logger, builtIns, timers });
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

function startHangarLimits(adapter, settings, logger, vendor, rpcGuards) {
  if (!settings || settings.hangarLimitsEnabled !== true) return { ok: false, reason: "DISABLED" };
  const stationSizeOf = (structureID) => {
    const structure = vendor.getStructureByID(structureID, { refresh: false });
    return structure && !structure.destroyedAt ? sizeOfType(structure.typeID) : null;
  };
  const requireGame = adapter && adapter.requireGame;
  const shared = rpcGuards || createRpcGuards({ requireGame, logger });
  const guards = installHangarGuards({ requireGame, settings, logger, stationSizeOf, rpcGuards: shared });
  if (!guards.ok) return guards;
  let industry = { ok: false, reason: "DISABLED" };
  if (settings.hangarIndustryCheck === true) {
    try {
      industry = installIndustryGuard({ requireGame, settings, logger, stationSizeOf, rpcGuards: shared });
    } catch (err) {
      industry = { ok: false, reason: "INTERNAL", detail: messageOf(err) };
    }
  }
  if (!industry.ok) return { ...guards, industry };
  return { ok: true, wrapped: [...guards.wrapped, ...industry.wrapped], industry,
    restore() {
      industry.restore();
      guards.restore();
    } };
}

function reasonText(result) {
  return `${result.reason}${result.detail ? `: ${result.detail}` : ""}`;
}

function describeHangarLimits(result) {
  if (!result.ok) return `hangar limits: off - ${reasonText(result)}`;
  const industry = result.industry;
  const check = !industry || industry.ok ? "on" : industry.reason === "DISABLED" ? "off" : `off - ${reasonText(industry)}`;
  return `hangar limits: on (${result.wrapped.length} handlers, industry check ${check})`;
}

function describeStations(result) {
  if (!result.ok) return `station rules: off - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`;
  const protection = result.builtIns && result.builtIns.ok ? "built-in protection on"
    : `built-in protection off - ${result.builtIns ? reasonText(result.builtIns) : "NOT_INSTALLED"}`;
  const services = result.builtInServices;
  let servicesText;
  if (services && services.ok) {
    const fuel = Array.isArray(services.fuelNeeded) && services.fuelNeeded.length > 0
      ? `, fuel needed (${services.fuelNeeded.join(", ")})` : "";
    servicesText = `built-in services on (${services.specs.map((spec) => spec.label).join(", ")})${fuel}`;
  }
  else if (!services || services.reason === "DISABLED") servicesText = "built-in services off";
  else servicesText = `built-in services off - ${reasonText(services)}`;
  return `station rules: on (${protection}, ${servicesText})`;
}

module.exports = { MODULES, startStations, describeStations, startHangarLimits, describeHangarLimits };
