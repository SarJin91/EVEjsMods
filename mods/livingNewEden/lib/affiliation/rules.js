"use strict";

const isId = (x) => Number.isSafeInteger(x) && x > 0;

function buildRegionFactions(factions) {
  const list = (Array.isArray(factions) ? factions : [])
    .filter((f) => f && isId(f.factionId))
    .sort((a, b) => a.factionId - b.factionId);
  const out = new Map();
  for (const f of list) {
    for (const regionId of Array.isArray(f.homeRegionIds) ? f.homeRegionIds : []) {
      if (isId(regionId) && !out.has(regionId)) out.set(regionId, f.factionId);
    }
  }
  return out;
}

const NONE = Object.freeze({ factionId: 0, relation: "NONE" });

function regionFactionOf(regionId, regionFaction) {
  const factionId = isId(regionId) && regionFaction instanceof Map ? regionFaction.get(regionId) || 0 : 0;
  return factionId > 0 ? { factionId, relation: "ALIGNED" } : NONE;
}

function factionFor(x, ctx) {
  const origin = x && x.origin;
  const c = ctx || {};
  switch (origin) {
    case "faction":
    case "outlaw":
      return isId(x.ownerFactionId) ? { factionId: x.ownerFactionId, relation: "MEMBER" } : NONE;
    case "capsuleer":
      return isId(c.capsuleerFactionId) ? { factionId: c.capsuleerFactionId, relation: "MEMBER" } : NONE;
    case "population":
    case "civilian":
    case "free":
    case "character":
      return regionFactionOf(x.homeRegionId, c.regionFaction);
    default:
      return NONE;
  }
}

module.exports = { buildRegionFactions, factionFor };
