"use strict";

const { FLEET_COUNTER_NAMES, FLEET_ORG_ORIGINS, TRAFFIC_METRICS } = require("../schema");
const { pickFleetOrg, planCrew } = require("./fleetCorp");
const { SHIP_STATE, SHIP_ROLE, MINER_LEG, pickMinerRoute, landingPointOf } = require("./plan");
const { planComposition, compositionListsOf, slotPointsOf, pickRock, nextBoostTarget } = require("./fleetPlan");
const { planBeams, applyBeams } = require("../../util/miningBeamPlan");
const { createFleetDefense } = require("./fleetDefense");
const { planEscorts, CLS } = require("./fleetDefensePlan");
const { createFleetSortie } = require("./fleetSortie");
const { createFleetHauler, HAULER_PHASE } = require("./fleetHauler");
const { planGroupFleet } = require("./fleetGroup");
const { grudgeTargetsOf } = require("./fleetGrudge");
const { spawnThresholdOf } = require("./fleetRhythm");
const { newYield, compositionOf, accrue, flushRecord } = require("./fleetYield");
const { bargeShares, pickOreType, systemOreTable, rollCarry, newBargeOre, syncGrant } = require("./fleetWreckOre");
const { createCargoBudget } = require("./cargoBudget");
const { WRECK_ORE_BY_BAND } = require("../data/fleetWreckOre");

const FLEET_SLOT = Object.freeze({ BOOST: "BOOST", BARGE: "BARGE", ESCORT: "ESCORT", HAULER: "HAULER" });
const FLEET_SCENE_METHODS = Object.freeze(["readNodes", "readPlayers", "spawnCivilian", "presentMiningBeams",
  "readBeltRocks"]);
const HOOK_NAMES = Object.freeze(["call", "bumpTraffic", "log", "metric", "systemOf", "liveIn", "playersOf",
  "spaceOf", "secClassOf", "governorAdmits", "pickName", "jumpInSpec", "arrivalSpec", "gateNodeOf", "noteJumpIn",
  "despawnIds"]);
const VOICE_METHODS = Object.freeze(["enlist", "observe", "event", "forget", "clear", "status"]);
const ORIGIN_COUNTERS = Object.freeze({ population: "corpOriginPopulation", free: "corpOriginFree",
  civilian: "corpOriginCivilian" });
const PERMILLE = 1000;
const MAX_DETAIL = 160;
const NO_SINK = "NO_SINK";
const HOUR_MS = 3600000;

