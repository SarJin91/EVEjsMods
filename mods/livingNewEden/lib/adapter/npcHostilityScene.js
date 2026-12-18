"use strict";

const { attackLockFields } = require("./attackLock");
const { isEngaged } = require("./engagementMark");
const { createArmedCheck } = require("./npcArmed");
const { navyFactionOfProfile } = require("./empireNavyCatalog");
const { LIVE_OPERATOR_KIND } = require("./data/liveProfiles");

const MAX_DETAIL = 120;
const ORDER_MARKER = "lneHostility";
const HOSTILITY_KIND = "lneHostility";
const ALLOW_FRIENDLY_KEY = "allowFriendlyNpcTargets";
const LNE_MARKER_PREFIX = "lne";

const MODULE_PATHS = Object.freeze({
  runtime: "space/runtime",
  npc: "space/npc/npcService",
  scope: "space/destiny/identity/interactionScope",
  factionKill: "services/character/factionKillStandingRuntime",
  standing: "services/character/standingRuntime",
});

const REQUIRED_FUNCTIONS = Object.freeze({
  runtime: Object.freeze(["isSolarSystemSceneLoaded"]),
  npc: Object.freeze(["getControllerByEntityID", "setBehaviorOverrides", "issueManualOrder", "wakeNpcController"]),
  scope: Object.freeze(["canEntitiesInteractLocally"]),
  factionKill: Object.freeze(["resolveVictimFactionID"]),
  standing: Object.freeze(["listNpcStandings"]),
});

const SEAM_METHODS = Object.freeze(["readCandidates", "inspect", "engage", "releaseAttacker", "releaseTarget",
  "readResponder", "respond", "releaseResponder", "readArmedNpcs"]);
const EQUIPMENT_PATH = "space/npc/npcEquipment";
const RESPONDER_RUNTIME_KIND = "nativeCombat";
const RESPONDER_PRIORITIES = Object.freeze(["attackerFirst", "playerFirst"]);

