"use strict";

const data = require("./data/liveProfiles");
const { ORDER_MARKER: HOSTILITY_ORDER_MARKER } = require("./npcHostilityScene");

const ESCORT_ORDER_MARKER = "lneEscort";
const ALLOW_FRIENDLY_KEY = "allowFriendlyNpcTargets";
const MAX_DETAIL = 120;
const MAX_THREATS = 64;
const MAX_RAT_METERS = 150000;
const CLS = Object.freeze({ PLAYER: "player", RAT: "rat", NPC: "npc" });
const INVALID_INPUT = Object.freeze({ ok: false, reason: "INVALID_INPUT" });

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

function isIdList(list) {
  return Array.isArray(list) && list.every(isPositiveInt);
}

function kindOf(record) {
  return record && typeof record === "object" ? String(record.operatorKind || "").trim() : "";
}

function isTraffic(entity) {
  return kindOf(entity) === data.TRAFFIC_OPERATOR_KIND;
}

function isConcord(entity) {
  return String((entity && entity.npcEntityType) || "").trim().toLowerCase() === "concord";
}

function characterOf(entity) {
  return entity && entity.kind === "ship" && entity.session ? toPositiveInt(entity.session.characterID) : 0;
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

function isEscortOrder(order) {
  return Boolean(order) && order[ESCORT_ORDER_MARKER] === true;
}

function isRatEntity(entity) {
  return Boolean(entity) && entity.nativeNpc === true && entity.capitalNpc !== true;
}

function validKinds(list) {
  return Array.isArray(list) && list.length > 0 && list.every((k) => typeof k === "string" && k !== "");
}

function playersOf(scene) {
  const out = [];
  if (!(scene.sessions instanceof Map) || typeof scene.getShipEntityForSession !== "function") return out;
  for (const session of scene.sessions.values()) {
    if (!session || toPositiveInt(session.characterID || session.charid) === 0) continue;
    if (toPositiveInt(session.stationid || session.stationID) > 0
      || toPositiveInt(session.structureid || session.structureID) > 0) continue;
    const entity = scene.getShipEntityForSession(session);
    const id = toPositiveInt(entity && entity.itemID);
    if (id > 0) out.push({ id, entity, characterId: toPositiveInt(session.characterID || session.charid) });
  }
  return out;
}

function validThreatOpts(opts) {
  return Boolean(opts) && typeof opts === "object" && isIdList(opts.memberIds) && isIdList(opts.escortIds)
    && typeof opts.lockCounts === "boolean" && validKinds(opts.ratKinds)
    && Number.isSafeInteger(opts.ratMeters) && opts.ratMeters >= 0 && opts.ratMeters <= MAX_RAT_METERS
    && Number.isSafeInteger(opts.maxThreats) && opts.maxThreats >= 1 && opts.maxThreats <= MAX_THREATS;
}

function readFleetThreats(systemId, opts, resolve) {
  if (!isPositiveInt(systemId) || !validThreatOpts(opts)) return INVALID_INPUT;
  try {
    const env = resolve(systemId);
    if (!env.ok) return env;
    const { scene, npc } = env;
    const members = new Set(opts.memberIds);
    const own = new Set([...opts.memberIds, ...opts.escortIds]);
    const skipped = { concord: 0, own: 0 };
    const aggressorOf = (id) => {
      let entity = id > 0 ? scene.getEntityByID(id) : null;
      if (!entity) return null;
      if (entity.kind !== "ship" && toPositiveInt(entity.controllerID) > 0) {
        entity = scene.getEntityByID(toPositiveInt(entity.controllerID));
        if (!entity) return null;
      }
      const aggressorId = toPositiveInt(entity.itemID);
      if (!aggressorId) return null;
      const characterId = characterOf(entity);
      if (characterId > 0) return { aggressorId, cls: CLS.PLAYER, ratKind: null, characterId };
      if (isConcord(entity)) return { skip: "concord" };
      if (isTraffic(entity) || own.has(aggressorId)) return { skip: "own" };
      const kind = kindOf(npc.getControllerByEntityID(aggressorId)) || kindOf(entity);
      return opts.ratKinds.includes(kind) ? { aggressorId, cls: CLS.RAT, ratKind: kind, characterId: null }
        : { aggressorId, cls: CLS.NPC, ratKind: null, characterId: null };
    };
    const hits = [];
    const memberEntities = [];
    for (const id of opts.memberIds) {
      const entity = scene.getEntityByID(id);
      if (!entity) continue;
      memberEntities.push({ id, entity, position: pointOf(entity.position) });
      const controller = npc.getControllerByEntityID(id);
      const at = Number(controller && controller.lastAggressedAtMs);
      if (!(at > 0) || hits.length >= opts.maxThreats) continue;
      const a = aggressorOf(toPositiveInt(controller.lastAggressorID));
      if (!a) continue;
      if (a.skip) {
        skipped[a.skip] += 1;
        continue;
      }
      hits.push({ victimId: id, aggressorId: a.aggressorId, aggressedAt: at, cls: a.cls, ratKind: a.ratKind,
        characterId: a.characterId });
    }
    const locks = [];
    if (opts.lockCounts && memberEntities.length > 0) {
      const players = playersOf(scene);
      const byId = new Map(players.map((p) => [p.id, p]));
      const seenPair = new Set();
      const addLock = (victimId, p) => {
        const key = `${victimId}:${p.id}`;
        if (locks.length >= opts.maxThreats || seenPair.has(key)) return;
        seenPair.add(key);
        locks.push({ victimId, aggressorId: p.id, characterId: p.characterId });
      };
      for (const m of memberEntities) {
        const targeters = typeof scene.getTargetersForEntity === "function"
          ? scene.getTargetersForEntity(m.entity) || [] : [];
        for (const t of targeters) {
          const p = byId.get(toPositiveInt(t));
          if (p) addLock(m.id, p);
        }
      }
      if (typeof scene.getSortedPendingTargetLocks === "function") {
        for (const p of players) {
          for (const lock of scene.getSortedPendingTargetLocks(p.entity) || []) {
            const victimId = toPositiveInt(lock && lock.targetID);
            if (members.has(victimId)) addLock(victimId, p);
          }
        }
      }
    }
    const rats = [];
    const anchors = memberEntities.filter((m) => m.position !== null);
    if (opts.ratMeters > 0 && anchors.length > 0 && scene.dynamicEntities instanceof Map) {
      for (const entity of scene.dynamicEntities.values()) {
        if (!isRatEntity(entity) || isTraffic(entity)) continue;
        if (String(entity.mode || "").trim().toUpperCase() === "WARP") continue;
        const entityId = toPositiveInt(entity.itemID);
        const position = pointOf(entity.position);
        if (!entityId || position === null || own.has(entityId)) continue;
        let best = Infinity;
        for (const m of anchors) best = Math.min(best, distanceOf(m.position, position));
        if (best > opts.ratMeters) continue;
        const controller = npc.getControllerByEntityID(entityId);
        const kind = kindOf(controller);
        if (!controller || !opts.ratKinds.includes(kind)) continue;
        const order = orderOf(controller);
        rats.push({ entityId, ratKind: kind, distanceMeters: Math.round(best),
          busy: (order !== null && !isEscortOrder(order)) || hasAllowKey(controller) });
      }
      rats.sort((a, b) => a.distanceMeters - b.distanceMeters || a.entityId - b.entityId);
    }
    const escorts = opts.escortIds.slice(0, MAX_THREATS).map((entityId) => {
      const entity = scene.getEntityByID(entityId);
      const controller = entity ? npc.getControllerByEntityID(entityId) : null;
      if (!entity || !controller) {
        return { entityId, alive: false, ours: false, orderTargetId: 0, lastAggressorId: 0, aggressedAt: 0,
          lastAggressorCls: null };
      }
      const order = orderOf(controller);
      const ours = isEscortOrder(order) || Boolean(order && order[HOSTILITY_ORDER_MARKER] === true);
      const lastAggressorId = toPositiveInt(controller.lastAggressorID);
      const aggressedAt = Number(controller.lastAggressedAtMs) > 0 ? Number(controller.lastAggressedAtMs) : 0;
      const last = aggressedAt > 0 && lastAggressorId > 0 ? aggressorOf(lastAggressorId) : null;
      return { entityId, alive: true, ours,
        orderTargetId: ours && order.type === "attack" ? toPositiveInt(order.targetID) : 0,
        lastAggressorId, aggressedAt, lastAggressorCls: last && !last.skip ? last.cls : null };
    });
    return { ok: true, hits, locks, rats: rats.slice(0, opts.maxThreats), escorts, skipped };
  } catch (err) {
    return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
  }
}

function attackOrderOf(targetId, orbitMeters) {
  return { type: "attack", targetID: targetId, allowPodKill: false, allowWeapons: true, keepLock: true,
    orbitDistanceMeters: orbitMeters, [ESCORT_ORDER_MARKER]: true };
}

function issued(r) {
  return Boolean(r) && r.success === true;
}

function validOrders(list) {
  return Array.isArray(list) && list.every((o) => o && isPositiveInt(o.escortId) && isPositiveInt(o.targetId)
    && o.escortId !== o.targetId);
}

function orderEscortAttack(systemId, orders, opts, resolve, patrolMarker) {
  if (!isPositiveInt(systemId) || !validOrders(orders) || !opts || typeof opts !== "object"
    || !Number.isFinite(opts.orbitMeters) || opts.orbitMeters <= 0) {
    return INVALID_INPUT;
  }
  try {
    const env = resolve(systemId);
    if (!env.ok) return env;
    const { scene, npc } = env;
    const out = { ok: true, issued: [], refused: [] };
    const refuse = (o, reason, detail) => out.refused.push({ escortId: o.escortId, targetId: o.targetId, reason,
      ...(detail ? { detail } : {}) });
    for (const o of orders) {
      try {
        const escort = scene.getEntityByID(o.escortId);
        const controller = escort && isTraffic(escort) ? npc.getControllerByEntityID(o.escortId) : null;
        if (!controller) {
          refuse(o, "GONE");
          continue;
        }
        const current = orderOf(controller);
        if (current !== null && !isEscortOrder(current) && current[patrolMarker] !== true) {
          refuse(o, "FOREIGN_ORDER");
          continue;
        }
        const target = scene.getEntityByID(o.targetId);
        if (!target) {
          refuse(o, "GONE");
          continue;
        }
        if (isConcord(target)) {
          refuse(o, "CONCORD");
          continue;
        }
        if (characterOf(target) === 0) {
          refuse(o, "NOT_TARGET");
          continue;
        }
        if (!issued(npc.issueManualOrder(o.escortId, attackOrderOf(o.targetId, opts.orbitMeters)))) {
          refuse(o, "ORDER_FAILED");
          continue;
        }
        try {
          npc.wakeNpcController(o.escortId, 0);
        } catch (_err) {
        }
        out.issued.push({ escortId: o.escortId, targetId: o.targetId, cls: CLS.PLAYER });
      } catch (_err) {
        refuse(o, "ORDER_FAILED");
      }
    }
    return out;
  } catch (err) {
    return { ok: false, reason: "ORDER_FAILED", detail: messageOf(err) };
  }
}

function validReleases(list) {
  return Array.isArray(list) && list.every((r) => r && isPositiveInt(r.escortId) && isPositiveInt(r.targetId));
}

function clearTarget(controller, id) {
  if (toPositiveInt(controller.preferredTargetID) === id) controller.preferredTargetID = 0;
  if (toPositiveInt(controller.currentTargetID) === id) controller.currentTargetID = 0;
}

function releaseOne(scene, npc, rel) {
  const entity = scene.getEntityByID(rel.escortId);
  const controller = entity ? npc.getControllerByEntityID(rel.escortId) : null;
  let state = "released";
  if (controller) {
    const order = orderOf(controller);
    if (isEscortOrder(order)) {
      if (!issued(npc.issueManualOrder(rel.escortId, { type: "resume" }))) throw new Error("RESUME_FAILED");
    } else if (order !== null) {
      state = "untouched";
    }
    if (state === "released") clearTarget(controller, rel.targetId);
    try {
      npc.wakeNpcController(rel.escortId, 0);
    } catch (_err) {
    }
  }
  return state;
}

function releaseEscort(systemId, releases, resolve) {
  if (!isPositiveInt(systemId) || !validReleases(releases)) return INVALID_INPUT;
  try {
    const env = resolve(systemId);
    if (!env.ok) return env;
    const out = { ok: true, released: [], untouched: [], failed: [] };
    let detail = null;
    for (const rel of releases) {
      try {
        const state = releaseOne(env.scene, env.npc, rel);
        (state === "untouched" ? out.untouched : out.released).push(rel.escortId);
      } catch (err) {
        if (detail === null) detail = messageOf(err);
        out.failed.push(rel.escortId);
      }
    }
    return detail === null ? out : { ...out, detail };
  } catch (err) {
    return { ok: false, reason: "ORDER_FAILED", detail: messageOf(err) };
  }
}

module.exports = { ESCORT_ORDER_MARKER, readFleetThreats, orderEscortAttack, releaseEscort };
