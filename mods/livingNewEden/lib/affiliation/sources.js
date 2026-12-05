"use strict";

const VC_PREFIX = "vc:";
const POP_PREFIX = "pop:";
const POP_CORP_PREFIX = "pop:corp:";
const POP_ALLY_PREFIX = "pop:ally:";
const POP_IDENTITY_PREFIX = "pe:";
const FREE_ORG_PREFIX = "vc:i:";
const FREE_ORG_RE = /^vc:i:(\d+):corp:0$/;

const VC_ORIGINS = Object.freeze({ faction: "faction", civilian: "civilian", free: "free", capsuleer: "capsuleer",
  outlaw: "outlaw" });
const HOME_KINDS = Object.freeze(["civilian", "free"]);

const isId = (x) => Number.isSafeInteger(x) && x > 0;
const isNonNeg = (x) => Number.isSafeInteger(x) && x >= 0;
const textOrUndefined = (v) => (typeof v === "string" && v !== "" ? v : undefined);

function freeOrgKey(corpId) {
  return `${FREE_ORG_PREFIX}${corpId}:corp:0`;
}

function freeCorpIdOfKey(key) {
  const m = typeof key === "string" ? FREE_ORG_RE.exec(key) : null;
  const id = m ? Number(m[1]) : 0;
  return isId(id) ? id : 0;
}

function vcSpecs(listed, enrich) {
  const e = enrich || {};
  const bindOnly = (row) => e.freeBindOnly === true && row.ownerKind === "free";
  const out = { alliances: [], corporations: [], characters: [], homeMissing: 0 };
  const homeOf = (row) => {
    if (!HOME_KINDS.includes(row.ownerKind)) return null;
    const h = typeof e.homeOf === "function" ? e.homeOf(row.ownerKind, row.ownerId) : undefined;
    if (h && isId(h.regionId) && isNonNeg(h.systemId)) return h;
    out.homeMissing += 1;
    return null;
  };
  const orgSpec = (row, kind) => {
    const origin = VC_ORIGINS[row.ownerKind];
    const spec = { orgKey: VC_PREFIX + row.identityKey, kind, origin, name: textOrUndefined(row.name),
      ticker: textOrUndefined(row.ticker) || null, evejsId: row.evejsId, durable: true, state: "ACTIVE" };
    if (kind === "corporation") spec.allianceOrgKey = row.allianceKey ? VC_PREFIX + row.allianceKey : null;
    if (bindOnly(row)) spec.bindOnly = true;
    if (origin === "faction") spec.ownerFactionId = row.ownerId;
    if (origin === "outlaw") {
      const factionId = typeof e.gangFaction === "function" ? e.gangFaction(row.ownerId) : undefined;
      if (isId(factionId)) spec.ownerFactionId = factionId;
      else out.homeMissing += 1;
    }
    const home = homeOf(row);
    if (home) {
      spec.homeRegionId = home.regionId;
      spec.homeSystemId = home.systemId;
    }
    return spec;
  };
  const lists = listed || {};
  for (const row of Array.isArray(lists.alliances) ? lists.alliances : []) {
    if (VC_ORIGINS[row.ownerKind]) out.alliances.push(orgSpec(row, "alliance"));
  }
  for (const row of Array.isArray(lists.corporations) ? lists.corporations : []) {
    if (VC_ORIGINS[row.ownerKind]) out.corporations.push(orgSpec(row, "corporation"));
  }
  for (const row of Array.isArray(lists.characters) ? lists.characters : []) {
    if (!VC_ORIGINS[row.ownerKind]) continue;
    const spec = { identityKey: VC_PREFIX + row.identityKey, origin: "character", name: textOrUndefined(row.name),
      orgKey: row.corpKey ? VC_PREFIX + row.corpKey : null, evejsCharacterId: row.evejsId, durable: true,
      state: "ACTIVE" };
    if (bindOnly(row)) spec.bindOnly = true;
    const home = homeOf(row);
    if (home) spec.homeRegionId = home.regionId;
    out.characters.push(spec);
  }
  return out;
}

function popAllianceSpec(row) {
  const spec = { orgKey: POP_ALLY_PREFIX + row.allianceId, kind: "alliance", origin: "population",
    name: textOrUndefined(row.name), ticker: textOrUndefined(row.ticker) || null, durable: false,
    state: row.state === "DISSOLVED" ? "CLOSED" : "ACTIVE" };
  if (isId(row.evejsId)) spec.evejsId = row.evejsId;
  return spec;
}

function popCorpSpec(corpRow) {
  const spec = { orgKey: POP_CORP_PREFIX + corpRow.corpId, kind: "corporation", origin: "population",
    name: textOrUndefined(corpRow.name), ticker: textOrUndefined(corpRow.ticker) || null,
    allianceOrgKey: isId(corpRow.allianceId) ? POP_ALLY_PREFIX + corpRow.allianceId : null,
    durable: false, state: corpRow.state === "DISSOLVED" ? "CLOSED" : "ACTIVE" };
  if (isId(corpRow.evejsId)) spec.evejsId = corpRow.evejsId;
  if (isId(corpRow.regionId)) spec.homeRegionId = corpRow.regionId;
  if (isId(corpRow.homeSystemId)) spec.homeSystemId = corpRow.homeSystemId;
  return spec;
}

function popPilotSpec(row, regionOf) {
  const spec = { identityKey: POP_PREFIX + row.identityKey, origin: "population",
    orgKey: isId(row.corpId) ? POP_CORP_PREFIX + row.corpId : null, durable: false, state: "ACTIVE" };
  const name = textOrUndefined(row.name);
  if (name !== undefined) spec.name = name;
  const regionId = isId(row.homeSystemId) && typeof regionOf === "function" ? regionOf(row.homeSystemId) : undefined;
  if (isId(regionId)) spec.homeRegionId = regionId;
  return spec;
}

function popIdentityPilotSpec(p) {
  const spec = { identityKey: POP_IDENTITY_PREFIX + p.characterId, origin: "character",
    orgKey: isId(p.corpId) ? POP_CORP_PREFIX + p.corpId : null, evejsCharacterId: p.characterId, durable: false,
    state: "ACTIVE" };
  const name = textOrUndefined(p.name);
  if (name !== undefined) spec.name = name;
  return spec;
}

module.exports = { vcSpecs, popCorpSpec, popAllianceSpec, popPilotSpec, popIdentityPilotSpec, freeOrgKey,
  freeCorpIdOfKey, VC_PREFIX, POP_PREFIX, POP_CORP_PREFIX, POP_ALLY_PREFIX, POP_IDENTITY_PREFIX, FREE_ORG_PREFIX };
