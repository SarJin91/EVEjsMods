"use strict";

const { attackLockFields } = require("./attackLock");
const { convoyOwnerOf } = require("./convoyVictims");

const MAX_DETAIL = 120;
const GRUDGE_ORDER_MARKER = "lneGrudge";
const EQUIPMENT_PATH = "space/npc/npcEquipment";
const NONCOMBAT_ROLES = Object.freeze(["miner", "hauler"]);

const MODULE_PATHS = Object.freeze({
  runtime: "space/runtime",
  npc: "space/npc/npcService",
  registry: "space/npc/npcRegistry",
});

const REQUIRED_FUNCTIONS = Object.freeze({
  runtime: Object.freeze(["isSolarSystemSceneLoaded"]),
  npc: Object.freeze(["issueManualOrder", "wakeNpcController", "getControllerByEntityID"]),
  registry: Object.freeze(["listControllersBySystem"]),
});

const SEAM_METHODS = Object.freeze(["readOwnedNpcs", "orderAttack", "orderRelease"]);

const ORDER_FAILED = "ORDER_FAILED";
const SCENE_NOT_LOADED = Object.freeze({ ok: false, reason: "SCENE_NOT_LOADED" });
const INVALID_INPUT = Object.freeze({ ok: false, reason: "INVALID_INPUT" });

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function toPositiveInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function pointOf(value) {
  if (!value || typeof value !== "object") return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const z = Number(value.z);
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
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
    for (const name of REQUIRED_FUNCTIONS[key]) {
      if (typeof loaded.exports[name] !== "function") missing.push(`${relPath}.${name}`);
    }
  }
  if (mods.runtime && !(mods.runtime.scenes instanceof Map)) missing.push(`${MODULE_PATHS.runtime}.scenes`);
  return missing.length === 0 ? { ok: true, mods } : { ok: false, reason: "SEAM_UNAVAILABLE", missing };
}

function checkGrudgeSceneFrom(requireGame) {
  const loaded = loadMods(requireGame);
  return loaded.ok ? { ok: true } : loaded;
}

function loadedSceneOf(runtime, systemId) {
  if (runtime.isSolarSystemSceneLoaded(systemId) !== true) return null;
  const scene = runtime.scenes.get(systemId);
  return scene && typeof scene.getEntityByID === "function" ? scene : null;
}

function isOurs(order) {
  return Boolean(order) && typeof order === "object" && order[GRUDGE_ORDER_MARKER] === true;
}

function orderOf(controller) {
  const order = controller && controller.manualOrder;
  return order && typeof order === "object" ? order : null;
}

function miningRoleOf(controller) {
  const snapshot = controller.definitionSnapshot;
  const profile = snapshot && typeof snapshot === "object" && snapshot.profile && typeof snapshot.profile === "object"
    ? snapshot.profile : {};
  return String(profile.miningRole || profile.role || "").trim().toLowerCase();
}

function unarmedOf(equipment, armedCache, entity) {
  if (!equipment || typeof equipment.getNpcWeaponModules !== "function") return false;
  if (armedCache.has(entity)) return armedCache.get(entity) === false;
  let armed = true;
  try {
    const weapons = equipment.getNpcWeaponModules(entity);
    armed = !Array.isArray(weapons) || weapons.length > 0;
  } catch (_err) {
    armed = true;
  }
  armedCache.set(entity, armed);
  return armed === false;
}

function isNoncombat(controller, entity, equipment, armedCache) {
  return convoyOwnerOf(entity) !== null || NONCOMBAT_ROLES.includes(miningRoleOf(controller))
    || unarmedOf(equipment, armedCache, entity);
}

function npcOf(controller, entity, entityId, ownerId, noncombat) {
  const position = pointOf(entity.position);
  if (position === null) return null;
  const order = orderOf(controller);
  const ours = isOurs(order);
  const kind = String(controller.operatorKind || entity.operatorKind || "").trim();
  return {
    entityId,
    ownerId,
    operatorKind: kind || null,
    npcEntityType: String(entity.npcEntityType || controller.entityType || "").trim().toLowerCase() || null,
    paused: controller.controllerPaused === true || controller.controllerLifecycleState === "materialized_paused",
    position,
    currentTargetId: toPositiveInt(controller.currentTargetID),
    grudgeTargetId: ours && String(order.type || "").toLowerCase() === "attack" ? toPositiveInt(order.targetID) : 0,
    foreignOrder: order !== null && !ours,
    ...(noncombat ? { noncombat: true } : {}),
  };
}

function pairsValid(list) {
  return Array.isArray(list) && list.every((p) => p && isPositiveInt(p.entityId) && isPositiveInt(p.targetShipId));
}

function equipmentOf(requireGame) {
  try {
    const loaded = requireGame(EQUIPMENT_PATH);
    return loaded && loaded.ok === true && loaded.exports ? loaded.exports : null;
  } catch (_err) {
    return null;
  }
}

