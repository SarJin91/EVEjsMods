"use strict";

const { HAULER_COUNTER_NAMES, TRAFFIC_METRICS } = require("../schema");
const { SHIP_STATE, SHIP_ROLE, MINER_LEG, landingPointOf } = require("./plan");
const { pickWeighted, haulerPointOf, nearestStation } = require("./fleetPlan");

const HAULER_HOOKS = Object.freeze(["call", "log", "liveIn", "governorAdmits", "systemOf", "pickName", "bumpTraffic",
  "metric", "despawnIds", "warpMember"]);
const HAULER_PHASE = Object.freeze({ DOCKED: "DOCKED", TO_BELT: "TO_BELT", ON_BELT: "ON_BELT",
  TO_STATION: "TO_STATION", LOST: "LOST", RELEASED: "RELEASED" });
const HAULER_SLOT = "HAULER";
const MAX_DETAIL = 160;

function createFleetHauler(ctx) {
  const F = ctx && ctx.F;
  const Hl = F && F.hauler;
  const T = ctx && ctx.T;
  const scene = ctx && ctx.scene;
  const ships = ctx && ctx.ships;
  const rng = ctx && ctx.rng;
  const hooks = ctx && ctx.hooks;
  if (!Hl || typeof Hl !== "object" || !Array.isArray(Hl.hulls)) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "miningFleet.hauler" };
  }
  if (!T || typeof T !== "object" || !(ships instanceof Map) || typeof rng !== "function" || !Array.isArray(ctx.hulls)
    || !scene || typeof scene.readNodes !== "function" || typeof scene.spawnCivilian !== "function") {
    return { ok: false, reason: "MISSING_DEPS", detail: "settings,ships,rng,hulls,scene" };
  }
  const noHook = hooks && typeof hooks === "object" ? HAULER_HOOKS.filter((name) => typeof hooks[name] !== "function")
    : HAULER_HOOKS;
  if (noHook.length > 0) return { ok: false, reason: "MISSING_DEPS", detail: `hooks.${noHook.join(",")}` };
  const byKey = new Map(ctx.hulls.filter((h) => h && typeof h.profileId === "string" && h.profileId !== ""
    && Number.isFinite(h.weight) && h.weight > 0).map((h) => [h.key, h]));
  const pool = Hl.hulls.map((key) => byKey.get(key)).filter(Boolean);
  if (pool.length === 0) return { ok: false, reason: "NO_HULL", detail: Hl.hulls.join(",") };
  const call = hooks.call;
  const crewName = typeof hooks.crewName === "function" ? hooks.crewName : null;
  const ownerHooks = ["shipOwnerOf", "ownerSpecOf", "ownerShipOf"].every((name) => typeof hooks[name] === "function")
    ? hooks : null;
  const counters = Object.fromEntries(HAULER_COUNTER_NAMES.map((name) => [name, 0]));
  const logged = new Set();

  function bump(name, n = 1) {
    if (n > 0 && Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += n;
  }

  function failOnce(kind, detail) {
    if (logged.has(kind)) return;
    logged.add(kind);
    hooks.log(`mining fleet hauler ${kind} failed (${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}); further `
      + "failures only counted");
  }

  function plan(fleet, nodes, now) {
    const station = nearestStation(nodes && nodes.stations, fleet.beltPoint);
    if (!station) {
      bump("noStation");
      fleet.hauler = null;
      return;
    }
    const hull = pickWeighted(pool, rng);
    fleet.hauler = { phase: HAULER_PHASE.DOCKED, entityId: null, profileId: hull.profileId,
      shipTypeId: Number.isSafeInteger(hull.shipTypeId) && hull.shipTypeId > 0 ? hull.shipTypeId : null,
      slimName: null, stationId: station.itemId, undockAt: now + Hl.haulerDockMs, seenState: null, seenLeg: null,
      cycles: 0, cycleEndAt: null };
    bump("planned");
  }

  function follow(fleet, s, now) {
    const prev = { targetPoint: s.targetPoint, beltId: s.beltId };
    s.targetPoint = haulerPointOf(fleet.beltPoint, F.landingSpreadMeters);
    s.beltId = fleet.beltId;
    if (hooks.warpMember(s, now) === true) {
      bump("follows");
      return;
    }
    Object.assign(s, prev);
  }

  function crewTaken(systemId, characterId) {
    for (const s of ships.values()) if (s.systemId === systemId && s.characterId === characterId) return true;
    return false;
  }

  function undock(fleet, systemId, now) {
    const h = fleet.hauler;
    const nodes = call(() => scene.readNodes(systemId));
    if (!nodes || nodes.ok !== true) {
      bump("spawnFailed");
      failOnce("read", nodes && nodes.reason);
      h.undockAt = now + Hl.haulerCycleMs;
      return;
    }
    const station = (Array.isArray(nodes.stations) ? nodes.stations : []).find((s) => s && s.itemId === h.stationId);
    if (!station) {
      h.phase = HAULER_PHASE.LOST;
      bump("noStation");
      return;
    }
    if (crewName && fleet.org) {
      if (Number.isSafeInteger(h.characterId) && crewTaken(systemId, h.characterId)) {
        delete h.characterId;
        delete h.crewPilotId;
        h.slimName = null;
        bump("crewSwapped");
      }
      if (!Number.isSafeInteger(h.characterId)) {
        const c = crewName(fleet, systemId, hooks.systemOf(systemId, now));
        if (!c || !Number.isSafeInteger(c.characterId)) {
          bump("noCrew");
          h.undockAt = now + Hl.haulerCycleMs;
          return;
        }
        h.characterId = c.characterId;
        h.slimName = T.namesEnabled === true && typeof c.name === "string" && c.name !== "" ? c.name : null;
        if (Number.isSafeInteger(c.crewPilotId)) h.crewPilotId = c.crewPilotId;
      }
    } else if (h.slimName === null && T.namesEnabled === true) {
      const name = hooks.pickName(systemId, hooks.systemOf(systemId, now));
      h.slimName = typeof name === "string" && name !== "" ? name : null;
    }
    const ownerId = ownerHooks !== null && fleet.org ? ownerHooks.shipOwnerOf(fleet.org) : 0;
    const spec = { profileId: h.profileId, stationId: h.stationId, undock: true, undockRunMeters: T.undockRunMeters,
      spawnOffsetMeters: T.spawnOffsetMeters, ...(h.slimName !== null ? { slimName: h.slimName } : {}),
      ...(h.shipTypeId !== null ? { shipTypeId: h.shipTypeId } : {}),
      ...(ownerId > 0 ? ownerHooks.ownerSpecOf(ownerId) : {}) };
    const r = call(() => scene.spawnCivilian(systemId, spec));
    if (!r || r.ok !== true || !Number.isSafeInteger(r.entityId) || r.entityId <= 0) {
      const leftover = r && Array.isArray(r.leftover) ? r.leftover.filter((id) => Number.isSafeInteger(id)) : [];
      if (leftover.length > 0) hooks.despawnIds(systemId, leftover);
      if (r && r.reason === "SCENE_NPC_BUDGET") bump("skippedBudget");
      else {
        bump("spawnFailed");
        failOnce("spawn", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
      }
      h.undockAt = now + Hl.haulerCycleMs;
      return;
    }
    const point = haulerPointOf(fleet.beltPoint, F.landingSpreadMeters);
    const dock = T.dockToPointEnabled === true && typeof scene.dockPointOf === "function"
      ? call(() => scene.dockPointOf(systemId, h.stationId)) : null;
    const docking = Boolean(dock && dock.ok === true && dock.point);
    ships.set(r.entityId, { entityId: r.entityId, systemId, state: SHIP_STATE.SPAWNED, role: SHIP_ROLE.MINER,
      profileId: h.profileId, startGateId: null, startStationId: h.stationId,
      target: { kind: "station", itemId: h.stationId }, targetPoint: point, docking, idleUntil: null,
      slimName: h.slimName, spawnedAt: now, warpAt: null, arrivedAt: null, warpAttempts: 0, leg: MINER_LEG.BELT,
      beltId: fleet.beltId, stayMs: Hl.haulerCycleMs + (F.hop ? F.hop.hopGraceMs : 0), mineUntil: null,
      exitPoint: docking ? dock.point : landingPointOf(point, station, T), fleetId: fleet.fleetId,
      fleetSlot: HAULER_SLOT,
      ...(Number.isSafeInteger(h.characterId) ? { presented: fleet.org, characterId: h.characterId } : {}),
      ...(Number.isSafeInteger(h.characterId) && Number.isSafeInteger(h.crewPilotId)
        ? { crewPilotId: h.crewPilotId } : {}),
      ...(ownerId > 0 ? ownerHooks.ownerShipOf(r, ownerId) : {}) });
    hooks.bumpTraffic("spawned");
    hooks.metric("count", TRAFFIC_METRICS.spawned, 1);
    h.phase = HAULER_PHASE.TO_BELT;
    h.entityId = r.entityId;
    h.cycleEndAt = null;
    h.seenState = SHIP_STATE.SPAWNED;
    h.seenLeg = MINER_LEG.BELT;
    bump("undocks");
  }

  function release(fleet, now) {
    const h = fleet && fleet.hauler;
    if (!h || h.phase === HAULER_PHASE.RELEASED || h.phase === HAULER_PHASE.LOST) return;
    const s = h.entityId !== null ? ships.get(h.entityId) : null;
    if (s && s.state === SHIP_STATE.MINING && Number.isFinite(now)) s.mineUntil = now;
    h.phase = HAULER_PHASE.RELEASED;
    bump("released");
  }

  function step(fleet, systemId, now) {
    const h = fleet && fleet.hauler;
    if (!h || h.phase === HAULER_PHASE.LOST || h.phase === HAULER_PHASE.RELEASED) return;
    if (fleet.leaveAt !== null && now >= fleet.leaveAt) {
      release(fleet, now);
      return;
    }
    if (h.entityId !== null) {
      const s = ships.get(h.entityId);
      if (s) {
        h.seenState = s.state;
        h.seenLeg = s.leg;
        h.phase = s.leg === MINER_LEG.EXIT ? HAULER_PHASE.TO_STATION
          : s.state === SHIP_STATE.MINING ? HAULER_PHASE.ON_BELT : HAULER_PHASE.TO_BELT;
        if (s.state === SHIP_STATE.MINING && s.leg === MINER_LEG.BELT && s.beltId !== fleet.beltId && !fleet.retreat) {
          follow(fleet, s, now);
        }
        return;
      }
      h.entityId = null;
      if (h.seenLeg === MINER_LEG.EXIT && (h.seenState === SHIP_STATE.ARRIVED || h.seenState === SHIP_STATE.JUMPING)) {
        h.phase = HAULER_PHASE.DOCKED;
        h.undockAt = now + Hl.haulerDockMs;
        h.cycles += 1;
        bump("docked");
      } else {
        h.phase = HAULER_PHASE.LOST;
        bump("lost");
        return;
      }
    }
    if (h.phase !== HAULER_PHASE.DOCKED || now < h.undockAt || fleet.retreat) return;
    if (fleet.leaveAt !== null && now + Hl.haulerCycleMs >= fleet.leaveAt) {
      h.phase = HAULER_PHASE.RELEASED;
      bump("late");
      return;
    }
    const room = Math.min(T.maxShipsPerSystem - hooks.liveIn(systemId), T.maxShipsGlobal - ships.size);
    if (room < 1 || !hooks.governorAdmits()) {
      bump("skippedNoRoom");
      h.undockAt = now + Hl.haulerCycleMs;
      return;
    }
    undock(fleet, systemId, now);
  }

  function status(fleets) {
    let active = 0;
    for (const f of fleets || []) if (f.hauler && f.hauler.entityId !== null && ships.has(f.hauler.entityId)) active += 1;
    return Object.freeze({ active, counters: Object.freeze({ ...counters }) });
  }

  return { ok: true, hauler: Object.freeze({ plan, step, release, status }) };
}

module.exports = { createFleetHauler, HAULER_PHASE, HAULER_SLOT };
