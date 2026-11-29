"use strict";

const HOSTILITY_KIND = "lneHostility";

function isId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function pairKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function directedStandings(rows) {
  const out = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !isId(row.fromId) || !isId(row.toId) || !Number.isFinite(row.standing)) continue;
    out.set(`${row.fromId}>${row.toId}`, row.standing);
  }
  return out;
}

function buildStandingHostility(rows, friendly, p) {
  const directed = directedStandings(rows);
  const known = new Set();
  for (const key of directed.keys()) for (const part of key.split(">")) known.add(Number(part));
  const threshold = p.hostileBelowStanding;
  const veto = p.vetoFriendlyTable === true && typeof friendly === "function";
  const memo = new Map();
  const standingOf = (from, to) => {
    const value = directed.get(`${from}>${to}`);
    return value === undefined ? 0 : value;
  };
  return (a, b) => {
    if (!isId(a) || !isId(b) || a === b) return false;
    const key = pairKey(a, b);
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let hostile = Math.min(standingOf(a, b), standingOf(b, a)) < threshold;
    if (hostile && veto && friendly(a, b) === false) hostile = false;
    if (known.has(a) && known.has(b)) memo.set(key, hostile);
    return hostile;
  };
}

function countPairs(rows, isHostile) {
  const pairs = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && isId(row.fromId) && isId(row.toId) && row.fromId !== row.toId) pairs.add(pairKey(row.fromId, row.toId));
  }
  let hostilePairs = 0;
  for (const key of pairs) {
    const [a, b] = key.split(":").map(Number);
    if (isHostile(a, b)) hostilePairs += 1;
  }
  return { pairs: pairs.size, hostilePairs };
}

function chainFaction(affiliation, ref) {
  try {
    const read = affiliation.chainOf(ref);
    return read && read.ok === true && read.found === true && isId(read.factionId) ? read.factionId : 0;
  } catch (_err) {
    return 0;
  }
}

function factionOfCandidate(c, affiliation, tagFactionId = 0) {
  const registry = affiliation && typeof affiliation.chainOf === "function" ? affiliation : null;
  if (registry && isId(c.ownerId)) {
    const viaOwner = chainFaction(registry, { characterId: c.ownerId });
    if (viaOwner > 0) return { factionId: viaOwner, source: "pilot" };
  }
  if (isId(tagFactionId)) return { factionId: tagFactionId, source: "tag" };
  if (registry && isId(c.corporationId)) {
    const viaCorp = chainFaction(registry, { evejsCorporationId: c.corporationId });
    if (viaCorp > 0) return { factionId: viaCorp, source: "corporation" };
  }
  if (isId(c.vendorFactionId)) return { factionId: c.vendorFactionId, source: "vendor" };
  return { factionId: 0, source: "none" };
}

function factionOfRegistryCandidate(c, affiliation, tagFactionId, presentedOf, relations) {
  const allowed = Array.isArray(relations) ? relations : [];
  if (affiliation && typeof affiliation.chainOf === "function" && isId(c.ownerId)) {
    try {
      const read = affiliation.chainOf({ characterId: c.ownerId });
      if (read && read.ok === true && read.found === true && isId(read.factionId) && allowed.includes(read.relation)) {
        return { factionId: read.factionId, source: "pilot" };
      }
    } catch (_err) {
    }
  }
  if (isId(tagFactionId)) return { factionId: tagFactionId, source: "tag" };
  if (typeof presentedOf === "function") {
    try {
      const r = presentedOf(c.entityId);
      if (r && r.ok === true && r.found === true && isId(r.factionId) && allowed.includes(r.relation)) {
        return { factionId: r.factionId, source: "presented" };
      }
    } catch (_err) {
    }
  }
  return { factionId: 0, source: "none" };
}

function rankHostiles(candidates, selfFactionId, isHostile, max) {
  if (!isId(selfFactionId) || !Number.isSafeInteger(max) || max <= 0) return [];
  const byDistance = (a, b) => a.distanceMeters - b.distanceMeters || a.entityId - b.entityId;
  const shaped = (c) => ({ entityId: c.entityId, distanceMeters: c.distanceMeters, factionId: c.factionId,
    attackingId: isId(c.attackingId) ? c.attackingId : 0 });
  const list = (Array.isArray(candidates) ? candidates : []).filter((c) => c && isId(c.entityId));
  const attacking = list.filter((c) => isId(c.attackingId)).map(shaped).sort(byDistance);
  const hostile = list.filter((c) => !isId(c.attackingId) && isId(c.factionId)
    && isHostile(selfFactionId, c.factionId)).map(shaped).sort(byDistance);
  return [...attacking, ...hostile].slice(0, max);
}

function engagementKindOf(targetLiveKind) {
  const kind = typeof targetLiveKind === "string" ? targetLiveKind.trim() : "";
  return kind !== "" ? kind : HOSTILITY_KIND;
}

module.exports = { HOSTILITY_KIND, buildStandingHostility, countPairs, factionOfCandidate,
  factionOfRegistryCandidate, rankHostiles, engagementKindOf };
