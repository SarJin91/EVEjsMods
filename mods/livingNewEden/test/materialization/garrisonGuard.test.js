"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createFleetRepository } = require("../../lib/fleets/fleetRepository");
const { startPlayerHunt } = require("../../lib/playerHunt");
const { startGuardPosts } = require("../../lib/guardPosts");
const idx = require("../../lib/guardPosts/posted");
const GS = require("../../lib/guardPosts/schema");
const { readGuardAnchorOf } = require("../../lib/factionPos/index");
const { guardPoint, orbitMetersOf } = require("../../lib/garrisonPatrol/guard");
const { createGarrisonStep } = require("../../lib/materialization/garrisonStep");
const { createPhysicalBudget } = require("../../lib/materialization/physicalBudget");
const { createLossTracker } = require("../../lib/materialization/lossTracker");
const { rolesOf } = require("../../lib/adapter/dangerNpc");
const { resolveConfig } = require("../_support/configCache");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START_MS = 1760000000000;
const SYS = 30001990;
const PIRATE = 500019;
const TOWER_ID = 11;
const TOWER_ITEM = 1009001;
const TOWER = Object.freeze({ itemId: TOWER_ITEM, systemId: SYS, position: { x: 3e9, y: 0, z: 4e9 },
  radiusMeters: 30000 });
const LIMITS = Object.freeze({ maxVirtualFleets: 50, maxCompositionEntries: 32, maxShipsPerFleet: 500,
  maxFleetsPerOperation: 16, maxJsonBytes: 4096, maxListLimit: 500 });
