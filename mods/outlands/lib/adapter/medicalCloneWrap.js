"use strict";

const { wrapClassMethod } = require("./methodWrap");
const { listStations } = require("./empireMarketWrap");
const { createMarketPolicy } = require("../market/policy");
const { createClonePolicy, makeSetHomeGuard, makeCandidatesFilter } = require("../lossRisk/medicalClone");

const MODULES = Object.freeze({
  service: "services/character/homeStationService",
  faction: "services/faction/factionState",
  world: "space/worldData",
  errors: "common/machoErrors",
});
const CLONE_BAY_MODULES = Object.freeze({
  structures: "services/structure/structureState",
  authority: "services/structure/structureServiceAuthority",
  constants: "services/structure/structureConstants",
});
const SERVICE_CLASS = "HomeStationService";
const SET_HANDLER = "Handle_set_home_station";
const CANDIDATES_HANDLER = "Handle_get_home_station_candidates";
const MARKER = Symbol.for("outlands.medicalClone");
const REFUSAL_ERROR = "CustomNotify";

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function loadMedicalCloneSeams(requireGame) {
  try {
    const loaded = {};
    for (const [key, relPath] of Object.entries(MODULES)) {
      const result = typeof requireGame === "function" ? requireGame(relPath) : null;
      if (!result || result.ok !== true || !result.exports) {
        return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
      }
      loaded[key] = result.exports;
    }
    const Service = loaded.service[SERVICE_CLASS];
    const proto = typeof Service === "function" ? Service.prototype : null;
    const checks = [
      [Boolean(proto) && typeof proto[SET_HANDLER] === "function", `${MODULES.service}.${SERVICE_CLASS}.${SET_HANDLER}`],
      [Boolean(proto) && typeof proto[CANDIDATES_HANDLER] === "function",
        `${MODULES.service}.${SERVICE_CLASS}.${CANDIDATES_HANDLER}`],
      [typeof loaded.faction.getFactionIDForCorporation === "function", `${MODULES.faction}.getFactionIDForCorporation`],
      [typeof loaded.world.getSolarSystems === "function", `${MODULES.world}.getSolarSystems`],
      [typeof loaded.world.getStationsForSystem === "function", `${MODULES.world}.getStationsForSystem`],
      [typeof loaded.errors.throwWrappedUserError === "function", `${MODULES.errors}.throwWrappedUserError`],
    ];
    const missing = checks.find(([present]) => !present);
    if (missing) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: missing[1] };
    return {
      ok: true,
      seams: Object.freeze({ HomeStationService: Service, factionState: loaded.faction, worldData: loaded.world,
        machoErrors: loaded.errors }),
    };
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

function loadCloneBaySeams(requireGame) {
  try {
    const loaded = {};
    for (const [key, relPath] of Object.entries(CLONE_BAY_MODULES)) {
      const result = typeof requireGame === "function" ? requireGame(relPath) : null;
      if (!result || result.ok !== true || !result.exports) {
        return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
      }
      loaded[key] = result.exports;
    }
    const serviceIDs = loaded.constants.STRUCTURE_SERVICE_ID;
    const medicalID = serviceIDs && typeof serviceIDs === "object" ? serviceIDs.MEDICAL : undefined;
    const checks = [
      [typeof loaded.structures.getStructureByID === "function", `${CLONE_BAY_MODULES.structures}.getStructureByID`],
      [typeof loaded.authority.structureHasOnlineService === "function",
        `${CLONE_BAY_MODULES.authority}.structureHasOnlineService`],
      [Number.isInteger(medicalID) && medicalID > 0, `${CLONE_BAY_MODULES.constants}.STRUCTURE_SERVICE_ID.MEDICAL`],
    ];
    const missing = checks.find(([present]) => !present);
    if (missing) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: missing[1] };
    const { structures, authority } = loaded;
    return {
      ok: true,
      structures: Object.freeze({
        lookup: (structureID) => structures.getStructureByID(structureID, { refresh: false }) || null,
        cloneBayOnline: (record) => authority.structureHasOnlineService(record, medicalID) === true,
      }),
    };
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

function cloneBayStateOf(settings, structures) {
  if (settings.medicalCloneNeedsCloneBay !== true) return "off";
  return structures ? "on" : "SEAM_UNAVAILABLE";
}

function installMedicalCloneRule(seams, deps) {
  const { settings, logger } = deps;
  const restores = [];
  const restore = () => {
    let all = true;
    while (restores.length > 0) all = restores.pop()() && all;
    return all;
  };
  try {
    const stations = createMarketPolicy({ freeFactionIds: settings.empireMarketFreeFactionIds,
      restrictStructures: false }, {
      stations: listStations(seams.worldData),
      factionOfCorporation: (corporationID) => seams.factionState.getFactionIDForCorporation(corporationID),
    });
    const cloneBay = cloneBayStateOf(settings, seams.structures);
    const policy = createClonePolicy(stations.stationKind, cloneBay === "on" ? seams.structures : null);
    const refuse = (notify) => seams.machoErrors.throwWrappedUserError(REFUSAL_ERROR, { notify });
    const targets = [
      [SET_HANDLER, (original) => makeSetHomeGuard(original, { policy, refuse, logger })],
      [CANDIDATES_HANDLER, (original) => makeCandidatesFilter(original, { policy, logger })],
    ];
    for (const [name, makeWrapper] of targets) {
      const wrapped = wrapClassMethod(seams.HomeStationService, name, makeWrapper, MARKER);
      if (!wrapped.ok) {
        restore();
        return { ok: false, reason: wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE",
          detail: `${name}: ${wrapped.reason}` };
      }
      restores.push(wrapped.restore);
    }
    return { ok: true, pirateStations: stations.counts.free, cloneBay, restore };
  } catch (err) {
    restore();
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

module.exports = { MODULES, CLONE_BAY_MODULES, SET_HANDLER, CANDIDATES_HANDLER, loadMedicalCloneSeams,
  loadCloneBaySeams, installMedicalCloneRule };
