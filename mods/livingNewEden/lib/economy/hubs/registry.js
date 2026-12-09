"use strict";

const { TIER, REASON, DROP, REGIONAL_MODES } = require("./schema");

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const invalid = (detail) => ({ ok: false, reason: REASON.INVALID_INPUT, detail });

function readSystems(list, bands) {
  const byId = new Map();
  for (const s of list) {
    if (!s || !isId(s.systemId) || !isCount(s.regionId) || typeof s.secClass !== "string" || !isCount(s.stations)) {
      return null;
    }
    if (byId.has(s.systemId)) continue;
    byId.set(s.systemId, Object.freeze({ systemId: s.systemId, regionId: s.regionId, secClass: s.secClass,
      stations: s.stations, inBand: bands === null || bands.includes(s.secClass) }));
  }
  return byId;
}

function buildHubRegistry(input) {
  const i = input || {};
  if (!Array.isArray(i.primaryIds) || !i.primaryIds.every(isId)) return invalid("primaryIds");
  if (!Array.isArray(i.overrideIds) || !i.overrideIds.every(isId)) return invalid("overrideIds");
  if (!REGIONAL_MODES.includes(i.regionalMode)) return invalid("regionalMode");
  if (!isCount(i.minStations)) return invalid("minStations");
  if (!Array.isArray(i.systems)) return invalid("systems");
  const bands = i.bands === undefined ? null : i.bands;
  if (bands !== null && (!Array.isArray(bands) || !bands.every((b) => typeof b === "string"))) return invalid("bands");
  const systems = readSystems(i.systems, bands);
  if (systems === null) return invalid("systems");

  const hubs = [];
  const dropped = [];
  const bySystem = new Map();
  const byRegion = new Map();
  const drop = (systemId, reason) => dropped.push(Object.freeze({ systemId, reason }));
  const add = (s, tier, rank) => {
    const hub = Object.freeze({ systemId: s.systemId, regionId: s.regionId, tier, rank, stations: s.stations });
    hubs.push(hub);
    bySystem.set(s.systemId, hub);
    if (!byRegion.has(s.regionId)) byRegion.set(s.regionId, s.systemId);
    return hub;
  };
  const knownInBand = (id) => {
    const s = systems.get(id);
    if (!s) {
      drop(id, DROP.UNKNOWN_SYSTEM);
      return null;
    }
    if (!s.inBand) {
      drop(id, DROP.BAD_BAND);
      return null;
    }
    return s;
  };

  const regionsWithPrimary = new Set();
  for (const id of i.primaryIds) {
    if (bySystem.has(id)) continue;
    const s = knownInBand(id);
    if (!s) continue;
    add(s, TIER.PRIMARY, hubs.length);
    regionsWithPrimary.add(s.regionId);
  }

  if (i.regionalMode === "auto") {
    const overrideByRegion = new Map();
    for (const id of [...new Set(i.overrideIds)].sort((a, b) => a - b)) {
      if (bySystem.has(id)) continue;
      const s = knownInBand(id);
      if (!s) continue;
      if (regionsWithPrimary.has(s.regionId)) drop(id, DROP.REGION_HAS_PRIMARY);
      else if (overrideByRegion.has(s.regionId)) drop(id, DROP.DUPLICATE_REGION);
      else if (s.stations < i.minStations) drop(id, DROP.NO_STATIONS);
      else overrideByRegion.set(s.regionId, s);
    }
    const bestByRegion = new Map();
    for (const s of systems.values()) {
      if (!s.inBand || s.stations < i.minStations || s.stations < 1 || regionsWithPrimary.has(s.regionId)) continue;
      const best = bestByRegion.get(s.regionId);
      if (!best || s.stations > best.stations || (s.stations === best.stations && s.systemId < best.systemId)) {
        bestByRegion.set(s.regionId, s);
      }
    }
    const regions = [...new Set([...bestByRegion.keys(), ...overrideByRegion.keys()])].sort((a, b) => a - b);
    let rank = 0;
    for (const regionId of regions) {
      add(overrideByRegion.get(regionId) || bestByRegion.get(regionId), TIER.REGIONAL, rank);
      rank += 1;
    }
  }

  return Object.freeze({ ok: true, hubs: Object.freeze(hubs), bySystem, byRegion, dropped: Object.freeze(dropped) });
}

function nearestHubs(graph, hubIds, maxJumps) {
  if (!graph || typeof graph.getNeighbors !== "function" || !Array.isArray(hubIds) || !isCount(maxJumps)) {
    return { ok: false, reason: REASON.GRAPH_INVALID };
  }
  const nearest = new Map();
  let frontier = [];
  for (const id of [...new Set(hubIds.filter(isId))].sort((a, b) => a - b)) {
    if (graph.getNeighbors(id) === null) continue;
    nearest.set(id, Object.freeze({ hubSystemId: id, jumps: 0 }));
    frontier.push([id, id]);
  }
  for (let depth = 1; frontier.length > 0; depth += 1) {
    const next = [];
    for (const [owner, systemId] of frontier) {
      for (const n of graph.getNeighbors(systemId) || []) {
        if (nearest.has(n)) continue;
        if (depth > maxJumps) {
          return { ok: true, nearest, truncated: true };
        }
        nearest.set(n, Object.freeze({ hubSystemId: owner, jumps: depth }));
        next.push([owner, n]);
      }
    }
    next.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    frontier = next;
  }
  return { ok: true, nearest, truncated: false };
}

module.exports = { buildHubRegistry, nearestHubs };
