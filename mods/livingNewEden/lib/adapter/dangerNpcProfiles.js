"use strict";

const { wrapGeneratedRows } = require("./npcGeneratedRows");
const { roleOfHullGroup } = require("./dangerNpc");
const dangerData = require("./data/dangerNpcFactions");
const factionLive = require("./data/factionLiveProfiles");
const { HULL_CLASS_BY_GROUP } = require("./data/liveProfiles");

const WRAPPED = Symbol.for("livingNewEden.dangerNpcProfiles");
const METHOD = "getCapitalNpcGeneratedRows";
const LABEL = "livingNewEdenDangerNpc_getCapitalNpcGeneratedRows";
const PROFILES_TABLE = "npcProfiles";
const EXCLUDED_GROUPS = Object.freeze(["capital"]);

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;

function largestShareRace(races) {
  if (!isObject(races)) return null;
  let best = null;
  for (const key of Object.keys(races).sort((a, b) => Number(a) - Number(b))) {
    const race = Number(key);
    const share = races[key];
    if (!isPositiveInt(race) || !Number.isFinite(share)) continue;
    if (best === null || share > best.share) best = { race, share };
  }
  return best === null ? null : best.race;
}

function validDoctrines(d) {
  return isObject(d) && isObject(d.FACTIONS) && isObject(d.BY_SIZE) && isObject(d.BEHAVIOR_BY_GROUP)
    && typeof d.FALLBACK_LOOT_TABLE_ID === "string";
}

/** Faction identities keyed by faction id: empires, pirate doctrines, then the LIVE faction profiles. */
function factionIdentities(doctrines) {
  const out = new Map();
  for (const [key, f] of Object.entries(dangerData.EMPIRE_FACTIONS)) {
    out.set(key, { factionId: Number(key), label: f.label, corporationId: f.corporationId, race: f.race,
      securityStatus: dangerData.EMPIRE_SECURITY_STATUS, pirate: false, byClass: null });
  }
  for (const [key, f] of Object.entries(doctrines.FACTIONS)) {
    if (!isObject(f) || !isPositiveInt(f.corporationId) || typeof f.label !== "string") continue;
    out.set(key, { factionId: Number(key), label: f.label, corporationId: f.corporationId,
      race: largestShareRace(f.races), securityStatus: Number.isFinite(f.securityStatus) ? f.securityStatus : 0,
      pirate: true, byClass: null });
  }
  for (const [key, f] of Object.entries(factionLive.FACTION_LIVE_PROFILES)) {
    out.set(key, { factionId: Number(key), label: f.namePrefix, corporationId: f.corporationId, race: null,
      securityStatus: factionLive.SECURITY_STATUS, pirate: false, byClass: f.byClass, ownHulls: f.ownHulls === true });
  }
  return out;
}

function behaviorOf(faction, sizeClass, doctrines) {
  if (faction.byClass && isObject(faction.byClass[sizeClass])) return faction.byClass[sizeClass].behaviorProfileId;
  if (hasOwn(doctrines.BEHAVIOR_BY_GROUP, sizeClass)) return doctrines.BEHAVIOR_BY_GROUP[sizeClass];
  const tier = dangerData.SIZE_TIER_BY_CLASS[sizeClass];
  const size = tier === undefined ? null : doctrines.BY_SIZE[String(tier)];
  return size ? size.behaviorProfileId : null;
}

function identityOf(faction, role, sizeClass, profileId, doctrines) {
  const tier = dangerData.SIZE_TIER_BY_CLASS[sizeClass];
  const size = faction.pirate && tier !== undefined ? doctrines.BY_SIZE[String(tier)] : null;
  return {
    profileId,
    label: `${faction.label} ${dangerData.ROLE_LABELS[role]}`,
    behaviorProfileId: behaviorOf(faction, sizeClass, doctrines),
    lootTableId: size ? size.lootTableId : factionLive.PLACEHOLDER_LOOT_TABLE_ID,
    preferredTargetMode: factionLive.PREFERRED_TARGET_MODE,
    entityType: factionLive.NPC_ENTITY_TYPE,
    factionId: faction.factionId,
    corporationId: faction.corporationId,
    securityStatus: faction.securityStatus,
    bounty: size ? size.bounty : 0,
    spawnDistanceMeters: factionLive.SPAWN_DISTANCE_METERS,
  };
}

function note(map, reason) {
  const key = String(reason || "UNKNOWN");
  map[key] = (map[key] || 0) + 1;
}

/**
 * Builds npcProfiles rows of dangerNPC role fits for every LNE faction and hull group.
 * @param {{read:{ok:boolean, api?:object, reason?:string}, doctrines:object, dpsFits?:boolean}} input
 * @returns {{ok:true, rows:object, index:object, skipped:object}|{ok:false, reason:string}}
 */
