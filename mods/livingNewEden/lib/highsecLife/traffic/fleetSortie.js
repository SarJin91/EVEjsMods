"use strict";

const { HOP_COUNTER_NAMES } = require("../schema");
const { SHIP_STATE, MINER_LEG, landingPointOf, safeSpotOf } = require("./plan");
const { planStages, pickNextBelt, slotPointsOf, haulerPointOf } = require("./fleetPlan");

const SORTIE_HOOKS = Object.freeze(["call", "log", "warpMember", "voiceEvent", "stopBeams", "otherBelts"]);
const HOP_RESULT = Object.freeze({ HOPPED: "HOPPED", NO_BELT: "NO_BELT", READ_FAILED: "READ_FAILED" });
const HAULER_SLOT = "HAULER";

function isPoint(p) {
  return Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function createFleetSortie(ctx) {
  const F = ctx && ctx.F;
  const H = F && F.hop;
  const T = ctx && ctx.T;
  const scene = ctx && ctx.scene;
  const ships = ctx && ctx.ships;
  const rng = ctx && ctx.rng;
  const hooks = ctx && ctx.hooks;
  if (!H || typeof H !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "miningFleet.hop" };
  if (!T || typeof T !== "object" || !(ships instanceof Map) || typeof rng !== "function" || !scene
    || typeof scene.readNodes !== "function") {
    return { ok: false, reason: "MISSING_DEPS", detail: "settings,ships,rng,scene" };
  }
  const noHook = hooks && typeof hooks === "object" ? SORTIE_HOOKS.filter((name) => typeof hooks[name] !== "function")
    : SORTIE_HOOKS;
  if (noHook.length > 0) return { ok: false, reason: "MISSING_DEPS", detail: `hooks.${noHook.join(",")}` };
  const call = hooks.call;
  const counters = Object.fromEntries(HOP_COUNTER_NAMES.map((name) => [name, 0]));

  function bump(name, n = 1) {
    if (n > 0 && Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += n;
  }

  function plan(systemId, route, stayMs) {
    const stages = planStages({ totalMs: stayMs, H, rng });
    let exitDock = null;
    if (route.exit.kind === "station" && T.dockToPointEnabled === true && typeof scene.dockPointOf === "function") {
      const d = call(() => scene.dockPointOf(systemId, route.exit.itemId));
      if (d && d.ok === true && isPoint(d.point)) exitDock = Object.freeze({ x: d.point.x, y: d.point.y, z: d.point.z });
    }
    const memberStayMs = stayMs + (stages.length - 1) * H.hopGraceMs + (H.regroupEnabled === true ? H.regroupMaxMs : 0);
    return { stages, exitDock, memberStayMs };
  }

  function init(fleet, route, planned) {
    fleet.stages = planned.stages;
    fleet.stage = 0;
    fleet.hopAt = null;
    fleet.visited = [fleet.beltId];
    fleet.exit = { kind: route.exit.kind, itemId: route.exit.itemId, position: route.exit.position,
      radius: route.exit.radius };
    fleet.exitDock = planned.exitDock;
    fleet.retreat = null;
  }

  function exitPointOf(fleet, slot) {
    return fleet.exitDock ? { ...fleet.exitDock } : landingPointOf(slot, fleet.exit, T);
  }

  function isMember(fleet, s) {
    return Boolean(s) && s.fleetId === fleet.fleetId;
  }

  function memberIdsOf(fleet, withEscorts) {
    const ids = [...(fleet.boostId !== null ? [fleet.boostId] : []), ...fleet.bargeIds];
    if (withEscorts && fleet.defense) {
      for (const id of fleet.escortIds) if (!fleet.defense.engage.has(id)) ids.push(id);
    }
    return ids;
  }

  function isReady(s, live) {
    const seen = live.get(s.entityId);
    return s.state === SHIP_STATE.MINING && Boolean(seen) && seen.inWarp !== true;
  }

  function haulerOf(fleet, live) {
    const h = fleet.hauler;
    const s = h && h.entityId !== null ? ships.get(h.entityId) : null;
    return isMember(fleet, s) && s.beltId === fleet.beltId && isReady(s, live) ? s : null;
  }

  function detach(fleet, id) {
    const s = ships.get(id);
    if (isMember(fleet, s)) {
      delete s.fleetId;
      delete s.fleetSlot;
    }
    fleet.bargeIds = fleet.bargeIds.filter((x) => x !== id);
    if (fleet.boostId === id) fleet.boostId = null;
    if (fleet.defense) fleet.escortIds = fleet.escortIds.filter((x) => x !== id);
    fleet.rocks.delete(id);
  }

  function gather(fleet, live, ids) {
    const list = [];
    for (const id of ids) {
      const s = ships.get(id);
      if (isMember(fleet, s) && isReady(s, live)) {
        list.push(s);
        continue;
      }
      if (isMember(fleet, s) && s.state !== SHIP_STATE.MINING) s.leaveOnArrival = true;
      detach(fleet, id);
      bump("hopLeftBehind");
    }
    return list;
  }

  function moveMembers(fleet, list, pointOf, beltId, now) {
    let warped = 0;
    for (const ship of list) {
      const hauler = ship.fleetSlot === HAULER_SLOT;
      const prev = { targetPoint: ship.targetPoint, beltId: ship.beltId, exitPoint: ship.exitPoint,
        mineUntil: ship.mineUntil, leg: ship.leg, docking: ship.docking };
      ship.targetPoint = pointOf(ship);
      ship.beltId = beltId;
      ship.leg = MINER_LEG.BELT;
      if (!hauler) {
        ship.exitPoint = exitPointOf(fleet, ship.targetPoint);
        ship.docking = Boolean(fleet.exitDock);
      }
      if (hooks.warpMember(ship, now) === true) {
        if (!hauler) ship.mineUntil = null;
        warped += 1;
        bump("hopWarps");
        continue;
      }
      Object.assign(ship, prev);
      bump("hopWarpFailed");
      if (!hauler) detach(fleet, ship.entityId);
    }
    return warped;
  }

  function finish(fleet, now) {
    fleet.stage = fleet.stages.length - 1;
    fleet.hopAt = null;
    fleet.retreat = null;
    fleet.leaveAt = now;
    const ids = [...memberIdsOf(fleet, false), ...(fleet.defense ? fleet.escortIds : [])];
    for (const id of ids) {
      const s = ships.get(id);
      if (isMember(fleet, s) && s.state === SHIP_STATE.MINING) s.mineUntil = now;
    }
  }

  function mineUntilFor(fleet, _ship, now) {
    if (fleet.retreat) return fleet.retreat.until;
    if (fleet.stage < fleet.stages.length - 1) {
      if (fleet.hopAt === null) fleet.hopAt = now + fleet.stages[fleet.stage];
      return fleet.hopAt + H.hopGraceMs;
    }
    if (fleet.leaveAt === null) fleet.leaveAt = now + fleet.stages[fleet.stage];
    return fleet.leaveAt;
  }

  function hopDue(fleet, now) {
    if (fleet.hopAt === null || now < fleet.hopAt || fleet.retreat) return false;
    const D = fleet.defense;
    if (D && (D.fleeing || D.engage.size > 0)) {
      if (fleet.hopDeferredAt !== fleet.hopAt) {
        fleet.hopDeferredAt = fleet.hopAt;
        bump("hopDeferred");
      }
      return false;
    }
    return true;
  }

  function readNodes(systemId) {
    const nodes = call(() => scene.readNodes(systemId));
    if (nodes && nodes.ok === true) return nodes;
    bump("hopReadFailed");
    return null;
  }

  function hop(fleet, systemId, live, now, opts) {
    const nodes = readNodes(systemId);
    if (!nodes) {
      fleet.hopAt = now + T.miningBeamRetryMs;
      return HOP_RESULT.READ_FAILED;
    }
    const exclude = new Set([...fleet.visited, ...hooks.otherBelts(fleet)]);
    const next = pickNextBelt({ belts: nodes.belts, exclude, rng, T });
    if (!next.ok) {
      finish(fleet, now);
      bump("hopNoBelt");
      return HOP_RESULT.NO_BELT;
    }
    hooks.voiceEvent(fleet, systemId, "HOP", now);
    hooks.stopBeams(fleet, systemId, now);
    fleet.boost = { targetId: null, nextAt: 0 };
    const list = gather(fleet, live, memberIdsOf(fleet, !(opts && opts.withEscorts === false)));
    const hauler = haulerOf(fleet, live);
    const slots = slotPointsOf(next.beltPoint, list.length, F.landingSpreadMeters);
    const slotOf = new Map(list.map((s, i) => [s.entityId, slots[i]]));
    const haulerPoint = haulerPointOf(next.beltPoint, F.landingSpreadMeters);
    moveMembers(fleet, hauler ? [...list, hauler] : list, (s) => slotOf.get(s.entityId) || haulerPoint,
      next.belt.itemId, now);
    fleet.beltId = next.belt.itemId;
    fleet.beltPoint = next.beltPoint;
    fleet.visited.push(next.belt.itemId);
    fleet.rocks.clear();
    fleet.rockSet = null;
    fleet.stage += 1;
    fleet.hopAt = null;
    if (fleet.defense) fleet.defense.cover.clear();
    bump("hops");
    return HOP_RESULT.HOPPED;
  }

  function retreat(fleet, systemId, live, now) {
    if (H.regroupEnabled !== true || !fleet || !fleet.stages || fleet.stage >= fleet.stages.length - 1
      || fleet.retreat) return false;
    const nodes = readNodes(systemId);
    if (!nodes) return false;
    const spot = safeSpotOf(fleet.beltPoint, nodes, rng, T);
    if (!spot) {
      bump("retreatNoSpot");
      return false;
    }
    hooks.stopBeams(fleet, systemId, now);
    fleet.boost = { targetId: null, nextAt: 0 };
    const list = gather(fleet, live, memberIdsOf(fleet, false));
    const hauler = haulerOf(fleet, live);
    const slots = slotPointsOf(spot, list.length, F.landingSpreadMeters);
    const slotOf = new Map(list.map((s, i) => [s.entityId, slots[i]]));
    const haulerPoint = haulerPointOf(spot, F.landingSpreadMeters);
    const warped = moveMembers(fleet, hauler ? [...list, hauler] : list, (s) => slotOf.get(s.entityId) || haulerPoint,
      fleet.beltId, now);
    if (warped === 0) return false;
    const until = now + H.regroupMaxMs;
    fleet.retreat = { since: now, quietAt: now + H.regroupQuietMs, until, spot };
    fleet.hopAt = null;
    fleet.rocks.clear();
    fleet.rockSet = null;
    for (const id of fleet.defense ? fleet.escortIds : []) {
      const s = ships.get(id);
      if (isMember(fleet, s) && s.state === SHIP_STATE.MINING && Number.isFinite(s.mineUntil)) {
        s.mineUntil = Math.max(s.mineUntil, until);
      }
    }
    bump("retreats");
    return true;
  }

  function stepRetreat(fleet, systemId, live, now) {
    const R = fleet.retreat;
    if (!R) return;
    if (now >= R.until) {
      finish(fleet, now);
      bump("regroupTimeout");
      return;
    }
    const D = fleet.defense;
    if (D && D.engage.size > 0) {
      R.quietAt = now + H.regroupQuietMs;
      return;
    }
    if (now < R.quietAt) return;
    const moving = memberIdsOf(fleet, false).some((id) => {
      const s = ships.get(id);
      return isMember(fleet, s) && s.state === SHIP_STATE.WARPING;
    });
    if (moving) return;
    if (hop(fleet, systemId, live, now, { withEscorts: true }) !== HOP_RESULT.HOPPED) return;
    fleet.retreat = null;
    if (D) {
      D.fleeing = false;
      D.threatSentAt = null;
    }
    bump("regrouped");
  }

  function detachReverted(fleet, now) {
    for (const id of memberIdsOf(fleet, true)) {
      const s = ships.get(id);
      if (!isMember(fleet, s) || s.state !== SHIP_STATE.MINING || Number.isFinite(s.mineUntil)) continue;
      s.mineUntil = now;
      detach(fleet, id);
      bump("hopWarpFailed");
    }
  }

  function status() {
    return Object.freeze({ counters: Object.freeze({ ...counters }) });
  }

  return { ok: true, sortie: Object.freeze({ plan, init, mineUntilFor, hopDue, hop, retreat, stepRetreat,
    detachReverted, status }) };
}

module.exports = { createFleetSortie, HOP_RESULT };
