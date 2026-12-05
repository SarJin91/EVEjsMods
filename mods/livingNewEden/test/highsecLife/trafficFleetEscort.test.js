"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf, TRAFFIC_COUNTER_NAMES } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const seams = require("../../lib/adapter/highsecTrafficScene");
const fp = require("../../lib/adapter/factionProfiles");
const DATA = require("../../lib/adapter/data/factionLiveProfiles");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { createRng } = require("../../lib/util/rng");
const { createNpcHostilityScene } = require("../../lib/adapter/npcHostilityScene");
const { createNpcHostility } = require("../../lib/npcHostility/service");
const hostilitySchema = require("../../lib/npcHostility/schema");
const { createFleetDefense } = require("../../lib/highsecLife/traffic/fleetDefense");
const { SHIP_STATE } = require("../../lib/highsecLife/traffic/plan");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const T0 = Date.UTC(2026, 10, 28, 21, 0, 0);
const SYS = 30000144;
const BELT = 40001;
const BELT_X = 3e8;
const GATE = 50001;
const ORCA = 9001;
const B1 = 9002;
const B2 = 9003;
const E1 = 9004;
const E2 = 9005;
const RAT = 8001;
const P1 = 7001;
const P2 = 7002;
const CONCORD = 6001;

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const ESCORT_CIV = CIV.civilianDataOf({ fleetHulls: true, escortHulls: true });
const FLEET_CIV = CIV.civilianDataOf({ fleetHulls: true });
const HULLS = ESCORT_CIV.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));
const ESCORT_KEYS = Object.keys(BASE.miningFleet).filter((k) => k.startsWith("escort"));

function T(over) {
  const r = trafficSettingsOf({ highsecLife: { traffic: { ...BASE, ...(over || {}) }, civilianHullsEnabled: true } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function F(over, dropEscortKeys) {
  const raw = { ...BASE.miningFleet, enabled: true, bargesMin: 2, bargesMax: 2, ...(over || {}) };
  if (dropEscortKeys) for (const k of ESCORT_KEYS) delete raw[k];
  const r = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: raw } } }, ESCORT_CIV.CIVILIAN_HULLS);
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const ESC = (over) => F({ escortEnabled: true, escortMin: 2, escortMax: 2, ...(over || {}) });

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(GATE, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
  belts: [node(BELT, BELT_X)] });