const COMP3 = Object.freeze([{ hullGroup: "cruiser", count: 3 }]);
const COMP_LOGI = Object.freeze([{ hullGroup: "cruiser", count: 3 }, { hullGroup: "logistics", count: 1 }]);
const DANGER_DIR = path.join(MOD_DIR, "..", "dangerNPC");
const LOGI_PROFILE = "lne_danger_role_logi";
const REP_MODULE = 9051;
const FAR = Object.freeze({ x: 9e11, y: 0, z: 0 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function withStore(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-gg-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  try {
    seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1,
      migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    store = opened.store;
    return fn(opened);
  } finally {
    idx.clearPosted();
    if (store) store.close("test_cleanup");
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

function fakeWorld() {
  const w = { npc: new Map(), players: [], calls: [], spawns: [], nextId: 7001, tracker: null, sceneFull: false,
    orders: new Map(), anchor: { ok: true, present: true },
    anchorHits: { ok: true, lastHitAgoMs: null, attackers: [] } };
  const vendorOrderOf = (id) => {
    const order = w.orders.get(id);
    if (!order) return {};
    const attack = order.type === "attack";
    return { vendorOrder: { attackTargetId: attack ? order.targetID : 0, weapons: true, keepLock: attack,
      allowWeapons: attack, leashMeters: 0, homeDistanceMeters: 0, beyondLeash: false } };
  };
  const setOrder = (ids, order) => {
    for (const id of ids) w.orders.set(id, order);
  };
  w.scene = {
    readPlayerShips(sys) {
      return { ok: true, ships: w.players.filter((p) => p.systemId === sys).map((p) => ({ characterId: p.characterId,
        entityId: p.entityId, position: { ...p.position }, inWarp: false, cloaked: false, capsule: false })) };
    },
    readShips(sys, ids) {
      return { ok: true, ships: ids.filter((id) => w.npc.has(id)).map((id) => ({ entityId: id,
        position: { ...w.npc.get(id).position }, inWarp: false, ...vendorOrderOf(id) })) };
    },
    readAggressors: () => ({ ok: true, aggressors: [] }),
    readAnchorPresence: () => w.anchor,
    readAnchorAttackers: () => w.anchorHits,
    attackTargets(sys, ids, targets) {
      w.calls.push(["attackTargets", [...ids], [...targets]]);
      setOrder(ids, { type: "attack", targetID: targets[0] });
      return { ok: true, failed: [] };
    },
    orbitAnchor(sys, ids, anchorId, meters) {
      w.calls.push(["orbitAnchor", [...ids], anchorId, meters]);
      setOrder(ids, { type: "orbit", targetID: anchorId });
      return { ok: true, failed: [] };
    },
  };
  w.npcSpawn = {
    resolveProfiles: (reqs) => ({ ok: true, profiles: reqs.map((r) => `p_${r.factionId}_${r.hullGroup}`) }),
    isSceneLoaded: (sys) => sys === SYS,
    admitScene: () => (w.sceneFull ? { ok: false, reason: "SCENE_NPC_BUDGET" } : { ok: true }),
    spawnShip(sys, spec) {
      w.spawns.push(spec);
      const id = w.nextId;
      w.nextId += 1;
      w.npc.set(id, { position: { ...spec.anchorDescriptor.position } });
      return { ok: true, entityId: id };
    },
    publish: (sys, ids) => ({ ok: true, published: ids.length, missing: 0 }),
    despawn(sys, ids) {
      for (const id of ids) w.npc.delete(id);
      return { ok: true, removed: ids.length, missing: 0 };
    },
  };
  w.player = (characterId) => {
    w.players = w.players.filter((p) => p.characterId !== characterId).concat([{ characterId,
      entityId: 1000000 + characterId, systemId: SYS, position: FAR }]);
  };
  w.leave = (characterId) => {
    w.players = w.players.filter((p) => p.characterId !== characterId);
  };
  w.kill = (id) => {
    w.npc.delete(id);
    w.tracker.note({ itemID: id }, { success: true });
  };
  w.count = (name) => w.calls.filter((c) => c[0] === name).length;
  return w;
}

function setup(opened, opts = {}) {
  idx.clearPosted();
  const clock = createManualClock(START_MS);
  const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
  const ids = createIdGenerator({ clock, rng: createRng(7) });
  const fleets = createFleetRepository({ journal, clock, ids, worldSeed: opened.worldSeed, limits: LIMITS });
  const c = JSON.parse(JSON.stringify(resolveConfig({ modDir: MOD_DIR, env: {} }).config));
  c.enabled = true;
  c.playerHunt = { ...c.playerHunt, enabled: false };
  c.garrisonPatrol = { ...c.garrisonPatrol, enabled: false };
  c.guardPosts = { ...c.guardPosts, enabled: true };
  const persistence = { ok: true, store: opened.store, journal, worldSeed: opened.worldSeed };
  const lines = [];
  const logger = { log: (l) => lines.push(l) };
  const ph = startPlayerHunt({ config: c, persistence, clock, getFleets: () => ({ repository: fleets }), logger });
  assert.ok(ph.ok, JSON.stringify(ph));
  const gp = startGuardPosts({ config: c, persistence, clock, getFleets: () => ({ repository: fleets }),
    setTimer: () => ({ cancel() {} }) });
  assert.ok(gp.ok, JSON.stringify(gp));
  const w = fakeWorld();
  const tracker = createLossTracker({ maxPending: 40 });
  w.tracker = tracker;
  const budget = createPhysicalBudget({ limits: { perSystem: 20, global: 40 }, clock });
  const step = createGarrisonStep({ store: opened.store, clock, npcSpawn: w.npcSpawn, budget,
    settings: c.garrisonPatrol, huntSettings: c.playerHunt, guardSettings: c.guardPosts, maxRetargetsPerPass: 64,
    getPlayerHunt: () => ph.playerHunt, getFactionKind: () => "pirate", getFleets: () => ({ repository: fleets }),
    getHuntScene: () => w.scene, getGuardPosts: () => gp.guardPosts,
    getFactionPos: () => ({ readGuardAnchor: (ref) => (ref === TOWER_ID ? { ok: true, ...TOWER }
      : { ok: false, reason: "TOWER_NOT_STANDING" }) }),
    readStanding: () => ({ ok: true, standing: -10 }), lossTracker: tracker, lossImportOn: true,
    despawnAll: (sys, list) => (list.length > 0 ? w.npcSpawn.despawn(sys, list) : null),
    admits: () => true, excludedFactionIds: [], worldSeed: opened.worldSeed, logger, ...(opts.deps || {}) });
  const tx = (fn) => {
    const r = opened.store.transaction("test", fn);
    assert.ok(r.ok, JSON.stringify(r));
    return r.value;
  };
  const presence = {
    observedSystems: () => [...new Set(w.players.map((p) => p.systemId))],
    getSystemPresence: (id) => {
      const chars = w.players.filter((p) => p.systemId === id).map((p) => ({ characterId: p.characterId,
        state: "space" }));
      return chars.length === 0 ? null : { systemId: id, space: chars.length, docked: 0, characters: chars };
    },
  };
  const env = { clock, c, w, step, gp: gp.guardPosts, lines, tx, budget };
  env.pass = (dt = 0) => {
    clock.advance(dt);
    const out = { refused: {} };
    step.stepPending(clock.now(), out);
    step.step(clock.now(), presence, out, 64);
    return out;
  };
  env.fleet = (fleetId) => tx((db) => fleets.getFleet(db, fleetId)).fleet;
  env.post = (postId) => tx((db) => db.prepare(`SELECT state, fleet_id FROM ${GS.POSTS_TABLE} WHERE post_id = ?`)
    .get(postId));
  env.rows = () => tx((db) => db.prepare("SELECT fleet_id, state, mode, end_reason FROM world_player_hunts "
    + "ORDER BY started_at").all());
  env.counters = () => step.getStatus().counters;
  env.heldPost = (key, composition = COMP3) => {
    const r = tx((db) => fleets.createFleet(db, { factionId: PIRATE, currentSystemId: SYS, homeSystemId: SYS,
      fleetRole: "garrison", composition }, key));
    assert.ok(r.ok, JSON.stringify(r));
    const opened2 = tx((db) => env.gp.openPostInTx(db, { anchorKind: GS.TOWER, anchorRef: TOWER_ID,
      factionId: PIRATE, systemId: SYS, at: clock.now(),
      spec: { template: Object.fromEntries(composition.map((c) => [c.hullGroup, c.count])) } }));
    assert.ok(opened2.ok, JSON.stringify(opened2));
    const attached = tx((db) => env.gp.attachFleetInTx(db, { postId: opened2.postId, expectedVersion: 1,
      fleetId: r.fleetId, at: clock.now() }));
    assert.ok(attached.ok, JSON.stringify(attached));
    env.gp.noteAttached(attached);
    assert.ok(env.gp.reconcile(clock.now()).ok);
    assert.strictEqual(env.post(opened2.postId).state, GS.HELD);
    return { fleetId: r.fleetId, postId: opened2.postId };
  };
  return env;
}

function guardTools(over = {}) {
  const t = { registered: [], client: "livingNewEden", minorVersion: 1, rolesOf,
    profileIndex: () => ({ ok: true, index: { [`${PIRATE}|logistics`]: { profileId: LOGI_PROFILE, fitId: "logi_fit",
      role: "logistics" } } }),
    registerFleet(spec) {
      t.registered.push(spec);
      return { ok: true, key: spec.key, alreadyRegistered: false };
    },
    updateFleet: () => ({ ok: true }),
    releaseFleet: () => ({ ok: true }),
    ...over };
  return t;
}

/** The real dangerNPC registry, planner and driver over the ships, players and vendor orders of the fake world. */
function dangerDriver(world, armorDamageOf) {
  const load = (file) => require(path.join(DANGER_DIR, file));
  const config = load("config").loadConfig({ modDir: __dirname, env: {} });
  const registry = load("lib/fleet/registry").createRegistry({ enabled: true, limits: config.limits });
  const d = { orders: [], repaired: [], logiIds: new Set() };
  const reps = [{ moduleItem: { itemID: REP_MODULE }, effectName: "shipModuleRemoteArmorRepairer",
    definition: { family: "remoteArmor" } }];
  const effects = new Map();
  const entityOf = (id) => {
    const at = world().npc.get(id) || world().players.find((p) => p.entityId === id);
    if (!at) return null;
    if (!effects.has(id)) effects.set(id, new Map());
    return { itemID: id, kind: "ship", position: { ...at.position }, radius: 50, activeModuleEffects: effects.get(id) };
  };
  const scene = { systemID: SYS, getEntityByID: entityOf, getTargetsForEntity: () => [],
    finalizeTargetLock: () => ({ success: true }),
    activateGenericModule(session, item, effectName, options) {
      effects.get(session._space.shipID).set(item.itemID, { targetID: options.targetID });
      d.repaired.push([session._space.shipID, options.targetID]);
      return { success: true };
    },
    deactivateGenericModule: () => ({ success: true }),
    getCurrentSimTimeMs: () => START_MS };
  const tools = { ready: () => ({ ok: true }), manualOrderOf: (id) => world().orders.get(id) || null,
    sceneOf: () => scene, assistanceModules: (entity) => (d.logiIds.has(entity.itemID) ? reps : []),
    assistanceRange: () => 20000, needRatio: (entity, family) => (family === "remoteArmor"
      ? armorDamageOf(entity.itemID) : 0),
    capRatio: () => 1, hpRatio: () => 1,
    issueOrder(entityId, order) {
      d.orders.push([entityId, order.type, order.targetID]);
      world().orders.set(entityId, { type: order.type, targetID: order.targetID });
      return { success: true };
    },
    wake: () => undefined };
  const driver = load("lib/driver").createDriver({ registry, planner: load("lib/fleet/planner"), tools, config });
  return Object.assign(d, { registry, passOnce: (now) => driver.passOnce(now), stats: () => driver.stats() });
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("GLV1 tower guard: a player arrival with patrols off -> one GUARD row, spawn outside the force field, "
    + "orbit order on the tower; a second arrival does not duplicate it; dangerNPC not loaded -> no roles", () => {
    withStore(driver, (opened) => {
      const env = setup(opened, { deps: { dangerNpc: { dpsFits: false,
        tools: () => ({ ok: false, reason: "NOT_LOADED" }) } } });
      const { fleetId } = env.heldPost("gg1");
      env.w.player(101);
      env.pass(0);
      assert.deepStrictEqual(env.rows().map((r) => [r.fleet_id, r.mode, r.state]), [[fleetId, "GUARD", "LIVE"]]);
      assert.strictEqual(env.fleet(fleetId).state, "MATERIALIZED");
      const spawn = env.w.spawns[0].anchorDescriptor.position;
      assert.deepStrictEqual(spawn, guardPoint(TOWER, env.c.guardPosts.orbitMarginMeters));
      assert.ok(dist(spawn, TOWER.position) >= TOWER.radiusMeters + env.c.guardPosts.orbitMarginMeters - 1e-3);
      const orbit = env.w.calls.filter((c) => c[0] === "orbitAnchor");
      assert.deepStrictEqual(orbit, [["orbitAnchor", [...env.w.npc.keys()], TOWER_ITEM,
        orbitMetersOf(TOWER, env.c.guardPosts.orbitMarginMeters)]]);
      assert.deepStrictEqual(env.w.spawns.map((s) => s.profileId), Array(3).fill(`p_${PIRATE}_cruiser`));
      assert.deepStrictEqual([env.counters().startedGuard, env.counters().guardDangerSkipped,
        env.counters().startedPatrol], [1, 1, 0]);

      env.w.player(102);
      env.pass(env.c.garrisonPatrol.scanIntervalMs);
      env.pass(env.c.garrisonPatrol.scanIntervalMs);
      assert.strictEqual(env.rows().length, 1, "second arrival: no second GUARD row");
      assert.strictEqual(env.counters().startedGuard, 1);
      assert.strictEqual(env.step.getStatus().list[0].postId > 0, true);
    });
  });

  needsDriver("GLV2 a guard ship lost in LIVE reaches the post fleet through the loss tracker; after the end the "
    + "reconcile marks the post UNDERSTRENGTH", () => {
    withStore(driver, (opened) => {
      const env = setup(opened);
      const { fleetId, postId } = env.heldPost("gg2");
      env.w.player(101);
      env.pass(0);
      const [a, b] = [...env.w.npc.keys()];
      env.w.kill(a);
      env.w.kill(b);
      env.pass(1000);
      assert.strictEqual(env.counters().lossImported, 2);
      assert.strictEqual(env.gp.reconcile(env.clock.now()).understrength, 0, "MATERIALIZED, losses not applied yet");
      env.w.leave(101);
      env.pass(1000);
      env.pass(env.c.garrisonPatrol.exitGraceMs);
      env.pass(0);
      assert.deepStrictEqual(env.rows().map((r) => [r.state, r.end_reason]), [["ENDED", "UNOBSERVED"]]);
      const f = env.fleet(fleetId);
      assert.deepStrictEqual([f.state, f.shipCount], ["IDLE", 1]);
      assert.strictEqual(env.gp.reconcile(env.clock.now()).understrength, 1);
      assert.deepStrictEqual(env.post(postId), { state: GS.UNDERSTRENGTH, fleet_id: fleetId });
    });
  });

  needsDriver("GLV3 a scene budget refusal bumps refusedBudget, logs once per post and is not retried while the "
    + "player stays; a new presence retries", () => {
    withStore(driver, (opened) => {
      const env = setup(opened);
      env.heldPost("gg3");
      env.w.sceneFull = true;
      env.w.player(101);
      env.pass(0);
      env.pass(env.c.garrisonPatrol.scanIntervalMs);
      env.pass(env.c.garrisonPatrol.scanIntervalMs);
      assert.strictEqual(env.counters().refusedBudget, 1);
      assert.strictEqual(env.lines.filter((l) => l.includes("not started - SCENE_NPC_BUDGET")).length, 1);
      env.w.sceneFull = false;
      env.pass(env.c.garrisonPatrol.scanIntervalMs);
      assert.strictEqual(env.rows().length, 0, "same presence: no retry");
      env.w.leave(101);
      env.pass(0);
      env.w.player(101);
      env.pass(0);
      assert.deepStrictEqual(env.rows().map((r) => r.mode), ["GUARD"]);
    });
  });

  needsDriver("GLV5 a hostile player inside the leash is attacked, one outside is not; a guard ship past the leash "
    + "gets one orbit order back and no new attack order until it returns", () => {
    withStore(driver, (opened) => {
      const env = setup(opened);
      env.heldPost("gg5");
      env.w.player(101);
      env.w.player(102);
      env.pass(0);
      const leash = env.c.guardPosts.leashMeters;
      const near = { x: TOWER.position.x + 50000, y: TOWER.position.y, z: TOWER.position.z };
      env.w.players.find((p) => p.characterId === 101).position = near;
      env.pass(1000);
      const ships = [...env.w.npc.keys()];
      const attacks = () => env.w.calls.filter((c) => c[0] === "attackTargets");
      assert.deepStrictEqual(attacks().map((c) => c[2][0]), [1000101, 1000101, 1000101]);
      assert.strictEqual(env.step.getStatus().list[0].phase, "ENGAGED");
      env.w.npc.get(ships[0]).position = { x: TOWER.position.x + leash + 1, y: TOWER.position.y, z: TOWER.position.z };
      env.pass(1000);
      env.pass(1000);
      const back = env.w.calls.filter((c) => c[0] === "orbitAnchor").slice(1);
      assert.deepStrictEqual(back.map((c) => c[1]), [[ships[0]]]);
      assert.strictEqual(env.counters().guardReturned, 1);
      assert.strictEqual(attacks().length, 3, "no reorder of the leashed ship");
    });
  });

  const nearTower = (dx) => ({ x: TOWER.position.x + dx, y: TOWER.position.y, z: TOWER.position.z });
  const attackedBy = (env) => env.w.calls.filter((c) => c[0] === "attackTargets").map((c) => c[2][0]);
  const moveTo = (env, characterId, position) => {
    env.w.players.find((p) => p.characterId === characterId).position = position;
  };

  needsDriver("GAG1 the tower is gone in LIVE: the guard keeps fighting the player it already had, attacks no new one, "
    + "sends no orbit order, ends once with ANCHOR_GONE when nobody is left and is not started again", () => {
    withStore(driver, (opened) => {
      const env = setup(opened);
      const { fleetId } = env.heldPost("gag1");
      env.w.player(101);
      env.pass(0);
      moveTo(env, 101, nearTower(50000));
      env.pass(1000);
      const orbits = env.w.count("orbitAnchor");
      env.w.anchor = { ok: true, present: false };
      env.w.player(102);
      moveTo(env, 102, nearTower(40000));
      env.w.npc.get([...env.w.npc.keys()][0]).position = nearTower(env.c.guardPosts.leashMeters + 1);
      env.w.orders.clear();
      env.pass(1000);
      env.pass(1000);
      assert.deepStrictEqual([env.rows()[0].state, env.w.count("orbitAnchor"), [...new Set(attackedBy(env))]],
        ["LIVE", orbits, [1000101]]);
      moveTo(env, 101, FAR);
      env.pass(1000);
      env.pass(0);
      const f = env.fleet(fleetId);
      assert.deepStrictEqual([env.rows().map((r) => [r.state, r.end_reason]), f.state, f.shipCount,
        env.counters().guardAnchorGone], [[["ENDED", "ANCHOR_GONE"]], "IDLE", 3, 1]);
      env.pass(env.c.garrisonPatrol.scanIntervalMs);
      env.pass(env.c.garrisonPatrol.scanIntervalMs);
      assert.strictEqual(env.rows().length, 1, "the same players do not bring the guard back");
    });
  });

  needsDriver("GAG2 a failed tower read keeps the guard; the fight after the tower is gone lasts at most "
    + "guardPosts.anchorGoneMaxMs", () => {
    withStore(driver, (opened) => {
      const env = setup(opened);
      env.heldPost("gag2");
      env.w.player(101);
      env.pass(0);
      for (const broken of [{ ok: false, reason: "READ_FAILED" }, { ok: false, reason: "SCENE_NOT_LOADED" }, null]) {
        env.w.anchor = broken;
        env.pass(env.c.guardPosts.anchorGoneMaxMs + 1000);
        assert.strictEqual(env.rows()[0].state, "LIVE", JSON.stringify(broken));
      }
      env.w.anchor = { ok: true, present: true };
      moveTo(env, 101, nearTower(50000));
      env.pass(1000);
      env.w.anchor = { ok: true, present: false };
      env.pass(1000);
      env.pass(env.c.guardPosts.anchorGoneMaxMs - 1);
      assert.strictEqual(env.rows()[0].state, "LIVE");
      env.pass(1);
      env.pass(0);
      assert.deepStrictEqual(env.rows().map((r) => [r.state, r.end_reason]), [["ENDED", "ANCHOR_GONE"]]);
    });
  });

  needsDriver("GAA1 a neutral player who shoots only the tower is attacked until anchorAggressionMs after the last "
    + "hit; a neutral bystander and damage done before the guard came are not", () => {
    withStore(driver, (opened) => {
      const env = setup(opened, { deps: { readStanding: () => ({ ok: true, standing: 0 }),
        getFactionKind: () => "empire" } });
      env.heldPost("gaa1");
      const hits = (lastHitAgoMs, damage) => {
        env.w.anchorHits = { ok: true, lastHitAgoMs, attackers: [{ characterId: 101, damage }] };
      };
      hits(0, 500);
      env.w.player(101);
      env.w.player(102);
      env.pass(0);
      moveTo(env, 101, nearTower(50000));
      moveTo(env, 102, nearTower(60000));
      env.pass(1000);
      env.pass(1000);
      assert.deepStrictEqual([env.rows().length, attackedBy(env)], [1, []], "old damage only");
      hits(0, 700);
      env.pass(1000);
      assert.deepStrictEqual([attackedBy(env), env.counters().guardAnchorAttacked],
        [[1000101, 1000101, 1000101], 1]);
      assert.deepStrictEqual(env.step.relationGroups().map((g) => [...g.aggressors]), [[1000101]]);
      const window = env.c.guardPosts.anchorAggressionMs;
      hits(window, 700);
      env.pass(window);
      env.pass(env.c.garrisonPatrol.reacquireGraceMs);
      assert.strictEqual(env.step.getStatus().list[0].phase, "GUARD_ORBIT");
      assert.deepStrictEqual(env.step.relationGroups().map((g) => [...g.aggressors]), [[]]);
      assert.strictEqual(attackedBy(env).length, 3);
    });
  });

  const withDanger = fs.existsSync(path.join(DANGER_DIR, "lib", "driver", "index.js")) ? needsDriver
    : (name) => skip(name, "mods/dangerNPC not present");

  withDanger("GGD1 guards registered in dangerNPC with two hostiles: its driver steers no guard ship, no order is "
    + "lost, the logistics ship orbits the tower and repairs, a ship past the leash keeps its way back", () => {
    withStore(driver, (opened) => {
      let env = null;
      let hurt = 0;
      const danger = dangerDriver(() => env.w, (id) => (id === hurt ? 0.5 : 0));
      const tools = guardTools({ registerFleet: (spec) => danger.registry.register(spec),
        updateFleet: (key, patch) => danger.registry.update(key, patch),
        releaseFleet: (key) => danger.registry.release(key) });
      env = setup(opened, { deps: { dangerNpc: { dpsFits: false, tools: () => ({ ok: true, tools }) } } });
      env.heldPost("ggd1", COMP_LOGI);
      env.w.player(101);
      env.w.player(102);
      env.pass(0);
      const logi = 7001 + env.w.spawns.findIndex((s) => s.profileId === LOGI_PROFILE);
      const cruisers = [...env.w.npc.keys()].filter((id) => id !== logi);
      assert.deepStrictEqual([logi >= 7001, cruisers.length, env.counters().guardDangerFleets], [true, 3, 1]);
      danger.logiIds.add(logi);
      hurt = cruisers[2];
      const pass = (n) => {
        for (let i = 0; i < n; i += 1) {
          danger.passOnce(env.clock.now());
          env.pass(1000);
        }
      };
      const at = (dx) => ({ x: TOWER.position.x + dx, y: TOWER.position.y, z: TOWER.position.z });
      env.w.players.forEach((p, i) => {
        p.position = at(50000 + (i * 10000));
      });
      env.pass(1000);
      pass(4);
      const attacks = () => env.w.calls.filter((c) => c[0] === "attackTargets").map((c) => [c[1][0], c[2][0]]);
      const engaged = attacks();
      assert.deepStrictEqual(engaged.map((a) => a[0]), cruisers, "one order per escort, none for logistics");
      assert.strictEqual(new Set(engaged.map((a) => a[1])).size, 2, "both hostiles are engaged");
      assert.deepStrictEqual(env.w.orders.get(logi), { type: "orbit", targetID: TOWER_ITEM });
      assert.deepStrictEqual(danger.repaired, [[logi, hurt]]);

      env.w.npc.get(cruisers[0]).position = at(env.c.guardPosts.leashMeters + 1);
      env.pass(1000);
      pass(4);
      assert.deepStrictEqual(env.w.orders.get(cruisers[0]), { type: "orbit", targetID: TOWER_ITEM });
      assert.strictEqual(attacks().length, engaged.length, "no attack order past the leash");
      assert.deepStrictEqual(danger.orders, []);
      assert.deepStrictEqual([env.counters().orderLost, env.counters().retargeted, danger.stats().driverErrors],
        [0, 0, 0]);
    });
  });

  needsDriver("GGD2 a dangerNPC API without member hold: guard ships fly their own profiles, nothing is registered, "
    + "one skip counted and one log line", () => {
    withStore(driver, (opened) => {
      const tools = guardTools({ minorVersion: 0 });
      const env = setup(opened, { deps: { dangerNpc: { dpsFits: false, tools: () => ({ ok: true, tools }) } } });
      env.heldPost("ggd2", COMP_LOGI);
      env.w.player(101);
      env.pass(0);
      assert.deepStrictEqual(env.rows().map((r) => [r.mode, r.state]), [["GUARD", "LIVE"]]);
      assert.deepStrictEqual(tools.registered, []);
      assert.ok(!env.w.spawns.some((s) => s.profileId === LOGI_PROFILE));
      assert.deepStrictEqual([env.counters().guardDangerSkipped, env.counters().guardDangerFleets], [1, 0]);
      assert.strictEqual(env.lines.filter((l) => l.includes("has no member hold")).length, 1);
    });
  });

  test("GLV4 readGuardAnchor: a standing tower in space -> item, position and force field radius; "
    + "a pending tower or one missing in space is refused", () => {
    const rows = new Map([[1, { towerId: 1, state: "ONLINE", itemId: 501, systemId: SYS, position: { x: 1, y: 2, z: 3 } }],
      [2, { towerId: 2, state: "PENDING_DEPLOY", itemId: null, systemId: SYS, position: { x: 0, y: 0, z: 0 } }],
      [3, { towerId: 3, state: "ONLINE", itemId: 503, systemId: SYS, position: { x: 0, y: 0, z: 0 } }]]);
    const store = { transaction: (name, fn) => ({ ok: true, value: fn({ inTransaction: true }) }) };
    const repository = { getById: (db, id) => ({ ok: true, tower: rows.get(id) || null }) };
    const seam = { readTower: (itemId) => (itemId === 501
      ? { ok: true, exists: true, position: { x: 10, y: 20, z: 30 }, forceFieldRadiusMeters: 25000 }
      : { ok: true, exists: false, position: null, forceFieldRadiusMeters: null }) };
    assert.deepStrictEqual(readGuardAnchorOf(store, repository, seam, 1), { ok: true, itemId: 501, systemId: SYS,
      position: { x: 10, y: 20, z: 30 }, radiusMeters: 25000 });
    assert.strictEqual(readGuardAnchorOf(store, repository, seam, 2).reason, "TOWER_NOT_STANDING");
    assert.strictEqual(readGuardAnchorOf(store, repository, seam, 3).reason, "TOWER_NOT_IN_SPACE");
  });
};
