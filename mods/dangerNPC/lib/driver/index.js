"use strict";

const { missingSceneMethods } = require("../adapter/seams");

const REP_FAMILIES = Object.freeze(["remoteArmor", "remoteShield", "remoteHull"]);
const COUNTER_NAMES = Object.freeze(["driverPasses", "ordersIssued", "ordersFailed", "repsStarted", "repsStopped",
  "repsDeactivated", "sceneMissing", "fleetsEmpty", "fleetsExpired", "ordersRenewed", "driverErrors"]);
const GONE_STATES = Object.freeze(["destroyed", "destroying"]);

function isGone(entity) {
  return !entity || typeof entity !== "object" || entity.destroyed === true || entity.destroying === true
    || GONE_STATES.includes(entity.destructionState);
}

function positionOf(entity) {
  const position = entity.position;
  if (!position) return null;
  return { x: Number(position.x), y: Number(position.y), z: Number(position.z) };
}

function activeEffectOf(entity, moduleItem) {
  const effects = entity.activeModuleEffects;
  if (!(effects instanceof Map)) return null;
  return effects.get(Number(moduleItem.itemID)) || null;
}

function holdsOrder(order, type, targetId) {
  return Boolean(order) && order.type === type && order.targetID === targetId;
}

function restore(map, previous, entityId) {
  if (previous.has(entityId)) map.set(entityId, previous.get(entityId));
  else map.delete(entityId);
}

/**
 * Drives registered fleets: scene view, plan, then only the changes as vendor orders and repair activations.
 * @param {{registry:object, planner:{planFleet:Function}, tools:object, config:object, onCounts?:Function}} deps
 */
