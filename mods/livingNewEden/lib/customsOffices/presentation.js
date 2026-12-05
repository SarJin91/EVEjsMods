"use strict";

const { SCHEMA } = require("../../config");

const PRESENTATION_KEYS = Object.freeze(["presentationRefreshMs", "maxScenesPerPass"]);

function schemaRow(name) {
  const row = SCHEMA.find((r) => r.key === `customsOffices.${name}`);
  if (!row) throw new Error(`config row customsOffices.${name} missing`);
  return row;
}

const PRESENTATION_DEFAULTS = Object.freeze(Object.fromEntries(
  PRESENTATION_KEYS.map((name) => [name, schemaRow(name).default])));
const PRESENTATION_RANGES = Object.freeze(Object.fromEntries(PRESENTATION_KEYS.map((name) => {
  const row = schemaRow(name);
  return [name, Object.freeze({ min: row.min, max: row.max })];
})));

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function intIn(value, fallback, range) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= range.min && n <= range.max ? n : fallback;
}

function normalizePresentationConfig(cfg) {
  const c = cfg && typeof cfg === "object" ? cfg : {};
  const out = {};
  for (const key of Object.keys(PRESENTATION_DEFAULTS)) {
    out[key] = intIn(c[key], PRESENTATION_DEFAULTS[key], PRESENTATION_RANGES[key]);
  }
  return Object.freeze(out);
}

function validConsts(consts) {
  return Boolean(consts) && isNum(consts.groupId) && isNum(consts.ownerId) && isNum(consts.offset);
}

function isDefaultOfficeEntity(entity, consts) {
  if (!entity || typeof entity !== "object" || !validConsts(consts)) return false;
  const planetId = Number(entity.planetID);
  if (!Number.isSafeInteger(planetId) || planetId <= 0) return false;
  return Number(entity.groupID) === consts.groupId && Number(entity.itemID) === consts.offset + planetId;
}

function ownerFieldsOf(entity) {
  return Object.freeze({
    ownerID: Number(entity.ownerID) || 0,
    corporationID: Number(entity.corporationID) || 0,
    allianceID: Number(entity.allianceID) || 0,
  });
}

function targetOwnerFields(owner, consts) {
  if (owner && Number.isSafeInteger(owner.corporationId) && owner.corporationId > 0) {
    const allianceID = Number.isSafeInteger(owner.allianceId) && owner.allianceId > 0 ? owner.allianceId : 0;
    return Object.freeze({ ownerID: owner.corporationId, corporationID: owner.corporationId, allianceID });
  }
  return Object.freeze({ ownerID: consts.ownerId, corporationID: consts.ownerId, allianceID: 0 });
}

function sameOwner(a, b) {
  return a.ownerID === b.ownerID && a.corporationID === b.corporationID && a.allianceID === b.allianceID;
}

function planSceneChanges(input) {
  const i = input || {};
  const consts = i.consts || null;
  if (!validConsts(consts) || !Array.isArray(i.entities)) return { ok: false, reason: "INVALID_INPUT" };
  const known = i.knownOwnerIds instanceof Set ? i.knownOwnerIds : new Set();
  const target = targetOwnerFields(i.owner || null, consts);
  const changes = [];
  let offices = 0;
  let foreign = 0;
  for (const entity of i.entities) {
    if (!isDefaultOfficeEntity(entity, consts)) continue;
    offices += 1;
    const from = ownerFieldsOf(entity);
    if (sameOwner(from, target)) continue;
    if (from.ownerID !== consts.ownerId && !known.has(from.ownerID)) {
      foreign += 1;
      continue;
    }
    changes.push(Object.freeze({ itemId: Number(entity.itemID), from, to: target }));
  }
  return { ok: true, changes, offices, foreign };
}

function pickScenes(systemIds, cursor, maxScenes) {
  const ids = [...new Set((Array.isArray(systemIds) ? systemIds : [])
    .map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);
  const limit = Number.isSafeInteger(maxScenes) && maxScenes > 0 ? maxScenes : ids.length;
  if (ids.length <= limit) return { picked: ids, truncated: false, nextCursor: 0 };
  const after = Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0;
  let start = ids.findIndex((id) => id > after);
  if (start < 0) start = 0;
  const picked = [];
  for (let k = 0; k < limit; k += 1) picked.push(ids[(start + k) % ids.length]);
  return { picked, truncated: true, nextCursor: picked[picked.length - 1] };
}

function runPresentationPass(input) {
  const i = input || {};
  const scenes = i.scenes;
  if (!scenes || typeof scenes.listPlayerScenes !== "function" || typeof scenes.applySceneOwners !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE" };
  }
  const lookup = typeof i.lookup === "function" ? i.lookup : () => null;
  const listed = i.restore === true && typeof scenes.listLoadedScenes === "function"
    ? scenes.listLoadedScenes() : scenes.listPlayerScenes();
  if (!listed || listed.ok !== true) return { ok: false, reason: (listed && listed.reason) || "LIST_FAILED" };
  const cfg = normalizePresentationConfig(i.cfg);
  const { picked, truncated, nextCursor } = i.restore === true
    ? { picked: listed.systemIds, truncated: false, nextCursor: 0 }
    : pickScenes(listed.systemIds, i.cursor, cfg.maxScenesPerPass);
  const planScene = ({ systemId, entities, consts }) => planSceneChanges({
    entities, consts, knownOwnerIds: i.knownOwnerIds, owner: i.restore === true ? null : lookup(systemId),
  });
  const applied = scenes.applySceneOwners(picked, planScene);
  if (!applied || applied.ok !== true) return { ok: false, reason: (applied && applied.reason) || "APPLY_FAILED" };
  return {
    ok: true,
    scenes: applied.scenes,
    updated: applied.updated,
    broadcasts: applied.broadcasts,
    foreign: applied.foreign,
    stale: applied.stale,
    failed: Array.isArray(applied.failed) ? applied.failed.length : 0,
    truncated,
    nextCursor,
  };
}

module.exports = {
  PRESENTATION_DEFAULTS,
  PRESENTATION_RANGES,
  normalizePresentationConfig,
  isDefaultOfficeEntity,
  targetOwnerFields,
  planSceneChanges,
  pickScenes,
  runPresentationPass,
};
