"use strict";

const { siteRocksOf } = require("./miningBeams");

const MINING_SITES_PATH = "services/dungeon/dungeonRuntime";
const PUBLIC_SCOPE = "public";
const PRIVATE_SCOPE = "private";
const MISSION_KIND = "mission";
const OWNER_FIELDS = Object.freeze(["characterID", "corporationID", "fleetID", "missionOwnerCharacterID"]);
const MAX_DETAIL = 120;
const PUBLIC = Object.freeze({ ok: true });
const OWNED = Object.freeze({ ok: false, reason: "OWNED" });
const MISSION = Object.freeze({ ok: false, reason: "MISSION" });

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function lowerOf(value) {
  return String(value).trim().toLowerCase();
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPublicInstance(summary) {
  const ownership = summary && summary.ownership;
  if (!isObject(ownership) || lowerOf(ownership.visibilityScope) !== PUBLIC_SCOPE) return OWNED;
  if (typeof summary.instanceScope === "string" && summary.instanceScope.trim() !== ""
    && lowerOf(summary.instanceScope) === PRIVATE_SCOPE) return OWNED;
  if (OWNER_FIELDS.some((name) => Number(ownership[name]) > 0)) return OWNED;
  if (Array.isArray(ownership.sharedWithCharacterIDs) && ownership.sharedWithCharacterIDs.length > 0) return OWNED;
  if (typeof summary.siteKind === "string" && lowerOf(summary.siteKind) === MISSION_KIND) return MISSION;
  if (isObject(summary.runtimeFlags) && summary.runtimeFlags.missionRuntime === true) return MISSION;
  if (isObject(summary.metadata) && summary.metadata.missionRuntime === true) return MISSION;
  return PUBLIC;
}

function validOpts(opts) {
  return isObject(opts) && Array.isArray(opts.families) && opts.families.length > 0
    && opts.families.every((f) => typeof f === "string" && f !== "")
    && isPositiveInt(opts.maxSites) && isPositiveInt(opts.minRocks);
}

function centerOf(rocks) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const rock of rocks) {
    x += rock.position.x;
    y += rock.position.y;
    z += rock.position.z;
  }
  return { x: x / rocks.length, y: y / rocks.length, z: z / rocks.length };
}

function readMiningSites(dungeonRuntime, scene, systemId, opts) {
  if (!isPositiveInt(systemId) || !validOpts(opts)) return { ok: false, reason: "INVALID_INPUT" };
  if (!dungeonRuntime || typeof dungeonRuntime.listActiveInstancesBySystem !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE" };
  }
  let list = null;
  try {
    list = dungeonRuntime.listActiveInstancesBySystem(systemId);
  } catch (err) {
    return { ok: false, reason: "READ_FAILED", detail: String((err && err.message) || err).slice(0, MAX_DETAIL) };
  }
  if (!Array.isArray(list)) return { ok: false, reason: "READ_FAILED", detail: "NOT_A_LIST" };
  const families = new Set(opts.families);
  const skipped = { owned: 0, mission: 0, bare: 0 };
  const sites = [];
  for (const summary of list) {
    if (!isObject(summary)) continue;
    const instanceId = Number(summary.instanceID);
    if (!isPositiveInt(instanceId)) continue;
    const family = lowerOf(summary.siteFamily === undefined || summary.siteFamily === null ? "" : summary.siteFamily);
    if (!families.has(family)) continue;
    const access = isPublicInstance(summary);
    if (!access.ok) {
      if (access.reason === MISSION.reason) skipped.mission += 1;
      else skipped.owned += 1;
      continue;
    }
    const rocks = siteRocksOf(scene, instanceId, Number.MAX_SAFE_INTEGER);
    if (rocks.length < opts.minRocks) {
      skipped.bare += 1;
      continue;
    }
    sites.push({ instanceId, family, position: centerOf(rocks), rockCount: rocks.length });
  }
  sites.sort((a, b) => a.instanceId - b.instanceId);
  return { ok: true, sites: sites.slice(0, opts.maxSites), read: list.length, skipped };
}

module.exports = { MINING_SITES_PATH, isPublicInstance, readMiningSites };
