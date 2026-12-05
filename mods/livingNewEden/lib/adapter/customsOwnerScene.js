"use strict";

const MAX_DETAIL = 120;

const MODULE_PATHS = Object.freeze({
  runtime: "space/runtime",
  orbitals: "services/planet/planetOrbitalState",
});

const SCENE_ANCHORS = Object.freeze([
  Object.freeze({ file: "space/runtime.js", text: "class SceneRegistry extends Map {" }),
  Object.freeze({ file: "space/runtime.js", text: "return buildSolarSystemSceneKey(key);" }),
  Object.freeze({ file: "space/runtime/sceneIdentity.js",
    text: "return numericSystemID > 0 ? `solar-system:${numericSystemID}` : \"\";" }),
  Object.freeze({ file: "space/runtime/solarSystemScene.js", text: "this.sessions = new Map();" }),
  Object.freeze({ file: "space/runtime/solarSystemScene.js", text: "this.staticEntities = [];" }),
  Object.freeze({ file: "space/runtime/solarSystemScene.js",
    text: "for (const orbital of planetOrbitalState.listOrbitalsForSystem(this.systemID)) {" }),
  Object.freeze({ file: "space/runtime/solarSystemScene.js",
    text: "for (const orbital of planetOrbitalState.listDefaultCustomsOfficesForSystem(this.systemID)) {" }),
  Object.freeze({ file: "space/runtime/scene/staticEntities.js", text: "this.staticEntities.push(entity);" }),
  Object.freeze({ file: "space/runtime/scene/presentation.js", text: "broadcastSlimItemChanges(entities) {" }),
  Object.freeze({ file: "space/runtime/staticSceneEntity.js", text: "ownerID: toInt(orbital && orbital.ownerID, 0)," }),
  Object.freeze({ file: "space/runtime/staticSceneEntity.js",
    text: "corporationID: toInt(orbital && orbital.corporationID, toInt(orbital && orbital.ownerID, 0))," }),
  Object.freeze({ file: "space/runtime/staticSceneEntity.js",
    text: "allianceID: toInt(orbital && orbital.allianceID, 0)," }),
  Object.freeze({ file: "space/destiny/index.js", text: "} else if (entity.kind === \"orbital\") {" }),
]);

const SEAM_UNAVAILABLE = "SEAM_UNAVAILABLE";
const SOLAR_SYSTEM_KEY_PREFIX = "solar-system:";
const CONSUMER = "customsOffices.presentation";
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function countOccurrences(text, needle) {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n += 1;
  return n;
}

function checkSceneAnchors(readText) {
  const texts = new Map();
  const failed = [];
  for (const anchor of SCENE_ANCHORS) {
    if (!texts.has(anchor.file)) {
      let text = null;
      try {
        text = readText(anchor.file);
      } catch (_err) {
        text = null;
      }
      texts.set(anchor.file, typeof text === "string" ? text.replace(/\r\n/g, "\n") : null);
    }
    const text = texts.get(anchor.file);
    if (text === null || countOccurrences(text, anchor.text) !== 1) failed.push(`${anchor.file}: ${anchor.text}`);
  }
  return failed.length === 0 ? { ok: true } : { ok: false, reason: "DRIFT", detail: failed.join("; ") };
}

function officeConstsOf(orbitalExports) {
  if (!orbitalExports || typeof orbitalExports !== "object") return null;
  const groupId = orbitalExports.GROUP_PLANETARY_CUSTOMS_OFFICES;
  const ownerId = orbitalExports.DEFAULT_CUSTOMS_OFFICE_OWNER_ID;
  const offset = orbitalExports.DEFAULT_CUSTOMS_OFFICE_ITEM_ID_OFFSET;
  if (!isNum(groupId) || !isNum(ownerId) || !isNum(offset)) return null;
  return Object.freeze({ groupId, ownerId, offset });
}

function scenesOf(runtimeExports) {
  return runtimeExports && runtimeExports.scenes instanceof Map ? runtimeExports.scenes : null;
}

function hasPlayers(scene) {
  return Boolean(scene) && scene.sessions instanceof Map && scene.sessions.size > 0;
}

function solarSystemIdOf(key, scene) {
  if (!scene || typeof key !== "string" || !key.startsWith(SOLAR_SYSTEM_KEY_PREFIX)) return 0;
  const id = Number(scene.systemID);
  return Number.isSafeInteger(id) && id > 0 && key === `${SOLAR_SYSTEM_KEY_PREFIX}${id}` ? id : 0;
}

function listSolarScenesFrom(runtimeExports, accept) {
  const scenes = scenesOf(runtimeExports);
  if (!scenes) return { ok: false, reason: SEAM_UNAVAILABLE, detail: "scenes" };
  const systemIds = [];
  let solar = 0;
  try {
    for (const [key, scene] of scenes) {
      const id = solarSystemIdOf(key, scene);
      if (id === 0) continue;
      solar += 1;
      if (accept(scene)) systemIds.push(id);
    }
  } catch (err) {
    return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
  }
  if (scenes.size > 0 && solar === 0) return { ok: false, reason: "DRIFT", detail: "no solar-system scene keys" };
  return { ok: true, systemIds: systemIds.sort((a, b) => a - b) };
}

function listPlayerScenesFrom(runtimeExports) {
  return listSolarScenesFrom(runtimeExports, hasPlayers);
}

