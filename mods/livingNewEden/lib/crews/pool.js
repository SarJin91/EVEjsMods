"use strict";

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function buildCrewPool(candidates, maxPoolCharacters, version) {
  const byCorp = new Map();
  const byFaction = new Map();
  const info = new Map();
  const list = Array.isArray(candidates) ? candidates.slice(0, Math.max(0, maxPoolCharacters | 0)) : [];
  for (const c of list) {
    if (!c || !positiveInt(c.characterId) || info.has(c.characterId)) continue;
    const corporationId = positiveInt(c.corporationId) ? c.corporationId : null;
    const allianceId = positiveInt(c.allianceId) ? c.allianceId : null;
    info.set(c.characterId, Object.freeze({ name: typeof c.name === "string" && c.name ? c.name : null,
      corporationId, allianceId, ownerKind: String(c.ownerKind), ownerId: Number(c.ownerId) }));
    if (corporationId !== null) {
      if (!byCorp.has(corporationId)) byCorp.set(corporationId, []);
      byCorp.get(corporationId).push(c.characterId);
    }
    if (c.ownerKind === "faction" && positiveInt(c.ownerId)) {
      if (!byFaction.has(c.ownerId)) byFaction.set(c.ownerId, []);
      byFaction.get(c.ownerId).push(c.characterId);
    }
  }
  for (const map of [byCorp, byFaction]) {
    for (const [key, ids] of map) map.set(key, Object.freeze(ids.sort((a, b) => a - b)));
  }
  const v = Number.isSafeInteger(version) && version > 0 ? version : 0;
  return { version: v, ready: v > 0, byCorp, byFaction, info, source: "legacy" };
}

function registryLinkOf(c, chainOfCharacter) {
  let ch = null;
  try {
    ch = typeof chainOfCharacter === "function" ? chainOfCharacter(c.characterId) : null;
  } catch (_err) {
    ch = null;
  }
  if (!ch || ch.ok !== true || ch.found !== true || !ch.corp || !positiveInt(ch.corp.evejsId)) return null;
  const pilotName = ch.pilot && typeof ch.pilot.name === "string" && ch.pilot.name ? ch.pilot.name : null;
  return {
    name: pilotName || (typeof c.name === "string" && c.name ? c.name : null),
    corporationId: ch.corp.evejsId,
    allianceId: ch.alliance && positiveInt(ch.alliance.evejsId) ? ch.alliance.evejsId : null,
    factionId: ch.corp.origin === "faction" && ch.relation === "MEMBER" && positiveInt(ch.factionId)
      ? ch.factionId : null,
  };
}

function buildRegistryCrewPool(candidates, maxPoolCharacters, version, chainOfCharacter, registryRevision) {
  const byCorp = new Map();
  const byFaction = new Map();
  const info = new Map();
  let hits = 0;
  let misses = 0;
  const push = (map, key, id) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(id);
  };
  const list = Array.isArray(candidates) ? candidates.slice(0, Math.max(0, maxPoolCharacters | 0)) : [];
  for (const c of list) {
    if (!c || !positiveInt(c.characterId) || info.has(c.characterId)) continue;
    const link = registryLinkOf(c, chainOfCharacter);
    if (link) hits += 1;
    else misses += 1;
    const corporationId = link ? link.corporationId : (positiveInt(c.corporationId) ? c.corporationId : null);
    const allianceId = link ? link.allianceId : (positiveInt(c.allianceId) ? c.allianceId : null);
    const name = link ? link.name : (typeof c.name === "string" && c.name ? c.name : null);
    info.set(c.characterId, Object.freeze({ name, corporationId, allianceId, ownerKind: String(c.ownerKind),
      ownerId: Number(c.ownerId) }));
    if (corporationId !== null) push(byCorp, corporationId, c.characterId);
    const factionId = link ? link.factionId
      : (c.ownerKind === "faction" && positiveInt(c.ownerId) ? c.ownerId : null);
    if (factionId !== null) push(byFaction, factionId, c.characterId);
  }
  for (const map of [byCorp, byFaction]) {
    for (const [key, ids] of map) map.set(key, Object.freeze(ids.sort((a, b) => a - b)));
  }
  const v = Number.isSafeInteger(version) && version > 0 ? version : 0;
  return { version: v, ready: v > 0, byCorp, byFaction, info, source: "registry", hits, misses,
    registryRevision: Number.isSafeInteger(registryRevision) ? registryRevision : 0 };
}

function emptyCrewPool() {
  return buildCrewPool([], 0, 0);
}

module.exports = { buildCrewPool, buildRegistryCrewPool, emptyCrewPool };
