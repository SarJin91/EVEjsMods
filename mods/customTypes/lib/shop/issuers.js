"use strict";

const CORP_LIMIT_BY_LEVEL = Object.freeze([10, 20, 30, 40, 50, 60]);
const MAX_SKILL_LEVEL = 5;
const ISSUER_SKILL_TYPE_IDS = Object.freeze([25233, 25235, 73912]);
const CORPORATION_CONTRACTING = 25233;
const ISSUER_MARKER_KEY = "customTypesShopIssuer";
const ISSUER_MARKER_VERSION = 1;
const ISSUER_RACE_ID = 8;
const ISSUER_BLOODLINE_ID = 7;
const ISSUER_CHARACTER_TYPE_ID = 1379;
const ISSUER_DESCRIPTION = "Outer Ring Excavations contracts clerk.";

const FILETIME_EPOCH_OFFSET = 116444736000000000n;
const FILETIME_TICKS_PER_MS = 10000n;

function clampLevel(level) {
  const number = Math.trunc(Number(level));
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(MAX_SKILL_LEVEL, number);
}

function issuerLimitOf(level) {
  return CORP_LIMIT_BY_LEVEL[clampLevel(level)];
}

function requiredIssuerCount(target, limit, maxIssuers) {
  const wanted = Math.max(0, Math.trunc(Number(target) || 0));
  if (wanted === 0) return 0;
  const perIssuer = Math.max(1, Math.trunc(Number(limit) || 0));
  const cap = Math.max(1, Math.trunc(Number(maxIssuers) || 0));
  return Math.min(cap, Math.max(1, Math.ceil(wanted / perIssuer) + 1));
}

function assignIssuers(creates, issuers, counts) {
  const pool = (Array.isArray(issuers) ? issuers : [])
    .filter((issuer) => issuer && Number.isSafeInteger(issuer.characterID) && issuer.characterID > 0)
    .slice()
    .sort((left, right) => left.slot - right.slot || left.characterID - right.characterID);
  const load = new Map(pool.map((issuer) => [issuer.characterID,
    Math.max(0, Number(counts instanceof Map ? counts.get(issuer.characterID) : 0) || 0)]));
  const assigned = [];
  let noCapacity = 0;
  for (const action of Array.isArray(creates) ? creates : []) {
    let best = null;
    for (const issuer of pool) {
      const used = load.get(issuer.characterID);
      if (used >= issuer.limit) continue;
      if (best === null || used < load.get(best.characterID)) best = issuer;
    }
    if (best === null) {
      noCapacity += 1;
      continue;
    }
    load.set(best.characterID, load.get(best.characterID) + 1);
    assigned.push({ action, characterID: best.characterID });
  }
  return { assigned, noCapacity };
}

function filetimeOfMs(ms) {
  return (BigInt(Math.max(0, Math.trunc(ms))) * FILETIME_TICKS_PER_MS + FILETIME_EPOCH_OFFSET).toString();
}

function issuerMarkerOf(record, corporationID) {
  if (!record || typeof record !== "object" || record.isDeleted || record.deletedAt) return null;
  const marker = record[ISSUER_MARKER_KEY];
  if (!marker || typeof marker !== "object" || marker.v !== ISSUER_MARKER_VERSION) return null;
  if (marker.corporationID !== corporationID || Number(record.corporationID) !== corporationID) return null;
  if (!Number.isSafeInteger(marker.slot) || marker.slot < 0) return null;
  return marker;
}

function buildIssuerRecord({ characterID, name, corporationID, slot, location = {}, nowMs }) {
  const ft = filetimeOfMs(nowMs);
  return {
    characterName: name,
    bloodlineID: ISSUER_BLOODLINE_ID,
    raceID: ISSUER_RACE_ID,
    typeID: ISSUER_CHARACTER_TYPE_ID,
    ancestryID: 0,
    gender: (characterID & 1) ? "Male" : "Female",
    corporationID,
    allianceID: 0,
    factionID: null,
    securityStatus: 0.0,
    accountId: 0,
    skillPoints: 0,
    employmentHistory: [{ corporationID, startDate: ft, recordID: 0 }],
    standingData: { npcStandings: [], agentStandings: [], factionStandings: [] },
    stationID: location.stationID || 0,
    solarSystemID: location.solarSystemID || 0,
    constellationID: location.constellationID || 0,
    regionID: location.regionID || 0,
    shipID: 0,
    shipTypeID: 0,
    balance: 0,
    walletJournal: [],
    plexVaultTransactions: [],
    tutorialStep: 0,
    description: ISSUER_DESCRIPTION,
    [ISSUER_MARKER_KEY]: { v: ISSUER_MARKER_VERSION, corporationID, slot },
    createDateTime: ft,
    startDateTime: ft,
    logoffDate: ft,
    creationDate: nowMs,
    lastLoginDate: nowMs,
    cloneName: "",
    cloneSkillPoints: 0,
    implants: [],
    jumpActivation: 0,
    jumpFatigue: 0,
    remoteStationID: 0,
    corporationRole: 0,
    corporationTitle: 0,
    intelligence: 0,
    memory: 0,
    charisma: 0,
    perception: 0,
    willpower: 0,
    skillQueue: [],
  };
}

module.exports = {
  CORPORATION_CONTRACTING,
  CORP_LIMIT_BY_LEVEL,
  ISSUER_MARKER_KEY,
  ISSUER_MARKER_VERSION,
  ISSUER_RACE_ID,
  ISSUER_SKILL_TYPE_IDS,
  MAX_SKILL_LEVEL,
  assignIssuers,
  buildIssuerRecord,
  clampLevel,
  issuerLimitOf,
  issuerMarkerOf,
  requiredIssuerCount,
};