function listLoadedScenesFrom(runtimeExports) {
  return listSolarScenesFrom(runtimeExports, () => true);
}

function orbitalViewsOf(scene) {
  const list = Array.isArray(scene.staticEntities) ? scene.staticEntities : [];
  const views = [];
  for (const e of list) {
    if (!e || e.kind !== "orbital") continue;
    views.push(Object.freeze({ itemID: e.itemID, groupID: e.groupID, planetID: e.planetID, ownerID: e.ownerID,
      corporationID: e.corporationID, allianceID: e.allianceID }));
  }
  return views;
}

function matchesFrom(entity, from) {
  return (Number(entity.ownerID) || 0) === from.ownerID
    && (Number(entity.corporationID) || 0) === from.corporationID
    && (Number(entity.allianceID) || 0) === from.allianceID;
}

function setOwner(entity, fields) {
  entity.ownerID = fields.ownerID;
  entity.corporationID = fields.corporationID;
  entity.allianceID = fields.allianceID;
}

function applyChanges(scene, changes) {
  const changed = [];
  const undo = [];
  let stale = 0;
  for (const c of changes) {
    const entity = typeof scene.getEntityByID === "function" ? scene.getEntityByID(c.itemId) : null;
    if (!entity || entity.kind !== "orbital" || !c.from || !c.to || !matchesFrom(entity, c.from)) {
      stale += 1;
      continue;
    }
    undo.push({ entity, fields: { ownerID: entity.ownerID, corporationID: entity.corporationID,
      allianceID: entity.allianceID } });
    setOwner(entity, c.to);
    changed.push(entity);
  }
  const revert = () => {
    for (const u of undo) setOwner(u.entity, u.fields);
  };
  return { changed, stale, revert };
}

function applySceneOwnersFrom(runtimeExports, orbitalExports, systemIds, planScene) {
  const scenes = scenesOf(runtimeExports);
  const consts = officeConstsOf(orbitalExports);
  if (!scenes || !consts) return { ok: false, reason: SEAM_UNAVAILABLE, detail: !scenes ? "scenes" : "office consts" };
  if (!Array.isArray(systemIds) || typeof planScene !== "function") return { ok: false, reason: "INVALID_INPUT" };
  const result = { ok: true, scenes: 0, updated: 0, broadcasts: 0, stale: 0, foreign: 0, failed: [] };
  for (const raw of systemIds) {
    const systemId = Number(raw);
    let scene;
    try {
      scene = scenes.get(systemId);
      if (!scene || typeof scene.broadcastSlimItemChanges !== "function") continue;
      result.scenes += 1;
      const plan = planScene({ systemId, entities: orbitalViewsOf(scene), consts });
      if (!plan || plan.ok !== true || !Array.isArray(plan.changes)) {
        result.failed.push({ systemId, detail: (plan && plan.reason) || "PLAN_FAILED" });
        continue;
      }
      result.foreign += Number(plan.foreign) || 0;
      if (plan.changes.length === 0) continue;
      const { changed, stale, revert } = applyChanges(scene, plan.changes);
      result.stale += stale;
      if (changed.length === 0) continue;
      try {
        scene.broadcastSlimItemChanges(changed);
      } catch (err) {
        revert();
        result.failed.push({ systemId, detail: messageOf(err) });
        continue;
      }
      result.updated += changed.length;
      result.broadcasts += 1;
    } catch (err) {
      result.failed.push({ systemId, detail: messageOf(err) });
    }
  }
  return result;
}

function loadMods(requireGame) {
  const mods = {};
  const missing = [];
  for (const [key, relPath] of Object.entries(MODULE_PATHS)) {
    let loaded;
    try {
      loaded = requireGame(relPath);
    } catch (_err) {
      loaded = null;
    }
    if (!loaded || loaded.ok !== true || !loaded.exports) {
      missing.push(relPath);
      continue;
    }
    mods[key] = loaded.exports;
  }
  if (mods.runtime && !scenesOf(mods.runtime)) missing.push(`${MODULE_PATHS.runtime}.scenes`);
  if (mods.orbitals && !officeConstsOf(mods.orbitals)) missing.push(`${MODULE_PATHS.orbitals}.office consts`);
  return missing.length === 0 ? { ok: true, mods } : { ok: false, reason: SEAM_UNAVAILABLE, missing };
}

function createCustomsOwnerScene({ requireGame }) {
  const listPlayerScenes = () => {
    const loaded = loadMods(requireGame);
    return loaded.ok ? listPlayerScenesFrom(loaded.mods.runtime) : loaded;
  };
  const applySceneOwners = (systemIds, planScene) => {
    const loaded = loadMods(requireGame);
    return loaded.ok ? applySceneOwnersFrom(loaded.mods.runtime, loaded.mods.orbitals, systemIds, planScene) : loaded;
  };
  const listLoadedScenes = () => {
    const loaded = loadMods(requireGame);
    return loaded.ok ? listLoadedScenesFrom(loaded.mods.runtime) : loaded;
  };
  return Object.freeze({ listPlayerScenes, listLoadedScenes, applySceneOwners });
}

module.exports = {
  CONSUMER,
  MODULE_PATHS,
  SCENE_ANCHORS,
  checkSceneAnchors,
  officeConstsOf,
  listPlayerScenesFrom,
  listLoadedScenesFrom,
  applySceneOwnersFrom,
  createCustomsOwnerScene,
};