function buildDangerNpcProfileRows(input) {
  if (!isObject(input) || !isObject(input.read)) return { ok: false, reason: "INVALID_INPUT" };
  if (input.read.ok !== true) return { ok: false, reason: String(input.read.reason || "NOT_LOADED") };
  const api = input.read.api;
  if (!api || typeof api.fitFor !== "function" || typeof api.profileRowOf !== "function") {
    return { ok: false, reason: "API_MISMATCH" };
  }
  if (!validDoctrines(input.doctrines)) return { ok: false, reason: "INVALID_INPUT" };
  const doctrines = input.doctrines;
  const dpsFits = input.dpsFits === true;
  const factions = factionIdentities(doctrines);
  const groups = Object.keys(HULL_CLASS_BY_GROUP).filter((g) => !EXCLUDED_GROUPS.includes(g)).sort();
  const rows = [];
  const built = new Set();
  const index = {};
  const skipped = {};
  for (const key of [...factions.keys()].sort((a, b) => Number(a) - Number(b))) {
    const faction = factions.get(key);
    if (faction.ownHulls === true) {
      for (const hullGroup of groups) index[`${key}|${hullGroup}`] = Object.freeze({ ownHull: true });
      continue;
    }
    for (const hullGroup of groups) {
      const role = roleOfHullGroup(hullGroup);
      if (role === "dps" && !dpsFits) continue;
      const sizeClass = HULL_CLASS_BY_GROUP[hullGroup];
      const fit = api.fitFor({ role, sizeClass, ...(faction.race === null ? {} : { race: faction.race }) });
      if (!fit || fit.ok !== true || !fit.fit || typeof fit.fit.fitId !== "string") {
        note(skipped, fit && fit.reason);
        continue;
      }
      const fitId = fit.fit.fitId;
      const profileId = `${dangerData.PROFILE_PREFIX}${key}_${fitId}`;
      if (!built.has(profileId)) {
        const row = api.profileRowOf(fitId, identityOf(faction, role, sizeClass, profileId, doctrines));
        if (!row || row.ok !== true || !isObject(row.row)) {
          note(skipped, row && row.reason);
          continue;
        }
        built.add(profileId);
        rows.push(row.row);
      }
      index[`${key}|${hullGroup}`] = Object.freeze({ profileId, fitId, role });
    }
  }
  return { ok: true, rows: Object.freeze({ [PROFILES_TABLE]: Object.freeze(rows) }), index: Object.freeze(index),
    skipped };
}

let current = null;
const counters = { rowsInjected: 0, buildFailed: 0 };

function install(catalogExports, opts) {
  if (!catalogExports || typeof catalogExports !== "object" || !hasOwn(catalogExports, METHOD)
    || typeof catalogExports[METHOD] !== "function") {
    return { ok: false, reason: "NOT_A_FUNCTION" };
  }
  if (!opts || typeof opts.build !== "function") return { ok: false, reason: "NO_BUILD" };
  const existing = catalogExports[METHOD];
  if (existing[WRAPPED]) {
    current = existing[WRAPPED];
    return { ok: true, alreadyInstalled: true };
  }
  const onOutcome = (outcome, detail) => {
    if (outcome === "built") counters.rowsInjected = detail.rowsInjected;
    else counters.buildFailed += 1;
    if (typeof opts.onOutcome === "function") opts.onOutcome(outcome, detail);
  };
  const wrapped = wrapGeneratedRows(existing, opts.build, onOutcome, { symbol: WRAPPED, label: LABEL });
  try {
    catalogExports[METHOD] = wrapped;
  } catch (_err) {
    return { ok: false, reason: "NOT_WRITABLE" };
  }
  if (catalogExports[METHOD] !== wrapped) return { ok: false, reason: "NOT_WRITABLE" };
  current = wrapped[WRAPPED];
  return { ok: true, alreadyInstalled: false };
}

/** @returns {{ok:true, index:object}|{ok:false, reason:"DISABLED"|"NOT_BUILT"}} */
function installedIndex() {
  if (current === null) return { ok: false, reason: "DISABLED" };
  let built = null;
  try {
    built = current.ensure();
  } catch (_err) {
    built = null;
  }
  if (!built || !isObject(built.index)) return { ok: false, reason: "NOT_BUILT" };
  return { ok: true, index: built.index };
}

function stats() {
  return { installed: current !== null, ...counters };
}

function _resetForTest() {
  current = null;
  counters.rowsInjected = 0;
  counters.buildFailed = 0;
}

module.exports = { WRAPPED, METHOD, LABEL, PROFILES_TABLE, buildDangerNpcProfileRows, install, installedIndex, stats,
  _resetForTest };