function createDriver({ registry, planner, tools, config, onCounts }) {
  const counters = Object.fromEntries(COUNTER_NAMES.map((name) => [name, 0]));
  const params = Object.freeze({ ...config.planner, roles: config.roles });
  const limits = config.limits;
  let cursor = 0;
  let timer = null;
  let sceneDrift = null;
  let lastPassAtMs = 0;
  let sceneChecked = false;
  const missingSince = new Map();

  const bump = (name) => {
    counters[name] += 1;
  };

  /** Releases a fleet whose system has had no loaded scene for `driver.sceneMissingExpireMs` (0 = never). */
  function expireWithoutScene(key, nowMs) {
    const since = missingSince.get(key);
    if (since === undefined) {
      missingSince.set(key, nowMs);
      return;
    }
    const expireMs = config.driver.sceneMissingExpireMs;
    if (!(expireMs > 0) || nowMs - since < expireMs) return;
    missingSince.delete(key);
    registry.release(key);
    bump("fleetsExpired");
  }

  const sessionFor = (scene, entity) => ({
    characterID: 0,
    _space: { systemID: scene.systemID, shipID: entity.itemID },
    sendNotification() {},
  });

  function repEntries(entity) {
    const list = tools.assistanceModules(entity);
    if (!Array.isArray(list)) return [];
    return list.filter((entry) => entry && entry.moduleItem && entry.definition
      && REP_FAMILIES.includes(entry.definition.family));
  }

  function memberView(scene, member) {
    const entity = scene.getEntityByID(member.entityId);
    if (isGone(entity)) return { entityId: member.entityId, role: member.role, alive: false };
    const view = {
      entityId: member.entityId,
      role: member.role,
      hold: member.hold === true,
      alive: true,
      kind: entity.kind,
      pos: positionOf(entity),
      radius: Number(entity.radius) || 0,
      shieldCharge: 1 - tools.needRatio(entity, "remoteShield"),
      armorDamage: tools.needRatio(entity, "remoteArmor"),
    };
    if (member.role === "logistics") {
      const reps = repEntries(entity);
      if (reps.length > 0) {
        view.repFamily = reps[0].definition.family;
        view.repRangeMeters = Math.min(...reps.map((entry) => tools.assistanceRange(entity, entry.moduleItem)));
      }
    }
    return view;
  }

  function enemyView(scene, enemyId) {
    const entity = scene.getEntityByID(enemyId);
    if (isGone(entity)) return { entityId: enemyId, alive: false };
    const managed = registry.roleOf(enemyId);
    const view = {
      entityId: enemyId,
      alive: true,
      kind: entity.kind,
      pos: positionOf(entity),
      radius: Number(entity.radius) || 0,
      hpRatio: tools.hpRatio(entity),
      capRatio: tools.capRatio(entity),
    };
    if (managed && managed.ok) view.role = managed.role;
    return view;
  }

  function switchOff(scene, source, entries, keepTargetId) {
    const session = sessionFor(scene, source);
    for (const entry of entries) {
      const active = activeEffectOf(source, entry.moduleItem);
      if (!active || (keepTargetId && Number(active.targetID) === keepTargetId)) continue;
      scene.deactivateGenericModule(session, entry.moduleItem.itemID, { reason: "npc", deferUntilCycle: true });
      bump("repsDeactivated");
    }
  }

  /** Repairs only a living ship of the same fleet; any other target switches the modules off. */
  function applyReps(scene, fleetKey, logiId, targetId) {
    const source = scene.getEntityByID(logiId);
    if (isGone(source)) return false;
    const entries = repEntries(source);
    if (entries.length === 0) return targetId === 0;
    let target = null;
    if (targetId && targetId !== logiId) {
      const owner = registry.roleOf(targetId);
      if (owner && owner.ok && owner.key === fleetKey) target = scene.getEntityByID(targetId);
      if (isGone(target)) target = null;
    }
    switchOff(scene, source, entries, target ? target.itemID : 0);
    if (!target) return targetId === 0;
    const session = sessionFor(scene, source);
    scene.finalizeTargetLock(source, target, { nowMs: scene.getCurrentSimTimeMs() });
    let complete = true;
    for (const entry of entries) {
      const active = activeEffectOf(source, entry.moduleItem);
      if (active) {
        if (Number(active.targetID) !== target.itemID) complete = false;
        continue;
      }
      const result = scene.activateGenericModule(session, entry.moduleItem, entry.effectName, { targetID: target.itemID });
      if (result && result.success === true) bump("repsStarted");
      else complete = false;
    }
    return complete;
  }

  function stoppedReps(scene, next, planned) {
    const extra = [];
    for (const [logiId, targetId] of next.logiTarget) {
      if (!targetId || planned.has(logiId)) continue;
      const source = scene.getEntityByID(logiId);
      if (isGone(source)) continue;
      const entries = repEntries(source);
      const running = entries.some((entry) => {
        const active = activeEffectOf(source, entry.moduleItem);
        return active && Number(active.targetID) === targetId;
      });
      if (entries.length > 0 && !running) {
        bump("repsStopped");
        extra.push({ entityId: logiId, targetId });
      }
    }
    return extra;
  }

  /** @returns {boolean} true when the order budget ran out inside this fleet */
  function driveFleet(fleet, scene, budget) {
    const members = fleet.members.map((member) => memberView(scene, member));
    if (!members.some((member) => member.alive)) {
      registry.release(fleet.key);
      bump("fleetsEmpty");
      return false;
    }
    const enemies = fleet.enemyIds.map((enemyId) => enemyView(scene, enemyId));
    const previous = planner.cloneState(registry.stateOf(fleet.key));
    renewLostOrders(members, previous);
    const plan = planner.planFleet({ members, enemies }, previous, params);
    const next = plan.state;
    const unsettled = {
      attack: new Set(plan.attack.map((order) => order.entityId)),
      follow: new Set(plan.follow.map((order) => order.entityId)),
      logiTarget: new Set(plan.reps.map((order) => order.entityId)),
    };
    try {
      return applyPlan(fleet, scene, budget, plan, previous, unsettled);
    } finally {
      for (const [field, ids] of Object.entries(unsettled)) {
        for (const entityId of ids) restore(next[field], previous[field], entityId);
      }
      registry.saveState(fleet.key, next);
    }
  }

  /** Drops issued orders the vendor controller no longer holds, so the planner issues them again. */
  function renewLostOrders(members, previous) {
    for (const member of members) {
      if (!member.alive || member.hold) continue;
      const attackId = previous.attack.get(member.entityId);
      const followId = previous.follow.get(member.entityId);
      if (attackId === undefined && followId === undefined) continue;
      const order = tools.manualOrderOf(member.entityId);
      if (order === undefined) continue;
      if (attackId !== undefined && !holdsOrder(order, "attack", attackId)) {
        previous.attack.delete(member.entityId);
        bump("ordersRenewed");
      }
      if (followId !== undefined && !holdsOrder(order, "follow", followId)) {
        previous.follow.delete(member.entityId);
        bump("ordersRenewed");
      }
    }
  }

  function applyPlan(fleet, scene, budget, plan, previous, unsettled) {
    const next = plan.state;
    let exhausted = false;

    const issue = (entityId, order) => {
      if (budget.left <= 0) {
        exhausted = true;
        return false;
      }
      budget.left -= 1;
      const result = tools.issueOrder(entityId, order);
      if (result && result.success === true) {
        tools.wake(entityId);
        counters.ordersIssued += 1;
        return true;
      }
      counters.ordersFailed += 1;
      return false;
    };

    for (const order of plan.attack) {
      if (!issue(order.entityId, { type: "attack", targetID: order.targetId })) {
        restore(next.attack, previous.attack, order.entityId);
      }
      unsettled.attack.delete(order.entityId);
    }
    for (const order of plan.follow) {
      const done = issue(order.entityId, { type: "follow", targetID: order.targetId,
        followRangeMeters: params.logiFollowRangeMeters });
      if (!done) restore(next.follow, previous.follow, order.entityId);
      unsettled.follow.delete(order.entityId);
    }
    const planned = new Set(plan.reps.map((order) => order.entityId));
    for (const order of [...plan.reps, ...stoppedReps(scene, next, planned)]) {
      if (budget.left <= 0) {
        exhausted = true;
        restore(next.logiTarget, previous.logiTarget, order.entityId);
      } else {
        budget.left -= 1;
        if (applyReps(scene, fleet.key, order.entityId, order.targetId)) {
          counters.ordersIssued += 1;
        } else {
          counters.ordersFailed += 1;
          restore(next.logiTarget, previous.logiTarget, order.entityId);
        }
      }
      unsettled.logiTarget.delete(order.entityId);
    }
    return exhausted;
  }

  function report() {
    if (typeof onCounts !== "function") return;
    try {
      onCounts(stats());
    } catch (_error) {
      return;
    }
  }

  function passOnce(nowMs) {
    if (sceneDrift) return { ok: false, reason: "SEAM_DRIFT" };
    const ready = tools.ready();
    if (!ready.ok) return { ok: false, reason: ready.reason };
    const fleets = registry.list();
    if (fleets.length === 0) return { ok: true, fleets: 0 };
    lastPassAtMs = Number.isFinite(nowMs) ? nowMs : 0;
    counters.driverPasses += 1;
    if (missingSince.size > 0) {
      const keys = new Set(fleets.map((fleet) => fleet.key));
      for (const key of [...missingSince.keys()]) if (!keys.has(key)) missingSince.delete(key);
    }
    const budget = { left: limits.maxOrdersPerPass };
    const start = cursor % fleets.length;
    const count = Math.min(limits.maxFleetsPerPass, fleets.length);
    let advanced = 0;
    for (let i = 0; i < count; i += 1) {
      const fleet = fleets[(start + i) % fleets.length];
      let exhausted = false;
      try {
        const scene = tools.sceneOf(fleet.systemId);
        if (!scene) {
          bump("sceneMissing");
          expireWithoutScene(fleet.key, lastPassAtMs);
          advanced += 1;
          continue;
        }
        missingSince.delete(fleet.key);
        const missing = missingSceneMethods(scene);
        if (missing.length > 0) {
          sceneDrift = Object.freeze(missing);
          report();
          return { ok: false, reason: "SEAM_DRIFT" };
        }
        sceneChecked = true;
        exhausted = driveFleet(fleet, scene, budget);
      } catch (_error) {
        bump("driverErrors");
      }
      if (exhausted) break;
      advanced += 1;
    }
    cursor = (start + advanced) % fleets.length;
    report();
    return { ok: true, fleets: advanced, ordersLeft: budget.left };
  }

  /** Switches off running repair modules of living logistics members, then releases the fleet. */
  function releaseFleet(key) {
    const fleet = registry.list().find((entry) => entry.key === key);
    if (fleet && !sceneDrift && tools.ready().ok) {
      try {
        const scene = tools.sceneOf(fleet.systemId);
        if (scene && missingSceneMethods(scene).length === 0) {
          for (const member of fleet.members) {
            if (member.role !== "logistics") continue;
            const source = scene.getEntityByID(member.entityId);
            if (!isGone(source)) switchOff(scene, source, repEntries(source), 0);
          }
        }
      } catch (_error) {
        bump("driverErrors");
      }
    }
    return registry.release(key);
  }

  function start() {
    if (timer) return false;
    timer = setInterval(() => {
      try {
        passOnce(Date.now());
      } catch (_error) {
        bump("driverErrors");
      }
    }, config.driver.intervalMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    return true;
  }

  function stop() {
    if (!timer) return false;
    clearInterval(timer);
    timer = null;
    return true;
  }

  function canDrive() {
    return !sceneDrift && tools.ready().ok === true;
  }

  /** Refuses new fleets only when a seam the driver needs has drifted; pending seams still accept. */
  function availability() {
    if (sceneDrift) return { ok: false, reason: "DRIVER_UNAVAILABLE", missing: [...sceneDrift] };
    const ready = tools.ready();
    if (!ready.ok && ready.reason === "SEAM_DRIFT") return { ok: false, reason: "DRIVER_UNAVAILABLE", missing: ready.missing };
    return { ok: true };
  }

  function state() {
    return timer && canDrive() ? "running" : "stopped";
  }

  function stats() {
    return Object.freeze({ ...counters, sceneDrift: sceneDrift ? [...sceneDrift] : null, sceneChecked,
      lastPassAtMs });
  }

  return Object.freeze({ start, stop, passOnce, releaseFleet, canDrive, availability, state, stats });
}

module.exports = { COUNTER_NAMES, REP_FAMILIES, createDriver };