function harness(o) {
  const opts = o || {};
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const inWarp = new Set();
  const calls = [];
  const specs = [];
  const despawned = [];
  const orbits = [];
  const engaged = new Map();
  let next = 9000;
  let spawnNo = 0;
  let nodesThrow = opts.nodesThrowOnce === true;
  const note = (name, args) => calls.push([name, JSON.stringify(args)]);
  const h = { threat: null };
  const escortsOf = (ids) => ids.map((id) => ({ entityId: id, alive: alive.has(id), ours: engaged.has(id),
    orderTargetId: engaged.get(id) || 0, lastAggressorId: 0, aggressedAt: 0 }));
  const scene = {
    readNodes: (...a) => {
      note("readNodes", a);
      if (nodesThrow) {
        nodesThrow = false;
        return { ok: true, gates: NODES.gates, stations: NODES.stations, get belts() { throw new Error("boom"); } };
      }
      return { ok: true, ...NODES };
    },
    readPlayers: (...a) => {
      note("readPlayers", a);
      return { ok: true, ships: [{ characterId: 1, entityId: 1e9, position: { x: BELT_X, y: 0, z: 0 }, inWarp: false }] };
    },
    spawnCivilian: (systemId, spec) => {
      note("spawnCivilian", [systemId, spec]);
      spawnNo += 1;
      specs.push(spec);
      if (opts.failSpawn && opts.failSpawn(spawnNo, spec)) return { ok: false, reason: "SPAWN_FAILED", detail: "x" };
      next += 1;
      alive.set(next, { x: 0, y: 0, z: 0 });
      return { ok: true, entityId: next };
    },
    warpTo: (systemId, entityId, point) => {
      note("warpTo", [systemId, entityId, point]);
      alive.set(entityId, point);
      return { ok: true, warped: true };
    },
    readShips: (_id, ids) => ({ ok: true, sceneLoaded: h.unloaded !== true,
      live: ids.filter((e) => alive.has(e)).map((e) => ({ entityId: e, position: alive.get(e), inWarp: inWarp.has(e) })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (systemId, ids) => {
      note("despawn", [systemId, ids]);
      despawned.push(ids.slice());
      for (const e of ids) alive.delete(e);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listTrafficIds: () => ({ ok: true, ids: [] }),
    dockPointOf: () => ({ ok: false, reason: "NO_STATION" }),
    presentMiningBeams: (systemId, req) => {
      note("presentMiningBeams", [systemId, req]);
      const started = req.start.map((s) => ({ entityId: s.entityId, rockId: s.rockId || 700 }));
      return { ok: true, started, stopped: req.stop.length, noRock: [], skipped: [], busy: [], approaching: [],
        released: (req.release || []).slice(), fxSent: req.stop.length + started.length, ordersSent: 0, budgetCut: 0,
        refused: 0, ...(req.start.some((s) => s.rockId) ? { preferredMissed: [] } : {}) };
    },
    readBeltRocks: (...a) => {
      note("readBeltRocks", a);
      return { ok: true, rocks: [{ itemId: 701, position: { x: BELT_X + 1000, y: 0, z: 0 }, radius: 500 },
        { itemId: 702, position: { x: BELT_X - 1000, y: 0, z: 0 }, radius: 500 }] };
    },
    presentPatrolOrbit: (...a) => {
      note("presentPatrolOrbit", a);
      orbits.push(a);
      return { ok: true, orbiting: true };
    },
    releasePatrolMotion: (...a) => {
      note("releasePatrolMotion", a);
      return { ok: true, released: true };
    },
    readFleetThreats: (systemId, o2) => {
      note("readFleetThreats", [systemId, o2]);
      const base = { ok: true, hits: [], locks: [], rats: [], escorts: escortsOf(o2.escortIds),
        skipped: { concord: 0, own: 0 } };
      return h.threat ? { ...base, ...h.threat(o2, base) } : base;
    },
    orderEscortAttack: (systemId, orders, o2) => {
      note("orderEscortAttack", [systemId, orders, o2]);
      for (const ord of orders) engaged.set(ord.escortId, ord.targetId);
      return { ok: true, issued: orders.map((ord) => ({ ...ord, cls: "player" })), refused: [] };
    },
    releaseEscort: (systemId, releases) => {
      note("releaseEscort", [systemId, releases]);
      for (const r of releases) engaged.delete(r.escortId);
      return { ok: true, released: releases.map((r) => r.escortId), untouched: [], failed: [] };
    },
    ...(opts.sceneExtra || {}),
  };
  const core = opts.core || fakeCore(engaged);
  const settings = opts.settings || T({ maxShipsPerSystem: 8 });
  const fleet = opts.fleet === null ? {} : { miningFleet: { settings: opts.fleet || ESC(), hulls: HULLS,
    ...(opts.feeds || {}) } };
  const made = createTraffic({ settings, scene, clock, rng: opts.rng || (() => 0), getPresence: () => presence,
    describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => (opts.wanted === undefined ? 0 : opts.wanted),
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    getNpcHostility: () => {
      core.getterCalls += 1;
      return core;
    }, ...fleet });
  assert.ok(made.ok, JSON.stringify(made));
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  const since = (mark, name) => calls.slice(mark).filter(([n]) => n === name).map(([, a]) => JSON.parse(a));
  Object.assign(h, { traffic: made.traffic, clock, step, calls, specs, despawned, orbits, alive, inWarp, settings,
    engaged, since, core, mf: () => made.traffic.status().miningFleets,
    fleetSpecs: () => specs.filter((s) => s.profileId !== "vendor") });
  return h;
}

function fakeCore(engaged, state = "ready") {
  const ledger = new Map();
  const core = { calls: [], getterCalls: 0, drop: new Set(), state,
    getStatus: () => ({ state: core.state }),
    scan: (input) => {
      core.calls.push(["scan", input]);
      return { ok: true, hostiles: [] };
    },
    sync: (input) => {
      core.calls.push(["sync", input]);
      const out = { ok: true, engaged: [], kept: [], released: [], refused: [] };
      const listed = new Set(input.attackers.map((a) => a.entityId));
      for (const a of input.attackers) {
        const prev = ledger.get(a.entityId);
        if (a.targetId > 0 && core.drop.has(a.entityId)) {
          ledger.delete(a.entityId);
          if (engaged) engaged.delete(a.entityId);
          out.refused.push({ entityId: a.entityId, targetId: a.targetId, reason: "GONE" });
        } else if (a.targetId > 0) {
          ledger.set(a.entityId, a.targetId);
          if (engaged) engaged.set(a.entityId, a.targetId);
          (prev === a.targetId ? out.kept : out.engaged).push(a.entityId);
        } else if (prev !== undefined) {
          ledger.delete(a.entityId);
          if (engaged) engaged.delete(a.entityId);
          out.released.push(a.entityId);
        }
      }
      for (const id of [...ledger.keys()]) {
        if (listed.has(id)) continue;
        ledger.delete(id);
        if (engaged) engaged.delete(id);
        out.released.push(id);
      }
      return out;
    },
    releaseOwner: (ownerKey) => {
      core.calls.push(["releaseOwner", ownerKey]);
      const released = ledger.size;
      for (const id of ledger.keys()) if (engaged) engaged.delete(id);
      ledger.clear();
      return { ok: true, released };
    },
    named: (name) => core.calls.filter(([n]) => n === name).map(([, a]) => a) };
  return core;
}

function toBelt(h) {
  h.step(0);
  h.step(0);
  h.step(h.settings.departDelayMs);
  h.step(1);
}

function fakeGame() {
  const entities = new Map();
  const controllers = new Map();
  const sessions = new Map();
  const add = (itemID, entity, controller) => {
    entities.set(itemID, { itemID, kind: "ship", position: { x: 0, y: 0, z: 0 }, ...entity });
    if (controller) {
      controllers.set(itemID, { entityID: itemID, behaviorOverrides: {}, manualOrder: null, lastAggressorID: 0,
        lastAggressedAtMs: 0, preferredTargetID: 0, currentTargetID: 0, ...controller });
    }
  };
  const scene = {
    dynamicEntities: entities,
    sessions,
    getEntityByID: (id) => entities.get(id) || null,
    getShipEntityForSession: (s) => entities.get(s.shipID) || null,
    getTargetersForEntity: (e) => e.targeters || [],
    getSortedPendingTargetLocks: (e) => e.pending || [],
    orbitShipEntity: () => true,
  };
  const writes = { n: 0 };
  const npc = {
    getControllerByEntityID: (id) => controllers.get(id) || null,
    setBehaviorOverrides(id, o) {
      writes.n += 1;
      controllers.get(id).behaviorOverrides = { ...o };
      return { success: true };
    },
    issueManualOrder(id, order) {
      writes.n += 1;
      const c = controllers.get(id);
      if (order.type === "resume") {
        c.manualOrder = null;
      } else {
        c.manualOrder = { ...order };
        if (order.targetID) {
          c.currentTargetID = order.targetID;
          c.preferredTargetID = order.targetID;
        }
      }
      return { success: true };
    },
    wakeNpcController: () => ({ success: true }),
  };
  const mods = { "space/runtime": { scenes: new Map([[SYS, scene]]), isSolarSystemSceneLoaded: (id) => id === SYS },
    "space/npc/npcService": npc,
    "space/destiny/identity/interactionScope": { canEntitiesInteractLocally: () => true },
    "services/character/factionKillStandingRuntime": { resolveVictimFactionID: () => 0 },
    "services/character/standingRuntime": { listNpcStandings: () => [] } };
  const requireGame = (rel) => (mods[rel] ? { ok: true, exports: mods[rel] } : { ok: false, reason: "missing" });
  const seam = seams.createHighsecTrafficScene({ requireGame, getNpcSpawn: () => null, getHuntScene: () => null });
  const guard = new Set();
  const hostilityScene = createNpcHostilityScene({ requireGame, attackLock: null, dormancyGuard: {
    protect: (id) => guard.add(id), release: (id) => guard.delete(id), isProtected: (id) => guard.has(id) } });
  return { seam, hostilityScene, add, entities, controllers, sessions, writes };
}

function arena() {
  const g = fakeGame();
  g.add(101, { operatorKind: "lneTraffic" }, { operatorKind: "lneTraffic", lastAggressorID: 302,
    lastAggressedAtMs: 5 });
  g.add(102, { operatorKind: "lneTraffic", position: { x: 1000, y: 0, z: 0 } }, { operatorKind: "lneTraffic",
    lastAggressorID: 401, lastAggressedAtMs: 6 });
  g.add(201, { operatorKind: "lneTraffic" }, { operatorKind: "lneTraffic" });
  g.add(202, { operatorKind: "lneTraffic" }, { operatorKind: "lneTraffic", manualOrder: { type: "scripted",
    lnePatrol: true } });
  g.add(203, { operatorKind: "lneTraffic" }, { operatorKind: "lneTraffic",
    behaviorOverrides: { allowFriendlyNpcTargets: true, leashRangeMeters: 5 } });
  g.add(301, { session: { characterID: 501 }, pending: [{ targetID: 102 }] });
  g.sessions.set(1, { characterID: 501, shipID: 301 });
  g.add(302, { kind: "drone", controllerID: 301 });
  g.add(401, { npcEntityType: "concord" }, { operatorKind: "concord" });
  g.add(501, { nativeNpc: true, position: { x: 5000, y: 0, z: 0 } }, { operatorKind: "asteroidBeltRat" });
  g.add(502, { nativeNpc: true, position: { x: 90000, y: 0, z: 0 } }, { operatorKind: "asteroidBeltRat",
    behaviorOverrides: { allowFriendlyNpcTargets: true } });
  g.add(503, { nativeNpc: true }, { operatorKind: "asteroidBeltRat", manualOrder: { type: "attack", targetID: 9 } });
  return g;
}

const ORDER_OPTS = Object.freeze({ orbitMeters: 2500 });

module.exports = ({ test }) => {
  test("ES1 escort spawn: one pass spawns the Orca, the barges and escortMin..escortMax escorts with guard "
    + "profiles, all count to the caps; on the belt every escort orbits barge i mod n with allowAggressed; a "
    + "failed second escort aborts the whole fleet", () => {
    const h = harness();
    h.step(0);
    h.step(0);
    assert.deepStrictEqual(h.fleetSpecs().map((s) => s.profileId), ["lne_civ_orca", "lne_civ_retriever",
      "lne_civ_retriever", "lne_civ_guard_catalyst", "lne_civ_guard_catalyst"]);
    const mf = h.mf();
    assert.deepStrictEqual([mf.fleets, mf.ships, mf.escort.escorts, mf.escort.counters.spawned,
      h.traffic.status().ships], [1, 5, 2, 2, 5]);
    toBelt(h);
    const E = ESC();
    const cover = { meters: E.escort.escortOrbitMeters, speedFraction: E.escort.escortOrbitSpeedPermille / 1000,
      allowAggressed: true };
    assert.deepStrictEqual(h.orbits.filter((o) => o[1] === E1 || o[1] === E2),
      [[SYS, E1, B1, cover], [SYS, E2, B2, cover]]);
    assert.strictEqual(h.mf().escort.counters.covers, 2);

    const tight = harness({ settings: T({ maxShipsPerSystem: 4 }) });
    tight.step(0);
    tight.step(0);
    assert.deepStrictEqual([tight.mf().fleets, tight.mf().counters.noRoom, tight.fleetSpecs().length], [0, 1, 0],
      "the escorts take room from the barges");

    const failed = harness({ failSpawn: (n) => n === 5 });
    failed.step(0);
    failed.step(0);
    assert.deepStrictEqual(failed.despawned, [[ORCA, B1, B2, E1]]);
    assert.deepStrictEqual([failed.mf().fleets, failed.mf().counters.aborted, failed.traffic.status().ships],
      [0, 1, 0]);
  });

  test("ES2 player threat: a hit and a lock send each escort on one player, the barges and the Orca warp off once, "
    + "the escorts hold; the adapter reads drones as their owner, skips CONCORD and refuses it as a target", () => {
    const h = harness();
    toBelt(h);
    h.threat = () => ({ hits: [{ victimId: B1, aggressorId: P1, aggressedAt: 111, cls: "player", ratKind: null,
      characterId: 501 }], locks: [{ victimId: B2, aggressorId: P2, characterId: 502 }],
    skipped: { concord: 1, own: 0 } });
    const mark = h.calls.length;
    h.step(1);
    const orders = h.since(mark, "orderEscortAttack");
    assert.deepStrictEqual(orders, [[SYS, [{ escortId: E1, targetId: P1 }, { escortId: E2, targetId: P2 }],
      { orbitMeters: 2500 }]]);
    const warped = h.since(mark, "warpTo").map((a) => a[1]).sort();
    assert.deepStrictEqual(warped, [ORCA, B1, B2]);
    const after = h.calls.length;
    for (let i = 0; i < 4; i += 1) h.step(1000);
    assert.ok(!h.since(mark, "warpTo").some((a) => a[1] === E1 || a[1] === E2), "the escorts hold");
    assert.strictEqual(h.since(after, "orderEscortAttack").length, 0, "no second order on the same target");
    const c = h.mf().escort.counters;
    assert.deepStrictEqual([c.hits, c.locks, c.fleeOrders, c.ordered, c.concordSkipped], [1, 1, 3, 2, 5],
      "the CONCORD skip is counted per read, the hit and the lock once");
    assert.ok(!orders[0][1].some((o) => o.targetId === CONCORD));
    assert.strictEqual(h.core.calls.length, 0, "player threats never reach the hostility core");

    const g = arena();
    const read = g.seam.readFleetThreats(SYS, { memberIds: [101, 102], escortIds: [201], lockCounts: true,
      ratKinds: ["asteroidBeltRat"], ratMeters: 30000, maxThreats: 16 });
    assert.strictEqual(read.ok, true, JSON.stringify(read));
    assert.deepStrictEqual(read.hits, [{ victimId: 101, aggressorId: 301, aggressedAt: 5, cls: "player",
      ratKind: null, characterId: 501 }]);
    assert.deepStrictEqual(read.locks, [{ victimId: 102, aggressorId: 301, characterId: 501 }]);
    assert.deepStrictEqual(read.skipped, { concord: 1, own: 0 });
    assert.deepStrictEqual(read.rats.map((r) => [r.entityId, r.busy]), [[503, true], [501, false]],
      "nearest first, a rat with a foreign order is busy, the rat 90 km away is out of range");
    const ord = g.seam.orderEscortAttack(SYS, [{ escortId: 201, targetId: 301 }, { escortId: 202, targetId: 401 },
      { escortId: 203, targetId: 501 }], ORDER_OPTS);
    assert.deepStrictEqual(ord.refused, [{ escortId: 202, targetId: 401, reason: "CONCORD" },
      { escortId: 203, targetId: 501, reason: "NOT_TARGET" }]);
    assert.deepStrictEqual(ord.issued, [{ escortId: 201, targetId: 301, cls: "player" }]);
    assert.strictEqual(g.controllers.get(203).manualOrder, null, "a rat is never an adapter target");
    assert.deepStrictEqual(g.controllers.get(201).manualOrder, { type: "attack", targetID: 301, allowPodKill: false,
      allowWeapons: true, keepLock: true, orbitDistanceMeters: 2500, lneEscort: true });
    assert.deepStrictEqual(g.seam.readFleetThreats(SYS, { memberIds: [101], escortIds: [], lockCounts: true,
      ratKinds: [], ratMeters: 0, maxThreats: 16 }), { ok: false, reason: "INVALID_INPUT" });
  });

  test("ES3 belt rat: a rat in range draws the escorts without a warp-off through one sync of the fleet owner with "
    + "the whole roster; vendor facts", () => {
    const h = harness();
    toBelt(h);
    h.threat = () => ({ rats: [{ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000, busy: false }] });
    const mark = h.calls.length;
    h.step(1);
    assert.strictEqual(h.since(mark, "orderEscortAttack").length, 0, "rats never go through the escort order");
    const [sync] = h.core.named("sync");
    assert.deepStrictEqual(sync, { ownerKey: "fleet:1", systemId: SYS, attackers: [{ entityId: B1, targetId: 0 },
      { entityId: B2, targetId: 0 }, { entityId: ORCA, targetId: 0 }, { entityId: E1, targetId: RAT },
      { entityId: E2, targetId: 0 }], replaceOrders: true, counterPriority: "playerFirst", attackOrbitMeters: 2500 },
    "one escort per rat");
    assert.deepStrictEqual(h.core.named("scan"), [{ systemId: SYS, probeEntityId: E1, ids: [RAT],
      excludeIds: [B1, B2, ORCA, E1, E2] }]);
    assert.strictEqual(h.since(mark, "warpTo").length, 0, "rats in range do not make the fleet flee");
    assert.deepStrictEqual([h.mf().escort.counters.fleeOrders, h.mf().escort.counters.ordered,
      h.mf().escort.engaged], [0, 1, 1]);
    for (let i = 0; i < 3; i += 1) h.step(1000);
    assert.ok(h.core.named("sync").every((s) => s.attackers.find((a) => a.entityId === E2).targetId === 0),
      "the free escort is not sent on the rat of the other escort");
    const two = harness();
    toBelt(two);
    two.threat = () => ({ rats: [{ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000, busy: false },
      { entityId: RAT + 1, ratKind: "asteroidBeltRat", distanceMeters: 6000, busy: false }] });
    two.step(1);
    assert.deepStrictEqual(two.core.named("sync")[0].attackers.slice(3), [{ entityId: E1, targetId: RAT },
      { entityId: E2, targetId: RAT + 1 }]);

    const read = (rel2) => fs.readFileSync(path.join(SERVER_SRC, rel2), "utf8").replace(/\r\n/g, "\n");
    const loop = read("space/npc/npcBehaviorLoop.js");
    const friendly = loop.slice(loop.indexOf("function isFriendlyCombatTarget("),
      loop.indexOf("function isFriendlyCombatTarget(") + 4000);
    assert.ok(friendly.includes("allowFriendlyNpcTargets === true")
      && friendly.includes("sourceOperatorKind === targetOperatorKind"), "vendor fact: the friendly NPC pair");
    assert.ok(loop.includes("return manualOrder.allowWeapons === true;"), "vendor fact: allowWeapons wins");
    assert.ok(loop.includes("controller.lastAggressorID = normalizedAttackerEntityID;"),
      "vendor fact: every hit notes the aggressor");
    const hw = read("space/npc/npcHardwareCatalog.js");
    assert.ok(hw.indexOf("if (explicitHardwareFamily) {") >= 0
      && hw.indexOf("if (explicitHardwareFamily) {") < hw.indexOf("return HARDWARE_FAMILY_MINING_OPS;"),
    "vendor fact: an explicit hardware family wins over miningOps");
    assert.ok(read("space/runtime/scene/targeting.js").includes("getTargetersForEntity(entity"),
      "vendor fact: scene targeters");
    assert.ok(read("space/npc/beltRatRuntime.js").includes('OPERATOR_KIND = "asteroidBeltRat"'));
  });

  test("ES4 hold, max engage, a dead escort and the leave: release after escortHoldMs then the cover orbit with "
    + "allowAggressed, continuous threat ends at escortMaxEngageMs, a gone escort still returns its rats, after the "
    + "warp-off the escorts leave and the fleet ends", () => {
    const S = ESC();
    const E = S.escort;
    const h = harness({ fleet: S });
    toBelt(h);
    h.threat = () => ({ rats: [{ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000, busy: false }] });
    h.step(1);
    h.threat = null;
    const mark = h.calls.length;
    h.step(E.escortHoldMs - 1);
    assert.strictEqual(h.core.named("releaseOwner").length, 0);
    assert.strictEqual(h.core.named("sync").at(-1).attackers.find((a) => a.entityId === E1).targetId, RAT);
    h.step(1);
    assert.deepStrictEqual(h.core.named("releaseOwner"), ["fleet:1"]);
    assert.strictEqual(h.since(mark, "releaseEscort").length, 0);
    assert.strictEqual(h.mf().escort.counters.holdExpired, 1);
    const back = h.since(mark, "presentPatrolOrbit").filter((a) => a[1] === E1);
    assert.deepStrictEqual(back.map((a) => [a[2], a[3].allowAggressed]), [[B1, true]]);

    const g = arena();
    g.controllers.get(201).lastAggressedAtMs = 99;
    assert.deepStrictEqual(g.seam.presentPatrolOrbit(SYS, 201, 101, { meters: 3000, speedFraction: 0.3 }),
      { ok: true, orbiting: false, reason: "AGGRESSED" });
    assert.deepStrictEqual(g.seam.presentPatrolOrbit(SYS, 201, 101, { meters: 3000, speedFraction: 0.3,
      allowAggressed: true }), { ok: true, orbiting: true });
    assert.strictEqual(g.seam.presentPatrolOrbit(SYS, 201, 101, { meters: 3000, speedFraction: 0.3,
      allowAggressed: "yes" }).reason, "INVALID_INPUT");

    const m = harness({ fleet: S });
    toBelt(m);
    m.threat = (_o, base) => ({ rats: [{ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000,
      busy: base.escorts.some((e) => e.ours) }] });
    m.step(1);
    const steps = Math.ceil(E.escortMaxEngageMs / 30000);
    for (let i = 0; i < steps; i += 1) m.step(30000);
    assert.strictEqual(m.mf().escort.counters.maxEngage, 1, JSON.stringify(m.mf().escort.counters));
    assert.strictEqual(m.mf().escort.counters.holdExpired, 0);

    const d = harness({ fleet: S });
    toBelt(d);
    d.threat = () => ({ rats: [{ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000, busy: false }] });
    d.step(1);
    d.alive.delete(E1);
    const syncs = d.core.named("sync").length;
    d.step(1);
    d.step(1);
    assert.ok(d.core.named("sync").slice(syncs).every((s) => !s.attackers.some((a) => a.entityId === E1
      && a.targetId > 0)), "a dead escort holds no rat in the roster");
    assert.strictEqual(d.engaged.has(E1), false, "the core lets go of the rat of the dead escort");
    assert.strictEqual(d.engaged.get(E2), RAT, "the free escort takes the rat over");
    assert.deepStrictEqual([d.mf().fleets, d.mf().escort.counters.escortGone, d.mf().counters.failed], [1, 1, 0]);

    const p = harness({ fleet: S });
    toBelt(p);
    p.threat = () => ({ hits: [{ victimId: B1, aggressorId: P1, aggressedAt: 7, cls: "player", ratKind: null,
      characterId: 501 }] });
    p.step(1);
    const pm = p.calls.length;
    for (let i = 0; i < 6; i += 1) p.step(E.escortHoldMs / 4);
    const left = p.since(pm, "warpTo").map((a) => a[1]);
    assert.ok(left.includes(E1) && left.includes(E2), JSON.stringify(left));
    for (let i = 0; i < 6; i += 1) p.step(1000);
    const c = p.mf();
    assert.deepStrictEqual([c.fleets, c.counters.ended, c.escort.counters.escortsLeft], [0, 1, 2]);
  });

  test("ES5 escort off = the same scene calls and status; civilian escort hulls and rows; a thrown spawn pass counts "
    + "in the fleet failures; the Orca drops its orbit when no barge is left; config warnings", () => {
    const run = (fleet) => {
      const h = harness({ settings: T({ minerEnabled: true, minerPermille: 500, miningBeamsEnabled: true,
        maxShipsPerSystem: 8 }), fleet, wanted: 3, rng: createRng(7).nextFloat });
      for (let i = 0; i < 12; i += 1) h.step(i === 0 ? 0 : 9000);
      return h;
    };
    const off = run(F({ escortEnabled: false }));
    const bare = run(F({}, true));
    assert.deepStrictEqual(off.calls, bare.calls);
    assert.deepStrictEqual(off.traffic.status(), bare.traffic.status());
    assert.ok(!("escort" in off.mf()) && off.mf().counters.spawned >= 1, JSON.stringify(off.mf()));
    assert.ok(!off.calls.some(([n]) => n === "readFleetThreats" || n === "orderEscortAttack"));

    assert.strictEqual(CIV.civilianDataOf({}), CIV);
    assert.ok(!FLEET_CIV.CIVILIAN_HULLS.some((x) => x.key.startsWith("guard_")));
    assert.strictEqual(CIV.civilianDataOf({ fleetHulls: true, escortHulls: true }), ESCORT_CIV, "one frozen copy");
    assert.ok(CIV.civilianDataOf({ escortHulls: true }).CIVILIAN_HULLS.some((x) => x.key === "guard_brutix"));
    const rows = (civ) => fp.buildFactionProfileRows({ data: DATA, includeFactions: false, civilianRows: true,
      civilianData: civ });
    const withEscort = rows(ESCORT_CIV);
    assert.strictEqual(withEscort.ok, true);
    const guards = withEscort.rows.npcProfiles.filter((r) => r.profileID.startsWith("lne_civ_guard_"));
    assert.deepStrictEqual(guards.map((r) => [r.profileID, r.hardwareFamily, r.loadoutID]), [
      ["lne_civ_guard_catalyst", "serpentis", "serpentis_small_blaster_frigate"],
      ["lne_civ_guard_stratios", "serpentis", "serpentis_medium_blaster_cruiser"],
      ["lne_civ_guard_brutix", "serpentis", "serpentis_medium_blaster_battlecruiser"]]);
    assert.ok(guards.every((r) => r.description.includes("armed escort")));
    const plain = rows(FLEET_CIV).rows.npcProfiles;
    assert.deepStrictEqual(withEscort.rows.npcProfiles.filter((r) => !r.profileID.startsWith("lne_civ_guard_")),
      plain, "rows without hardwareFamily stay the same");
    const badGuard = { ...CIV.ESCORT_HULLS[0], hardwareFamily: "" };
    assert.deepStrictEqual(rows({ ...CIV, CIVILIAN_HULLS: [...CIV.CIVILIAN_HULLS, badGuard] }),
      { ok: false, reason: "INVALID_INPUT" });

    const thrown = harness({ fleet: F({}), nodesThrowOnce: true });
    thrown.step(0);
    thrown.step(0);
    const st = thrown.traffic.status();
    assert.strictEqual(st.miningFleets.counters.failed, 1);
    assert.deepStrictEqual(Object.keys(st.counters), [...TRAFFIC_COUNTER_NAMES]);

    const one = harness({ fleet: F({ bargesMin: 1, bargesMax: 1 }) });
    toBelt(one);
    assert.ok(one.orbits.some((o) => o[1] === ORCA && o[2] === B1));
    one.inWarp.add(B1);
    const om = one.calls.length;
    one.step(1);
    assert.ok(one.since(om, "releasePatrolMotion").some((a) => a[1] === ORCA));
    assert.strictEqual(one.mf().counters.boostReleased, 1);

    const env = (o) => resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_HIGHSEC_LIFE_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_CIVILIAN_HULLS_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ESCORT_ENABLED: "1", ...o } }).warnings.join("\n");
    assert.ok(env({}).includes("miningFleet.escortEnabled without miningFleet.enabled - no effect"));
    assert.ok(env({ EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ESCORT_MIN: "3",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ESCORT_MAX: "2" })
      .includes("invalid escort settings (escortMin>escortMax)"));
  });

  test("ES6 a whole-system despawn during an escort fight ends the fleet on the next spawn pass, releases the fleet "
    + "owner in the hostility core and frees the global slot", () => {
    const h = harness();
    toBelt(h);
    h.threat = () => ({ rats: [{ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000, busy: false }] });
    h.step(1);
    assert.strictEqual(h.mf().escort.engaged, 1);
    h.unloaded = true;
    const mark = h.calls.length;
    h.step(1);
    const mf = h.mf();
    assert.deepStrictEqual([mf.fleets, mf.counters.ended, mf.escort.engaged, h.traffic.status().ships], [0, 1, 0, 0]);
    assert.strictEqual(h.since(mark, "releaseEscort").length, 0);
    assert.deepStrictEqual(h.core.named("releaseOwner"), ["fleet:1"]);
    assert.strictEqual(mf.escort.counters.failed, 0);
  });

  test("ES7 the fleet owner on the real hostility core: the escort takes the rat kind, the flag sits on both, the "
    + "order keeps the escort orbit, a second pass writes nothing, the release restores only what was added", () => {
    const g = arena();
    const resolved = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_NPC_HOSTILITY_ENABLED: "1" } }).config;
    const s = hostilitySchema.settingsOf(resolved);
    assert.ok(s.ok, JSON.stringify(s));
    const core = createNpcHostility({ scene: g.hostilityScene, standingRows: [], friendly: () => true,
      settings: s.settings, clock: { now: () => T0 }, nowMs: () => 0 });
    const pass = (t202, t203 = 0) => {
      const ids = [...new Set([t202, t203].filter((x) => x > 0))];
      if (ids.length > 0) {
        assert.strictEqual(core.scan({ systemId: SYS, probeEntityId: 202, ids, excludeIds: [101, 202, 203] }).ok, true);
      }
      return core.sync({ ownerKey: "fleet:1", systemId: SYS, attackers: [{ entityId: 101, targetId: 0 },
        { entityId: 202, targetId: t202 }, { entityId: 203, targetId: t203 }], replaceOrders: true,
      counterPriority: "playerFirst", attackOrbitMeters: 2500 });
    };
    const esc = g.controllers.get(202);
    const rat = g.controllers.get(501);
    const first = pass(501);
    assert.deepStrictEqual([first.engaged, first.refused], [[202], []]);
    assert.deepStrictEqual([esc.operatorKind, esc.behaviorOverrides.allowFriendlyNpcTargets,
      rat.behaviorOverrides.allowFriendlyNpcTargets], ["asteroidBeltRat", true, true]);
    assert.deepStrictEqual([esc.manualOrder.type, esc.manualOrder.targetID, esc.manualOrder.orbitDistanceMeters,
      esc.manualOrder.lneHostility], ["attack", 501, 2500, true]);
    const read = g.seam.readFleetThreats(SYS, { memberIds: [101], escortIds: [202], lockCounts: false,
      ratKinds: ["asteroidBeltRat"], ratMeters: 30000, maxThreats: 16 });
    assert.deepStrictEqual(read.escorts.map((e) => [e.entityId, e.ours, e.orderTargetId]), [[202, true, 501]]);
    assert.deepStrictEqual(read.rats.find((r) => r.entityId === 501).busy, true, "the flagged rat is busy");

    const before = g.writes.n;
    assert.deepStrictEqual(pass(501).kept, [202]);
    assert.strictEqual(g.writes.n - before, 0, "the second pass writes nothing");
    assert.deepStrictEqual(pass(0).released, [202]);
    assert.deepStrictEqual([esc.operatorKind, "allowFriendlyNpcTargets" in esc.behaviorOverrides, esc.manualOrder,
      "allowFriendlyNpcTargets" in rat.behaviorOverrides], ["lneTraffic", false, null, false]);

    g.add(504, { nativeNpc: true }, { operatorKind: "asteroidBeltRat" });
    assert.deepStrictEqual(pass(0, 504).engaged, [203]);
    pass(0, 0);
    assert.deepStrictEqual(g.controllers.get(203).behaviorOverrides, { allowFriendlyNpcTargets: true,
      leashRangeMeters: 5 }, "a key the escort had before stays");
    assert.strictEqual(g.controllers.get(203).operatorKind, "lneTraffic");

    const foreign = pass(502);
    assert.deepStrictEqual(foreign.refused.map((r) => [r.entityId, r.targetId, r.reason]), [[202, 502, "FOREIGN_FLAG"]]);
  });

  test("ES8 fleet defense on a fake core: a busy rat is refused without a sync, a release by the core ends the "
    + "engagement and the escort covers in the same step, an empty roster releases the owner once", () => {
    const rig = () => {
      const owned = new Map();
      const core = fakeCore(owned);
      const calls = [];
      const env = { threat: {} };
      const scene = {
        readFleetThreats: (_sys, o) => ({ ok: true, hits: [], locks: [], rats: [], skipped: { concord: 0, own: 0 },
          escorts: o.escortIds.map((id) => ({ entityId: id, alive: true, ours: owned.has(id),
            orderTargetId: owned.get(id) || 0, lastAggressorId: 0, aggressedAt: 0 })), ...env.threat }),
        orderEscortAttack: (...a) => {
          calls.push(["order", a[1]]);
          return { ok: true, issued: [], refused: [] };
        },
        releaseEscort: (...a) => {
          calls.push(["release", a[1]]);
          return { ok: true, released: [], untouched: [], failed: [] };
        },
        presentPatrolOrbit: (_sys, id, t) => {
          calls.push(["orbit", id, t]);
          return { ok: true, orbiting: true };
        },
        releasePatrolMotion: () => ({ ok: true, released: true }),
      };
      const ships = new Map([B1, B2, ORCA, E1, E2].map((id) => [id, { entityId: id, fleetId: 1,
        state: SHIP_STATE.MINING, orbiting: false }]));
      const made = createFleetDefense({ F: ESC(), T: T(), scene, ships, hooks: { call: (fn) => fn(), log: () => {},
        fleeShips: () => 0, leaveShip: () => {}, getNpcHostility: () => core } });
      assert.ok(made.ok, JSON.stringify(made));
      const fleet = { fleetId: 1, systemId: SYS, bargeIds: [B1, B2], boostId: ORCA, escortIds: [E1, E2], hauler: null };
      made.defense.init(fleet);
      const live = new Map([...ships.keys()].map((id) => [id, { live: true, inWarp: false }]));
      let now = T0;
      const step = () => {
        now += 1000;
        made.defense.step(fleet, SYS, live, now, null);
      };
      return { core, calls, env, fleet, step, counters: () => made.defense.status([fleet]).counters };
    };
    const ratOf = (busy) => ({ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000, busy });

    const busy = rig();
    busy.env.threat = { hits: [{ victimId: B1, aggressorId: RAT, aggressedAt: 5, cls: "rat",
      ratKind: "asteroidBeltRat", characterId: null }], rats: [ratOf(true)] };
    busy.step();
    assert.deepStrictEqual([busy.counters().refusedBusy, busy.core.calls.length, busy.fleet.defense.engage.size],
      [1, 0, 0]);

    const r = rig();
    r.env.threat = { rats: [ratOf(false)] };
    r.step();
    assert.deepStrictEqual([...r.fleet.defense.engage.keys()], [E1]);
    r.core.drop.add(E1);
    const mark = r.calls.length;
    r.step();
    assert.deepStrictEqual([r.counters().targetGone, r.fleet.defense.engage.has(E1)], [1, false]);
    assert.ok(r.calls.slice(mark).some((c) => c[0] === "orbit" && c[1] === E1), "back to the cover orbit");
    r.core.drop.clear();
    r.env.threat = {};
    const calls = r.core.calls.length;
    r.step();
    assert.deepStrictEqual(r.core.calls.slice(calls).map((c) => c[0]), ["releaseOwner"]);
    r.step();
    assert.strictEqual(r.core.calls.length, calls + 1, "no core call without rats and without a synced owner");
  });

  test("ES9 without a ready core the escorts fight players only; escort off never asks for the core; config "
    + "warning", () => {
    const off = fakeCore(null, "disabled_by_config");
    const h = harness({ core: off });
    toBelt(h);
    h.threat = () => ({ rats: [{ entityId: RAT, ratKind: "asteroidBeltRat", distanceMeters: 5000, busy: false }] });
    const mark = h.calls.length;
    h.step(1);
    assert.deepStrictEqual([h.since(mark, "orderEscortAttack").length, off.calls.length, h.mf().escort.engaged],
      [0, 0, 0]);
    h.threat = () => ({ hits: [{ victimId: B1, aggressorId: P1, aggressedAt: 9, cls: "player", ratKind: null,
      characterId: 501 }] });
    h.step(1);
    assert.deepStrictEqual(h.since(mark, "orderEscortAttack")[0][1], [{ escortId: E1, targetId: P1 },
      { escortId: E2, targetId: P1 }]);
    assert.strictEqual(off.calls.length, 0);

    const noEscort = harness({ fleet: F({ escortEnabled: false }) });
    toBelt(noEscort);
    noEscort.step(1000);
    assert.strictEqual(noEscort.core.getterCalls, 0);

    const warn = "highsecLife.traffic.miningFleet.escortEnabled without npcHostility.enabled - escorts engage players "
      + "only";
    const env = (o) => resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_HIGHSEC_LIFE_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_CIVILIAN_HULLS_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ESCORT_ENABLED: "1", ...o } }).warnings;
    assert.ok(env({}).includes(warn));
    assert.ok(!env({ EVEJS_LNE_NPC_HOSTILITY_ENABLED: "1" }).includes(warn));
  });

  function npcRig(fleetOver) {
    const owned = new Map();
    const core = fakeCore(owned);
    const countering = new Set();
    const inner = core.sync;
    core.sync = (input) => {
      if (core.failSync) {
        core.calls.push(["sync", input]);
        return { ok: false, reason: "SYNC_FAILED", detail: "boom" };
      }
      const out = inner({ ...input, attackers: input.attackers.map((a) => (countering.has(a.entityId)
        ? { ...a, targetId: 0 } : a)) });
      core.calls[core.calls.length - 1][1] = input;
      const held = input.attackers.filter((a) => countering.has(a.entityId) && a.targetId > 0);
      for (const a of held) owned.set(a.entityId, a.targetId);
      return { ...out, countering: held.map((a) => a.entityId) };
    };
    const calls = [];
    const env = { threat: {}, escorts: {} };
    const scene = {
      readFleetThreats: (_sys, o) => ({ ok: true, hits: [], locks: [], rats: [], skipped: { concord: 0, own: 0 },
        escorts: o.escortIds.map((id) => ({ entityId: id, alive: true, ours: owned.has(id),
          orderTargetId: owned.get(id) || 0, lastAggressorId: 0, aggressedAt: 0, lastAggressorCls: null,
          ...(env.escorts[id] || {}) })), ...env.threat }),
      orderEscortAttack: (_sys, orders) => {
        calls.push(["order", orders]);
        for (const o of orders) owned.set(o.escortId, o.targetId);
        return { ok: true, issued: orders.map((o) => ({ ...o, cls: "player" })), refused: [] };
      },
      releaseEscort: (_sys, list) => {
        calls.push(["release", list]);
        return { ok: true, released: list.map((r) => r.escortId), untouched: [], failed: [] };
      },
      presentPatrolOrbit: () => ({ ok: true, orbiting: true }),
      releasePatrolMotion: () => ({ ok: true, released: true }),
    };
    const ships = new Map([B1, B2, ORCA, E1, E2].map((id) => [id, { entityId: id, fleetId: 1,
      state: SHIP_STATE.MINING, orbiting: false }]));
    const call = (fn) => {
      try {
        return fn();
      } catch (err) {
        return { ok: false, reason: "THREW", detail: String(err && err.message) };
      }
    };
    const made = createFleetDefense({ F: ESC(fleetOver), T: T(), scene, ships, hooks: { call, log: () => {},
      fleeShips: () => 0, leaveShip: () => {}, getNpcHostility: () => core } });
    assert.ok(made.ok, JSON.stringify(made));
    const fleet = { fleetId: 1, systemId: SYS, bargeIds: [B1, B2], boostId: ORCA, escortIds: [E1, E2], hauler: null };
    made.defense.init(fleet);
    const live = new Map([...ships.keys()].map((id) => [id, { live: true, inWarp: false }]));
    let now = T0;
    const step = () => {
      now += 1000;
      made.defense.step(fleet, SYS, live, now, null);
    };
    const rosterOf = (input) => input.attackers.filter((a) => a.targetId > 0).map((a) => [a.entityId, a.targetId]);
    return { core, calls, env, fleet, step, countering, owned, defense: made.defense,
      lastRoster: () => rosterOf(core.named("sync").at(-1)), counters: () => made.defense.status([fleet]).counters };
  }

  const npcHit = (victimId, aggressorId, aggressedAt) => ({ victimId, aggressorId, aggressedAt, cls: "npc",
    ratKind: null, characterId: null });

  test("ES10 escort NPC defense: a barge hit by an NPC draws one escort through the core, a hit escort defends "
    + "itself as a counter, flag off, retarget to a player, owner released after a failed sync, real core", () => {
    const on = npcRig({ escortNpcDefense: true });
    on.env.threat = { hits: [npcHit(B1, 601, 5)] };
    on.step();
    assert.deepStrictEqual(on.lastRoster(), [[E1, 601]]);
    assert.deepStrictEqual([on.fleet.defense.engage.get(E1).cls, on.counters().ordered], ["npc", 1]);

    const self = npcRig({ escortNpcDefense: true });
    self.env.escorts[E2] = { aggressedAt: 7, lastAggressorId: 602, lastAggressorCls: "npc" };
    self.countering.add(E2);
    self.step();
    assert.deepStrictEqual(self.lastRoster(), [[E2, 602]], "the hit escort takes its own attacker, not E1");
    assert.strictEqual(self.fleet.defense.engage.get(E2).cls, "npc");
    self.step();
    assert.deepStrictEqual([self.lastRoster(), self.fleet.defense.engage.has(E2), self.counters().targetGone],
      [[[E2, 602]], true, 0], "a held counter keeps the entry");

    const off = npcRig({ escortNpcDefense: false });
    off.env.threat = { hits: [npcHit(B1, 601, 5)] };
    off.env.escorts[E2] = { aggressedAt: 7, lastAggressorId: 602, lastAggressorCls: "npc" };
    off.step();
    assert.deepStrictEqual([off.core.calls.length, off.fleet.defense.engage.size, off.counters().hits], [0, 0, 1],
      "flag off: NPC hits never reach the core");

    const re = npcRig({ escortNpcDefense: true, escortCoverTargets: 3 });
    re.env.threat = { hits: [npcHit(B1, 601, 5), npcHit(B2, 603, 5)] };
    re.step();
    assert.deepStrictEqual(re.lastRoster(), [[E1, 601], [E2, 603]]);
    re.env.threat = { hits: [npcHit(B1, 601, 5), npcHit(B2, 603, 5), { victimId: B1, aggressorId: P1,
      aggressedAt: 9, cls: "player", ratKind: null, characterId: 501 }] };
    re.step();
    assert.strictEqual(re.counters().retarget, 1, "an escort on an NPC gives way to the player");
    assert.deepStrictEqual(re.calls.filter((c) => c[0] === "order").map((c) => c[1].map((o) => o.targetId)), [[P1]]);
    assert.deepStrictEqual(re.calls.filter((c) => c[0] === "release"), [], "a core target is not an escort release");

    const failed = npcRig({ escortNpcDefense: true });
    failed.core.failSync = true;
    failed.env.threat = { hits: [npcHit(B1, 601, 5)] };
    failed.step();
    assert.strictEqual(failed.fleet.defense.hostilitySynced, true);
    failed.defense.releaseAll(failed.fleet);
    assert.deepStrictEqual(failed.core.named("releaseOwner"), ["fleet:1"]);

    const g = arena();
    g.add(110, { nativeNpc: true, operatorKind: "lneTraffic" }, { operatorKind: "lneTraffic" });
    g.add(601, { nativeNpc: true, operatorKind: "lneAmbient" }, { operatorKind: "lneAmbient" });
    const resolved = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_NPC_HOSTILITY_ENABLED: "1",
      EVEJS_LNE_NPC_HOSTILITY_TRAFFIC_ENABLED: "1", EVEJS_LNE_NPC_HOSTILITY_ATTACKER_TARGETS_ENABLED: "1" } }).config;
    const s = hostilitySchema.settingsOf(resolved);
    assert.ok(s.ok, JSON.stringify(s));
    const real = createNpcHostility({ scene: g.hostilityScene, standingRows: [], friendly: () => true,
      settings: s.settings, clock: { now: () => T0 }, nowMs: () => 0,
      getTrafficPresented: (id) => (id === 110 ? { ok: true, found: true, factionId: 500001, relation: "MEMBER" }
        : { ok: true, found: false }) });
    assert.strictEqual(real.scan({ systemId: SYS, probeEntityId: 601, ids: [110], excludeIds: [601] }).ok, true);
    assert.deepStrictEqual(real.sync({ ownerKey: "pirates", systemId: SYS,
      attackers: [{ entityId: 601, targetId: 110 }] }).engaged, [601]);
    assert.strictEqual(real.scan({ systemId: SYS, probeEntityId: 202, ids: [601], excludeIds: [101, 202] }).ok, true);
    const escort = real.sync({ ownerKey: "fleet:1", systemId: SYS, attackers: [{ entityId: 101, targetId: 0 },
      { entityId: 202, targetId: 601 }], replaceOrders: true, counterPriority: "playerFirst", attackOrbitMeters: 2500 });
    assert.deepStrictEqual([escort.engaged, escort.refused], [[202], []]);
    const esc = g.controllers.get(202);
    const pirate = g.controllers.get(601);
    assert.deepStrictEqual([esc.operatorKind, esc.behaviorOverrides.allowFriendlyNpcTargets, pirate.operatorKind,
      pirate.behaviorOverrides.allowFriendlyNpcTargets, esc.manualOrder.targetID],
    ["lneTraffic", true, "lneTraffic", true, 601], "the escort and the pirate share the traffic kind and the flag");
  });

  test("ES11 escortNpcDefense setting and the traffic hostility warnings", () => {
    const fleet = (over) => miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: { ...BASE.miningFleet,
      enabled: true, escortEnabled: true, ...over } } } }, ESCORT_CIV.CIVILIAN_HULLS);
    const noKey = { ...BASE.miningFleet };
    delete noKey.escortNpcDefense;
    const absent = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: { ...noKey, enabled: true,
      escortEnabled: true } } } }, ESCORT_CIV.CIVILIAN_HULLS);
    assert.strictEqual(absent.settings.escort.escortNpcDefense, false);
    assert.strictEqual(fleet({ escortNpcDefense: true }).settings.escort.escortNpcDefense, true);
    assert.deepStrictEqual([fleet({ escortNpcDefense: "yes" }).settings.escort,
      fleet({ escortNpcDefense: "yes" }).settings.escortInvalid], [null, "escortNpcDefense"]);

    const W323 = "highsecLife.traffic.miningFleet.escortNpcDefense without npcHostility.trafficEnabled - no effect";
    const W324 = "npcHostility.trafficEnabled without highsecLife.traffic.registryPresent or registryFleetCorp - "
      + "traffic ships have no faction";
    const W325 = "highsecLife.traffic.miningFleet.escortNpcDefense without npcHostility.attackerTargetsEnabled - "
      + "escorts fire back only when hit";
    const W326 = "npcHostility.excludeKinds contains a registryKinds kind - those traffic ships stay excluded";
    const ALL = [W323, W324, W325, W326];
    const seen = (o) => {
      const warnings = resolveConfig({ modDir: MOD_DIR, env: o }).warnings;
      return ALL.filter((w) => warnings.includes(w));
    };
    const base = { EVEJS_LNE_HIGHSEC_LIFE_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_CIVILIAN_HULLS_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ESCORT_ENABLED: "1", EVEJS_LNE_NPC_HOSTILITY_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ESCORT_NPC_DEFENSE: "1" };
    assert.deepStrictEqual(seen({}), []);
    assert.deepStrictEqual(seen(base), [W323]);
    const traffic = { ...base, EVEJS_LNE_NPC_HOSTILITY_TRAFFIC_ENABLED: "1" };
    assert.deepStrictEqual(seen(traffic), [W324, W325]);
    assert.deepStrictEqual(seen({ ...traffic, EVEJS_LNE_NPC_HOSTILITY_EXCLUDE_KINDS: "lneTraffic,lne-duel" }),
      [W324, W325, W326]);
    assert.deepStrictEqual(seen({ ...traffic, EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_REGISTRY_PRESENT: "1",
      EVEJS_LNE_NPC_HOSTILITY_ATTACKER_TARGETS_ENABLED: "1" }), []);
  });
};

module.exports.harness = { harness, toBelt, T, F, ESC, HULLS, SYS, BELT_X, ORCA, B1, B2, E1, E2 };