function createFleetRunner(ctx) {
  const F = ctx && ctx.F;
  const T = ctx && ctx.T;
  const scene = ctx && ctx.scene;
  const ships = ctx && ctx.ships;
  const rng = ctx && ctx.rng;
  const hooks = ctx && ctx.hooks;
  if (!F || typeof F !== "object" || F.enabled !== true || !Array.isArray(F.bargeHulls)) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "miningFleet" };
  }
  if (!T || typeof T !== "object") return { ok: false, reason: "MISSING_DEPS", detail: "settings" };
  if (!(ships instanceof Map) || typeof rng !== "function" || !Array.isArray(ctx.hulls)) {
    return { ok: false, reason: "MISSING_DEPS", detail: "ships,rng,hulls" };
  }
  const absent = FLEET_SCENE_METHODS.filter((name) => !scene || typeof scene[name] !== "function");
  if (absent.length > 0) return { ok: false, reason: "MISSING_DEPS", detail: `scene.${absent.join(",")}` };
  const noHook = hooks && typeof hooks === "object" ? HOOK_NAMES.filter((name) => typeof hooks[name] !== "function")
    : HOOK_NAMES;
  const fx = hooks && hooks.fx;
  if (noHook.length > 0 || !fx || typeof fx.left !== "function" || typeof fx.spend !== "function") {
    return { ok: false, reason: "MISSING_DEPS", detail: `hooks.${noHook.length > 0 ? noHook.join(",") : "fx"}` };
  }
  const hulls = ctx.hulls;
  const call = hooks.call;
  const voice = ctx.voice && VOICE_METHODS.every((name) => typeof ctx.voice[name] === "function") ? ctx.voice : null;
  const bySpeaker = voice !== null && typeof hooks.pickSpeaker === "function";
  const byCorp = T.registryFleetCorp === true;
  const crewHook = byCorp && typeof hooks.crewOf === "function" ? hooks.crewOf : null;
  const ownerHooks = ["shipOwnerOf", "ownerSpecOf", "ownerShipOf"].every((name) => typeof hooks[name] === "function")
    ? { shipOwnerOf: hooks.shipOwnerOf, ownerSpecOf: hooks.ownerSpecOf, ownerShipOf: hooks.ownerShipOf } : null;
  const counters = Object.fromEntries(FLEET_COUNTER_NAMES.map((name) => [name, 0]));
  const fleets = new Map();
  const logged = new Set();
  let fleetSeq = 0;
  let cursor = 0;
  let passPlayers = () => null;

  function bump(name, n = 1) {
    if (n > 0 && Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += n;
  }

  function fail(kind, detail) {
    bump("failed");
    if (logged.has(kind)) return;
    logged.add(kind);
    hooks.log(`mining fleet ${kind} failed (${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}); further `
      + "failures only counted");
  }

  function addonOf(kind, make) {
    try {
      const made = make();
      if (made.ok) return made;
      hooks.log(`mining fleet ${kind} off - ${made.reason}:${made.detail}`);
    } catch (err) {
      hooks.log(`mining fleet ${kind} off - FAILED:${String((err && err.message) || err).slice(0, MAX_DETAIL)}`);
    }
    return null;
  }

  const sortieMade = F.hop ? addonOf("belt hop", () => createFleetSortie({ F, T, scene, ships, rng,
    hooks: { call, log: hooks.log, warpMember: hooks.warpMember,
      voiceEvent: (fleet, systemId, kind, now) => voiceEvent(fleet, systemId, kind, passPlayers, now),
      stopBeams: (fleet, systemId, now) => {
        stepBeams(fleet, systemId, [], passPlayers, now);
      },
      otherBelts: (fleet) => new Set([...fleets.values()].filter((f) => f !== fleet && f.systemId === fleet.systemId)
        .map((f) => f.beltId)) } })) : null;
  const sortie = sortieMade ? sortieMade.sortie : null;
  const haulerMade = F.hauler ? addonOf("hauler", () => createFleetHauler({ F, T, scene, ships, rng, hulls: ctx.hulls,
    hooks: { call, log: hooks.log, liveIn: hooks.liveIn, governorAdmits: hooks.governorAdmits, systemOf: hooks.systemOf,
      pickName: hooks.pickName, bumpTraffic: hooks.bumpTraffic, metric: hooks.metric, despawnIds: hooks.despawnIds,
      warpMember: hooks.warpMember, ...(crewHook ? { crewName } : {}), ...(ownerHooks || {}) } })) : null;
  const haulerSvc = haulerMade ? haulerMade.hauler : null;

  const activityOf = F.rhythm === true && typeof hooks.activityOf === "function" ? hooks.activityOf : null;
  const grudgeHook = F.grudge && F.escort && typeof hooks.grudgesOf === "function" ? hooks.grudgesOf : null;
  const yieldOn = Boolean(F.yield) && typeof hooks.yieldRateOf === "function" && typeof hooks.yieldGroupOf === "function";
  const oreMissing = F.wreckOre ? [
    ...["yieldRateOf", "yieldGroupOf"].filter((name) => typeof hooks[name] !== "function").map((name) => `hooks.${name}`),
    ...["fillCargo", "clearCargo"].filter((name) => typeof scene[name] !== "function").map((name) => `scene.${name}`),
  ] : [];
  const W = F.wreckOre && oreMissing.length === 0 ? F.wreckOre : null;
  const oreOn = W !== null;
  if (F.wreckOre && !oreOn) hooks.log(`mining fleet wreck ore off - MISSING_DEPS:${oreMissing.join(",")}`);
  const oreBudget = oreOn ? createCargoBudget({ windowMs: HOUR_MS, perKeyMax: W.maxM3PerSystemHour,
    globalMax: W.maxM3PerHour }) : null;
  const soloRates = new Map();
  let grudgeCache = null;

  function cachedGrudgesOf(characterId) {
    if (grudgeCache === null) return grudgeHook(characterId);
    if (!grudgeCache.has(characterId)) grudgeCache.set(characterId, grudgeHook(characterId));
    return grudgeCache.get(characterId);
  }

  function grudgeTargets(fleet) {
    const org = fleet.org;
    if (!org || !Number.isSafeInteger(org.corporationId) || org.corporationId <= 0) return [];
    const mining = fleet.bargeIds.some((id) => {
      const s = ships.get(id);
      return Boolean(s) && s.state === SHIP_STATE.MINING;
    });
    const chasing = Boolean(fleet.defense) && [...fleet.defense.engage.values()].some((e) => e && e.cls === CLS.PLAYER);
    if (!mining && !chasing) return [];
    const players = passPlayers();
    if (!Array.isArray(players) || players.length === 0) return [];
    bump("grudgeChecks");
    return grudgeTargetsOf({ players, ownerIds: new Set([org.corporationId]), grudgesOf: cachedGrudgesOf,
      center: fleet.beltPoint, meters: F.grudge.meters, maxTargets: F.escort.escortCoverTargets });
  }

  function defenseOf() {
    if (!F.escort) return null;
    try {
      const made = createFleetDefense({ F, T, scene, ships, hooks: { call, log: hooks.log,
        fleeShips: hooks.fleeShips, leaveShip: hooks.leaveShip, ...(sortie ? { retreatFleet: sortie.retreat } : {}),
        ...(typeof hooks.getNpcHostility === "function" ? { getNpcHostility: hooks.getNpcHostility } : {}),
        ...(grudgeHook ? { grudgeTargets } : {}) } });
      if (made.ok) return made.defense;
      hooks.log(`mining fleet escort off - ${made.reason}:${made.detail}`);
    } catch (err) {
      hooks.log(`mining fleet escort off - FAILED:${String((err && err.message) || err).slice(0, MAX_DETAIL)}`);
    }
    return null;
  }

  const defense = defenseOf();
  const E = defense ? F.escort : null;
  const A = F.anomaly && typeof scene.readMiningSites === "function" && typeof scene.readSiteRocks === "function"
    ? F.anomaly : null;
  if (F.anomaly && A === null) {
    hooks.log("mining fleet anomalies off - MISSING_DEPS:scene.readMiningSites,readSiteRocks");
  }

  function onSite(fleet) {
    return Boolean(fleet.site) && fleet.site.instanceId === fleet.beltId;
  }

  function countOf(n) {
    return Number.isSafeInteger(n) ? n : 0;
  }

  function playerNear(players, point) {
    const reach = A.playerClearMeters;
    return players.some((p) => {
      const at = p && p.position;
      if (!at || p.inWarp === true || ![at.x, at.y, at.z].every(Number.isFinite)) return false;
      return Math.hypot(at.x - point.x, at.y - point.y, at.z - point.z) <= reach;
    });
  }

  function siteCandidates(systemId, taken) {
    const r = call(() => scene.readMiningSites(systemId, { families: A.families, maxSites: A.maxSites,
      minRocks: A.minRocks }));
    if (!r || r.ok !== true || !Array.isArray(r.sites)) {
      if (!(r && r.reason === "SCENE_NOT_LOADED")) fail("sites", r && r.reason);
      return [];
    }
    const skipped = r.skipped || {};
    bump("anomalyOwned", countOf(skipped.owned));
    bump("anomalyMission", countOf(skipped.mission));
    bump("anomalyBare", countOf(skipped.bare));
    let sites = r.sites.filter((s) => {
      if (!s || !taken.has(s.instanceId)) return Boolean(s);
      bump("anomalyTaken");
      return false;
    });
    if (A.playerClearMeters > 0 && sites.length > 0) {
      const pr = call(() => scene.readPlayers(systemId));
      if (!pr || pr.ok !== true || !Array.isArray(pr.ships)) return [];
      sites = sites.filter((s) => {
        if (!playerNear(pr.ships, s.position)) return true;
        bump("anomalyPlayerNear");
        return false;
      });
    }
    return sites;
  }

  function fleetsIn(systemId) {
    let n = 0;
    for (const f of fleets.values()) if (f.systemId === systemId) n += 1;
    return n;
  }

  function memberOf(fleet, id) {
    const s = ships.get(id);
    return s && s.fleetId === fleet.fleetId ? s : null;
  }

  function engagedLeft(fleet) {
    for (const id of fleet.defense.engage.keys()) if (ships.has(id)) return true;
    return false;
  }

  function sweep(now) {
    for (const fleet of [...fleets.values()]) {
      const anyLeft = fleet.bargeIds.some((id) => memberOf(fleet, id))
        || (fleet.boostId !== null && memberOf(fleet, fleet.boostId))
        || (fleet.defense ? fleet.escortIds.some((id) => memberOf(fleet, id)) || engagedLeft(fleet) : false);
      if (anyLeft) continue;
      endFleet(fleet, now);
    }
  }

  function flushYield(fleet, stage, now) {
    const acc = fleet.yield;
    if (!acc || acc.sent.has(stage)) return;
    const rec = flushRecord(fleet, stage, now, hooks.secClassOf(fleet.systemId));
    acc.sent.add(stage);
    if (rec === null) {
      bump("yieldEmpty");
      return;
    }
    bump("yieldM3", rec.m3);
    if (typeof hooks.recordFleetYield !== "function") {
      bump("yieldNoSink");
      return;
    }
    const r = call(() => hooks.recordFleetYield(rec));
    if (r && r.ok === true) {
      bump("yieldRecords");
      if (r.duplicate === true) bump("yieldDuplicate");
    } else if (r && r.reason === NO_SINK) {
      bump("yieldNoSink");
    } else {
      fail("yield", r && r.reason);
      bump("yieldRefused");
    }
  }

  function stageOf(fleet) {
    return Number.isSafeInteger(fleet.stage) ? fleet.stage : 0;
  }

  function stepYield(fleet, minerIds, live, now) {
    const stage = stageOf(fleet);
    if (!fleet.yield) fleet.yield = newYield(stage, null);
    if (fleet.yield.stage !== stage) {
      flushYield(fleet, fleet.yield.stage, now);
      const sent = fleet.yield.sent;
      fleet.yield = { ...newYield(stage, now), sent };
    }
    const mined = minedRateOf(fleet, minerIds, live);
    bump("yieldUnknownHull", mined.comp.reduce((n, c) => n + (c.hullGroup === null ? c.count : 0), 0));
    accrue(fleet.yield, mined.rate, now, F.yield.maxStepMs);
    return mined;
  }

  function groupOfShip(id) {
    const s = id !== null ? ships.get(id) : null;
    const group = s && typeof s.profileId === "string" ? hooks.yieldGroupOf(s.profileId) : null;
    return typeof group === "string" && group !== "" ? group : null;
  }

  function minedRateOf(fleet, minerIds, live) {
    const boost = fleet.boostId !== null ? ships.get(fleet.boostId) : null;
    const boostSeen = fleet.boostId !== null ? live.get(fleet.boostId) : null;
    const boostMining = Boolean(boost && boost.state === SHIP_STATE.MINING && boostSeen && boostSeen.inWarp !== true);
    const comp = compositionOf(fleet, minerIds, ships, hooks.yieldGroupOf, boostMining);
    const known = comp.filter((c) => c.hullGroup !== null);
    const rate = known.length > 0 ? Number(call(() => hooks.yieldRateOf(known))) : 0;
    return { comp, known, rate: Number.isFinite(rate) ? rate : 0,
      boostGroup: boostMining ? groupOfShip(fleet.boostId) : null };
  }

  function soloOf(group) {
    if (soloRates.has(group)) return soloRates.get(group);
    const raw = call(() => hooks.yieldRateOf([{ hullGroup: group, count: 1 }]));
    if (raw !== null && typeof raw === "object") {
      fail(`solo rate ${String(raw.reason || "NO_RESULT").slice(0, MAX_DETAIL)}`, raw.detail);
      return 0;
    }
    const rate = Number(raw);
    const solo = Number.isFinite(rate) && rate > 0 ? rate : 0;
    soloRates.set(group, solo);
    return solo;
  }

  function unloadsOf(fleet) {
    return fleet.hauler && Number.isSafeInteger(fleet.hauler.cycles) ? fleet.hauler.cycles : 0;
  }

  const oreTables = new WeakMap();
  function oreTableOf(ore, systemId) {
    if (oreTables.has(ore)) return oreTables.get(ore);
    const mix = typeof hooks.systemMixOf === "function" ? call(() => hooks.systemMixOf(systemId)) : null;
    if (!mix || mix.ok !== true) return WRECK_ORE_BY_BAND;
    const table = systemOreTable(WRECK_ORE_BY_BAND, ore.band, mix);
    oreTables.set(ore, table);
    return table;
  }

  function openOreCycle(table, band, id, seedAt, cycle) {
    const b = newBargeOre(cycle, pickOreType(table, band, id, seedAt, cycle),
      rollCarry(W.permille, id, seedAt, cycle));
    b.seedAt = seedAt;
    if (b.typeId === null) {
      b.off = true;
      bump("wreckOreNoBand");
    } else if (!b.carry) {
      bump("wreckOreSkipped");
    }
    return b;
  }

  function stepWreckOre(fleet, systemId, minerIds, live, mined, now) {
    if (!fleet.ore) fleet.ore = { band: hooks.secClassOf(systemId), unloads: unloadsOf(fleet), barges: new Map() };
    const ore = fleet.ore;
    const unloads = unloadsOf(fleet);
    if (unloads > ore.unloads) {
      for (const [id, b] of ore.barges) {
        if (b.off) continue;
        if (b.sentM3 > 0 && !b.pendingClear) {
          b.pendingClear = true;
          b.clearTypeId = b.typeId;
        }
        const next = openOreCycle(oreTableOf(ore, systemId), ore.band, id, b.seedAt, b.cycle + 1);
        ore.barges.set(id, { ...next, lastAt: b.lastAt, sentM3: b.sentM3, pendingClear: b.pendingClear,
          clearTypeId: b.clearTypeId });
      }
      ore.unloads = unloads;
      bump("wreckOreUnloads");
    }
    for (const [id, b] of ore.barges) {
      if (b.off || !b.pendingClear) continue;
      const r = call(() => scene.clearCargo(systemId, id, b.clearTypeId));
      if (r && r.ok === true) {
        b.sentM3 = 0;
        b.pendingClear = false;
        b.clearTypeId = null;
        bump("wreckOreCleared");
      } else if (!(r && r.reason === "SCENE_NOT_LOADED")) {
        b.off = true;
        bump("wreckOreClearFailed");
        fail("wreck ore", r && r.reason);
      }
    }
    const inFleet = new Set(fleet.bargeIds);
    for (const id of [...ore.barges.keys()]) if (!inFleet.has(id)) ore.barges.delete(id);
    for (const id of fleet.bargeIds) {
      if (ore.barges.has(id)) continue;
      const ship = ships.get(id);
      const seedAt = ship && Number.isFinite(ship.spawnedAt) ? ship.spawnedAt : fleet.createdAt;
      ore.barges.set(id, openOreCycle(oreTableOf(ore, systemId), ore.band, id, seedAt, 0));
    }
    const m = mined || minedRateOf(fleet, minerIds, live);
    const bargeGroups = fleet.bargeIds.filter((id) => minerIds.has(id))
      .map((id) => ({ entityId: id, group: groupOfShip(id) }));
    const shares = bargeShares({ bargeGroups, fleetRate: m.rate, boostSolo: m.boostGroup ? soloOf(m.boostGroup) : 0,
      soloOf });
    for (const [id, b] of ore.barges) if (!b.off) accrue(b, shares.get(id) || 0, now, W.maxStepMs);
    for (const [id, b] of ore.barges) {
      if (!b.carry || b.off || b.pendingClear) continue;
      const g = syncGrant(b, W, oreBudget.remaining(systemId, now));
      if (g.grant <= 0) {
        if (g.cut) bump("wreckOreBudgetEmpty");
        continue;
      }
      const maxM3 = b.sentM3 + g.grant;
      const r = call(() => scene.fillCargo(systemId, id, { typeId: b.typeId, maxM3 }));
      if (r && r.ok === true) {
        oreBudget.commit(systemId, g.grant, now);
        b.sentM3 = maxM3;
        bump("wreckOreFills");
        bump("wreckOreM3", g.grant);
        if (g.cut) bump("wreckOreBudgetCut");
      } else if (!(r && r.reason === "SCENE_NOT_LOADED")) {
        b.off = true;
        bump("wreckOreRefused");
        fail("wreck ore", r && r.reason);
      }
    }
  }

  function endFleet(fleet, now) {
    if (yieldOn && fleet.yield) flushYield(fleet, fleet.yield.stage, now);
    if (haulerSvc) haulerSvc.release(fleet, now);
    if (defense && fleet.defense) defense.releaseAll(fleet);
    fleets.delete(fleet.fleetId);
    if (voice) voice.forget(fleet.fleetId);
    bump("ended");
  }

  function startSpecOf(route) {
    return route.start.kind === "station"
      ? { stationId: route.start.node.itemId, undock: true, undockRunMeters: T.undockRunMeters }
      : { gateId: route.start.node.itemId };
  }

  function abort(systemId, placed, leftover) {
    hooks.despawnIds(systemId, [...placed, ...leftover]);
    for (const id of placed) ships.delete(id);
    bump("aborted");
    return false;
  }

  function crewPlan(systemId, st, members, boost, fleetId) {
    const got = crewHook ? call(() => crewHook(systemId, st)) : null;
    if (!got || got.ok !== true || !Array.isArray(got.crew)) {
      bump("corpLegacy");
      return null;
    }
    bump("corpUnknown", got.crew.filter((c) => !c || !c.org).length);
    const escortMin = defense ? E.escortMin : 0;
    const tiers = F.owners ? F.owners.origins.map((o) => [o]) : [FLEET_ORG_ORIGINS];
    const pick = pickFleetOrg({ candidates: got.crew, tiers,
      minMembers: (boost ? 1 : 0) + F.bargesMin + escortMin, salt: (systemId ^ fleetId) >>> 0 });
    if (!pick.ok) {
      bump(pick.reason === "TOO_FEW" ? "corpShort" : "corpNoOrg");
      return { refused: true };
    }
    if (F.owners) bump(ORIGIN_COUNTERS[pick.org.origin] || "corpOriginOther");
    const plan = planCrew({ members, crew: pick.members, bargesMin: F.bargesMin, escortMin });
    if (!plan.ok) {
      bump("corpShort");
      return { refused: true };
    }
    bump("corpPicked");
    bump("corpTrimmed", plan.trimmed);
    return { members: plan.members, org: pick.org };
  }

  function crewName(fleet, systemId, st) {
    if (!fleet || !fleet.org) return null;
    const got = call(() => crewHook(systemId, st));
    if (!got || got.ok !== true || !Array.isArray(got.crew)) return null;
    const c = got.crew.find((x) => x && x.org && x.org.orgId === fleet.org.orgId);
    if (!c) return null;
    return Number.isSafeInteger(c.crewPilotId) ? { name: c.name, characterId: c.characterId, crewPilotId: c.crewPilotId }
      : { name: c.name, characterId: c.characterId };
  }

  function spawnFleet(systemId, now) {
    const room = Math.min(T.maxShipsPerSystem - hooks.liveIn(systemId), T.maxShipsGlobal - ships.size);
    const nodes = call(() => scene.readNodes(systemId));
    if (!nodes || nodes.ok !== true) {
      fail("read", nodes && nodes.reason);
      return false;
    }
    const taken = new Set([...fleets.values()].filter((f) => f.systemId === systemId).map((f) => f.beltId));
    const belts = Array.isArray(nodes.belts) ? nodes.belts : [];
    const free = belts.filter((b) => b && !taken.has(b.itemId));
    let pool = free.length > 0 ? free : belts;
    if (A !== null) {
      bump("anomalyRolls");
      if (rng() * PERMILLE < A.permille) {
        const sites = siteCandidates(systemId, taken);
        if (sites.length > 0) {
          pool = sites.map((s) => ({ itemId: s.instanceId, position: s.position, family: s.family }));
        } else {
          bump("anomalyNone");
        }
      }
    }
    const route = pickMinerRoute({ ...nodes, belts: pool }, rng, T);
    if (!route.ok) {
      bump("noRoute");
      return false;
    }
    const site = route.belt.family ? { instanceId: route.belt.itemId, family: route.belt.family } : null;
    const lists = F.bandHulls ? compositionListsOf(F, hooks.secClassOf(systemId)) : null;
    if (lists && lists.fallback) bump("bandFallback");
    const comp = planComposition({ F, hulls, room: defense ? room - E.escortMin : room, rng, lists });
    if (!comp.ok) {
      bump(comp.reason === "NO_ROOM" ? "noRoom" : "noHull");
      return false;
    }
    let escorts = [];
    if (defense) {
      const esc = planEscorts({ E, hulls, room: room - (comp.boost ? 1 : 0) - comp.barges.length, rng });
      if (!esc.ok) {
        bump(esc.reason === "NO_ROOM" ? "noRoom" : "noHull");
        return false;
      }
      escorts = esc.escorts;
    }
    const stayMs = F.stayMinMs + Math.floor(rng() * (F.stayMaxMs - F.stayMinMs + 1));
    const sp = sortie ? sortie.plan(systemId, route, stayMs) : null;
    const members = [...(comp.boost ? [{ hull: comp.boost, slot: FLEET_SLOT.BOOST }] : []),
      ...comp.barges.map((hull) => ({ hull, slot: FLEET_SLOT.BARGE })),
      ...escorts.map((hull) => ({ hull, slot: FLEET_SLOT.ESCORT }))];
    const st = hooks.systemOf(systemId, now);
    const fleetId = fleetSeq + 1;
    let org = null;
    let roster = members;
    if (byCorp) {
      const cp = crewPlan(systemId, st, members, Boolean(comp.boost), fleetId);
      if (cp && cp.refused) return false;
      if (cp) {
        roster = cp.members;
        org = cp.org;
      }
    }
    const ownerId = ownerHooks !== null && org ? ownerHooks.shipOwnerOf(org) : 0;
    const slots = slotPointsOf(route.beltPoint, roster.length, F.landingSpreadMeters);
    const startSpec = startSpecOf(route);
    const fromStation = startSpec.undock === true;
    const gateNode = hooks.gateNodeOf(nodes, startSpec);
    const placed = [];
    const leftover = [];
    let boostId = null;
    const bargeIds = [];
    const escortIds = [];
    const speakers = [];
    for (let i = 0; i < roster.length; i += 1) {
      const m = roster[i];
      let slimName = null;
      let speakerId = null;
      if (m.crew) {
        slimName = T.namesEnabled === true ? m.crew.name : null;
        speakerId = bySpeaker && slimName !== null ? m.crew.characterId : null;
      } else if (bySpeaker) {
        const sp = T.namesEnabled === true ? hooks.pickSpeaker(systemId, st) : null;
        slimName = sp && sp.name ? sp.name : null;
        speakerId = slimName !== null && Number.isSafeInteger(sp.characterId) && sp.characterId > 0
          ? sp.characterId : null;
      } else if (T.namesEnabled === true) {
        slimName = hooks.pickName(systemId, st);
      }
      const shipTypeId = fromStation && Number.isSafeInteger(m.hull.shipTypeId) && m.hull.shipTypeId > 0
        ? m.hull.shipTypeId : null;
      const spec = { profileId: m.hull.profileId, ...startSpec,
        spawnOffsetMeters: T.spawnOffsetMeters + i * F.spawnSpacingMeters, ...(slimName !== null ? { slimName } : {}),
        ...(shipTypeId !== null ? { shipTypeId } : {}), ...hooks.jumpInSpec(startSpec),
        ...hooks.arrivalSpec({ spec: startSpec, targetPoint: slots[i] }, gateNode, T.spawnOffsetMeters),
        ...(ownerId > 0 ? ownerHooks.ownerSpecOf(ownerId) : {}) };
      const r = call(() => scene.spawnCivilian(systemId, spec));
      if (!r || r.ok !== true || !Number.isSafeInteger(r.entityId) || r.entityId <= 0) {
        if (r && Array.isArray(r.leftover)) leftover.push(...r.leftover.filter((id) => Number.isSafeInteger(id)));
        fail("spawn", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
        if (m.slot === FLEET_SLOT.BOOST || (r && r.reason === "SCENE_NPC_BUDGET")) break;
        continue;
      }
      ships.set(r.entityId, { entityId: r.entityId, systemId, state: SHIP_STATE.SPAWNED, role: SHIP_ROLE.MINER,
        profileId: m.hull.profileId, startGateId: fromStation ? null : startSpec.gateId,
        startStationId: fromStation ? startSpec.stationId : null,
        target: { kind: route.exit.kind, itemId: route.exit.itemId }, targetPoint: slots[i],
        docking: Boolean(sp && sp.exitDock), idleUntil: null, slimName, spawnedAt: now, warpAt: null, arrivedAt: null,
        warpAttempts: 0, leg: MINER_LEG.BELT, beltId: route.belt.itemId, stayMs: sp ? sp.memberStayMs : stayMs,
        mineUntil: null, exitPoint: sp && sp.exitDock ? { ...sp.exitDock } : landingPointOf(slots[i], route.exit, T),
        fleetId, fleetSlot: m.slot, ...(m.crew ? { presented: org, characterId: m.crew.characterId } : {}),
        ...(m.crew && Number.isSafeInteger(m.crew.crewPilotId) ? { crewPilotId: m.crew.crewPilotId } : {}),
        ...(ownerId > 0 ? ownerHooks.ownerShipOf(r, ownerId) : {}) });
      placed.push(r.entityId);
      if (speakerId !== null) speakers.push({ entityId: r.entityId, characterId: speakerId });
      if (m.slot === FLEET_SLOT.BOOST) boostId = r.entityId;
      else if (m.slot === FLEET_SLOT.ESCORT) escortIds.push(r.entityId);
      else bargeIds.push(r.entityId);
      hooks.bumpTraffic("spawned");
      hooks.metric("count", TRAFFIC_METRICS.spawned, 1);
      hooks.noteJumpIn(r, spec);
    }
    if ((comp.boost && boostId === null) || bargeIds.length < F.bargesMin
      || (defense && escortIds.length < E.escortMin)) return abort(systemId, placed, leftover);
    fleetSeq = fleetId;
    const fleet = { fleetId, systemId, beltId: route.belt.itemId, beltPoint: route.beltPoint, stayMs,
      leaveAt: null, boostId, bargeIds, rocks: new Map(), rockSet: null, boost: { targetId: null, nextAt: 0 },
      beams: null, createdAt: now, ...(defense ? { escortIds, defense: null } : {}), ...(byCorp ? { org } : {}),
      ...(site ? { site } : {}) };
    if (defense) {
      defense.init(fleet);
      defense.noteSpawned(escortIds.length);
    }
    if (sp) sortie.init(fleet, route, sp);
    fleets.set(fleetId, fleet);
    if (haulerSvc) haulerSvc.plan(fleet, nodes, now);
    if (voice) voice.enlist(fleetId, speakers);
    bump("spawned");
    bump("ships", placed.length);
    if (site) bump("anomalyFleets");
    return true;
  }

  function planGroup(systemId, input) {
    if (fleets.size >= F.maxGlobal || fleetsIn(systemId) >= F.maxPerSystem) {
      bump("groupFull");
      return { ok: false, reason: "FULL" };
    }
    const leader = input && input.leader;
    if (!leader || !leader.beltPoint) return { ok: false, reason: "LEADER_NO_SLOT" };
    const plan = planGroupFleet({ leader, members: Array.isArray(input.members) ? input.members : [], rows: hulls,
      escort: defense ? { max: E.escortMax } : null, bargesMin: F.bargesMin, room: input.room });
    if (!plan.ok) return { ok: false, reason: plan.reason };
    const points = slotPointsOf(leader.beltPoint, 1 + plan.members.length, F.landingSpreadMeters).slice(1);
    return { ok: true, plan: { ...plan, points } };
  }

  function adoptGroup(systemId, now, input) {
    const leaderShip = input && input.leaderShip;
    const entries = [...(leaderShip ? [{ ship: leaderShip, slot: input.leaderSlot }] : []),
      ...(Array.isArray(input && input.memberShips) ? input.memberShips : [])].filter((e) => e && e.ship);
    const boost = entries.find((e) => e.slot === FLEET_SLOT.BOOST) || null;
    const barges = entries.filter((e) => e.slot === FLEET_SLOT.BARGE);
    const escorts = defense ? entries.filter((e) => e.slot === FLEET_SLOT.ESCORT) : [];
    if (!leaderShip || (input.boostPlanned === true && !boost) || barges.length < F.bargesMin) {
      bump("groupShort");
      return { ok: false, reason: "SHORT" };
    }
    const fleetId = fleetSeq + 1;
    const kept = [...(boost ? [boost] : []), ...barges, ...escorts];
    const speakers = [];
    for (const e of kept) {
      e.ship.fleetId = fleetId;
      e.ship.fleetSlot = e.slot;
      e.ship.presented = input.org;
      if (bySpeaker && e.ship.slimName && Number.isSafeInteger(e.ship.characterId) && e.ship.characterId > 0) {
        speakers.push({ entityId: e.ship.entityId, characterId: e.ship.characterId });
      }
    }
    const escortIds = escorts.map((e) => e.ship.entityId);
    const guarded = Boolean(defense) && escortIds.length > 0;
    const fleet = { fleetId, systemId, beltId: leaderShip.beltId, beltPoint: leaderShip.targetPoint,
      stayMs: leaderShip.stayMs, leaveAt: null, boostId: boost ? boost.ship.entityId : null,
      bargeIds: barges.map((e) => e.ship.entityId), rocks: new Map(), rockSet: null,
      boost: { targetId: null, nextAt: 0 }, beams: null, createdAt: now, org: input.org,
      leaderPilotId: input.leaderPilotId, source: "group", ...(guarded ? { escortIds, defense: null } : {}) };
    if (guarded) {
      defense.init(fleet);
      defense.noteSpawned(escortIds.length);
    }
    fleetSeq = fleetId;
    fleets.set(fleetId, fleet);
    if (voice) voice.enlist(fleetId, speakers);
    bump("groupAdopted");
    bump("ships", kept.length);
    return { ok: true, fleetId };
  }

  function reservedCrew(systemId) {
    const out = [];
    for (const f of fleets.values()) {
      const h = f.hauler;
      if (f.systemId !== systemId || !h || h.phase !== HAULER_PHASE.DOCKED || !Number.isSafeInteger(h.characterId)) {
        continue;
      }
      out.push({ characterId: h.characterId, crewPilotId: Number.isSafeInteger(h.crewPilotId) ? h.crewPilotId : null });
    }
    return out;
  }

  function rhythmOf(systemId, now) {
    let value = null;
    try {
      value = activityOf(systemId, now);
    } catch (_err) {
      value = null;
    }
    if (value === null || value === undefined) {
      bump("rhythmFallback");
      return null;
    }
    return value;
  }

  function spawnPass(now, presence) {
    sweep(now);
    if (!presence) return;
    if (fleets.size >= F.maxGlobal) {
      bump("globalFull");
      return;
    }
    if (!hooks.governorAdmits()) return;
    let observed = [];
    try {
      observed = presence.observedSystems().map(Number);
    } catch (_err) {
      observed = [];
    }
    const candidates = observed.filter((id) => Number.isSafeInteger(id) && id > 0 && hooks.spaceOf(presence, id) > 0
      && T.bands.includes(hooks.secClassOf(id))).sort((a, b) => a - b);
    if (candidates.length === 0) return;
    let start = candidates.findIndex((id) => id > cursor);
    if (start < 0) start = 0;
    let made = 0;
    for (let i = 0; i < candidates.length; i += 1) {
      if (made >= F.maxSpawnsPerPass || fleets.size >= F.maxGlobal) break;
      const systemId = candidates[(start + i) % candidates.length];
      const st = hooks.systemOf(systemId, now);
      if (!Number.isFinite(st.nextFleetAt)) {
        st.nextFleetAt = now + Math.floor(rng() * F.checkIntervalMs);
        continue;
      }
      if (now < st.nextFleetAt) continue;
      st.nextFleetAt = now + F.checkIntervalMs;
      cursor = systemId;
      bump("checks");
      if (fleetsIn(systemId) >= F.maxPerSystem) {
        bump("systemFull");
        continue;
      }
      const players = hooks.playersOf(systemId);
      if (!(players > 0)) continue;
      const threshold = activityOf ? spawnThresholdOf(F.spawnPermille, rhythmOf(systemId, now)) : F.spawnPermille;
      const roll = rng() * PERMILLE;
      if (roll >= threshold) {
        bump("rolledOut");
        if (roll < F.spawnPermille) bump("rhythmCut");
        continue;
      }
      if (spawnFleet(systemId, now)) made += 1;
    }
  }

  function pruneFleet(fleet) {
    const keep = (id) => {
      const s = memberOf(fleet, id);
      if (!s) return false;
      const exiting = Boolean(fleet.stages) && s.leg === MINER_LEG.EXIT;
      if (!exiting && (s.state === SHIP_STATE.MINING || !Number.isFinite(s.mineUntil))) return true;
      delete s.fleetId;
      delete s.fleetSlot;
      return false;
    };
    fleet.bargeIds = fleet.bargeIds.filter(keep);
    if (fleet.boostId !== null && !keep(fleet.boostId)) fleet.boostId = null;
    if (fleet.defense) fleet.escortIds = fleet.escortIds.filter(keep);
    const ids = new Set(fleet.bargeIds);
    for (const id of [...fleet.rocks.keys()]) if (!ids.has(id)) fleet.rocks.delete(id);
  }

  function needsRock(fleet, id, now) {
    const e = fleet.rocks.get(id);
    return !e || now >= e.swapAt || (fleet.rockSet !== null && !fleet.rockSet.has(e.rockId));
  }

  function assignRocks(fleet, systemId, miners, now) {
    if (!miners.some((m) => needsRock(fleet, m.entityId, now))) return;
    bump("rockReads");
    const site = onSite(fleet);
    const r = call(() => (site ? scene.readSiteRocks(systemId, fleet.beltId, { maxRocks: F.maxRocksRead })
      : scene.readBeltRocks(systemId, fleet.beltId, { maxRocks: F.maxRocksRead })));
    if (!r || r.ok !== true || !Array.isArray(r.rocks)) {
      if (!(r && r.reason === "SCENE_NOT_LOADED")) fail("rocks", r && r.reason);
      return;
    }
    if (site && r.rocks.length === 0) bump("anomalyEmpty");
    fleet.rockSet = new Set(r.rocks.map((rock) => rock && rock.itemId));
    for (const m of miners) {
      if (!needsRock(fleet, m.entityId, now)) continue;
      const own = fleet.rocks.get(m.entityId);
      const claimed = new Set([...fleet.rocks].filter(([id]) => id !== m.entityId).map(([, e]) => e.rockId));
      if (own) claimed.add(own.rockId);
      const rock = pickRock({ rocks: r.rocks, from: m.position, center: fleet.beltPoint, claimed,
        rangeMeters: F.rockRangeMeters, nearest: F.rockPickNearest, rng });
      if (!rock) {
        fleet.rocks.delete(m.entityId);
        bump("noRock");
        continue;
      }
      const swapMs = F.rockSwapMinMs + Math.floor(rng() * (F.rockSwapMaxMs - F.rockSwapMinMs + 1));
      fleet.rocks.set(m.entityId, { rockId: rock.itemId, swapAt: now + swapMs });
      bump("rockSwaps");
    }
  }

  function stepBeams(fleet, systemId, miners, playersOnce, now) {
    const beams = fleet.beams;
    const pending = Boolean(beams && beams.approaching && beams.approaching.size > 0);
    if (miners.length === 0 && (!beams || beams.shown.size === 0) && !pending) return null;
    const players = playersOnce();
    if (players === null) return null;
    const plan = planBeams({ now, players, state: beams, viewMeters: T.miningBeamViewMeters,
      refreshMs: T.miningBeamRefreshMs, retryMs: T.miningBeamRetryMs,
      miners: miners.map((m) => {
        const e = fleet.rocks.get(m.entityId);
        return { entityId: m.entityId, position: m.position, beltId: onSite(fleet) ? null : fleet.beltId,
          ...(e ? { rockId: e.rockId } : {}) };
      }) });
    if (plan.start.length === 0 && plan.stop.length === 0 && plan.release.length === 0) {
      fleet.beams = applyBeams(beams, plan, { ok: true, started: [] });
      return plan;
    }
    if (fx.left() <= 0 && plan.release.length === 0) {
      bump("beamBudgetCut", plan.start.length + plan.stop.length);
      return plan;
    }
    const req = { start: plan.start, stop: plan.stop, release: plan.release,
      approach: { startMeters: T.miningBeamStartMeters, followMeters: T.miningBeamApproachMeters },
      rockRangeMeters: T.miningBeamRockMeters, maxFx: Math.max(0, fx.left()) };
    const r = call(() => scene.presentMiningBeams(systemId, req));
    if (!r || r.ok !== true) {
      fail("beams", r && (r.detail ? `${r.reason} ${r.detail}` : r.reason));
      fleet.beams = applyBeams(beams, plan, r);
      return plan;
    }
    const sent = Number.isSafeInteger(r.fxSent) ? r.fxSent : 0;
    const orders = Number.isSafeInteger(r.ordersSent) ? r.ordersSent : 0;
    fx.spend(sent + orders);
    bump("beamFx", sent);
    bump("beamBudgetCut", Number.isSafeInteger(r.budgetCut) ? r.budgetCut : 0);
    const missed = new Set(Array.isArray(r.preferredMissed) ? r.preferredMissed : []);
    bump("rockMissed", missed.size);
    for (const [id, e] of [...fleet.rocks]) if (missed.has(e.rockId)) fleet.rocks.delete(id);
    fleet.beams = applyBeams(beams, plan, r);
    return plan;
  }

  function stepBoost(fleet, systemId, live, minerIds, plan, now) {
    const boost = fleet.boostId !== null ? ships.get(fleet.boostId) : null;
    const seen = boost ? live.get(fleet.boostId) : null;
    if (!boost || boost.state !== SHIP_STATE.MINING || !seen || seen.inWarp === true) return;
    const lost = fleet.boost.targetId !== null && !minerIds.has(fleet.boost.targetId);
    if (lost && minerIds.size === 0) {
      if (typeof scene.releasePatrolMotion === "function") {
        call(() => scene.releasePatrolMotion(systemId, fleet.boostId));
      }
      boost.orbiting = false;
      fleet.boost.targetId = null;
      bump("boostReleased");
      return;
    }
    if (!plan || plan.viewers.size === 0 || typeof scene.presentPatrolOrbit !== "function") return;
    if (now < fleet.boost.nextAt && !lost) return;
    const t = nextBoostTarget({ bargeIds: fleet.bargeIds, liveBargeIds: minerIds,
      currentTargetId: fleet.boost.targetId });
    if (t === null) return;
    const r = call(() => scene.presentPatrolOrbit(systemId, fleet.boostId, t,
      { meters: F.boostOrbitMeters, speedFraction: F.boostOrbitSpeedPermille / PERMILLE }));
    if (r && r.ok === true && r.orbiting === true) {
      boost.orbiting = true;
      fleet.boost.targetId = t;
      fleet.boost.nextAt = now + F.boostRepositionMs;
      bump("boostOrbits");
      return;
    }
    fleet.boost.nextAt = now + T.miningBeamRetryMs;
    bump("boostRefused");
  }

  function voiceEvent(fleet, systemId, kind, playersOnce, now, extra) {
    if (voice) voice.event(fleet, systemId, kind, playersOnce(), now, extra);
  }

  function stepFleet(fleet, systemId, live, playersOnce, now) {
    if (voice && fleet.leaveAt !== null && now >= fleet.leaveAt) voiceEvent(fleet, systemId, "LEAVE", playersOnce, now);
    pruneFleet(fleet);
    if (defense && fleet.defense) {
      try {
        defense.step(fleet, systemId, live, now, (threat) => voiceEvent(fleet, systemId, "THREAT", playersOnce, now,
          threat.characterId ? { characterId: threat.characterId } : undefined));
      } catch (err) {
        fail("escort", (err && err.message) || err);
      }
    }
    const away = Boolean(fleet.retreat);
    if (sortie && fleet.stages) {
      sortie.detachReverted(fleet, now);
      if (fleet.retreat) sortie.stepRetreat(fleet, systemId, live, now);
      else if (sortie.hopDue(fleet, now)) sortie.hop(fleet, systemId, live, now);
    }
    if (haulerSvc && fleet.hauler) haulerSvc.step(fleet, systemId, now);
    const miners = [];
    for (const id of away || fleet.retreat ? [] : fleet.bargeIds) {
      const s = ships.get(id);
      const seen = live.get(id);
      if (!s || s.state !== SHIP_STATE.MINING || !seen || !seen.position || seen.inWarp === true) continue;
      if (fleet.stages && s.beltId !== fleet.beltId) continue;
      miners.push({ entityId: id, position: seen.position });
    }
    const mined = yieldOn ? stepYield(fleet, new Set(miners.map((m) => m.entityId)), live, now) : null;
    if (oreOn) stepWreckOre(fleet, systemId, new Set(miners.map((m) => m.entityId)), live, mined, now);
    if (miners.length > 0) assignRocks(fleet, systemId, miners, now);
    const plan = stepBeams(fleet, systemId, miners, playersOnce, now);
    stepBoost(fleet, systemId, live, new Set(miners.map((m) => m.entityId)), plan, now);
    if (voice && miners.length > 0 && (fleet.leaveAt === null || now < fleet.leaveAt)) {
      voice.observe(fleet, systemId, playersOnce(), now);
    }
    const beams = fleet.beams;
    const quiet = !beams || (beams.shown.size === 0 && beams.approaching.size === 0);
    const guarded = Boolean(fleet.defense) && (fleet.escortIds.length > 0 || engagedLeft(fleet));
    if (fleet.bargeIds.length === 0 && fleet.boostId === null && quiet && !guarded) endFleet(fleet, now);
  }

  function stepSystem(systemId, _list, live, now) {
    const own = [...fleets.values()].filter((f) => f.systemId === systemId);
    if (own.length === 0) return;
    let players;
    const playersOnce = () => {
      if (players !== undefined) return players;
      const r = call(() => scene.readPlayers(systemId));
      if (r && r.ok === true && Array.isArray(r.ships)) {
        players = r.ships.map((p) => ({ characterId: p && p.characterId, position: (p && p.position) || null,
          inWarp: Boolean(p && p.inWarp === true), cloaked: Boolean(p && p.cloaked === true),
          entityId: p && Number.isSafeInteger(p.entityId) ? p.entityId : null, capsule: Boolean(p && p.capsule === true) }));
      } else {
        players = null;
        if (!(r && r.reason === "SCENE_NOT_LOADED")) fail("read", r && r.reason);
      }
      return players;
    };
    passPlayers = playersOnce;
    if (grudgeHook) grudgeCache = new Map();
    try {
      for (const fleet of own) {
        try {
          stepFleet(fleet, systemId, live instanceof Map ? live : new Map(), playersOnce, now);
        } catch (err) {
          fail("step", (err && err.message) || err);
        }
      }
    } finally {
      passPlayers = () => null;
      grudgeCache = null;
    }
  }

  function mineUntilOf(ship, now) {
    const fleet = ship && fleets.get(ship.fleetId);
    if (ship && ship.fleetSlot === FLEET_SLOT.HAULER && F.hauler) {
      if (!fleet) return now;
      const h = fleet.hauler;
      if (h && !Number.isFinite(h.cycleEndAt)) h.cycleEndAt = now + F.hauler.haulerCycleMs;
      const cycleEnd = h ? h.cycleEndAt : now + F.hauler.haulerCycleMs;
      return fleet.leaveAt !== null ? Math.min(cycleEnd, fleet.leaveAt) : cycleEnd;
    }
    if (!fleet) return now + ship.stayMs;
    if (sortie && fleet.stages) return sortie.mineUntilFor(fleet, ship, now);
    if (fleet.leaveAt === null) fleet.leaveAt = now + fleet.stayMs;
    return fleet.leaveAt;
  }

  function clear() {
    if (yieldOn) {
      let dropped = 0;
      for (const f of fleets.values()) if (f.yield && f.yield.milli > 0 && !f.yield.sent.has(f.yield.stage)) dropped += 1;
      bump("yieldDropped", dropped);
    }
    if (haulerSvc) for (const f of fleets.values()) haulerSvc.release(f);
    if (defense) for (const f of fleets.values()) defense.releaseAll(f);
    fleets.clear();
    if (voice) voice.clear();
  }

  function controlOf(ship) {
    const fleet = defense && ship && ship.fleetId ? fleets.get(ship.fleetId) : null;
    return fleet ? defense.controlOf(fleet, ship) : "none";
  }

  function status() {
    let members = 0;
    for (const f of fleets.values()) {
      members += f.bargeIds.length + (f.boostId !== null ? 1 : 0) + (f.defense ? f.escortIds.length : 0);
    }
    return Object.freeze({ fleets: fleets.size, ships: members, counters: Object.freeze({ ...counters }),
      ...(voice ? { voice: voice.status() } : {}), ...(defense ? { escort: defense.status(fleets.values()) } : {}),
      ...(sortie ? { hop: sortie.status() } : {}), ...(haulerSvc ? { hauler: haulerSvc.status(fleets.values()) } : {}),
      ...(oreOn ? { wreckOre: oreBudget.snapshot() } : {}) });
  }

  function orgOf(fleetId) {
    const fleet = fleets.get(fleetId);
    return fleet && fleet.org ? fleet.org : null;
  }

  return { ok: true, runner: Object.freeze({ spawnPass, stepSystem, mineUntilOf, clear, status, controlOf, orgOf,
    noteFailure: fail, planGroup, adoptGroup, reservedCrew }) };
}

module.exports = { createFleetRunner, FLEET_SLOT, FLEET_SCENE_METHODS };
