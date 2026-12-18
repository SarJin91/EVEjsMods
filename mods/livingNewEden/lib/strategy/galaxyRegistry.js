"use strict";

const { isAllianceSlot } = require("../util/allianceSlots");
const { UNCHANGED_FACTION_IDS, ZARZAKH_FACTION_IDS } = require("./data/galaxy");

const STATIONLESS_KINDS = Object.freeze(["invader", "hive"]);
const PASSIVE = "passive";
const CAPITAL_STRUCTURE = "astrahus";
const CORE_ORIGIN = "galaxy capital";
const HALF = 0.5;

/**
 * @param {{zarzakh?:{id:number}}} season
 * @returns {number[]} factions that keep their base registry entry
 */
function keptFactionIdsOf(season) {
  return [...UNCHANGED_FACTION_IDS, ...(season && season.zarzakh ? ZARZAKH_FACTION_IDS : [])];
}

const keepsBaseEntry = (factionId, kept) => kept.includes(factionId) || isAllianceSlot(factionId);

function countsByRegion(systems, regionOf) {
  const totals = new Map();
  for (const s of systems) {
    const region = regionOf(s.id);
    if (!region) continue;
    if (!totals.has(region)) totals.set(region, { total: 0, byFaction: new Map() });
    const row = totals.get(region);
    row.total += 1;
    row.byFaction.set(s.factionId, (row.byFaction.get(s.factionId) || 0) + 1);
  }
  return totals;
}

function homeRegionsOf(season, regionOf) {
  const totals = countsByRegion(season.systems, regionOf);
  const ownerOf = new Map();
  const homes = new Map(season.factions.map((f) => [f.factionId, []]));
  const claim = (region, factionId) => {
    ownerOf.set(region, factionId);
    homes.get(factionId).push(region);
  };
  const sizeIn = (region, factionId) => totals.get(region).byFaction.get(factionId) || 0;
  const capitals = season.factions.map((f) => ({ factionId: f.factionId, region: regionOf(f.capitalId) }))
    .filter((c) => c.region && homes.has(c.factionId))
    .sort((a, b) => sizeIn(b.region, b.factionId) - sizeIn(a.region, a.factionId) || a.factionId - b.factionId);
  for (const c of capitals) if (!ownerOf.has(c.region)) claim(c.region, c.factionId);
  for (const [region, row] of [...totals].sort((a, b) => a[0] - b[0])) {
    if (ownerOf.has(region)) continue;
    for (const [factionId, count] of row.byFaction) {
      if (homes.has(factionId) && count > row.total * HALF) claim(region, factionId);
    }
  }
  return homes;
}

function startStationsOf(capitalId, ownSystems, rows, limit) {
  const distance = new Map(ownSystems.map((s) => [s.id, s.distCapital]));
  const sorted = rows.filter(([, systemId]) => distance.has(systemId))
    .sort((a, b) => distance.get(a[1]) - distance.get(b[1]) || a[0] - b[0]);
  const used = new Set();
  const firsts = [];
  const extras = [];
  for (const row of sorted) {
    if (used.has(row[1])) extras.push(row);
    else {
      used.add(row[1]);
      firsts.push(row);
    }
  }
  const npc = [...firsts, ...extras].slice(0, limit)
    .map(([stationId, systemId, corporationId]) => ({ kind: "npc", stationId, systemId, corporationId }));
  return npc.length > 0 ? npc : [{ kind: "upwell", systemId: capitalId, structureFamily: CAPITAL_STRUCTURE }];
}

function passiveEntry(base, territory) {
  return {
    factionId: base.factionId, kind: base.kind, activity: PASSIVE,
    ownerCorporationId: base.ownerCorporationId === undefined ? null : base.ownerCorporationId,
    hqSystemId: territory ? territory.capitalId : null, homeRegionIds: territory ? territory.homeRegionIds : [],
    ...(base.corporationRoles === undefined ? {} : { corporationRoles: base.corporationRoles }), origin: base.origin,
  };
}

function coreOf(entry) {
  const first = entry.startStations[0];
  let stationId = null;
  if (first) stationId = first.kind === "npc" ? `npc-${first.stationId}` : `upw-${entry.factionId}-${first.systemId}-1`;
  return Object.freeze({ factionId: entry.factionId, systemIds: Object.freeze([entry.hqSystemId]), stationId,
    origin: CORE_ORIGIN, ...(entry.requiresFlag === undefined ? {} : { requiresFlag: entry.requiresFlag }) });
}

/**
 * The faction registry of a galaxy season. Pure: the same input gives the same registry data.
 * @param {object} base registry data without a galaxy
 * @param {object} season
 * @param {(factionId:number) => number[][]} stationsOf NPC stations as [stationId, systemId, corporationId]
 * @param {{regionOf:Function, maxStartStations:number}} options
 * @returns {{data:object, activeFactionIds:number[], dropped:number[], cores:object[]}}
 */
function registryForGalaxy(base, season, stationsOf, { regionOf, maxStartStations }) {
  const systemsOf = new Map(season.factions.map((f) => [f.factionId, []]));
  for (const s of season.systems) if (systemsOf.has(s.factionId)) systemsOf.get(s.factionId).push(s);
  const homes = homeRegionsOf(season, regionOf);
  const territories = new Map(season.factions.map((f) => [f.factionId,
    { capitalId: f.capitalId, homeRegionIds: homes.get(f.factionId) }]));
  const kept = keptFactionIdsOf(season);
  const isActive = (f) => f.activity !== PASSIVE
    && (territories.has(f.factionId) || keepsBaseEntry(f.factionId, kept));
  const active = new Set(base.factions.filter(isActive).map((f) => f.factionId));
  const cores = [];
  const factions = base.factions.map((f) => {
    if (keepsBaseEntry(f.factionId, kept)) return f;
    const territory = territories.get(f.factionId) || null;
    if (!active.has(f.factionId)) return passiveEntry(f, territory);
    const { tributeTo, ...rest } = f;
    const entry = { ...rest, hqSystemId: territory.capitalId, homeRegionIds: territory.homeRegionIds,
      allies: f.allies.filter((id) => active.has(id)),
      ...(tributeTo !== undefined && active.has(tributeTo) ? { tributeTo } : {}),
      startStations: STATIONLESS_KINDS.includes(f.kind) ? []
        : startStationsOf(territory.capitalId, systemsOf.get(f.factionId), stationsOf(f.factionId), maxStartStations) };
    cores.push(coreOf(entry));
    return entry;
  });
  return {
    data: { ...base, factions, campaigns: [], territoryBySystem: true },
    activeFactionIds: [...active].sort((a, b) => a - b),
    dropped: base.factions.filter((f) => f.activity !== PASSIVE && !active.has(f.factionId)).map((f) => f.factionId),
    cores,
  };
}

module.exports = { registryForGalaxy, keptFactionIdsOf };
