"use strict";

const CONTRACT_KEY = Symbol.for("evejs.createNewEden.galaxy.v1");
const API_VERSION = 1;

const isId = (v) => Number.isSafeInteger(v) && v > 0;

function messageOf(err) {
  return String((err && err.message) || err);
}

function refuse(reason, detail) {
  return { ok: false, reason, ...(detail ? { detail: String(detail) } : {}) };
}

function loadSystemRows(worldData) {
  try {
    const cache = worldData.ensureLoaded();
    return cache && Array.isArray(cache.solarSystems) ? cache.solarSystems : [];
  } catch (_err) {
    return [];
  }
}

function seasonProblem(season) {
  if (!season || typeof season !== "object") return "season";
  if (typeof season.contentHash !== "string" || season.contentHash === "") return "contentHash";
  if (!Array.isArray(season.systems) || season.systems.length === 0) return "systems";
  if (!season.systems.every((s) => s && isId(s.id) && isId(s.factionId))) return "systems";
  if (!Array.isArray(season.pochven) || !season.pochven.every((s) => s && isId(s.id))) return "pochven";
  if (season.zarzakh != null && (typeof season.zarzakh !== "object" || !isId(season.zarzakh.id))) return "zarzakh";
  const owners = new Map(season.systems.map((s) => [s.id, s.factionId]));
  if (!Array.isArray(season.factions) || season.factions.length === 0) return "factions";
  if (!season.factions.every((f) => f && isId(f.factionId) && owners.get(f.capitalId) === f.factionId)) {
    return "factions";
  }
  return null;
}

/**
 * The contract exists only after the first read of the static data, so the read is forced here.
 * @returns {{ok:true, season:object, isInGalaxy:Function, inScope:Function, regionOf:Function}
 *   |{ok:false, reason:"ABSENT"|"API_VERSION"|"INVALID", detail?:string}}
 */
function readGalaxyContractFrom(worldData, globalObj = globalThis) {
  const rows = loadSystemRows(worldData);
  const contract = globalObj[CONTRACT_KEY];
  if (contract === undefined) return refuse("ABSENT");
  if (contract === null) return refuse("INVALID", "contract");
  if (contract.apiVersion !== API_VERSION) return refuse("API_VERSION", contract.apiVersion);
  let season;
  try {
    season = contract.season();
  } catch (err) {
    return refuse("INVALID", messageOf(err));
  }
  const problem = seasonProblem(season);
  if (problem !== null) return refuse("INVALID", problem);
  const galaxy = new Set(season.systems.map((s) => s.id));
  const outer = new Set(season.pochven.map((s) => s.id));
  if (season.zarzakh != null) outer.add(season.zarzakh.id);
  let regions = null;
  return {
    ok: true,
    season,
    isInGalaxy: (systemId) => galaxy.has(systemId),
    inScope: (systemId) => galaxy.has(systemId) || outer.has(systemId),
    regionOf(systemId) {
      if (regions === null) regions = new Map(rows.map((row) => [Number(row.solarSystemID), Number(row.regionID)]));
      return regions.get(systemId) || null;
    },
  };
}

module.exports = { CONTRACT_KEY, readGalaxyContractFrom };
