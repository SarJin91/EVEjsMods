"use strict";

const { performance } = require("node:perf_hooks");
const { createRng, randomSeed } = require("../../util/rng");
const { TRAFFIC_METRICS, TRAFFIC_COUNTER_NAMES, AGGRO_COUNTER_NAMES, RAT_AGGRO_COUNTER_NAMES } = require("../schema");
const { SHIP_STATE, DESPAWN_REASON, SHIP_ROLE, MINER_LEG, PATROL_LEG, PATROL_ROLES, EXPLORER_LEG, WARP_MODE,
  planSpawns, pickRoute, pickProfile, landingPointOf, stepShip, pickRole, pickUndockRoute, pickIdleGate,
  pickMinerRoute, pickRatterRoute, pickExplorerRoute, pickSites, planPilot, outcomeOf, GONE, verifyPilotHulls,
  isExpired, PILOT_EXIT, arrivalPoseOf } = require("./plan");
const { FLEE_ROLES, noteAggression, fleeStepOf, fleeTargetOf, planAlarm } = require("./flee");
const { aggroSettingsOf, vendorRatSettingsOf, planAggro } = require("./aggro");
const { planBeams, applyBeams } = require("../../util/miningBeamPlan");
const { createFleetRunner } = require("./fleetRunner");
const { createFleetVoice } = require("./fleetVoice");
const { createRegistryView } = require("./registryView");
const { GROUP_FLEET_SLOT } = require("./fleetGroup");
const { ownerCandidateOf, createOwnerGate } = require("./shipOwner");
const { createHaulerCargo } = require("./cargo");
const { HAULER_CARGO } = require("../data/haulerCargo");

const SCENE_METHODS = Object.freeze(["readNodes", "readPlayers", "spawnCivilian", "warpTo", "readShips", "despawn",
  "listTrafficIds", "dockPointOf"]);
const AGGRO_SCENE_METHODS = Object.freeze(["readThreats", "armPilotTarget", "disarmPilotTarget"]);
const RAT_AGGRO_SCENE_METHODS = Object.freeze(["armPilotRatTarget", "releaseEngagedRats"]);
const FLEET_FEED_HOOKS = Object.freeze(["grudgesOf", "yieldRateOf", "yieldGroupOf", "recordFleetYield",
  "activityOf"]);
const WORK_CLASS = "OPERATIONAL";
const LEFT = "LEFT";
const GANK_VICTIM_STATES = Object.freeze([SHIP_STATE.RUNNING, SHIP_STATE.ARRIVED, SHIP_STATE.DWELLING]);
const DEFAULT_MAX_GANK_HOLDS = 32;
const MS_DECIMALS = 10;
const PERMILLE = 1000;
const MAX_DETAIL = 160;
const NAME_READ_MAX = 64;
const NAME_MIN = 3;
const NAME_MAX = 37;

