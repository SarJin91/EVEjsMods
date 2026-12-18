"use strict";

const { REGISTRY_DATA_V1 } = require("../strategy/registry");
const { registryForGalaxy, keptFactionIdsOf } = require("../strategy/galaxyRegistry");
const { systemListsOf, withSystemLists } = require("../strategy/galaxySystemLists");
const { useGalaxyCores, FACTION_CORES } = require("../world/core");
const { checkGalaxyWorld } = require("../world/galaxyWorld");
const { parseTierMultipliers } = require("../util/tierMultipliers");

const NO_MULTIPLIER = 1;

function logRefusal(refusal, logger) {
  logger.log(`galaxy: ${refusal.reason}${refusal.detail ? ` (${refusal.detail})` : ""}; every service that writes to `
    + "the saved world stays off, its factions, fleets, pilots and corporations do not change");
}

function createWorldCheck(galaxyHash, logger, isOnMap) {
  let result = null;
  return (persistence) => {
    if (result !== null) return result;
    if (!persistence || !persistence.store || !persistence.journal) return { ok: true };
    result = checkGalaxyWorld({ store: persistence.store, journal: persistence.journal, galaxyHash, isOnMap });
    if (!result.ok) logRefusal(result, logger);
    return result;
  };
}

function logLists(lists, logger) {
  logger.log(`galaxy: lists hubs=${lists.hubs.length} main=${lists.hubs[0] || "none"} gank=${lists.gankPipes.length} `
    + `rookie=${lists.rookies.length}`);
}

function activeGalaxy(read, config, logger) {
  const { season } = read;
  const stations = new Map(REGISTRY_DATA_V1.catalog.map((entry) => [entry.factionId, entry.stations]));
  const registry = registryForGalaxy(REGISTRY_DATA_V1, season, (factionId) => stations.get(factionId) || [],
    { regionOf: read.regionOf, maxStartStations: config.galaxy.maxStartStations });
  const kept = keptFactionIdsOf(season);
  useGalaxyCores([...registry.cores, ...FACTION_CORES.filter((c) => kept.includes(c.factionId))]);
  const multipliers = parseTierMultipliers(config.galaxy.tierDefenseMultipliers) || [];
  const systems = new Map(season.systems.map((s) => [s.id, s]));
  logger.log(`galaxy: on systems=${season.systems.length} factions=${season.factions.length} `
    + `inactive=${registry.dropped.join(",") || "none"}`);
  const lists = systemListsOf(season, REGISTRY_DATA_V1.catalog.flatMap((entry) => entry.stations), config.galaxy);
  logLists(lists, logger);
  return Object.freeze({
    active: true,
    inScope: read.inScope,
    registryData: registry.data,
    droppedFactionIds: Object.freeze(registry.dropped),
    ownerOf: (systemId) => (systems.has(systemId) ? systems.get(systemId).factionId : null),
    tierMultiplierOf: (systemId) => (systems.has(systemId) && multipliers[systems.get(systemId).tier - 1])
      || NO_MULTIPLIER,
    withSystemLists: (current, sources) => withSystemLists(current, sources, lists),
    checkWorld: createWorldCheck(season.contentHash, logger, read.inScope),
  });
}

function refusedGalaxy(read, logger) {
  const refusal = Object.freeze({ ok: false, reason: `GALAXY_CONTRACT_${read.reason}`,
    ...(read.detail ? { detail: read.detail } : {}) });
  logRefusal(refusal, logger);
  return Object.freeze({ active: false, refused: true, checkWorld: () => refusal });
}

/**
 * Reads the galaxy contract once per start. Only an absent contract means a game without the galaxy.
 * @returns {object|null} null when the adapter cannot read the contract
 */
function startGalaxy({ config, adapter, logger }) {
  useGalaxyCores(null);
  if (!adapter || typeof adapter.readGalaxyContract !== "function") return null;
  const read = adapter.readGalaxyContract();
  if (read.ok) {
    try {
      return activeGalaxy(read, config, logger);
    } catch (err) {
      useGalaxyCores(null);
      return refusedGalaxy({ reason: "INVALID", detail: String((err && err.message) || err) }, logger);
    }
  }
  if (read.reason !== "ABSENT") return refusedGalaxy(read, logger);
  logger.log(`galaxy: off - ${read.reason}${read.detail ? ` (${read.detail})` : ""}`);
  return Object.freeze({ active: false, checkWorld: createWorldCheck(null, logger) });
}

module.exports = { startGalaxy };