function createGrudgeScene({ requireGame, attackLock }) {
  const armedCache = new WeakMap();
  const readOwnedNpcs = (systemId, ownerIds, opts) => {
    const maxScan = opts && opts.maxScan;
    const offset = opts && opts.offset !== undefined ? opts.offset : 0;
    if (!isPositiveInt(systemId) || !(ownerIds instanceof Set) || !isPositiveInt(maxScan)
      || !Number.isSafeInteger(offset) || offset < 0) {
      return INVALID_INPUT;
    }
    try {
      const loaded = loadMods(requireGame);
      if (!loaded.ok) return loaded;
      const scene = loadedSceneOf(loaded.mods.runtime, systemId);
      if (!scene) return SCENE_NOT_LOADED;
      const controllers = loaded.mods.registry.listControllersBySystem(systemId);
      if (!Array.isArray(controllers)) return { ok: false, reason: "READ_FAILED", detail: "controllers" };
      const length = controllers.length;
      if (length === 0) return { ok: true, npcs: [], truncated: false, nextOffset: 0 };
      const start = offset % length;
      const count = Math.min(maxScan, length);
      const npcs = [];
      let equipment;
      for (let k = 0; k < count; k += 1) {
        const controller = controllers[(start + k) % length];
        const entityId = controller && typeof controller === "object" ? toPositiveInt(controller.entityID) : 0;
        const entity = entityId > 0 ? scene.getEntityByID(entityId) : null;
        if (!entity || typeof entity !== "object") continue;
        const ownerId = toPositiveInt(entity.ownerID) || toPositiveInt(entity.corporationID);
        if (!ownerIds.has(ownerId)) continue;
        if (equipment === undefined) equipment = equipmentOf(requireGame);
        const npc = npcOf(controller, entity, entityId, ownerId,
          isNoncombat(controller, entity, equipment, armedCache));
        if (npc) npcs.push(npc);
      }
      return { ok: true, npcs, truncated: count < length, nextOffset: (start + count) % length };
    } catch (err) {
      return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
    }
  };

  const attackOne = (npc, scene, entityId, targetShipId) => {
    if (!scene.getEntityByID(entityId) || !scene.getEntityByID(targetShipId)) return { errorMsg: "ENTITY_NOT_IN_SCENE" };
    const controller = npc.getControllerByEntityID(entityId);
    if (!controller) return { errorMsg: "NPC_NOT_FOUND" };
    const current = orderOf(controller);
    if (current !== null && !isOurs(current)) return { foreign: true };
    const issued = npc.issueManualOrder(entityId, { type: "attack", targetID: targetShipId, allowPodKill: false,
      ...attackLockFields(attackLock), [GRUDGE_ORDER_MARKER]: true });
    return issued && issued.success === true ? npc.wakeNpcController(entityId, 0) : issued;
  };

  const orderAttack = (systemId, orders) => {
    if (!isPositiveInt(systemId) || !pairsValid(orders)) return INVALID_INPUT;
    try {
      const loaded = loadMods(requireGame);
      if (!loaded.ok) return loaded;
      const scene = loadedSceneOf(loaded.mods.runtime, systemId);
      if (!scene) return SCENE_NOT_LOADED;
      const issued = [];
      const failed = [];
      const foreign = [];
      let detail = null;
      for (const { entityId, targetShipId } of orders) {
        try {
          const done = attackOne(loaded.mods.npc, scene, entityId, targetShipId);
          if (done && done.foreign === true) {
            foreign.push(entityId);
            continue;
          }
          if (done && done.success === true) {
            issued.push(entityId);
            continue;
          }
          if (detail === null) detail = String((done && done.errorMsg) || ORDER_FAILED).slice(0, MAX_DETAIL);
        } catch (err) {
          if (detail === null) detail = messageOf(err);
        }
        failed.push(entityId);
      }
      return detail === null ? { ok: true, issued, failed, foreign } : { ok: true, issued, failed, foreign, detail };
    } catch (err) {
      return { ok: false, reason: ORDER_FAILED, detail: messageOf(err) };
    }
  };

  const releaseOne = (npc, scene, entityId, targetShipId) => {
    const controller = npc.getControllerByEntityID(entityId);
    if (!controller || !scene.getEntityByID(entityId)) return "released";
    const current = orderOf(controller);
    if (current !== null && !isOurs(current)) return "untouched";
    if (current !== null) {
      const resumed = npc.issueManualOrder(entityId, { type: "resume" });
      if (!resumed || resumed.success !== true) {
        throw new Error(String((resumed && resumed.errorMsg) || ORDER_FAILED));
      }
    }
    if (toPositiveInt(controller.preferredTargetID) === targetShipId) controller.preferredTargetID = 0;
    if (toPositiveInt(controller.currentTargetID) === targetShipId) controller.currentTargetID = 0;
    const woke = npc.wakeNpcController(entityId, 0);
    if (woke && woke.success === false) throw new Error(String(woke.errorMsg || ORDER_FAILED));
    return "released";
  };

  const orderRelease = (systemId, releases) => {
    if (!isPositiveInt(systemId) || !pairsValid(releases)) return INVALID_INPUT;
    try {
      const loaded = loadMods(requireGame);
      if (!loaded.ok) return loaded;
      const scene = loadedSceneOf(loaded.mods.runtime, systemId);
      if (!scene) return SCENE_NOT_LOADED;
      const released = [];
      const untouched = [];
      const failed = [];
      let detail = null;
      for (const { entityId, targetShipId } of releases) {
        try {
          const done = releaseOne(loaded.mods.npc, scene, entityId, targetShipId);
          (done === "untouched" ? untouched : released).push(entityId);
        } catch (err) {
          if (detail === null) detail = messageOf(err);
          failed.push(entityId);
        }
      }
      return detail === null ? { ok: true, released, untouched, failed }
        : { ok: true, released, untouched, failed, detail };
    } catch (err) {
      return { ok: false, reason: ORDER_FAILED, detail: messageOf(err) };
    }
  };

  return { readOwnedNpcs, orderAttack, orderRelease };
}

module.exports = { GRUDGE_ORDER_MARKER, MODULE_PATHS, REQUIRED_FUNCTIONS, SEAM_METHODS, createGrudgeScene,
  checkGrudgeSceneFrom };