function slimNameOf(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length >= NAME_MIN && name.length <= NAME_MAX && !/[<>]/.test(name) ? name : null;
}

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function createTraffic(deps) {
  const T = deps && deps.settings;
  const scene = deps && deps.scene;
  if (!T || typeof T !== "object") return { ok: false, reason: "MISSING_DEPS", detail: "settings" };
  const absent = SCENE_METHODS.filter((name) => !scene || typeof scene[name] !== "function");
  if (absent.length > 0) return { ok: false, reason: "MISSING_DEPS", detail: `scene.${absent.join(",")}` };
  for (const k of ["getPresence", "describeSystem", "wantedOf"]) {
    if (typeof deps[k] !== "function") return { ok: false, reason: "MISSING_DEPS", detail: k };
  }
  const profiles = Array.isArray(deps.profiles) ? deps.profiles : [];
  const byRole = deps.profilesByRole && typeof deps.profilesByRole === "object" ? deps.profilesByRole : null;
  const profilesOf = (role) => (byRole ? (Array.isArray(byRole[role]) ? byRole[role] : []) : profiles);
  const clock = deps.clock && typeof deps.clock.now === "function" ? deps.clock : { now: () => Date.now() };
  const rng = typeof deps.rng === "function" ? deps.rng : createRng(randomSeed()).nextFloat;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;

  const counters = Object.fromEntries(TRAFFIC_COUNTER_NAMES.map((name) => [name, 0]));
  const ships = new Map();
  const view = (T.registryFleetCorp === true || T.registryPresent === true) && typeof deps.getAffiliation === "function"
    ? createRegistryView({ getAffiliation: deps.getAffiliation, onFail: () => bump("presentFailed") }) : null;
  const PL = deps.populationLive && typeof deps.populationLive === "object" && deps.populationLive.settings
    && typeof deps.populationLive.getPopulation === "function" ? deps.populationLive : null;
  const PLS = PL ? PL.settings : null;
  const backoff = PL && PL.spawnBackoff && typeof PL.spawnBackoff.blocked === "function" ? PL.spawnBackoff : null;
  const failureReasonOf = PL && typeof PL.failureReasonOf === "function" ? PL.failureReasonOf : (reason) => reason;
  const pilotOf = new Map();
  const hullProfiles = PL && PL.hullProfiles instanceof Map && PL.hullProfiles.size > 0
    && typeof PL.readTypeLooks === "function" ? PL.hullProfiles : null;
  const GS = PL && PL.groupSpawn && Number.isFinite(PL.groupSpawn.spacingMeters) ? PL.groupSpawn : null;
  const MFS = deps.miningFleet && deps.miningFleet.settings ? deps.miningFleet.settings : null;
  const OWNERS = MFS && MFS.owners && Array.isArray(MFS.owners.origins) ? MFS.owners : null;
  const popCrewOn = OWNERS !== null && OWNERS.origins.includes("population");
  let hullsVerified = null;
  let hullsRejected = [];
  let hullsFailedPass = -1;
  let passNo = 0;
  const systems = new Map();
  const loggedFailures = new Set();
  let systemCursor = 0;
  let stopped = false;
  let lastPass = null;
  const AG = PL ? aggroSettingsOf(PLS) : null;
  const aggroCounters = AG ? Object.fromEntries(AGGRO_COUNTER_NAMES.map((name) => [name, 0])) : null;
  const armed = new Map();
  const isLiveBattleShip = PL && typeof PL.isLiveBattleShip === "function" ? PL.isLiveBattleShip : null;
  const isGankShip = typeof deps.isGankShip === "function" ? deps.isGankShip : null;
  const excludeLive = isGankShip === null ? isLiveBattleShip
    : (id) => (isLiveBattleShip ? isLiveBattleShip(id) === true : false) || isGankShip(id) === true;
  const gankHolds = new Map();
  const maxGankHolds = Number.isSafeInteger(deps.maxGankHolds) && deps.maxGankHolds > 0 ? deps.maxGankHolds : 0;
  const cooldownUntil = new Map();
  let aggroOff = false;
  let aggroCursor = 0;
  const VR = AG ? vendorRatSettingsOf(PLS) : null;
  const ratCounters = VR ? Object.fromEntries(RAT_AGGRO_COUNTER_NAMES.map((name) => [name, 0])) : null;
  const ratWindow = new Map();
  let ratOff = false;
  let beamFxLeft = 0;
  let warpFxLeft = 0;
  let gateEventLeft = 0;
  let siteReadsLeft = 0;
  let alarmLeft = 0;
  const gateEventsOn = () => T.gateJumpFxEnabled === true && T.gateControllerEventsEnabled === true;

  function log(line) {
    if (!logger) return;
    try {
      logger.log(`highsecLife: traffic ${line}`);
    } catch (_err) {
    }
  }

  function metric(kind, name, value) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    try {
      telemetry[kind](name, value);
    } catch (_err) {
    }
  }

  function bump(name, n = 1) {
    if (!(n > 0) || !Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += n;
  }

  function fail(kind, detail) {
    bump(`failed.${kind}`);
    if (loggedFailures.has(kind)) return;
    loggedFailures.add(kind);
    log(`${kind} failed (${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}); further failures only counted`);
  }

  function call(fn) {
    try {
      return fn();
    } catch (err) {
      return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
    }
  }

  const ownerGate = T.ownerFromRegistry === true ? createOwnerGate({ cacheMax: T.ownerCacheMax, bump,
    read: (id) => (typeof scene.readTrafficOwner === "function" ? scene.readTrafficOwner(id) : null) }) : null;

  let cargoLogAt = null;
  function cargoLogLimited(now, line) {
    if (cargoLogAt !== null && now >= cargoLogAt && now - cargoLogAt < T.cargoWindowMs) return;
    cargoLogAt = now;
    log(line);
  }

  function cargoOf() {
    if (T.cargoEnabled !== true) return null;
    const made = createHaulerCargo({ settings: T, scene, bump, logLimited: cargoLogLimited, metric,
      getHubs: deps.getHubs, ...(typeof deps.systemMixOf === "function" ? { systemMixOf: deps.systemMixOf } : {}) });
    if (made.ok) return made;
    bump("cargoSeamMissing");
    log(`hauler cargo off - ${made.detail} unavailable`);
    return null;
  }
  const cargo = cargoOf();

  function noteCargo(ship, now) {
    if (cargo !== null) cargo.onSpawned(ship, now);
  }

  const RL = deps.tradeRuns && typeof deps.tradeRuns.runsIn === "function"
    && typeof deps.tradeRuns.onLost === "function" && Number.isSafeInteger(deps.tradeRuns.maxLivePerSystem)
    && deps.tradeRuns.maxLivePerSystem > 0 ? deps.tradeRuns : null;
  const runShown = new Map();
  const runHulls = new Map(HAULER_CARGO.filter((r) => r.freighter !== true).map((r) => [r.profileId, r]));

  function runHaulersIn(systemId) {
    let n = 0;
    for (const s of ships.values()) if (s.systemId === systemId && s.tradeRun) n += 1;
    return n;
  }

  function isRunCargo(r) {
    return Boolean(r) && typeof r.runId === "string" && typeof r.ventureId === "string"
      && Number.isSafeInteger(r.typeId) && r.typeId > 0 && Number.isSafeInteger(r.quantity) && r.quantity > 0;
  }

  function runsIn(systemId, now) {
    const r = call(() => RL.runsIn(systemId, now));
    return r && r.ok === true && Array.isArray(r.runs) ? r.runs.filter(isRunCargo) : [];
  }

  function runHullOf(run) {
    const list = profilesOf(SHIP_ROLE.HAULER).filter((p) => p && runHulls.has(p.profileId));
    const carrying = list.filter((p) => runHulls.get(p.profileId).goods.some((g) => g.typeId === run.typeId));
    return pickProfile(carrying.length > 0 ? carrying : list, rng);
  }

  function forgetShownRuns(now) {
    if (runShown.size < T.maxShipsGlobal) return;
    for (const [key, until] of runShown) if (until <= now) runShown.delete(key);
  }

  function spawnRunHauler(systemId, nodes, now, run) {
    const route = pickRoute(nodes, rng, T);
    if (!route.ok) {
      bump("noRoute");
      return;
    }
    const profileId = runHullOf(run);
    if (profileId === null) {
      bump("noProfile");
      return;
    }
    const plan = haulerPlanOf(systemId, route.startGate, route.target);
    const slimName = T.namesEnabled === true ? slimNameOf(run.corpName) : null;
    const spec = { profileId, ...plan.spec, spawnOffsetMeters: T.spawnOffsetMeters,
      ...(slimName !== null ? { slimName } : {}), ...jumpInSpec(plan.spec),
      ...arrivalSpec(plan, gateNodeOf(nodes, plan.spec), T.spawnOffsetMeters) };
    const r = call(() => scene.spawnCivilian(systemId, spec));
    if (!r || r.ok !== true || !Number.isSafeInteger(r.entityId) || r.entityId <= 0) {
      fail("spawn", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
      return;
    }
    runShown.set(`${run.runId}|${systemId}`, Number.isSafeInteger(run.until) ? run.until : now);
    noteJumpIn(r, spec);
    ships.set(r.entityId, { entityId: r.entityId, systemId, state: plan.state, role: plan.role, profileId,
      startGateId: plan.startGateId, startStationId: plan.startStationId, target: plan.target,
      targetPoint: plan.targetPoint, docking: plan.docking, idleUntil: plan.idleUntil, slimName,
      spawnedAt: now, warpAt: null, arrivedAt: null, warpAttempts: 0,
      tradeRun: Object.freeze({ runId: run.runId, ventureId: run.ventureId, typeId: run.typeId,
        quantity: run.quantity }) });
    noteCargo(ships.get(r.entityId), now);
    bump("spawned");
    bump("tradeRunHaulers");
    metric("count", TRAFFIC_METRICS.spawned, 1);
  }

  function spawnRunHaulersIn(systemId, now) {
    const fresh = runsIn(systemId, now).filter((r) => !runShown.has(`${r.runId}|${systemId}`));
    if (fresh.length === 0) return;
    const room = Math.min(RL.maxLivePerSystem - runHaulersIn(systemId), T.maxShipsPerSystem - liveIn(systemId),
      T.maxShipsGlobal - ships.size);
    const count = Math.max(0, Math.min(fresh.length, room));
    if (fresh.length > count) bump("tradeRunHaulerCapped", fresh.length - count);
    if (count === 0) return;
    const nodes = call(() => scene.readNodes(systemId));
    if (!nodes || nodes.ok !== true) {
      fail("read", nodes && nodes.reason);
      return;
    }
    forgetShownRuns(now);
    const left = Math.max(0, T.maxShipsGlobal - runShown.size);
    if (count > left) bump("tradeRunHaulerCapped", count - left);
    for (const run of fresh.slice(0, Math.min(count, left))) spawnRunHauler(systemId, nodes, now, run);
  }

  function noteRunLost(ship, now) {
    if (RL === null || !ship || !ship.tradeRun) return;
    const r = call(() => RL.onLost({ runId: ship.tradeRun.runId, ventureId: ship.tradeRun.ventureId, at: now }));
    if (!r || r.ok !== true) bump("tradeRunHaulerLossFailed");
    else bump(r.duplicate === true ? "tradeRunHaulerLostLate" : "tradeRunHaulerLost");
  }

  function shipOwnerOf(presentedOrOrg) {
    if (ownerGate === null || !presentedOrOrg || typeof presentedOrOrg !== "object") return 0;
    const id = ownerCandidateOf(presentedOrOrg);
    if (id === 0) {
      bump("ownerUnbound");
      return 0;
    }
    return ownerGate.check(id);
  }

  function ownerSpecOf(ownerId) {
    return ownerId > 0 ? { ownerId, ...(T.corpFromRegistry === true ? { corporationId: ownerId } : {}) } : {};
  }

  function ownerShipOf(r, ownerId) {
    if (!(ownerId > 0)) return {};
    const owner = r && r.owner;
    if (!owner || owner.applied !== true) {
      bump("ownerSpawnRefused");
      return {};
    }
    bump("ownerApplied");
    if (owner.corporation === true) bump("corpApplied");
    return { ownerId };
  }

  function presenceOf() {
    try {
      const p = deps.getPresence();
      return p && typeof p.observedSystems === "function" && typeof p.getSystemPresence === "function" ? p : null;
    } catch (_err) {
      return null;
    }
  }

  function spaceOf(presence, systemId) {
    try {
      const info = presence ? presence.getSystemPresence(systemId) : null;
      return info && Number.isFinite(info.space) ? info.space : 0;
    } catch (_err) {
      return 0;
    }
  }

  function governorAdmits() {
    try {
      const g = typeof deps.getGovernor === "function" ? deps.getGovernor() : null;
      return !g || typeof g.admits !== "function" || g.admits(WORK_CLASS) !== false;
    } catch (_err) {
      return true;
    }
  }

  function shipsBySystem() {
    const by = new Map();
    for (const ship of ships.values()) {
      if (!by.has(ship.systemId)) by.set(ship.systemId, []);
      by.get(ship.systemId).push(ship);
    }
    return by;
  }

  function liveIn(systemId) {
    let n = 0;
    for (const ship of ships.values()) if (ship.systemId === systemId) n += 1;
    return n;
  }

  function roleIn(systemId, role) {
    let n = 0;
    for (const ship of ships.values()) if (ship.systemId === systemId && ship.role === role) n += 1;
    return n;
  }

  function rattersIn(systemId) {
    return roleIn(systemId, SHIP_ROLE.RATTER);
  }

  function explorersIn(systemId) {
    return roleIn(systemId, SHIP_ROLE.EXPLORER);
  }

  function releaseMotion(ship) {
    if (ship.orbiting !== true) return;
    ship.orbiting = false;
    if (typeof scene.releasePatrolMotion !== "function") return;
    const r = call(() => scene.releasePatrolMotion(ship.systemId, ship.entityId));
    if (r && r.ok === true && r.released === true) bump("patrolReleased");
  }

  function dwell(ship, now) {
    const leg = ship.legs[ship.legIndex];
    ship.state = SHIP_STATE.DWELLING;
    ship.dwellUntil = now + leg.dwellMs;
    ship.warpAttempts = 0;
    if (ship.role === SHIP_ROLE.EXPLORER) {
      bump(leg.kind === EXPLORER_LEG.SITE ? "explorerSites" : "explorerScans");
      return;
    }
    bump("ratterBelts");
    if (typeof scene.presentPatrolOrbit !== "function") return;
    const r = call(() => scene.presentPatrolOrbit(ship.systemId, ship.entityId, leg.targetId,
      { meters: T.ratterOrbitMeters, speedFraction: T.ratterOrbitSpeedPermille / PERMILLE }));
    ship.orbiting = Boolean(r && r.ok === true && r.orbiting === true);
    bump(ship.orbiting ? "ratterOrbits" : "ratterOrbitRefused");
  }

  function nextLeg(ship, now) {
    releaseMotion(ship);
    const next = ship.legIndex + 1;
    ship.targetPoint = ship.legs[next].point;
    if (warp(ship, now)) ship.legIndex = next;
  }

  function leave(ship, now) {
    const patrol = PATROL_ROLES.includes(ship.role);
    releaseMotion(ship);
    ship.targetPoint = ship.exitPoint;
    ship.leg = patrol ? PATROL_LEG.EXIT : MINER_LEG.EXIT;
    warp(ship, now);
  }

  function explore(ship, seen, now) {
    if (T.explorerSiteReadsPerPass <= 0) {
      bump("explorerNoSite");
      leave(ship, now);
      return;
    }
    if (siteReadsLeft <= 0) {
      bump("explorerReadBudget");
      return;
    }
    if (typeof scene.readExplorerSites !== "function") {
      fail("sites", "SEAM_UNAVAILABLE");
      leave(ship, now);
      return;
    }
    siteReadsLeft -= 1;
    const r = call(() => scene.readExplorerSites(ship.systemId, { families: T.explorerFamilies,
      npcClearMeters: T.explorerNpcClearMeters, maxSites: T.explorerMaxSites }));
    if (!r || r.ok !== true || !Array.isArray(r.sites)) {
      fail("sites", r && r.reason);
      leave(ship, now);
      return;
    }
    bump("explorerNpcBlocked", Number.isSafeInteger(r.npcBlocked) ? r.npcBlocked : 0);
    const leg = ship.legs[ship.legIndex];
    if (leg.kind === EXPLORER_LEG.SAFE) {
      const picks = pickSites(r.sites, rng, T, seen.position || leg.point);
      if (picks.length === 0) {
        bump("explorerNoSite");
        leave(ship, now);
        return;
      }
      ship.legs = Object.freeze([leg, ...picks]);
      nextLeg(ship, now);
      return;
    }
    const open = new Set(r.sites.map((s) => s && s.siteId));
    let j = ship.legIndex + 1;
    while (j < ship.legs.length && !open.has(ship.legs[j].targetId)) {
      bump("explorerSiteGone");
      j += 1;
    }
    if (j >= ship.legs.length) {
      leave(ship, now);
      return;
    }
    ship.legIndex = j - 1;
    nextLeg(ship, now);
  }

  function despawnIds(systemId, ids) {
    if (ids.length === 0) return [];
    const res = call(() => scene.despawn(systemId, ids));
    let removed = ids;
    if (!res || res.ok !== true) {
      fail("despawn", res && res.reason);
      const failed = new Set(res && Array.isArray(res.failed) ? res.failed : ids);
      removed = ids.filter((id) => !failed.has(id));
    }
    if (removed.length > 0) metric("count", TRAFFIC_METRICS.despawned, removed.length);
    return removed;
  }

  function releasePilot(ship, outcome) {
    const hold = ship ? gankHolds.get(ship.entityId) : undefined;
    if (hold && hold.ended === null) hold.ended = String(outcome);
    if (!PL || !ship || !Number.isSafeInteger(ship.pilotId)) return;
    if (pilotOf.get(ship.pilotId) === ship.entityId) pilotOf.delete(ship.pilotId);
    forgetAggro(ship.entityId);
    if (Number.isSafeInteger(ship.leaderPilotId)) {
      if (outcome !== "KILLED") return;
      bump("pilotKilled");
      try {
        const pop = PL.getPopulation();
        if (pop && typeof pop.releaseGroupMember === "function") {
          pop.releaseGroupMember(ship.pilotId, ship.leaderPilotId, ship.token, clock.now());
        }
      } catch (_err) {
      }
      return;
    }
    if (outcome === "KILLED") bump("pilotKilled");
    try {
      const pop = PL.getPopulation();
      if (pop && typeof pop.releaseLive === "function") pop.releaseLive(ship.pilotId, ship.token, outcome, clock.now());
    } catch (_err) {
    }
  }

  function withGroupShips(list) {
    if (!list.some((s) => s && Array.isArray(s.groupShips) && s.groupShips.length > 0)) return list;
    const listed = new Set(list.map((s) => s.entityId));
    const out = list.slice();
    for (const s of list) {
      for (const id of Array.isArray(s.groupShips) ? s.groupShips : []) {
        const m = ships.get(id);
        if (!m || listed.has(id) || m.systemId !== s.systemId) continue;
        listed.add(id);
        out.push(m);
      }
    }
    return out;
  }

  function presentDepartures(systemId, list, reason) {
    if (!gateEventsOn() || (reason !== DESPAWN_REASON.JUMPED && reason !== DESPAWN_REASON.ARRIVED)
      || typeof scene.presentGateDeparture !== "function") return;
    for (const s of list) {
      if (s.state !== SHIP_STATE.JUMPING || !Number.isSafeInteger(s.jumpGateId) || s.jumpGateId <= 0) continue;
      if (gateEventLeft <= 0) {
        bump("gateEventBudgetCut");
        continue;
      }
      gateEventLeft -= 1;
      const r = call(() => scene.presentGateDeparture(systemId, s.entityId, s.jumpGateId));
      if (!r || r.ok !== true) bump("gateEventFailed");
      else if (r.sent === true) bump("gateDepartureEvents");
    }
  }

  function despawnShips(systemId, shipList, reason) {
    const list = GS !== null ? withGroupShips(shipList) : shipList;
    presentDepartures(systemId, list, reason);
    const removed = despawnIds(systemId, list.map((s) => s.entityId));
    for (const id of removed) ships.delete(id);
    if (PL) {
      const byId = new Map(list.map((s) => [s.entityId, s]));
      for (const id of removed) releasePilot(byId.get(id), outcomeOf(byId.get(id), reason));
    }
    if (reason === DESPAWN_REASON.EXPIRED) bump("expired", removed.length);
    else if (reason === DESPAWN_REASON.STUCK) bump("stuck", removed.length);
    else if (reason === LEFT) bump("left", removed.length);
    else if (reason === DESPAWN_REASON.JUMPED) bump("gateIdle", removed.length);
    else if (reason === DESPAWN_REASON.ARRIVED) {
      const gone = new Set(removed);
      bump("docked", list.filter((s) => s.docking === true && gone.has(s.entityId)).length);
    }
  }

  function warp(ship, now, immediate) {
    const align = immediate !== true && T.alignBeforeWarpEnabled === true;
    const fx = T.visibleWarpEnabled === true && warpFxLeft > 0;
    if (T.visibleWarpEnabled === true && !fx) bump("visibleWarpFxCut");
    if (fx) warpFxLeft -= 1;
    const fxOpt = fx ? { warpFx: true } : {};
    const opts = immediate === true ? { clearAlignOrder: true, ...fxOpt } : align ? { align: true, ...fxOpt }
      : fx ? { warpFx: true } : undefined;
    if (immediate === true) {
      ship.warpMode = WARP_MODE.IMMEDIATE;
      bump("alignTimeouts");
    }
    const r = call(() => (opts === undefined ? scene.warpTo(ship.systemId, ship.entityId, ship.targetPoint)
      : scene.warpTo(ship.systemId, ship.entityId, ship.targetPoint, opts)));
    if (r && r.ok === true && r.warpFx === true) bump("visibleWarpFx");
    if (r && r.ok === true && r.warped === true) {
      if (ship.state !== SHIP_STATE.WARPING) ship.preWarpState = ship.state;
      ship.state = SHIP_STATE.WARPING;
      ship.warpAt = now;
      ship.warpMode = r.aligned === true ? WARP_MODE.ALIGN : WARP_MODE.IMMEDIATE;
      if (r.aligned === true) bump("alignWarps");
      else if (align) bump("alignFellBack");
      return true;
    }
    if (immediate === true && ship.state === SHIP_STATE.WARPING) {
      ship.state = typeof ship.preWarpState === "string" ? ship.preWarpState : SHIP_STATE.SPAWNED;
      ship.warpAt = null;
      ship.warpMode = null;
    }
    ship.warpAttempts += 1;
    bump("warpFailed");
    if (ship.warpAttempts >= T.maxWarpAttempts) despawnShips(ship.systemId, [ship], DESPAWN_REASON.STUCK);
    return false;
  }

  function nodeOf(nodes, target) {
    if (!target) return null;
    const list = target.kind === "stargate" ? nodes.gates : target.kind === "station" ? nodes.stations : null;
    const node = Array.isArray(list) ? list.find((n) => n && n.itemId === target.itemId) : null;
    return node ? { kind: target.kind, itemId: node.itemId, position: node.position, radius: node.radius } : null;
  }

  function exitLegOf(ship) {
    if (ship.role === SHIP_ROLE.MINER) return ship.leg !== MINER_LEG.EXIT ? MINER_LEG.EXIT : null;
    if (PATROL_ROLES.includes(ship.role)) return ship.leg !== PATROL_LEG.EXIT ? PATROL_LEG.EXIT : null;
    return null;
  }

  function flee(ship, seen, needTarget, nodesOf, now) {
    ship.fleeNextAt = now + T.fleeRetryMs;
    const exitLeg = exitLegOf(ship);
    if (needTarget || exitLeg !== null) {
      const nodes = nodesOf();
      if (nodes === null) return;
      const pick = fleeTargetOf(seen.position, nodes, nodeOf(nodes, ship.target), T);
      if (!pick.ok) {
        bump("fleeNoTarget");
        return;
      }
      ship.target = { kind: pick.target.kind, itemId: pick.target.itemId };
      ship.targetPoint = landingPointOf(seen.position, pick.target, T);
      ship.docking = false;
      if (!pick.keptRoute && Number.isSafeInteger(ship.pilotId)) ship.exit = PILOT_EXIT.NONE;
      if (exitLeg !== null) ship.leg = exitLeg;
    }
    releaseMotion(ship);
    if (ship.state === SHIP_STATE.IDLING) ship.idleUntil = null;
    if (warp(ship, now)) {
      ship.fleeOrdered = true;
      bump("fleeWarps");
    } else {
      bump("fleeRetry");
    }
  }

  function jumpOut(ship, gateId, reason, now) {
    const r = typeof scene.presentGateJumpOut === "function"
      ? call(() => scene.presentGateJumpOut(ship.systemId, ship.entityId, gateId)) : null;
    if (!r || r.ok !== true || r.sent !== true) {
      bump("jumpFxFailed");
      return false;
    }
    ship.state = SHIP_STATE.JUMPING;
    ship.jumpOutAt = now;
    ship.jumpReason = reason;
    ship.jumpGateId = gateId;
    bump("jumpOutFx");
    return true;
  }

  function jumpInSpec(spec) {
    if (T.gateJumpFxEnabled !== true || !spec || !Number.isSafeInteger(spec.gateId) || spec.undock === true) return {};
    if (!gateEventsOn()) return { jumpInMs: T.gateJumpInDurationMs };
    if (gateEventLeft <= 0) {
      bump("gateEventBudgetCut");
      return { jumpInMs: T.gateJumpInDurationMs };
    }
    gateEventLeft -= 1;
    return { jumpInMs: T.gateJumpInDurationMs, gateEvents: true };
  }

  function gateNodeOf(nodes, spec) {
    const gates = nodes && Array.isArray(nodes.gates) ? nodes.gates : [];
    return spec && Number.isSafeInteger(spec.gateId) ? gates.find((g) => g && g.itemId === spec.gateId) || null : null;
  }

  function arrivalSpec(plan, gateNode, offsetMeters) {
    if (T.gateArrivalPoseEnabled !== true || !plan || !plan.spec || !Number.isSafeInteger(plan.spec.gateId)
      || plan.spec.undock === true || !plan.targetPoint || !gateNode) {
      return {};
    }
    const radius = Number.isFinite(gateNode.radius) && gateNode.radius >= 0 ? gateNode.radius : 0;
    const pose = arrivalPoseOf(gateNode, plan.targetPoint, radius + offsetMeters, rng, T);
    if (!pose.ok) {
      bump("gateArrivalNoHeading");
      return {};
    }
    const rotate = gateEventLeft > 0;
    if (rotate) gateEventLeft -= 1;
    else bump("gateEventBudgetCut");
    return { arrivalPose: { position: pose.position, direction: pose.direction, rotate } };
  }

  function noteJumpIn(r, spec) {
    if (r.jumpIn === true) bump("jumpInFx");
    else if (r.jumpIn === false) bump("jumpFxFailed");
    if (r.arrival === true) bump("gateArrivalEvents");
    else if (r.arrival === false) bump("gateEventFailed");
    if (r.posed === true) bump("gateArrivalPoses");
    if (r.rotated === true) bump("gateArrivalRotations");
    else if (r.posed === true && spec && spec.arrivalPose && spec.arrivalPose.rotate === true) {
      bump("gateArrivalPoseFailed");
    }
  }

  function reclaimMembers(leader, now) {
    let pop = null;
    try {
      pop = PL.getPopulation();
    } catch (_err) {
      pop = null;
    }
    const dropped = [];
    for (const id of leader.groupShips) {
      const s = ships.get(id);
      if (!s || s.leaderPilotId !== leader.pilotId) continue;
      const c = pop && typeof pop.claimLive === "function"
        ? call(() => pop.claimLive(s.pilotId, s.systemId, now)) : null;
      if (c && c.ok === true && Number.isSafeInteger(c.token)) {
        s.token = c.token;
        s.leaderPilotId = null;
        bump("groupMembersReclaimed");
      } else {
        dropped.push(s);
      }
    }
    if (dropped.length === 0) return;
    const removed = despawnIds(leader.systemId, dropped.map((s) => s.entityId));
    for (const rid of removed) {
      const s = ships.get(rid);
      ships.delete(rid);
      if (s && pilotOf.get(s.pilotId) === rid) pilotOf.delete(s.pilotId);
      forgetAggro(rid);
    }
    bump("groupMembersDropped", removed.length);
  }

  function noteSystemAggression(list, live, seenOf, alarmOn, now) {
    const victims = [];
    for (const ship of list) {
      if (!ships.has(ship.entityId)) continue;
      const seenShip = live.get(ship.entityId);
      if (!seenShip || !noteAggression(ship, seenShip, now, T)) continue;
      bump("fleeTriggered");
      if (seenShip.position) victims.push({ entityId: ship.entityId, position: seenShip.position });
    }
    if (!alarmOn || victims.length === 0) return;
    bump("fleeAlarmVictims", victims.length);
    const candidates = list.filter((s) => ships.has(s.entityId)).map((ship) => ({ ship, seen: seenOf(ship) }));
    const plan = planAlarm({ now, T, victims, ships: candidates, budget: alarmLeft });
    for (const id of plan.alarmed) {
      const ship = ships.get(id);
      if (!ship) continue;
      ship.fleeUntil = now + T.fleeWindowMs;
      ship.alarmedAt = now;
      bump("fleeAlarmed");
      alarmLeft -= 1;
    }
    bump("fleeAlarmBudgetCut", plan.cut);
  }

  function runSystemLifecycle(systemId, list, now) {
    const fleeOn = T.fleeEnabled === true;
    const alarmOn = fleeOn && T.fleeAlarmEnabled === true;
    const ids = list.map((s) => s.entityId);
    const read = fleeOn && (alarmOn || list.some((s) => FLEE_ROLES.includes(s.role)))
      ? call(() => scene.readShips(systemId, ids, { aggression: true }))
      : call(() => scene.readShips(systemId, ids));
    if (!read || read.ok !== true) {
      fail("read", read && read.reason);
      return;
    }
    if (read.sceneLoaded !== true) {
      despawnShips(systemId, list, LEFT);
      return;
    }
    const live = new Map((Array.isArray(read.live) ? read.live : []).map((s) => [s.entityId, s]));
    const goneIds = [];
    let goneList = Array.isArray(read.gone) ? read.gone : [];
    if (GS !== null) {
      const isMemberShip = (id) => {
        const s = ships.get(id);
        return Boolean(s && Number.isSafeInteger(s.leaderPilotId));
      };
      goneList = [...goneList.filter(isMemberShip), ...goneList.filter((id) => !isMemberShip(id))];
    }
    for (const id of goneList) {
      const goneShip = ships.get(id);
      if (ships.delete(id)) {
        bump("gone");
        goneIds.push(id);
        releasePilot(goneShip, outcomeOf(goneShip, GONE));
        noteRunLost(goneShip, now);
        if (GS !== null && Array.isArray(goneShip.groupShips)) reclaimMembers(goneShip, now);
      }
    }
    if (goneIds.length > 0) call(() => scene.despawn(systemId, goneIds));
    let nodesRead = false;
    let nodesMemo = null;
    const nodesOf = () => {
      if (nodesRead) return nodesMemo;
      nodesRead = true;
      const r = call(() => scene.readNodes(systemId));
      if (r && r.ok === true) nodesMemo = r;
      else fail("read", r && r.reason);
      return nodesMemo;
    };
    const seenOf = (ship) => {
      const seenShip = live.get(ship.entityId);
      return seenShip ? { live: true, inWarp: seenShip.inWarp === true, position: seenShip.position || null }
        : { live: false, inWarp: false, position: null };
    };
    const controlOf = (ship) => (fleetRunner && ship.fleetId ? fleetRunner.controlOf(ship) : "none");
    if (fleeOn) noteSystemAggression(list.filter((s) => controlOf(s) === "none"), live, seenOf, alarmOn, now);
    for (const ship of list) {
      if (!ships.has(ship.entityId)) continue;
      if (gankHolds.size > 0 && heldForGank(ship.entityId, now)) continue;
      const ctl = controlOf(ship);
      if (ctl === "hold") continue;
      const seen = seenOf(ship);
      if (fleeOn && ctl === "none") {
        if (!isExpired(ship, now, T)) {
          const f = fleeStepOf(ship, seen, now, T);
          if (f.kind === "hold") continue;
          if (f.kind === "flee") {
            flee(ship, seen, f.needTarget, nodesOf, now);
            continue;
          }
        }
      }
      const step = stepShip(ship, seen, now, T);
      if (step.kind === "run") ship.state = SHIP_STATE.RUNNING;
      else if (step.kind === "warp") warp(ship, now, step.immediate === true);
      else if (step.kind === "adoptWarp") {
        ship.preWarpState = ship.state;
        ship.state = SHIP_STATE.WARPING;
        ship.warpAt = now;
        ship.warpMode = WARP_MODE.IMMEDIATE;
      } else if (step.kind === "mine") {
        ship.state = SHIP_STATE.MINING;
        ship.mineUntil = ship.leaveOnArrival === true ? now
          : fleetRunner && ship.fleetId ? fleetRunner.mineUntilOf(ship, now) : now + ship.stayMs;
        ship.warpAttempts = 0;
      } else if (step.kind === "dwell") dwell(ship, now);
      else if (step.kind === "nextLeg") nextLeg(ship, now);
      else if (step.kind === "explore") explore(ship, seen, now);
      else if (step.kind === "leave") leave(ship, now);
      else if (step.kind === "arrived") {
        ship.state = SHIP_STATE.ARRIVED;
        ship.arrivedAt = now;
        bump("arrived");
        if (T.gateJumpFxEnabled === true && ship.target && ship.target.kind === "stargate") {
          jumpOut(ship, ship.target.itemId, DESPAWN_REASON.ARRIVED, now);
        }
      } else if (step.kind === "jumpOut") {
        if (!jumpOut(ship, step.gateId, step.reason, now)) despawnShips(systemId, [ship], step.reason);
      } else if (step.kind === "despawn") despawnShips(systemId, [ship], step.reason);
    }
    if (T.miningBeamsEnabled === true && typeof scene.presentMiningBeams === "function") {
      stepBeams(systemId, list, live, now);
    }
    if (fleetRunner) {
      try {
        fleetRunner.stepSystem(systemId, list, live, now);
      } catch (err) {
        fleetRunner.noteFailure("step", messageOf(err));
      }
    }
  }

  function stepBeams(systemId, list, live, now) {
    const st = systemOf(systemId, now);
    const miners = [];
    for (const ship of list) {
      if (!ships.has(ship.entityId) || ship.state !== SHIP_STATE.MINING || ship.fleetId) continue;
      const seen = live.get(ship.entityId);
      if (!seen || !seen.position || seen.inWarp === true) continue;
      miners.push({ entityId: ship.entityId, position: seen.position,
        beltId: Number.isSafeInteger(ship.beltId) ? ship.beltId : null });
    }
    const beams = st.beams || null;
    const pending = Boolean(beams && beams.approaching && beams.approaching.size > 0);
    if (miners.length === 0 && (!beams || beams.shown.size === 0) && !pending) return;
    if (beamFxLeft <= 0 && !pending) return;
    const read = call(() => scene.readPlayers(systemId));
    if (!read || read.ok !== true || !Array.isArray(read.ships)) {
      if (!(read && read.reason === "SCENE_NOT_LOADED")) fail("read", read && read.reason);
      return;
    }
    const players = read.ships.map((p) => ({ characterId: p && p.characterId, position: (p && p.position) || null,
      inWarp: Boolean(p && p.inWarp === true) }));
    const approachOn = T.miningBeamApproachEnabled === true;
    const plan = planBeams({ now, miners, players, state: beams, viewMeters: T.miningBeamViewMeters,
      refreshMs: T.miningBeamRefreshMs, ...(approachOn ? { retryMs: T.miningBeamRetryMs } : {}) });
    if (plan.start.length === 0 && plan.stop.length === 0 && plan.release.length === 0) {
      st.beams = applyBeams(beams, plan, { ok: true, started: [] });
      return;
    }
    const req = { start: plan.start, stop: plan.stop, rockRangeMeters: T.miningBeamRockMeters,
      maxFx: Math.max(0, beamFxLeft) };
    if (approachOn) {
      req.release = plan.release;
      req.approach = { startMeters: T.miningBeamStartMeters, followMeters: T.miningBeamApproachMeters };
    }
    const r = call(() => scene.presentMiningBeams(systemId, req));
    if (!r || r.ok !== true) {
      fail("beams", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
      st.beams = applyBeams(beams, plan, r);
      return;
    }
    const sent = Number.isSafeInteger(r.fxSent) ? r.fxSent : 0;
    const orders = Number.isSafeInteger(r.ordersSent) ? r.ordersSent : 0;
    beamFxLeft -= sent + orders;
    bump("miningBeamFx", sent);
    bump("miningBeamBudgetCut", Number.isSafeInteger(r.budgetCut) ? r.budgetCut : 0);
    bump("miningBeamNoRock", Array.isArray(r.noRock) ? r.noRock.length : 0);
    if (approachOn) {
      bump("miningBeamApproachOrders", orders);
      bump("miningBeamApproaching", Array.isArray(r.approaching) ? r.approaching.length : 0);
      bump("miningBeamApproachBusy", Array.isArray(r.busy) ? r.busy.length : 0);
      bump("miningBeamApproachRefused", Number.isSafeInteger(r.refused) ? r.refused : 0);
      bump("miningBeamApproachReleased", Array.isArray(r.released) ? r.released.length : 0);
    }
    if (plan.full) bump("miningBeamRefresh");
    st.beams = applyBeams(beams, plan, r);
  }

  function runLifecycle(now) {
    for (const [systemId, list] of shipsBySystem()) {
      try {
        runSystemLifecycle(systemId, list, now);
      } catch (err) {
        fail("read", messageOf(err));
      }
    }
  }

  function systemOf(systemId, now) {
    let st = systems.get(systemId);
    if (!st) {
      st = { nextSpawnAt: now + Math.floor(rng() * T.spawnIntervalMs), emptySince: null, names: new Map() };
      systems.set(systemId, st);
    }
    return st;
  }

  function playersOf(systemId) {
    const r = call(() => scene.readPlayers(systemId));
    if (r && r.ok === true && Array.isArray(r.ships)) return r.ships.length;
    if (r && r.reason === "SCENE_NOT_LOADED") return 0;
    fail("read", r && r.reason);
    return null;
  }

  function runExit(now, presence) {
    for (const [systemId, list] of shipsBySystem()) {
      try {
        const st = systemOf(systemId, now);
        let empty = spaceOf(presence, systemId) <= 0;
        if (!empty) {
          const players = playersOf(systemId);
          if (players === null) continue;
          empty = players === 0;
        }
        if (!empty) {
          st.emptySince = null;
          continue;
        }
        if (st.emptySince === null) st.emptySince = now;
        if (now - st.emptySince >= T.exitGraceMs) despawnShips(systemId, list, LEFT);
      } catch (err) {
        fail("despawn", messageOf(err));
      }
    }
  }

  function despawnOrphans(systemId) {
    const listed = call(() => scene.listTrafficIds(systemId));
    if (!listed || listed.ok !== true || !Array.isArray(listed.ids)) {
      fail("read", listed && listed.reason);
      return;
    }
    const orphans = listed.ids.filter((id) => !ships.has(id)).slice(0, T.maxShipsGlobal);
    bump("orphans", despawnIds(systemId, orphans).length);
  }

  function speakerCandidates(systemId, st, max) {
    const sp = typeof deps.speakersOf === "function" ? call(() => deps.speakersOf(systemId)) : null;
    if (!sp || sp.ok !== true) return null;
    const ids = [];
    const seen = new Set();
    for (const id of [...(Array.isArray(sp.civilians) ? sp.civilians : []),
      ...(Array.isArray(sp.residents) ? sp.residents : [])]) {
      if (Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    const cache = st.names;
    for (const id of [...cache.keys()]) if (!seen.has(id)) cache.delete(id);
    const missing = ids.filter((id) => !cache.has(id)).slice(0, NAME_READ_MAX);
    if (missing.length > 0 && typeof deps.readCharacterNames === "function") {
      const read = call(() => deps.readCharacterNames(missing));
      if (read && read.ok === true && read.names instanceof Map) {
        for (const id of missing) cache.set(id, slimNameOf(read.names.get(id)));
      } else {
        fail("names", read && read.reason);
      }
    }
    const inUse = new Set();
    const usedIds = new Set();
    for (const ship of ships.values()) {
      if (ship.systemId !== systemId) continue;
      if (ship.slimName) inUse.add(ship.slimName);
      if (Number.isSafeInteger(ship.characterId)) usedIds.add(ship.characterId);
    }
    if (T.registryFleetCorp === true && fleetRunner) {
      for (const c of fleetRunner.reservedCrew(systemId)) usedIds.add(c.characterId);
    }
    const out = [];
    for (const id of ids) {
      if (out.length >= max) break;
      const name = cache.get(id);
      if (typeof name === "string" && !inUse.has(name) && !usedIds.has(id)) out.push({ name, characterId: id });
    }
    return out;
  }

  function pickSpeaker(systemId, st) {
    const list = speakerCandidates(systemId, st, 1);
    return list && list.length > 0 ? list[0] : null;
  }

  function crewOf(systemId, st) {
    if (!view || !view.fleetReady()) return { ok: false, reason: "REGISTRY_NOT_READY" };
    const list = speakerCandidates(systemId, st, T.registryMaxCandidates);
    if (list === null) return { ok: false, reason: "LOCAL_UNAVAILABLE" };
    const base = list.map((c) => ({ characterId: c.characterId, name: c.name,
      org: view.orgOfCharacter(c.characterId) }));
    return { ok: true, crew: popCrewOn ? [...base, ...populationCrew(systemId, list)] : base };
  }

  function populationCrew(systemId, list) {
    const pop = populationOf();
    if (!pop || typeof pop.localIdsIn !== "function" || typeof pop.identityKeyOf !== "function"
      || typeof PL.leaseOf !== "function" || !view.populationReady()) {
      bump("crewPopUnavailable");
      return [];
    }
    const ids = call(() => pop.localIdsIn(systemId, T.registryMaxCandidates));
    if (!Array.isArray(ids)) {
      bump("crewPopUnavailable");
      return [];
    }
    const crewed = crewedPilots(systemId);
    const byChar = new Map();
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id <= 0 || pilotOf.has(id) || crewed.has(id)) continue;
      const lease = call(() => PL.leaseOf(id));
      const ch = lease && lease.ok === true && Number.isSafeInteger(lease.characterId) && lease.characterId > 0
        ? lease.characterId : null;
      if (ch === null || byChar.has(ch)) continue;
      const key = call(() => pop.identityKeyOf(id));
      if (Number.isSafeInteger(key) && key > 0) byChar.set(ch, { pilotId: id, key });
    }
    const out = [];
    for (const c of list) {
      const e = byChar.get(c.characterId);
      const org = e ? view.populationOrgOf(e.key) : null;
      if (org) out.push({ characterId: c.characterId, name: c.name, org, crewPilotId: e.pilotId });
    }
    return out;
  }

  function crewedPilots(systemId) {
    const out = new Set();
    for (const s of ships.values()) {
      if (s.systemId === systemId && Number.isSafeInteger(s.crewPilotId)) out.add(s.crewPilotId);
    }
    if (fleetRunner) {
      for (const r of fleetRunner.reservedCrew(systemId)) if (Number.isSafeInteger(r.crewPilotId)) out.add(r.crewPilotId);
    }
    return out;
  }

  function pickName(systemId, st) {
    const s = pickSpeaker(systemId, st);
    return s ? s.name : null;
  }

  function planOne(systemId, nodes, now) {
    const role = pickRole(rng, nodes, T, { RATTER: rattersIn(systemId), EXPLORER: explorersIn(systemId) });
    if (role === SHIP_ROLE.RATTER) {
      const route = pickRatterRoute(nodes, rng, T);
      return route.ok ? ratterPlanOf(route) : null;
    }
    if (role === SHIP_ROLE.EXPLORER) {
      const route = pickExplorerRoute(nodes, rng, T);
      return route.ok ? explorerPlanOf(route) : null;
    }
    if (role === SHIP_ROLE.UNDOCK) {
      const route = pickUndockRoute(nodes, rng);
      if (!route.ok) return null;
      return { role, spec: { stationId: route.station.itemId, undock: true, undockRunMeters: T.undockRunMeters },
        state: SHIP_STATE.SPAWNED, startGateId: null, startStationId: route.station.itemId,
        target: { kind: route.target.kind, itemId: route.target.itemId },
        targetPoint: landingPointOf(route.station.position, route.target, T), docking: false, idleUntil: null };
    }
    if (role === SHIP_ROLE.GATE_IDLE) {
      const idle = pickIdleGate(nodes, rng, T);
      if (!idle.ok) return null;
      return { role, spec: { gateId: idle.gate.itemId }, state: SHIP_STATE.IDLING, startGateId: idle.gate.itemId,
        startStationId: null, target: null, targetPoint: null, docking: false,
        idleUntil: now + Math.min(idle.idleMs, T.maxLifetimeMs) };
    }
    if (role === SHIP_ROLE.MINER) {
      const route = pickMinerRoute(nodes, rng, T);
      if (!route.ok) return null;
      return minerPlanOf(route);
    }
    const route = pickRoute(nodes, rng, T);
    if (!route.ok) return null;
    return haulerPlanOf(systemId, route.startGate, route.target);
  }

  function minerPlanOf(route) {
    const fromStation = route.start.kind === "station";
    const spec = fromStation ? { stationId: route.start.node.itemId, undock: true, undockRunMeters: T.undockRunMeters }
      : { gateId: route.start.node.itemId };
    return { role: SHIP_ROLE.MINER, spec, state: SHIP_STATE.SPAWNED,
      startGateId: fromStation ? null : route.start.node.itemId,
      startStationId: fromStation ? route.start.node.itemId : null,
      target: { kind: route.exit.kind, itemId: route.exit.itemId }, targetPoint: route.beltPoint, docking: false,
      idleUntil: null, miner: { leg: MINER_LEG.BELT, beltId: route.belt.itemId, stayMs: route.stayMs,
        mineUntil: null, exitPoint: landingPointOf(route.beltPoint, route.exit, T) } };
  }

  function ratterPlanOf(route) {
    const fromStation = route.start.kind === "station";
    const spec = fromStation ? { stationId: route.start.node.itemId, undock: true, undockRunMeters: T.undockRunMeters }
      : { gateId: route.start.node.itemId };
    const lastPoint = route.legs[route.legs.length - 1].point;
    return { role: SHIP_ROLE.RATTER, spec, state: SHIP_STATE.SPAWNED,
      startGateId: fromStation ? null : route.start.node.itemId,
      startStationId: fromStation ? route.start.node.itemId : null,
      target: { kind: route.exit.kind, itemId: route.exit.itemId }, targetPoint: route.legs[0].point,
      docking: false, idleUntil: null, patrol: { legs: route.legs, legIndex: 0, leg: PATROL_LEG.PATROL,
        dwellUntil: null, orbiting: false, stayMs: route.stayMs, exitPoint: landingPointOf(lastPoint, route.exit, T) } };
  }

  function explorerPlanOf(route) {
    const fromStation = route.start.kind === "station";
    const spec = fromStation ? { stationId: route.start.node.itemId, undock: true, undockRunMeters: T.undockRunMeters }
      : { gateId: route.start.node.itemId };
    const safe = route.safePoint || null;
    const legs = Object.freeze([Object.freeze({ kind: EXPLORER_LEG.SAFE, targetId: 0, point: safe,
      dwellMs: T.explorerScanMs * T.explorerMaxSites })]);
    return { role: SHIP_ROLE.EXPLORER, spec, state: SHIP_STATE.SPAWNED,
      startGateId: fromStation ? null : route.start.node.itemId,
      startStationId: fromStation ? route.start.node.itemId : null,
      target: { kind: route.exit.kind, itemId: route.exit.itemId }, targetPoint: safe,
      docking: false, idleUntil: null, patrol: { legs, legIndex: 0, leg: PATROL_LEG.PATROL, dwellUntil: null,
        orbiting: false, stayMs: route.stayMs,
        exitPoint: landingPointOf(safe || route.start.node.position, route.exit, T) } };
  }

  function noteRole(plan) {
    if (plan.role === SHIP_ROLE.UNDOCK) bump("undocked");
    if (plan.role === SHIP_ROLE.MINER) bump("miners");
    if (plan.role === SHIP_ROLE.RATTER) bump("ratters");
    if (plan.role !== SHIP_ROLE.EXPLORER) return;
    bump("explorers");
    if (!plan.targetPoint) bump("explorerNoSafeSpot");
  }

  function haulerPlanOf(systemId, startGate, target) {
    let targetPoint = landingPointOf(startGate.position, target, T);
    let docking = false;
    if (target.kind === "station" && T.dockToPointEnabled === true) {
      const dock = call(() => scene.dockPointOf(systemId, target.itemId));
      if (dock && dock.ok === true && dock.point) {
        targetPoint = dock.point;
        docking = true;
      }
    }
    return { role: SHIP_ROLE.HAULER, spec: { gateId: startGate.itemId }, state: SHIP_STATE.SPAWNED,
      startGateId: startGate.itemId, startStationId: null,
      target: { kind: target.kind, itemId: target.itemId }, targetPoint, docking, idleUntil: null };
  }

  function spawnOne(systemId, nodes, now, st) {
    const plan = planOne(systemId, nodes, now);
    if (plan === null) {
      bump("noRoute");
      return;
    }
    const list = profilesOf(plan.role);
    const profileId = pickProfile(list, rng);
    if (profileId === null) {
      bump("noProfile");
      return;
    }
    let slimName = null;
    let local = null;
    if (T.namesEnabled === true && T.registryPresent === true && view) {
      const sp = pickSpeaker(systemId, st);
      slimName = sp ? sp.name : null;
      const presented = sp ? view.presentedOfLocal(sp.characterId) : null;
      if (presented) local = { presented, characterId: sp.characterId };
    } else if (T.namesEnabled === true) {
      slimName = pickName(systemId, st);
    }
    const hull = plan.spec.undock === true ? list.find((p) => p.profileId === profileId) : null;
    const shipTypeId = hull && Number.isSafeInteger(hull.shipTypeId) && hull.shipTypeId > 0 ? hull.shipTypeId : null;
    const ownerId = shipOwnerOf(local ? local.presented : null);
    const spec = { profileId, ...plan.spec,
      spawnOffsetMeters: T.spawnOffsetMeters, ...(slimName !== null ? { slimName } : {}),
      ...(shipTypeId !== null ? { shipTypeId } : {}), ...jumpInSpec(plan.spec),
      ...arrivalSpec(plan, gateNodeOf(nodes, plan.spec), T.spawnOffsetMeters), ...ownerSpecOf(ownerId) };
    const r = call(() => scene.spawnCivilian(systemId, spec));
    if (!r || r.ok !== true || !Number.isSafeInteger(r.entityId) || r.entityId <= 0) {
      fail("spawn", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
      return;
    }
    noteJumpIn(r, spec);
    ships.set(r.entityId, { entityId: r.entityId, systemId, state: plan.state, role: plan.role, profileId,
      startGateId: plan.startGateId, startStationId: plan.startStationId, target: plan.target,
      targetPoint: plan.targetPoint, docking: plan.docking, idleUntil: plan.idleUntil, slimName,
      spawnedAt: now, warpAt: null, arrivedAt: null, warpAttempts: 0, ...(plan.miner || {}),
      ...(plan.patrol || {}), ...(local || {}), ...ownerShipOf(r, ownerId) });
    noteCargo(ships.get(r.entityId), now);
    bump("spawned");
    noteRole(plan);
    if (T.namesEnabled === true) bump(slimName !== null ? "named" : "noName");
    metric("count", TRAFFIC_METRICS.spawned, 1);
  }

  function populationOf() {
    if (!PL) return null;
    try {
      const pop = PL.getPopulation();
      if (!pop || typeof pop.getStatus !== "function" || typeof pop.liveCandidatesIn !== "function"
        || typeof pop.claimLive !== "function" || typeof pop.releaseLive !== "function") return null;
      const st = pop.getStatus();
      return st && st.state === "running" ? pop : null;
    } catch (_err) {
      return null;
    }
  }

  function pilotCandidates(systemId, now, pop) {
    let list = null;
    if (hullProfiles) {
      const v = verifiedHulls();
      if (v === null) return [];
      const acceptHull = (t) => {
        if (v.has(t)) return true;
        bump("pilotNoLiveProfile");
        return false;
      };
      list = call(() => pop.liveCandidatesIn(systemId, now - PLS.maxEventAgeMs, PLS.maxSpawnsPerSystemPass,
        acceptHull));
    } else {
      list = call(() => pop.liveCandidatesIn(systemId, now - PLS.maxEventAgeMs, PLS.maxSpawnsPerSystemPass));
    }
    if (!Array.isArray(list)) return [];
    const crewed = OWNERS !== null ? crewedPilots(systemId) : null;
    const out = [];
    for (const c of list) {
      if (!c || !Number.isSafeInteger(c.pilotId) || pilotOf.has(c.pilotId)) continue;
      if (crewed !== null && crewed.has(c.pilotId)) {
        bump("pilotCrewed");
        continue;
      }
      if (backoff && backoff.blocked(`pop:${c.pilotId}`, now) !== null) {
        bump("pilotBackoff");
        continue;
      }
      out.push(c);
    }
    return out;
  }

  function pilotPlanOf(systemId, nodes, cand) {
    const route = planPilot(cand, nodes, rng, T);
    if (!route.ok) {
      bump(route.reason === "NO_GATE" ? "pilotNoGate" : "noRoute");
      return null;
    }
    if (route.role === SHIP_ROLE.MINER) return minerPlanOf(route.miner);
    if (route.role === SHIP_ROLE.RATTER) return ratterPlanOf(route.patrol);
    if (route.role === SHIP_ROLE.EXPLORER) return explorerPlanOf(route.explore);
    if (route.role === SHIP_ROLE.UNDOCK) {
      const station = route.start.node;
      return { role: SHIP_ROLE.UNDOCK, spec: { stationId: station.itemId, undock: true,
        undockRunMeters: T.undockRunMeters }, state: SHIP_STATE.SPAWNED, startGateId: null,
      startStationId: station.itemId, target: { kind: route.target.kind, itemId: route.target.itemId },
      targetPoint: landingPointOf(station.position, route.target, T), docking: false, idleUntil: null };
    }
    return haulerPlanOf(systemId, route.start.node, route.target);
  }

  function pilotName(systemId, st, pilotId) {
    const lease = typeof PL.leaseOf === "function" ? call(() => PL.leaseOf(pilotId)) : null;
    const characterId = lease && lease.ok === true && Number.isSafeInteger(lease.characterId)
      && lease.characterId > 0 ? lease.characterId : null;
    if (characterId === null) return null;
    return characterName(systemId, st, characterId, null);
  }

  function characterName(systemId, st, characterId, known) {
    if (known !== null) {
      const own = slimNameOf(known);
      if (own === null) return null;
      for (const ship of ships.values()) if (ship.systemId === systemId && ship.slimName === own) return null;
      return own;
    }
    if (!st.names.has(characterId) && typeof deps.readCharacterNames === "function") {
      const read = call(() => deps.readCharacterNames([characterId]));
      if (read && read.ok === true && read.names instanceof Map) {
        st.names.set(characterId, slimNameOf(read.names.get(characterId)));
      } else {
        fail("names", read && read.reason);
      }
    }
    const name = st.names.get(characterId);
    if (typeof name !== "string") return null;
    for (const ship of ships.values()) if (ship.systemId === systemId && ship.slimName === name) return null;
    return name;
  }

  function pilotIdentity(systemId, st, pilotId, pop) {
    const legacy = () => ({ slimName: T.namesEnabled === true ? pilotName(systemId, st, pilotId) : null, own: null });
    if (T.registryPresent !== true || !view) return legacy();
    const key = typeof pop.identityKeyOf === "function" ? call(() => pop.identityKeyOf(pilotId)) : null;
    const p = Number.isSafeInteger(key) && key > 0 ? view.presentedOfPopulation(key) : null;
    if (!p) {
      bump("presentLegacy");
      return legacy();
    }
    bump("presentRegistry");
    return { slimName: T.namesEnabled === true ? characterName(systemId, st, p.characterId, p.name) : null,
      own: { presented: p.presented, characterId: p.characterId } };
  }

  function verifiedHulls() {
    if (hullsVerified !== null) return hullsVerified;
    if (hullsFailedPass === passNo) return null;
    const ids = new Set();
    for (const e of hullProfiles.values()) {
      ids.add(e.shipTypeId);
      ids.add(e.presentationTypeId);
    }
    const r = call(() => PL.readTypeLooks([...ids]));
    if (!r || r.ok !== true || !(r.looks instanceof Map)) {
      hullsFailedPass = passNo;
      bump("pilotHullsUnverified");
      return null;
    }
    const v = verifyPilotHulls(hullProfiles, r.looks);
    hullsVerified = v.verified;
    hullsRejected = v.rejected;
    bump("pilotHullLookRejected", v.rejected.length);
    if (v.rejected.length > 0) {
      log(`pilot hulls without an NPC type of their graphic (FAR only): ${v.rejected.join(",")}`);
    }
    return hullsVerified;
  }

  function spawnPilot(systemId, nodes, now, st, cand, pop, reserve) {
    if (pilotOf.has(cand.pilotId)) return 0;
    if (cand.role === SHIP_ROLE.RATTER && rattersIn(systemId) >= T.ratterMaxPerSystem) {
      bump("ratterCapped");
      return 0;
    }
    if (cand.role === SHIP_ROLE.EXPLORER && explorersIn(systemId) >= T.explorerMaxPerSystem) {
      bump("explorerCapped");
      return 0;
    }
    let hullOwn = null;
    if (hullProfiles) {
      const v = verifiedHulls();
      if (v === null) return 0;
      hullOwn = v.get(cand.shipTypeId) || null;
      if (!hullOwn) {
        bump("pilotNoLiveProfile");
        return 0;
      }
    }
    const plan = pilotPlanOf(systemId, nodes, cand);
    if (plan === null) return 0;
    const pf = hullOwn ? { list: null, profileId: hullOwn.profileId } : profileFor(plan.role, cand.shipTypeId);
    const list = pf.list;
    const profileId = pf.profileId;
    if (profileId === null) {
      bump("noProfile");
      return 0;
    }
    const claim = call(() => pop.claimLive(cand.pilotId, systemId, now));
    if (!claim || claim.ok !== true || !Number.isSafeInteger(claim.token)) return 0;
    const key = `pop:${cand.pilotId}`;
    let refused = true;
    try {
      const who = pilotIdentity(systemId, st, cand.pilotId, pop);
      const slimName = who.slimName;
      const hull = plan.spec.undock !== true ? null
        : hullOwn || list.find((p) => p.profileId === profileId);
      const shipTypeId = hull && Number.isSafeInteger(hull.shipTypeId) && hull.shipTypeId > 0 ? hull.shipTypeId : null;
      const gateNode = gateNodeOf(nodes, plan.spec);
      const ownerId = shipOwnerOf(who.own ? who.own.presented : null);
      const spec = { profileId, ...plan.spec,
        spawnOffsetMeters: T.spawnOffsetMeters, ...(slimName !== null ? { slimName } : {}),
        ...(shipTypeId !== null ? { shipTypeId } : {}), ...jumpInSpec(plan.spec),
        ...arrivalSpec(plan, gateNode, T.spawnOffsetMeters), ...ownerSpecOf(ownerId) };
      const r = call(() => scene.spawnCivilian(systemId, spec));
      if (!r || r.ok !== true || !Number.isSafeInteger(r.entityId) || r.entityId <= 0) {
        const reason = r && r.reason;
        if (backoff && reason !== "SCENE_NPC_BUDGET") backoff.note(key, failureReasonOf(reason, r && r.detail), now);
        fail("spawn", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
        return 0;
      }
      noteJumpIn(r, spec);
      const leaderShip = { entityId: r.entityId, systemId, state: plan.state, role: plan.role, profileId,
        startGateId: plan.startGateId, startStationId: plan.startStationId, target: plan.target,
        targetPoint: plan.targetPoint, docking: plan.docking, idleUntil: plan.idleUntil, slimName,
        spawnedAt: now, warpAt: null, arrivedAt: null, warpAttempts: 0, ...(plan.miner || {}),
        ...(plan.patrol || {}), pilotId: cand.pilotId, token: claim.token, exit: cand.exit, ...(who.own || {}),
        ...ownerShipOf(r, ownerId) };
      ships.set(r.entityId, leaderShip);
      noteCargo(leaderShip, now);
      pilotOf.set(cand.pilotId, r.entityId);
      refused = false;
      if (backoff) backoff.clear(key);
      bump("spawned");
      bump("pilotSpawned");
      noteRole(plan);
      if (T.namesEnabled === true) bump(slimName !== null ? "named" : "noName");
      metric("count", TRAFFIC_METRICS.spawned, 1);
      if (GS === null || typeof pop.liveGroupOf !== "function") return 1;
      try {
        if (!groupFleetOn() || plan.role !== SHIP_ROLE.MINER) {
          return 1 + spawnMembers(systemId, now, st, cand, pop, plan, leaderShip, claim.token, reserve, gateNode, null);
        }
        const g = call(() => pop.liveGroupOf(cand.pilotId, systemId, now));
        if (!g || g.ok !== true || !Array.isArray(g.members) || g.members.length === 0) return 1;
        if (g.kind !== "MINING_OP") {
          bump("groupFleetKind");
          return 1 + spawnMembers(systemId, now, st, cand, pop, plan, leaderShip, claim.token, reserve, gateNode, g);
        }
        return 1 + spawnGroupFleet(systemId, now, st, cand, pop, plan, leaderShip, claim.token, reserve, gateNode, g);
      } catch (err) {
        fail("spawn", messageOf(err));
        return 1 + (Array.isArray(leaderShip.groupShips) ? leaderShip.groupShips.length : 0);
      }
    } finally {
      if (refused) call(() => pop.releaseLive(cand.pilotId, claim.token, "REFUSED", now));
    }
  }

  function profileFor(role, shipTypeId) {
    const list = profilesOf(role);
    const own = byRole ? list.find((p) => p && p.shipTypeId === shipTypeId) : null;
    if (!own) bump("pilotHullFallback");
    return { list, profileId: own ? own.profileId : pickProfile(list, rng) };
  }

  function memberRoomOf(systemId, plan, reserve) {
    const capRoom = Math.min(T.maxShipsPerSystem - liveIn(systemId), T.maxShipsGlobal - ships.size);
    const shipRoom = Math.max(0, capRoom - (Number.isSafeInteger(reserve) && reserve > 0 ? reserve : 0));
    const roleRoom = plan.role === SHIP_ROLE.RATTER ? T.ratterMaxPerSystem - rattersIn(systemId)
      : plan.role === SHIP_ROLE.EXPLORER ? T.explorerMaxPerSystem - explorersIn(systemId) : shipRoom;
    return Math.min(shipRoom, Math.max(0, roleRoom));
  }

  function spawnMembers(systemId, now, st, cand, pop, plan, leaderShip, token, reserve, gateNode, group) {
    const g = group || call(() => pop.liveGroupOf(cand.pilotId, systemId, now));
    if (!g || g.ok !== true || !Array.isArray(g.members) || g.members.length === 0) return 0;
    const memberRoom = memberRoomOf(systemId, plan, reserve);
    const ctx = { systemId, now, st, cand, pop, plan, leaderShip, token, gateNode,
      crewed: OWNERS !== null ? crewedPilots(systemId) : null };
    let k = 0;
    for (let i = 0; i < g.members.length; i += 1) {
      if (k >= memberRoom || ships.size >= T.maxShipsGlobal) {
        bump("groupMembersCapped", g.members.length - i);
        break;
      }
      const res = spawnMember(ctx, g.members[i], k, null);
      if (res.ship) k += 1;
      else if (res.stop) break;
    }
    return k;
  }

  function spawnMember(ctx, m, k, fleetSlot) {
    const { systemId, now, st, cand, pop, plan, leaderShip, token, gateNode } = ctx;
    if (!m || !Number.isSafeInteger(m.pilotId) || pilotOf.has(m.pilotId)) return {};
    if (ctx.crewed && ctx.crewed.has(m.pilotId)) {
      bump("pilotCrewed");
      return {};
    }
    let profileId = null;
    let hull = null;
    if (fleetSlot && fleetSlot.escortProfileId) {
      profileId = fleetSlot.escortProfileId;
      hull = { profileId, shipTypeId: m.shipTypeId };
    } else if (hullProfiles) {
      const v = verifiedHulls();
      hull = v ? v.get(m.shipTypeId) || null : null;
      if (!hull) {
        bump("groupMemberNoProfile");
        return {};
      }
      profileId = hull.profileId;
    } else {
      const pf = profileFor(plan.role, m.shipTypeId);
      if (pf.profileId === null) {
        bump("noProfile");
        return {};
      }
      profileId = pf.profileId;
      hull = pf.list.find((p) => p && p.profileId === profileId) || null;
    }
    const who = pilotIdentity(systemId, st, m.pilotId, pop);
    const slimName = who.slimName;
    const shipTypeId = plan.spec.undock === true && hull && Number.isSafeInteger(hull.shipTypeId)
      && hull.shipTypeId > 0 ? hull.shipTypeId : null;
    const offset = T.spawnOffsetMeters + GS.spacingMeters * (k + 1);
    const targetPoint = fleetSlot ? fleetSlot.targetPoint : plan.targetPoint;
    const ownerId = shipOwnerOf(who.own ? who.own.presented : null);
    const spec = { profileId, ...plan.spec,
      spawnOffsetMeters: offset, ...(slimName !== null ? { slimName } : {}),
      ...(shipTypeId !== null ? { shipTypeId } : {}), ...jumpInSpec(plan.spec),
      ...arrivalSpec(fleetSlot ? { spec: plan.spec, targetPoint } : plan, gateNode || null, offset),
      ...ownerSpecOf(ownerId) };
    const r = call(() => scene.spawnCivilian(systemId, spec));
    if (!r || r.ok !== true || !Number.isSafeInteger(r.entityId) || r.entityId <= 0) {
      fail("spawn", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
      return r && r.reason === "SCENE_NPC_BUDGET" ? { stop: true } : {};
    }
    noteJumpIn(r, spec);
    const ship = { entityId: r.entityId, systemId, state: plan.state, role: plan.role, profileId,
      startGateId: plan.startGateId, startStationId: plan.startStationId, target: plan.target,
      targetPoint, docking: plan.docking, idleUntil: plan.idleUntil, slimName,
      spawnedAt: now, warpAt: null, arrivedAt: null, warpAttempts: 0, ...(plan.miner || {}),
      ...(plan.patrol || {}), pilotId: m.pilotId, token, leaderPilotId: cand.pilotId, exit: cand.exit,
      ...(who.own || {}), ...ownerShipOf(r, ownerId) };
    if (fleetSlot && !Number.isSafeInteger(ship.characterId)) {
      const lease = typeof PL.leaseOf === "function" ? call(() => PL.leaseOf(m.pilotId)) : null;
      if (lease && lease.ok === true && Number.isSafeInteger(lease.characterId) && lease.characterId > 0) {
        ship.characterId = lease.characterId;
      }
    }
    ships.set(r.entityId, ship);
    noteCargo(ship, now);
    if (!Array.isArray(leaderShip.groupShips)) leaderShip.groupShips = [];
    leaderShip.groupShips.push(r.entityId);
    pilotOf.set(m.pilotId, r.entityId);
    bump("spawned");
    bump("groupMemberSpawned");
    noteRole(plan);
    if (T.namesEnabled === true) bump(slimName !== null ? "named" : "noName");
    metric("count", TRAFFIC_METRICS.spawned, 1);
    return { ship };
  }

  function groupFleetOn() {
    return OWNERS !== null && T.registryFleetCorp === true && view !== null && GS !== null && Boolean(fleetRunner)
      && typeof fleetRunner.planGroup === "function";
  }

  function populationOrgOfPilot(pop, pilotId) {
    const key = call(() => pop.identityKeyOf(pilotId));
    return Number.isSafeInteger(key) && key > 0 ? view.populationOrgOf(key) : null;
  }

  function spawnGroupFleet(systemId, now, st, cand, pop, plan, leaderShip, token, reserve, gateNode, g) {
    const loose = () => spawnMembers(systemId, now, st, cand, pop, plan, leaderShip, token, reserve, gateNode, g);
    const leaderOrg = typeof pop.identityKeyOf === "function" && view.populationReady()
      ? populationOrgOfPilot(pop, cand.pilotId) : null;
    if (!leaderOrg) {
      bump("groupFleetNoOrg");
      return loose();
    }
    const room = memberRoomOf(systemId, plan, reserve);
    const byPilot = new Map();
    const members = [];
    const crewed = crewedPilots(systemId);
    for (const m of g.members) {
      if (!m || !Number.isSafeInteger(m.pilotId) || pilotOf.has(m.pilotId)) continue;
      if (crewed.has(m.pilotId)) {
        bump("pilotCrewed");
        continue;
      }
      byPilot.set(m.pilotId, m);
      const org = populationOrgOfPilot(pop, m.pilotId);
      members.push({ pilotId: m.pilotId, shipTypeId: m.shipTypeId,
        sameOrg: Boolean(org) && org.orgId === leaderOrg.orgId });
    }
    const r = call(() => fleetRunner.planGroup(systemId, { leader: { shipTypeId: cand.shipTypeId,
      beltPoint: leaderShip.targetPoint }, members, room }));
    if (!r || r.ok !== true || !r.plan) {
      bump("groupFleetFallback");
      if (r && r.reason === "FULL") bump("groupFleetFull");
      return loose();
    }
    const p = r.plan;
    bump("groupFleetOtherOrg", p.dropped.otherOrg);
    bump("groupFleetNoSlot", p.dropped.noSlot);
    bump("groupMembersCapped", p.dropped.capped);
    const order = [...p.members.keys()].filter((i) => p.members[i].slot !== GROUP_FLEET_SLOT.ESCORT)
      .concat([...p.members.keys()].filter((i) => p.members[i].slot === GROUP_FLEET_SLOT.ESCORT));
    const ctx = { systemId, now, st, cand, pop, plan, leaderShip, token, gateNode, crewed };
    const memberShips = [];
    for (let j = 0; j < order.length; j += 1) {
      if (ships.size >= T.maxShipsGlobal) {
        bump("groupMembersCapped", order.length - j);
        break;
      }
      const pm = p.members[order[j]];
      const res = spawnMember(ctx, byPilot.get(pm.pilotId), memberShips.length,
        { targetPoint: p.points[order[j]], escortProfileId: pm.escortProfileId });
      if (res.ship) memberShips.push({ ship: res.ship, slot: pm.slot });
      else if (res.stop) break;
    }
    const adopted = call(() => fleetRunner.adoptGroup(systemId, now, { leaderShip, memberShips,
      leaderSlot: p.leaderSlot, org: leaderOrg, leaderPilotId: cand.pilotId,
      boostPlanned: p.leaderSlot === GROUP_FLEET_SLOT.BOOST
        || p.members.some((pm) => pm.slot === GROUP_FLEET_SLOT.BOOST) }));
    bump(adopted && adopted.ok === true ? "groupFleets" : "groupFleetDemoted");
    return memberShips.length;
  }

  function spawnPilotsIn(systemId, now, pop) {
    const st = systemOf(systemId, now);
    st.nextSpawnAt = now + PLS.spawnGapMs;
    st.emptySince = null;
    const cands = pilotCandidates(systemId, now, pop);
    if (cands.length === 0) return;
    const room = Math.min(T.maxShipsPerSystem - liveIn(systemId), T.maxShipsGlobal - ships.size);
    const count = Math.max(0, Math.min(cands.length, room));
    if (cands.length > count) bump("pilotCapRefused", cands.length - count);
    if (count === 0) return;
    despawnOrphans(systemId);
    const nodes = call(() => scene.readNodes(systemId));
    if (!nodes || nodes.ok !== true) {
      fail("read", nodes && nodes.reason);
      return;
    }
    for (let i = 0; i < count && ships.size < T.maxShipsGlobal; i += 1) {
      spawnPilot(systemId, nodes, now, st, cands[i], pop, count - i - 1);
    }
  }

  function spawnIn(systemId, count, now, pop) {
    const st = systemOf(systemId, now);
    st.nextSpawnAt = now + T.spawnIntervalMs;
    st.emptySince = null;
    despawnOrphans(systemId);
    const nodes = call(() => scene.readNodes(systemId));
    if (!nodes || nodes.ok !== true) {
      fail("read", nodes && nodes.reason);
      return;
    }
    let left = count;
    if (pop) {
      const cands = pilotCandidates(systemId, now, pop);
      const take = Math.min(cands.length, left);
      if (cands.length > take) bump("pilotCapRefused", cands.length - take);
      let extra = 0;
      for (let i = 0; i < take && ships.size < T.maxShipsGlobal; i += 1) {
        extra += Math.max(0, spawnPilot(systemId, nodes, now, st, cands[i], pop, take - i - 1) - 1);
      }
      left -= take;
      left = Math.max(0, left - extra);
    }
    for (let i = 0; i < left && ships.size < T.maxShipsGlobal; i += 1) spawnOne(systemId, nodes, now, st);
  }

  function secClassOf(systemId) {
    const d = call(() => deps.describeSystem(systemId));
    if (d && typeof d.secClass === "string") return d.secClass;
    if (typeof deps.secClassOf !== "function") return null;
    const s = call(() => deps.secClassOf(systemId));
    return typeof s === "string" ? s : null;
  }

  function runSpawn(now, presence) {
    if (!presence) return;
    let observed = [];
    try {
      observed = presence.observedSystems().map(Number);
    } catch (_err) {
      observed = [];
    }
    const candidates = observed.filter((id) => Number.isSafeInteger(id) && id > 0 && spaceOf(presence, id) > 0
      && T.bands.includes(secClassOf(id))).sort((a, b) => a - b);
    if (candidates.length === 0) return;
    if (!governorAdmits()) {
      bump("deferred.GOVERNOR");
      return;
    }
    if (ships.size >= T.maxShipsGlobal) {
      bump("deferred.GLOBAL_FULL");
      return;
    }
    let start = candidates.findIndex((id) => id > systemCursor);
    if (start < 0) start = 0;
    const pop = populationOf();
    const replace = pop !== null && PLS.trafficMode === "replace";
    const input = [];
    for (let i = 0; i < candidates.length && input.length < T.maxSystemsPerPass; i += 1) {
      const systemId = candidates[(start + i) % candidates.length];
      const st = systemOf(systemId, now);
      if (now < st.nextSpawnAt) continue;
      const players = playersOf(systemId);
      if (players === null) continue;
      if (RL !== null && players > 0) {
        try {
          spawnRunHaulersIn(systemId, now);
        } catch (err) {
          fail("spawn", messageOf(err));
        }
      }
      if (replace) {
        input.push({ systemId, players });
        continue;
      }
      const wanted = Number(call(() => deps.wantedOf(systemId, now))) || 0;
      input.push({ systemId, wanted, players, live: liveIn(systemId), nextSpawnAt: st.nextSpawnAt });
    }
    if (input.length > 0) systemCursor = input[input.length - 1].systemId;
    if (replace) {
      for (const entry of input) {
        if (!(entry.players > 0)) continue;
        try {
          spawnPilotsIn(entry.systemId, now, pop);
        } catch (err) {
          fail("spawn", messageOf(err));
        }
      }
      return;
    }
    for (const entry of planSpawns({ now, globalLive: ships.size, candidates: input }, T)) {
      try {
        spawnIn(entry.systemId, entry.count, now, pop);
      } catch (err) {
        fail("spawn", messageOf(err));
      }
    }
  }

  function prune(presence) {
    let observed = new Set();
    try {
      observed = new Set(presence ? presence.observedSystems().map(Number) : []);
    } catch (_err) {
      observed = new Set();
    }
    const busy = new Set([...ships.values()].map((s) => s.systemId));
    for (const systemId of [...systems.keys()]) {
      if (!busy.has(systemId) && !observed.has(systemId)) systems.delete(systemId);
    }
  }

  function aggroBump(name, n = 1) {
    if (!aggroCounters || !(n > 0) || !Object.prototype.hasOwnProperty.call(aggroCounters, name)) return;
    aggroCounters[name] += n;
  }

  function failAggro(detail) {
    aggroBump("failed");
    if (loggedFailures.has("aggro")) return;
    loggedFailures.add("aggro");
    log(`aggro failed (${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}); further failures only counted`);
  }

  function countRelease(r) {
    if (!r || r.ok !== true) return;
    aggroBump("attackersReleased", Number.isSafeInteger(r.released) ? r.released : 0);
    aggroBump("attackersKept", Number.isSafeInteger(r.kept) ? r.kept : 0);
    aggroBump("releaseFailed", Number.isSafeInteger(r.releaseFailed) ? r.releaseFailed : 0);
  }

  function forgetAggro(entityId) {
    const a = armed.get(entityId);
    armed.delete(entityId);
    cooldownUntil.delete(entityId);
    if (!a || !Array.isArray(a.borrowed) || a.borrowed.length === 0 || aggroOff
      || typeof scene.disarmPilotTarget !== "function") return;
    countRelease(call(() => scene.disarmPilotTarget(a.systemId, entityId, a.borrowed)));
  }

  function aggroSceneReady() {
    if (aggroOff) return false;
    const absent = AGGRO_SCENE_METHODS.filter((name) => typeof scene[name] !== "function");
    if (absent.length === 0) return true;
    aggroOff = true;
    failAggro(`SEAM ${absent.join(",")}`);
    return false;
  }

  function ratBump(name, n = 1) {
    if (!ratCounters || !(n > 0) || !Object.prototype.hasOwnProperty.call(ratCounters, name)) return;
    ratCounters[name] += n;
  }

  function ratSceneReady() {
    if (VR === null || ratOff) return false;
    const absent = RAT_AGGRO_SCENE_METHODS.filter((name) => typeof scene[name] !== "function");
    if (absent.length === 0) return true;
    ratOff = true;
    failAggro(`SEAM ${absent.join(",")}`);
    return false;
  }

  function ratWindowCount(systemId, now) {
    const list = ratWindow.get(systemId);
    if (!list) return 0;
    const fresh = list.filter((t) => t > now - VR.windowMs);
    if (fresh.length === 0) ratWindow.delete(systemId);
    else ratWindow.set(systemId, fresh);
    return fresh.length;
  }

  function releaseEngaged(entityId, a) {
    const r = call(() => scene.releaseEngagedRats(a.systemId, entityId, a.borrowed));
    if (!r || r.ok !== true || !Array.isArray(r.keep)) {
      if (!(r && r.reason === "SCENE_NOT_LOADED")) failAggro(r && r.reason);
      return false;
    }
    a.borrowed = r.keep;
    const released = Number.isSafeInteger(r.released) ? r.released : 0;
    ratBump("engagedReleased", released);
    aggroBump("attackersReleased", released);
    return r.keep.length === 0;
  }

  function disarmDue(now) {
    const rats = VR !== null && ratSceneReady();
    for (const [entityId, a] of [...armed]) {
      if (!ships.has(entityId)) {
        forgetAggro(entityId);
        continue;
      }
      const noRatLeft = rats && a.vendor === true && releaseEngaged(entityId, a);
      if (!noRatLeft && now - a.armedAt < AG.holdMs) continue;
      const r = call(() => scene.disarmPilotTarget(a.systemId, entityId, a.borrowed));
      if (r && r.ok === true) {
        armed.delete(entityId);
        cooldownUntil.set(entityId, now + AG.cooldownMs);
        aggroBump("disarmed");
        countRelease(r);
      } else if (!(r && r.reason === "SCENE_NOT_LOADED")) {
        failAggro(r && r.reason);
      }
    }
  }

  function aggroSystems(now) {
    const by = new Map();
    for (const ship of ships.values()) {
      if (!Number.isSafeInteger(ship.pilotId) || armed.has(ship.entityId) || PATROL_ROLES.includes(ship.role)) continue;
      if (gankHolds.has(ship.entityId)) continue;
      const until = cooldownUntil.get(ship.entityId);
      if (until !== undefined) {
        if (until > now) continue;
        cooldownUntil.delete(ship.entityId);
      }
      if (!by.has(ship.systemId)) by.set(ship.systemId, []);
      by.get(ship.systemId).push(ship.entityId);
    }
    return [...by.entries()].sort((a, b) => a[0] - b[0]);
  }

  function standingsOf() {
    const pop = populationOf();
    const st = pop && typeof pop.standings === "function" ? call(() => pop.standings()) : null;
    return st && typeof st.relationOf === "function" && typeof st.profileOf === "function" ? st : null;
  }

  function runAggro(now) {
    if (!aggroSceneReady()) return;
    aggroBump("passes");
    disarmDue(now);
    const st = standingsOf();
    if (st === null) {
      aggroBump("noStandings");
      return;
    }
    const relationOf = (pilotId, factionId) => {
      try {
        return st.relationOf(st.profileOf(pilotId), factionId);
      } catch (_err) {
        return -1;
      }
    };
    const pilotIdOf = (shipId) => {
      const s = ships.get(shipId);
      return s && Number.isSafeInteger(s.pilotId) ? s.pilotId : null;
    };
    const list = aggroSystems(now);
    const rats = VR !== null && ratSceneReady();
    if (rats) for (const systemId of [...ratWindow.keys()]) ratWindowCount(systemId, now);
    if (list.length === 0) return;
    const borrowedIds = new Set();
    if (rats) {
      for (const a of armed.values()) {
        for (const b of Array.isArray(a.borrowed) ? a.borrowed : []) if (b) borrowedIds.add(b.entityId);
      }
    }
    let borrowedHits = 0;
    const excludeRat = (id) => {
      if (borrowedIds.has(id)) {
        borrowedHits += 1;
        return true;
      }
      return excludeLive ? excludeLive(id) === true : false;
    };
    let start = list.findIndex(([systemId]) => systemId > aggroCursor);
    if (start < 0) start = 0;
    const take = Math.min(list.length, AG.maxSystemsPerPass);
    for (let i = 0; i < take; i += 1) {
      const [systemId, ids] = list[(start + i) % list.length];
      aggroCursor = systemId;
      borrowedHits = 0;
      const opts = rats ? { rangeMeters: AG.rangeMeters, maxCandidates: AG.maxCandidates, excludeOf: excludeRat,
        ...(VR.maxPerSystemWindow > 0 ? { vendorRats: true } : {}) }
        : { rangeMeters: AG.rangeMeters, maxCandidates: AG.maxCandidates,
          ...(excludeLive ? { excludeOf: excludeLive } : {}) };
      const read = call(() => scene.readThreats(systemId, ids, opts));
      if (!read || read.ok !== true || !Array.isArray(read.threats)) {
        if (!(read && read.reason === "SCENE_NOT_LOADED")) failAggro(read && read.reason);
        continue;
      }
      aggroBump("systemsRead");
      const excluded = Number.isSafeInteger(read.excluded) ? read.excluded : 0;
      if (rats) ratBump("borrowedSkipped", borrowedHits);
      aggroBump("liveBattleSkipped", rats ? Math.max(0, excluded - borrowedHits) : excluded);
      const left = rats ? Math.max(0, VR.maxPerSystemWindow - ratWindowCount(systemId, now)) : 0;
      const plan = planAggro({ threats: read.threats, pilotOf: pilotIdOf, relationOf, armed, cooldownUntil, now,
        maxAttackers: AG.maxAttackers, ...(rats ? { vendorOrdersLeft: left } : {}) });
      aggroBump("hostileSeen", plan.hostileSeen);
      aggroBump("friendlySkipped", plan.friendlySkipped);
      if (rats) ratBump("quotaSkipped", Number.isSafeInteger(plan.vendorQuotaSkipped) ? plan.vendorQuotaSkipped : 0);
      for (const order of plan.orders) {
        if (!ships.has(order.pilotShipId)) continue;
        const vendor = rats && order.vendor === true;
        const r = vendor
          ? call(() => scene.armPilotRatTarget(systemId, order.pilotShipId, order.attackerIds, order.kind))
          : call(() => scene.armPilotTarget(systemId, order.pilotShipId, order.attackerIds, order.kind));
        if (r && r.ok === true && vendor) {
          armed.set(order.pilotShipId, { kind: r.kind, armedAt: now, systemId,
            borrowed: Array.isArray(r.borrowed) ? r.borrowed : [], vendor: true });
          if (!ratWindow.has(systemId)) ratWindow.set(systemId, []);
          ratWindow.get(systemId).push(now);
          for (const b of armed.get(order.pilotShipId).borrowed) if (b) borrowedIds.add(b.entityId);
          aggroBump("armed");
          ratBump("orders");
          ratBump("ratsOrdered", Number.isSafeInteger(r.ordered) ? r.ordered : 0);
        } else if (r && r.ok === true) {
          armed.set(order.pilotShipId, { kind: r.kind, armedAt: now, systemId,
            borrowed: Array.isArray(r.borrowed) ? r.borrowed : [] });
          aggroBump("armed");
          aggroBump("attackersOrdered", Number.isSafeInteger(r.ordered) ? r.ordered : 0);
        } else if (r && r.reason === "PILOT_ENGAGED") {
          aggroBump("engagedSkipped");
          cooldownUntil.set(order.pilotShipId, now + AG.cooldownMs);
        } else {
          failAggro(r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
        }
      }
    }
  }

  function tick() {
    if (stopped) return { ok: false, reason: "STOPPED" };
    const t0 = nowMs();
    passNo += 1;
    if (view) view.reset();
    try {
      const now = clock.now();
      const presence = presenceOf();
      beamFxLeft = T.miningBeamMaxFxPerPass;
      warpFxLeft = T.visibleWarpMaxFxPerPass;
      gateEventLeft = T.gateControllerEventMaxPerPass;
      siteReadsLeft = T.explorerSiteReadsPerPass;
      alarmLeft = T.fleeAlarmEnabled === true ? T.fleeAlarmMaxPerPass : 0;
      runLifecycle(now);
      runExit(now, presence);
      if (fleetRunner) {
        try {
          fleetRunner.spawnPass(now, presence);
        } catch (err) {
          fleetRunner.noteFailure("spawnPass", messageOf(err));
        }
      }
      runSpawn(now, presence);
      if (AG !== null) {
        const a0 = nowMs();
        try {
          runAggro(now);
        } catch (err) {
          failAggro(messageOf(err));
        }
        metric("observe", TRAFFIC_METRICS.aggroMs, Math.round((nowMs() - a0) * MS_DECIMALS) / MS_DECIMALS);
      }
      prune(presence);
      bump("passes");
      return { ok: true, ships: ships.size };
    } catch (err) {
      fail("read", messageOf(err));
      return { ok: false, reason: "PASS_FAILED", detail: messageOf(err) };
    } finally {
      metric("gauge", TRAFFIC_METRICS.live, ships.size);
      if (fleetRunner) metric("gauge", TRAFFIC_METRICS.miningFleets, fleetRunner.status().fleets);
      const ms = Math.round((nowMs() - t0) * MS_DECIMALS) / MS_DECIMALS;
      metric("observe", TRAFFIC_METRICS.passMs, ms);
      if (PL) {
        const audit = pilotAuditOf(ships.values());
        metric("gauge", TRAFFIC_METRICS.pilotShips, audit.pilotShips);
        metric("gauge", TRAFFIC_METRICS.pilotDuplicates, audit.duplicates);
        metric("gauge", TRAFFIC_METRICS.maxPerSystem, audit.maxPerSystem);
      }
      lastPass = { ships: ships.size, ms };
    }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    if (AG !== null && !aggroOff && typeof scene.disarmPilotTarget === "function") {
      for (const [entityId, a] of armed) {
        countRelease(call(() => scene.disarmPilotTarget(a.systemId, entityId, a.borrowed)));
      }
    }
    armed.clear();
    gankHolds.clear();
    cooldownUntil.clear();
    ratWindow.clear();
    for (const [systemId, list] of shipsBySystem()) {
      try {
        despawnIds(systemId, list.map((s) => s.entityId));
      } catch (err) {
        fail("despawn", messageOf(err));
      }
    }
    if (PL) for (const ship of ships.values()) releasePilot(ship, "LEFT");
    pilotOf.clear();
    ships.clear();
    systems.clear();
    if (fleetRunner) fleetRunner.clear();
  }

  function status() {
    return Object.freeze({ ships: ships.size, systems: systems.size, lastPass,
      ...(PL ? { pilots: pilotOf.size } : {}),
      ...(hullProfiles ? { pilotHulls: Object.freeze({ verified: hullsVerified !== null,
        live: hullsVerified ? hullsVerified.size : 0, rejected: Object.freeze([...hullsRejected]) }) } : {}),
      ...(AG ? { aggro: Object.freeze({ armed: armed.size, counters: Object.freeze({ ...aggroCounters }),
        ...(VR ? { vendorRats: Object.freeze({ windowSystems: ratWindow.size,
          counters: Object.freeze({ ...ratCounters }) }) } : {}) }) } : {}),
      ...(fleetRunner ? { miningFleets: fleetRunner.status() } : {}),
      counters: Object.freeze({ ...counters }) });
  }

  function heldForGank(entityId, now) {
    const hold = gankHolds.get(entityId);
    if (!hold) return false;
    if (hold.ended !== null) return true;
    if (now < hold.untilMs) return true;
    gankHolds.delete(entityId);
    return false;
  }

  function gankVictimsIn(systemId, limit) {
    const id = Number(systemId);
    const max = Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
    if (stopped || !Number.isSafeInteger(id) || id <= 0 || max === 0) return [];
    const out = [];
    for (const s of ships.values()) {
      if (s.systemId !== id || !Number.isSafeInteger(s.pilotId) || s.token === undefined || s.token === null) continue;
      if (Number.isSafeInteger(s.leaderPilotId) || (s.fleetId !== undefined && s.fleetId !== null)) continue;
      if (armed.has(s.entityId) || gankHolds.has(s.entityId) || !GANK_VICTIM_STATES.includes(s.state)) continue;
      out.push({ entityId: s.entityId, pilotId: s.pilotId, profileId: s.profileId });
    }
    out.sort((a, b) => a.entityId - b.entityId);
    return out.slice(0, max);
  }

  function holdForGank(entityId, untilMs) {
    const ship = ships.get(Number(entityId));
    if (stopped || !ship || !Number.isSafeInteger(untilMs)) return { ok: false, reason: "NO_SHIP" };
    if (gankHolds.has(ship.entityId) || armed.has(ship.entityId)) return { ok: false, reason: "HELD" };
    if (gankHolds.size >= (maxGankHolds > 0 ? maxGankHolds : DEFAULT_MAX_GANK_HOLDS)) {
      return { ok: false, reason: "HOLD_FULL" };
    }
    gankHolds.set(ship.entityId, { untilMs, ended: null });
    bump("gankHolds");
    return { ok: true };
  }

  function gankHoldState(entityId) {
    const hold = gankHolds.get(Number(entityId));
    if (!hold) return { state: "NONE" };
    return hold.ended !== null ? { state: "ENDED", outcome: hold.ended } : { state: "HELD" };
  }

  function releaseGankHold(entityId, now) {
    const id = Number(entityId);
    if (!gankHolds.delete(id)) return { ok: true };
    const ship = ships.get(id);
    if (ship && ship.exitPoint && !stopped && Number.isSafeInteger(now)) leave(ship, now);
    return { ok: true };
  }

  function shipsIn(systemId) {
    const id = Number(systemId);
    return Number.isSafeInteger(id) && id > 0 ? liveIn(id) : 0;
  }

  function presentedOf(entityId) {
    if (stopped) return { ok: false, reason: "NOT_RUNNING" };
    const id = Number(entityId);
    if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, reason: "BAD_ID" };
    const s = ships.get(id);
    const p = s && s.presented;
    if (!p) return { ok: true, found: false };
    return { ok: true, found: true, entityId: id, systemId: s.systemId,
      fleetId: Number.isSafeInteger(s.fleetId) ? s.fleetId : null,
      characterId: Number.isSafeInteger(s.characterId) ? s.characterId : null, orgId: p.orgId,
      corporationId: p.corporationId, origin: p.origin, factionId: p.factionId, relation: p.relation,
      source: p.source,
      ...(ownerGate !== null ? { ownerId: Number.isSafeInteger(s.ownerId) && s.ownerId > 0 ? s.ownerId : null } : {}) };
  }

  function fleeShips(systemId, entries, now) {
    let nodesRead = false;
    let nodesMemo = null;
    const nodesOf = () => {
      if (nodesRead) return nodesMemo;
      nodesRead = true;
      const r = call(() => scene.readNodes(systemId));
      if (r && r.ok === true) nodesMemo = r;
      else fail("read", r && r.reason);
      return nodesMemo;
    };
    let ordered = 0;
    for (const { ship, seen } of Array.isArray(entries) ? entries : []) {
      if (!ship || !ships.has(ship.entityId) || !seen) continue;
      flee(ship, seen, true, nodesOf, now);
      if (ship.fleeOrdered === true) ordered += 1;
    }
    return ordered;
  }

  function fleetRunnerOf() {
    const MF = deps.miningFleet;
    if (!MF) return null;
    const FV = deps.fleetVoice && typeof deps.fleetVoice.send === "function" ? deps.fleetVoice : null;
    let voice = null;
    if (FV) {
      const v = createFleetVoice({ V: FV.settings, send: FV.send, aiOverlay: FV.aiOverlay,
        systemNameOf: FV.systemNameOf, readNames: typeof deps.readCharacterNames === "function"
          ? deps.readCharacterNames : null, rng, isAlive: (id) => ships.has(id), metric });
      if (v.ok) voice = v.voice;
      else log(`mining fleet voice off - ${v.reason}:${v.detail}`);
    }
    const made = createFleetRunner({ F: MF.settings, T, hulls: MF.hulls, scene, ships, rng,
      ...(voice ? { voice } : {}),
      hooks: { call, bumpTraffic: bump, log, metric, systemOf, liveIn, playersOf, spaceOf, secClassOf, governorAdmits,
        pickName, pickSpeaker, jumpInSpec, arrivalSpec, gateNodeOf, noteJumpIn, despawnIds, fleeShips,
        ...(T.registryFleetCorp === true && view ? { crewOf } : {}),
        ...(ownerGate !== null ? { shipOwnerOf, ownerSpecOf, ownerShipOf } : {}),
        ...(typeof deps.getNpcHostility === "function" ? { getNpcHostility: deps.getNpcHostility } : {}),
        ...(typeof deps.systemMixOf === "function" ? { systemMixOf: deps.systemMixOf } : {}),
        ...Object.fromEntries(FLEET_FEED_HOOKS.filter((name) => typeof MF[name] === "function")
          .map((name) => [name, MF[name]])),
        leaveShip: (ship, now) => leave(ship, now),
        warpMember: (ship, now) => {
          releaseMotion(ship);
          return warp(ship, now);
        },
        fx: { left: () => beamFxLeft, spend: (n) => { beamFxLeft -= n; } } } });
    if (made.ok) return made.runner;
    log(`mining fleet off - ${made.reason}:${made.detail}`);
    return null;
  }

  const fleetRunner = fleetRunnerOf();

  return { ok: true, traffic: Object.freeze({ tick, stop, status, shipsIn, presentedOf, gankVictimsIn, holdForGank,
    gankHoldState, releaseGankHold }) };
}

function pilotAuditOf(shipList) {
  let pilotShips = 0;
  let maxPerSystem = 0;
  const pilots = new Set();
  const perSystem = new Map();
  for (const ship of shipList || []) {
    if (!ship) continue;
    const n = (perSystem.get(ship.systemId) || 0) + 1;
    perSystem.set(ship.systemId, n);
    if (n > maxPerSystem) maxPerSystem = n;
    if (Number.isSafeInteger(ship.pilotId)) {
      pilotShips += 1;
      pilots.add(ship.pilotId);
    }
  }
  return { pilotShips, duplicates: pilotShips - pilots.size, maxPerSystem };
}

module.exports = { createTraffic, SCENE_METHODS, AGGRO_SCENE_METHODS, RAT_AGGRO_SCENE_METHODS, pilotAuditOf };