const INVALID_INPUT = Object.freeze({ ok: false, reason: "INVALID_INPUT" });
const SCENE_NOT_LOADED = Object.freeze({ ok: false, reason: "SCENE_NOT_LOADED" });
const GONE = Object.freeze({ ok: false, reason: "GONE" });
const OWNED = Object.freeze({ ok: false, reason: "OWNED" });
const BUSY_PLAYER = Object.freeze({ ok: false, reason: "BUSY_PLAYER" });
const NO_ATTACKER = Object.freeze({ ok: false, reason: "NO_ATTACKER" });

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function toPositiveInt(value) {
  const n = Math.trunc(Number(value));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function pointOf(value) {
  if (!value || typeof value !== "object") return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const z = Number(value.z);
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
}

function distanceOf(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function kindOf(record) {
  return record && typeof record === "object" ? String(record.operatorKind || "").trim() : "";
}

function orderOf(controller) {
  const order = controller && controller.manualOrder;
  return order && typeof order === "object" ? order : null;
}

function overridesOf(controller) {
  return controller && controller.behaviorOverrides && typeof controller.behaviorOverrides === "object"
    ? controller.behaviorOverrides : {};
}

function hasAllowKey(controller) {
  return Object.prototype.hasOwnProperty.call(overridesOf(controller), ALLOW_FRIENDLY_KEY);
}

function hasAllowFlag(controller) {
  return overridesOf(controller)[ALLOW_FRIENDLY_KEY] === true;
}

function isOwnOrder(order) {
  return Boolean(order) && order[ORDER_MARKER] === true;
}

function isNavyOrder(order) {
  return Boolean(order) && order.type === "attack"
    && !Object.keys(order).some((key) => key.startsWith(LNE_MARKER_PREFIX));
}

function isConcord(entity) {
  return String((entity && entity.npcEntityType) || "").trim().toLowerCase() === "concord";
}

function issued(r) {
  return Boolean(r) && r.success === true;
}

function failure(code, detail) {
  const err = new Error(detail || code);
  err.code = code;
  return err;
}

function writeKind(controller, kind) {
  const want = kind === null ? "" : kind;
  if (kindOf(controller) === want) return true;
  if (Object.isFrozen(controller)) return false;
  try {
    controller.operatorKind = kind;
  } catch (_err) {
    return false;
  }
  return kindOf(controller) === want;
}

function clearTarget(controller, id) {
  if (toPositiveInt(controller.preferredTargetID) === id) controller.preferredTargetID = 0;
  if (toPositiveInt(controller.currentTargetID) === id) controller.currentTargetID = 0;
}

function isSiteContent(entity) {
  return entity.dungeonMaterializedSiteContent === true || toPositiveInt(entity.dungeonSiteInstanceID) > 0;
}

function profileIdOf(controller) {
  const snapshot = controller.definitionSnapshot;
  const profile = snapshot && typeof snapshot === "object" && snapshot.profile && typeof snapshot.profile === "object"
    ? snapshot.profile : null;
  const id = String((profile && profile.profileID) || controller.profileID || "").trim();
  return id || null;
}

function isPlayerEntity(entity) {
  if (!entity || entity.nativeNpc === true || String(entity.npcEntityType || "").trim() !== "") return false;
  return toPositiveInt(entity.session && entity.session.characterID) > 0 || toPositiveInt(entity.characterID) > 0;
}

function targetsPlayer(scene, controller) {
  const id = toPositiveInt(controller.currentTargetID);
  return id > 0 && isPlayerEntity(scene.getEntityByID(id));
}

function isResponderEligible(entity, controller, liveKind, opts) {
  if (String(controller.runtimeKind || "").trim() !== RESPONDER_RUNTIME_KIND) return false;
  if (orderOf(controller) !== null || hasAllowKey(controller)) return false;
  if (liveKind !== null) return Array.isArray(opts.responderKinds) && opts.responderKinds.includes(liveKind);
  return opts.responderSiteContent === true && entity.dungeonMaterializedSiteContent === true;
}

function resumeResponder(npc, responderId, controller, clearIds) {
  const order = orderOf(controller);
  if (order !== null && !isOwnOrder(order)) return "untouched";
  const clear = new Set(clearIds);
  if (order !== null) {
    const orderTargetId = toPositiveInt(order.targetID);
    if (!issued(npc.issueManualOrder(responderId, { type: "resume" }))) throw failure("RESUME_FAILED");
    if (orderTargetId > 0) clear.add(orderTargetId);
  }
  for (const id of clear) clearTarget(controller, id);
  try {
    npc.wakeNpcController(responderId, 0);
  } catch (_err) {
  }
  return "released";
}

function dropAllowKey(npc, entityId, controller) {
  if (!hasAllowKey(controller)) return;
  const rest = { ...overridesOf(controller) };
  delete rest[ALLOW_FRIENDLY_KEY];
  if (!issued(npc.setBehaviorOverrides(entityId, rest))) throw failure("OVERRIDES_FAILED");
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

function checkNpcHostilitySceneFrom(requireGame) {
  const loaded = loadMods(requireGame);
  return loaded.ok ? { ok: true } : loaded;
}

function readNpcStandingRowsFrom(requireGame) {
  try {
    const loaded = loadMods(requireGame);
    if (!loaded.ok) return loaded;
    const raw = loaded.mods.standing.listNpcStandings();
    const rows = [];
    for (const row of Array.isArray(raw) ? raw : []) {
      const fromId = toPositiveInt(row && row.fromID);
      const toId = toPositiveInt(row && row.toID);
      const standing = Number(row && row.standing);
      if (fromId > 0 && toId > 0 && Number.isFinite(standing)) rows.push({ fromId, toId, standing });
    }
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
  }
}

function loadedSceneOf(runtime, systemId) {
  if (runtime.isSolarSystemSceneLoaded(systemId) !== true) return null;
  const scene = runtime.scenes.get(systemId);
  return scene && typeof scene.getEntityByID === "function" ? scene : null;
}

function isIdList(list) {
  return Array.isArray(list) && list.every(isPositiveInt);
}

function validScanOpts(o) {
  if (!o || typeof o !== "object") return false;
  const byIds = o.onlyIds !== undefined;
  if (byIds && !(isIdList(o.onlyIds) && o.onlyIds.length > 0)) return false;
  return (byIds || (pointOf(o.center) !== null && Number.isFinite(o.rangeMeters) && o.rangeMeters > 0))
    && isPositiveInt(o.probeEntityId) && isIdList(o.excludeIds)
    && Array.isArray(o.excludeKinds) && o.excludeKinds.every((k) => typeof k === "string")
    && isPositiveInt(o.maxScanEntities)
    && (o.skipSiteContent === undefined || typeof o.skipSiteContent === "boolean");
}

function validArmedOpts(o) {
  return Boolean(o) && typeof o === "object" && isPositiveInt(o.maxScanEntities)
    && Array.isArray(o.excludeKinds) && o.excludeKinds.every((k) => typeof k === "string")
    && typeof o.skipSiteContent === "boolean";
}

function equipmentOf(requireGame) {
  try {
    const loaded = requireGame(EQUIPMENT_PATH);
    return loaded && loaded.ok === true && loaded.exports ? loaded.exports : null;
  } catch (_err) {
    return null;
  }
}

function validBorrowKind(value) {
  return value === null || (typeof value === "string" && value !== "");
}

function createNpcHostilityScene({ requireGame, attackLock, dormancyGuard }) {
  const guard = dormancyGuard;

  const resolveEnv = (systemId) => {
    const loaded = loadMods(requireGame);
    if (!loaded.ok) return loaded;
    const scene = loadedSceneOf(loaded.mods.runtime, systemId);
    return scene ? { ok: true, scene, mods: loaded.mods } : SCENE_NOT_LOADED;
  };

  const factionOf = (mods, entity) => {
    try {
      return toPositiveInt(mods.factionKill.resolveVictimFactionID(entity));
    } catch (_err) {
      return 0;
    }
  };

  const readCandidates = (systemId, opts) => {
    if (!isPositiveInt(systemId) || !validScanOpts(opts)) return INVALID_INPUT;
    try {
      const env = resolveEnv(systemId);
      if (!env.ok) return env;
      const { scene, mods } = env;
      const skipped = { concord: 0, capital: 0, warp: 0, scope: 0, kind: 0, own: 0, far: 0, cap: 0 };
      if (opts.skipSiteContent === true) skipped.site = 0;
      const probe = scene.getEntityByID(opts.probeEntityId);
      const byIds = Array.isArray(opts.onlyIds);
      if (!probe || (!byIds && !(scene.dynamicEntities instanceof Map))) return { ok: true, candidates: [], skipped };
      const center = byIds ? pointOf(probe.position) : pointOf(opts.center);
      if (center === null) return { ok: true, candidates: [], skipped };
      const range = byIds ? Infinity : opts.rangeMeters;
      const source = byIds ? opts.onlyIds.map((id) => scene.getEntityByID(id)) : scene.dynamicEntities.values();
      const exclude = new Set(opts.excludeIds);
      const out = [];
      let seen = 0;
      for (const entity of source) {
        if (seen >= opts.maxScanEntities) {
          skipped.cap += 1;
          break;
        }
        seen += 1;
        if (!entity || entity.nativeNpc !== true) continue;
        if (entity.capitalNpc === true) {
          skipped.capital += 1;
          continue;
        }
        if (isConcord(entity)) {
          skipped.concord += 1;
          continue;
        }
        if (String(entity.mode || "").trim().toUpperCase() === "WARP") {
          skipped.warp += 1;
          continue;
        }
        const entityId = toPositiveInt(entity.itemID);
        const position = pointOf(entity.position);
        if (!entityId || position === null) continue;
        if (exclude.has(entityId)) {
          skipped.own += 1;
          continue;
        }
        const distance = distanceOf(center, position);
        if (distance > range) {
          skipped.far += 1;
          continue;
        }
        if (mods.scope.canEntitiesInteractLocally(probe, entity) !== true) {
          skipped.scope += 1;
          continue;
        }
        const controller = mods.npc.getControllerByEntityID(entityId);
        if (!controller) continue;
        const liveKind = kindOf(controller) || null;
        if (liveKind !== null && opts.excludeKinds.includes(liveKind)) {
          skipped.kind += 1;
          continue;
        }
        if (opts.skipSiteContent === true && isSiteContent(entity)) {
          skipped.site += 1;
          continue;
        }
        out.push({ entityId, position, distanceMeters: Math.round(distance), liveKind, hasFlag: hasAllowKey(controller),
          ownOrder: isOwnOrder(orderOf(controller)), vendorFactionId: factionOf(mods, entity),
          ownerId: toPositiveInt(entity.ownerID), corporationId: toPositiveInt(entity.corporationID),
          responderEligible: isResponderEligible(entity, controller, liveKind, opts) });
      }
      out.sort((a, b) => a.distanceMeters - b.distanceMeters || a.entityId - b.entityId);
      return { ok: true, candidates: out, skipped };
    } catch (err) {
      return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
    }
  };

  const inspect = (systemId, input) => {
    const { attackerId, targetId } = input || {};
    if (!isPositiveInt(systemId) || !isPositiveInt(attackerId) || !isPositiveInt(targetId)) return INVALID_INPUT;
    try {
      const env = resolveEnv(systemId);
      if (!env.ok) return env;
      const { scene, mods } = env;
      const ac = scene.getEntityByID(attackerId) ? mods.npc.getControllerByEntityID(attackerId) : null;
      const tc = scene.getEntityByID(targetId) ? mods.npc.getControllerByEntityID(targetId) : null;
      const order = ac ? orderOf(ac) : null;
      const attacker = !ac ? "gone"
        : isOwnOrder(order) && toPositiveInt(order.targetID) === targetId && hasAllowFlag(ac) ? "ok" : "lost";
      const target = !tc ? "gone" : hasAllowFlag(tc) ? "ok" : "lost";
      return { ok: true, attacker, target };
    } catch (err) {
      return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
    }
  };

  const attackOrderOf = (targetId, orbitMeters) => ({ type: "attack", targetID: targetId, allowPodKill: false,
    allowWeapons: true, keepLock: true, ...attackLockFields(attackLock),
    ...(isPositiveInt(orbitMeters) ? { orbitDistanceMeters: orbitMeters } : {}), [ORDER_MARKER]: true });

  const engage = (systemId, input) => {
    const { attackerId, targetId, engagementKind, targetEngaged } = input || {};
    const refreshTarget = Boolean(input && input.refreshTarget === true);
    const targetStray = Boolean(input && input.targetStrayFlag === true);
    const attackerStray = Boolean(input && input.attackerStrayFlag === true);
    const targetProfileFlag = Boolean(input && input.targetProfileFlag === true);
    const replaceOrder = Boolean(input && input.replaceOrder === true);
    const strictOrder = !replaceOrder && Boolean(input && input.strictOrder === true);
    if (!isPositiveInt(systemId) || !isPositiveInt(attackerId) || !isPositiveInt(targetId) || attackerId === targetId
      || typeof engagementKind !== "string" || engagementKind.trim() === "" || typeof targetEngaged !== "boolean") {
      return INVALID_INPUT;
    }
    let env;
    try {
      env = resolveEnv(systemId);
    } catch (err) {
      return { ok: false, reason: "WRITE_FAILED", detail: messageOf(err) };
    }
    if (!env.ok) return env;
    const { scene, mods } = env;
    const npc = mods.npc;
    const undo = [];
    let step = "WRITE_FAILED";
    try {
      const ac = scene.getEntityByID(attackerId) ? npc.getControllerByEntityID(attackerId) : null;
      const tc = scene.getEntityByID(targetId) ? npc.getControllerByEntityID(targetId) : null;
      if (!ac || !tc) return { ok: false, reason: "GONE" };
      const profileTarget = !targetEngaged && targetProfileFlag && hasAllowKey(tc);
      if (!targetEngaged && hasAllowKey(tc) && !targetStray && !profileTarget) {
        return { ok: false, reason: "FOREIGN_FLAG" };
      }
      const current = orderOf(ac);
      if (!replaceOrder && current !== null && !isOwnOrder(current) && (strictOrder || !isNavyOrder(current))) {
        return { ok: false, reason: "FOREIGN_ORDER" };
      }
      if (strictOrder && current === null && targetsPlayer(scene, ac)) return BUSY_PLAYER;
      if (Object.isFrozen(ac) || (!targetEngaged && Object.isFrozen(tc))) return { ok: false, reason: "FROZEN" };

      let targetBorrow = null;
      if (!targetEngaged) {
        const before = { ...overridesOf(tc) };
        const kindBefore = kindOf(tc) || null;
        if (!profileTarget) {
          if (!issued(npc.setBehaviorOverrides(targetId, { ...before, [ALLOW_FRIENDLY_KEY]: true }))) {
            throw failure("WRITE_FAILED", "target overrides");
          }
          undo.push(() => npc.setBehaviorOverrides(targetId, before));
        }
        let retagged = false;
        let guarded = false;
        if (kindBefore === null) {
          if (!writeKind(tc, HOSTILITY_KIND)) throw failure("WRITE_FAILED", "target kind");
          undo.push(() => writeKind(tc, null));
          retagged = true;
          if (!guard.isProtected(targetId)) {
            guard.protect(targetId);
            guarded = true;
            undo.push(() => guard.release(targetId));
          }
        }
        targetBorrow = { kindBefore, hadFlag: profileTarget, retagged, guarded };
      } else if (refreshTarget && !hasAllowFlag(tc)) {
        const before = { ...overridesOf(tc) };
        if (!issued(npc.setBehaviorOverrides(targetId, { ...before, [ALLOW_FRIENDLY_KEY]: true }))) {
          throw failure("WRITE_FAILED", "target overrides");
        }
        undo.push(() => npc.setBehaviorOverrides(targetId, before));
      }

      const attackerBefore = { ...overridesOf(ac) };
      const attackerHadFlag = hasAllowKey(ac) && !attackerStray;
      const attackerKindBefore = kindOf(ac) || null;
      if (!hasAllowFlag(ac)) {
        if (!issued(npc.setBehaviorOverrides(attackerId, { ...attackerBefore, [ALLOW_FRIENDLY_KEY]: true }))) {
          throw failure("WRITE_FAILED", "attacker overrides");
        }
        undo.push(() => npc.setBehaviorOverrides(attackerId, attackerBefore));
      }
      if (attackerKindBefore !== engagementKind) {
        if (!writeKind(ac, engagementKind)) throw failure("WRITE_FAILED", "attacker kind");
        undo.push(() => writeKind(ac, attackerKindBefore));
      }
      let attackerGuarded = false;
      if (attackerKindBefore === null && !guard.isProtected(attackerId)) {
        guard.protect(attackerId);
        attackerGuarded = true;
        undo.push(() => guard.release(attackerId));
      }
      step = "ORDER_FAILED";
      if (!issued(npc.issueManualOrder(attackerId, attackOrderOf(targetId, isEngaged(ac) ? 0 : input.orbitMeters)))) {
        throw failure("ORDER_FAILED");
      }
      try {
        npc.wakeNpcController(attackerId, 0);
      } catch (_err) {
      }
      return { ok: true, borrow: { attackerKindBefore, attackerHadFlag, attackerGuarded, target: targetBorrow } };
    } catch (err) {
      for (let i = undo.length - 1; i >= 0; i -= 1) {
        try {
          undo[i]();
        } catch (_err) {
        }
      }
      return { ok: false, reason: (err && err.code) || step, detail: messageOf(err) };
    }
  };

  const validAttackerBorrow = (b) => Boolean(b) && typeof b === "object" && validBorrowKind(b.attackerKindBefore)
    && typeof b.attackerHadFlag === "boolean" && typeof b.attackerGuarded === "boolean";

  const releaseAttacker = (systemId, input) => {
    const { attackerId, targetId, borrow } = input || {};
    if (!isPositiveInt(systemId) || !isPositiveInt(attackerId) || !isPositiveInt(targetId)
      || !validAttackerBorrow(borrow)) {
      return INVALID_INPUT;
    }
    const finishGuard = () => {
      if (borrow.attackerGuarded) guard.release(attackerId);
    };
    try {
      const env = resolveEnv(systemId);
      if (!env.ok && env.reason !== "SCENE_NOT_LOADED") return env;
      const present = env.ok && env.scene.getEntityByID(attackerId);
      const ac = present ? env.mods.npc.getControllerByEntityID(attackerId) : null;
      if (!ac) {
        finishGuard();
        return { ok: true, state: "gone" };
      }
      const npc = env.mods.npc;
      const order = orderOf(ac);
      let firstError = null;
      const step = (fn) => {
        try {
          fn();
        } catch (err) {
          if (firstError === null) firstError = err;
        }
      };
      let state = "released";
      let resumed = true;
      if (isOwnOrder(order)) {
        step(() => {
          if (!issued(npc.issueManualOrder(attackerId, { type: "resume" }))) throw failure("RESUME_FAILED");
        });
        resumed = firstError === null;
      } else if (order !== null) {
        state = "untouched";
      }
      if (state === "released" && resumed) step(() => clearTarget(ac, targetId));
      const kindOk = writeKind(ac, borrow.attackerKindBefore);
      if (!kindOk && firstError === null) firstError = failure("KIND_RESTORE_FAILED");
      if (!borrow.attackerHadFlag) step(() => dropAllowKey(npc, attackerId, ac));
      if (kindOk) finishGuard();
      try {
        npc.wakeNpcController(attackerId, 0);
      } catch (_err) {
      }
      if (firstError !== null) {
        return { ok: false, reason: firstError.code || "RELEASE_FAILED", detail: messageOf(firstError) };
      }
      return { ok: true, state };
    } catch (err) {
      return { ok: false, reason: (err && err.code) || "RELEASE_FAILED", detail: messageOf(err) };
    }
  };

  const validTargetBorrow = (b) => Boolean(b) && typeof b === "object" && validBorrowKind(b.kindBefore)
    && typeof b.hadFlag === "boolean" && typeof b.retagged === "boolean" && typeof b.guarded === "boolean"
    && (b.responded === undefined || typeof b.responded === "boolean")
    && (b.clearIds === undefined || isIdList(b.clearIds));

  const releaseTarget = (systemId, input) => {
    const { targetId, borrow } = input || {};
    if (!isPositiveInt(systemId) || !isPositiveInt(targetId) || !validTargetBorrow(borrow)) return INVALID_INPUT;
    const finishGuard = () => {
      if (borrow.guarded) guard.release(targetId);
    };
    try {
      const env = resolveEnv(systemId);
      if (!env.ok && env.reason !== "SCENE_NOT_LOADED") return { ...env, kindRestored: false };
      const tc = env.ok && env.scene.getEntityByID(targetId) ? env.mods.npc.getControllerByEntityID(targetId) : null;
      if (!tc) {
        finishGuard();
        return { ok: true, state: "gone" };
      }
      const npc = env.mods.npc;
      let firstError = null;
      const step = (fn) => {
        try {
          fn();
        } catch (err) {
          if (firstError === null) firstError = err;
        }
      };
      if (borrow.responded === true) step(() => resumeResponder(npc, targetId, tc, borrow.clearIds || []));
      let kindOk = true;
      if (borrow.retagged && kindOf(tc) === HOSTILITY_KIND) {
        kindOk = writeKind(tc, borrow.kindBefore);
        if (!kindOk && firstError === null) firstError = failure("KIND_RESTORE_FAILED");
      }
      if (!borrow.hadFlag) step(() => dropAllowKey(npc, targetId, tc));
      if (kindOk) finishGuard();
      if (firstError !== null) {
        return { ok: false, reason: firstError.code || "RELEASE_FAILED", detail: messageOf(firstError),
          kindRestored: !borrow.retagged || kindOf(tc) !== HOSTILITY_KIND };
      }
      return { ok: true, state: "released" };
    } catch (err) {
      return { ok: false, reason: (err && err.code) || "RELEASE_FAILED", detail: messageOf(err), kindRestored: false };
    }
  };

  const responderOf = (env, responderId) => {
    const entity = env.scene.getEntityByID(responderId);
    const controller = entity ? env.mods.npc.getControllerByEntityID(responderId) : null;
    return controller ? { entity, controller } : null;
  };

  const readResponder = (systemId, input) => {
    const { responderId } = input || {};
    if (!isPositiveInt(systemId) || !isPositiveInt(responderId)) return INVALID_INPUT;
    try {
      const env = resolveEnv(systemId);
      if (!env.ok) return env;
      const found = responderOf(env, responderId);
      if (!found) return { ok: true, state: "gone", orderTargetId: 0 };
      const order = orderOf(found.controller);
      if (order === null) return { ok: true, state: "none", orderTargetId: 0 };
      if (isOwnOrder(order) && order.type === "attack") {
        return { ok: true, state: "own", orderTargetId: toPositiveInt(order.targetID) };
      }
      return { ok: true, state: "foreign", orderTargetId: 0 };
    } catch (err) {
      return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
    }
  };

  const respond = (systemId, input) => {
    const { responderId, attackerIds, priority } = input || {};
    const replaceOrder = Boolean(input && input.replaceOrder === true);
    if (!isPositiveInt(systemId) || !isPositiveInt(responderId) || !isIdList(attackerIds)
      || !RESPONDER_PRIORITIES.includes(priority)) {
      return INVALID_INPUT;
    }
    try {
      const env = resolveEnv(systemId);
      if (!env.ok) return env;
      const found = responderOf(env, responderId);
      if (!found) return GONE;
      const { entity, controller } = found;
      const order = orderOf(controller);
      if (order !== null && !isOwnOrder(order) && !replaceOrder) return OWNED;
      if (String(controller.runtimeKind || "").trim() !== RESPONDER_RUNTIME_KIND) return OWNED;
      if (priority === "playerFirst" && (order === null || (replaceOrder && !isOwnOrder(order)))) {
        const currentId = toPositiveInt(controller.currentTargetID);
        if (currentId > 0 && isPlayerEntity(env.scene.getEntityByID(currentId))) return BUSY_PLAYER;
      }
      const from = pointOf(entity.position);
      let best = 0;
      let bestDistance = Infinity;
      for (const id of attackerIds) {
        if (id === responderId) continue;
        const attacker = env.scene.getEntityByID(id);
        if (!attacker) continue;
        const at = pointOf(attacker.position);
        const d = from !== null && at !== null ? distanceOf(from, at) : Infinity;
        if (best === 0 || d < bestDistance || (d === bestDistance && id < best)) {
          best = id;
          bestDistance = d;
        }
      }
      if (best === 0) return NO_ATTACKER;
      if (isOwnOrder(order) && toPositiveInt(order.targetID) === best) return { ok: true, attackerId: best, unchanged: true };
      if (!issued(env.mods.npc.issueManualOrder(responderId, attackOrderOf(best)))) {
        return { ok: false, reason: "ORDER_FAILED" };
      }
      try {
        env.mods.npc.wakeNpcController(responderId, 0);
      } catch (_err) {
      }
      return { ok: true, attackerId: best, unchanged: false };
    } catch (err) {
      return { ok: false, reason: "ORDER_FAILED", detail: messageOf(err) };
    }
  };

  const releaseResponder = (systemId, input) => {
    const { responderId, clearIds } = input || {};
    if (!isPositiveInt(systemId) || !isPositiveInt(responderId) || !isIdList(clearIds)) return INVALID_INPUT;
    try {
      const env = resolveEnv(systemId);
      if (!env.ok && env.reason !== "SCENE_NOT_LOADED") return env;
      const found = env.ok ? responderOf(env, responderId) : null;
      if (!found) return { ok: true, state: "gone" };
      return { ok: true, state: resumeResponder(env.mods.npc, responderId, found.controller, clearIds) };
    } catch (err) {
      return { ok: false, reason: (err && err.code) || "RELEASE_FAILED", detail: messageOf(err) };
    }
  };

  let armedCheck = null;
  const armedCheckOf = () => {
    if (armedCheck === null) {
      const check = createArmedCheck(equipmentOf(requireGame));
      if (check.available) armedCheck = check;
      return check;
    }
    return armedCheck;
  };

  const readArmedNpcs = (systemId, opts) => {
    if (!isPositiveInt(systemId) || !validArmedOpts(opts)) return INVALID_INPUT;
    try {
      const env = resolveEnv(systemId);
      if (!env.ok) return env;
      const armed = armedCheckOf();
      if (!armed.available) {
        return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${EQUIPMENT_PATH}.getNpcWeaponModules` };
      }
      const { scene, mods } = env;
      const skipped = { concord: 0, capital: 0, warp: 0, kind: 0, site: 0, ambient: 0, unarmed: 0, cap: 0 };
      if (!(scene.dynamicEntities instanceof Map)) return { ok: true, ships: [], skipped };
      const ships = [];
      let seen = 0;
      for (const entity of scene.dynamicEntities.values()) {
        if (seen >= opts.maxScanEntities) {
          skipped.cap += 1;
          break;
        }
        seen += 1;
        if (!entity || entity.nativeNpc !== true || entity.kind !== "ship") continue;
        if (entity.capitalNpc === true) {
          skipped.capital += 1;
          continue;
        }
        if (isConcord(entity)) {
          skipped.concord += 1;
          continue;
        }
        if (String(entity.mode || "").trim().toUpperCase() === "WARP") {
          skipped.warp += 1;
          continue;
        }
        const entityId = toPositiveInt(entity.itemID);
        const position = pointOf(entity.position);
        if (!entityId || position === null) continue;
        const controller = mods.npc.getControllerByEntityID(entityId);
        if (!controller) continue;
        if (String(controller.runtimeKind || "").trim() !== RESPONDER_RUNTIME_KIND) {
          skipped.ambient += 1;
          continue;
        }
        const liveKind = kindOf(controller) || null;
        if (liveKind !== null && opts.excludeKinds.includes(liveKind)) {
          skipped.kind += 1;
          continue;
        }
        if (opts.skipSiteContent && isSiteContent(entity)) {
          skipped.site += 1;
          continue;
        }
        if (!armed.isArmed(entity)) {
          skipped.unarmed += 1;
          continue;
        }
        const profileId = profileIdOf(controller);
        const order = orderOf(controller);
        ships.push({ entityId, position, liveKind, profileId, ownerId: toPositiveInt(entity.ownerID),
          corporationId: toPositiveInt(entity.corporationID), vendorFactionId: factionOf(mods, entity),
          navyFactionId: navyFactionOfProfile(profileId),
          foreignOrder: order !== null && !isOwnOrder(order),
          lneSide: liveKind === LIVE_OPERATOR_KIND || hasAllowKey(controller),
          playerTarget: targetsPlayer(scene, controller) });
      }
      ships.sort((a, b) => a.entityId - b.entityId);
      return { ok: true, ships, skipped };
    } catch (err) {
      return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
    }
  };

  return { readCandidates, inspect, engage, releaseAttacker, releaseTarget, readResponder, respond, releaseResponder,
    readArmedNpcs };
}

module.exports = { MODULE_PATHS, REQUIRED_FUNCTIONS, SEAM_METHODS, ORDER_MARKER, HOSTILITY_KIND,
  createNpcHostilityScene, checkNpcHostilitySceneFrom, readNpcStandingRowsFrom };
