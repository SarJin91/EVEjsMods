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
const { createHuntStep, COUNTER_NAMES } = require("../../lib/materialization/huntStep");
const { createPhysicalBudget } = require("../../lib/materialization/physicalBudget");
const { createLossTracker } = require("../../lib/materialization/lossTracker");
const { resolveConfig } = require("../_support/configCache");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START_MS = 1760000000000;
const ORIGIN = 30000100;
const B = 30000101;
const A = 30000102;
const SYS = 30000103;
const NEXT = 30000104;
const HIGH = 30000105;
const PIRATE = 500019;
const CHAR = 9001;
const EDGES = [[ORIGIN, B], [B, A], [A, SYS], [SYS, NEXT], [SYS, HIGH]];
const LIMITS = Object.freeze({ maxVirtualFleets: 50, maxCompositionEntries: 32, maxShipsPerFleet: 500,
  maxFleetsPerOperation: 16, maxJsonBytes: 4096, maxListLimit: 500 });
const pos = (x) => ({ x, y: 0, z: 0 });
const FAR = pos(9e11);
const OBJECTS = Object.freeze(new Map([
  [SYS, [{ kind: "station", itemId: 60000003, position: pos(1e10) },
    { kind: "stargate", itemId: 50000034, position: pos(2e10), toSystemId: NEXT },
    { kind: "stargate", itemId: 50000032, position: pos(3e10), toSystemId: A }]],
  [NEXT, [{ kind: "planet", itemId: 40000004, position: pos(1e10) },
    { kind: "stargate", itemId: 50000043, position: pos(2e10), toSystemId: SYS }]],
]));
const SORTIE_COUNTERS = COUNTER_NAMES.filter((n) => n.startsWith("sortie"));

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function withStore(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-srt-"));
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
    if (store) store.close("test_cleanup");
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

function fakeGraph(calls) {
  const adj = new Map();
  for (const [a, b] of EDGES) {
    adj.set(a, [...(adj.get(a) || []), b]);
    adj.set(b, [...(adj.get(b) || []), a]);
  }
  const graph = {
    getNeighbors: (id) => {
      calls.push(["getNeighbors", id]);
      return adj.get(id) || null;
    },
    getSystem: (id) => (adj.has(id) ? { systemId: id, secClass: id === HIGH ? "highsec" : "nullsec" } : null),
    findRoute(from, to) {
      calls.push(["findRoute", from, to]);
      const prev = new Map([[from, null]]);
      let frontier = [from];
      while (frontier.length > 0 && !prev.has(to)) {
        const next = [];
        for (const id of frontier) {
          for (const n of adj.get(id) || []) {
            if (prev.has(n)) continue;
            prev.set(n, id);
            next.push(n);
          }
        }
        frontier = next;
      }
      if (!prev.has(to)) return { ok: false, reason: "UNREACHABLE" };
      const route = [];
      for (let at = to; at !== null; at = prev.get(at)) route.unshift(at);
      return { ok: true, route, jumps: route.length - 1 };
    },
  };
  return { getGraph: () => ({ ok: true, graph }) };
}

function fakeWorld() {
  const w = { calls: [], players: [], npc: new Map(), nextId: 7001, tracker: null };
  w.graph = fakeGraph(w.calls);
  w.scene = {
    listSystemObjects(sys, kinds) {
      w.calls.push(["listSystemObjects", sys]);
      return { ok: true, objects: (OBJECTS.get(sys) || []).filter((o) => kinds.includes(o.kind))
        .map((o) => ({ ...o, position: { ...o.position } })) };
    },
    readPlayerShips(sys) {
      return { ok: true, ships: w.players.filter((p) => p.systemId === sys && p.state === "space")
        .map((p) => ({ characterId: p.characterId, entityId: 1000000 + p.characterId, position: { ...FAR },
          signatureRadius: 100, inWarp: false, cloaked: false, capsule: false })) };
    },
    readShips(sys, ids) {
      return { ok: true, ships: ids.filter((id) => w.npc.has(id))
        .map((id) => ({ entityId: id, position: { ...w.npc.get(id).position }, inWarp: false })) };
    },
    warpShips(sys, ids, point) {
      for (const id of ids) if (w.npc.has(id)) w.npc.get(id).position = { ...point };
      return { ok: true, warped: ids.length, failed: [] };
    },
    setSearch: () => ({ ok: true, failed: [] }),
    attackTargets: () => ({ ok: true, failed: [] }),
    readAggressors: () => ({ ok: true, aggressors: [] }),
    explainShips: (sys, ids) => ({ ok: true, ships: ids.map((id) => ({ entityId: id, inScene: w.npc.has(id),
      controller: false })) }),
  };
  w.npcSpawn = {
    resolveProfiles: (reqs) => ({ ok: true, profiles: reqs.map((r) => `p_${r.factionId}_${r.hullGroup}`) }),
    isSceneLoaded: () => w.sceneOff !== true,
    spawnShip(sys, spec) {
      w.calls.push(["spawnShip", sys, spec.anchorDescriptor.kind, spec.anchorDescriptor.itemID]);
      const o = OBJECTS.get(sys).find((x) => x.itemId === spec.anchorDescriptor.itemID);
      const id = w.nextId;
      w.nextId += 1;
      w.npc.set(id, { position: { ...o.position } });
      return { ok: true, entityId: id };
    },
    publish: (sys, ids) => ({ ok: true, published: ids.length, missing: 0 }),
    despawn(sys, ids) {
      for (const id of ids) w.npc.delete(id);
      return { ok: true, removed: ids.length, missing: 0 };
    },
  };
  w.player = (systemId, characterId = CHAR) => {
    w.players = w.players.filter((p) => p.characterId !== characterId)
      .concat([{ characterId, systemId, state: "space" }]);
  };
  w.kill = (id) => {
    w.npc.delete(id);
    w.tracker.note({ itemID: id }, { success: true });
  };
  return w;
}

function setup(opened, sortie = {}, ph = {}) {
  const clock = createManualClock(START_MS);
  const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
  const ids = createIdGenerator({ clock, rng: createRng(7) });
  const fleets = createFleetRepository({ journal, clock, ids, worldSeed: opened.worldSeed, limits: LIMITS });
  const c = JSON.parse(JSON.stringify(resolveConfig({ modDir: MOD_DIR, env: {} }).config));
  c.enabled = true;
  c.modules = { ...c.modules, fleets: { ...(c.modules && c.modules.fleets), enabled: true } };
  c.playerHunt = { ...c.playerHunt, enabled: true, noticeDelayMs: 0, warpStartGraceMs: 0, ...ph,
    sortie: { ...c.playerHunt.sortie, enabled: true, ...sortie } };
  const config = c;
  const lines = [];
  const logger = { log: (l) => lines.push(l) };
  const persistence = { ok: true, store: opened.store, journal, worldSeed: opened.worldSeed };
  const w = fakeWorld();
  const travel = { planInTx(db, input) {
    w.calls.push(["planInTx", input.fleetId, input.targetSystemId]);
    return { ok: false, reason: "UNREACHABLE" };
  } };
  const startPh = () => {
    const r = startPlayerHunt({ config, persistence, clock, getFleets: () => ({ repository: fleets, travel }),
      logger });
    assert.ok(r.ok, JSON.stringify(r));
    return r.playerHunt;
  };
  const env = { clock, fleets, config, lines, w, ph: startPh(), controllerReads: 0 };
  const world = { getControllerMemo: (systemId) => {
    env.controllerReads += 1;
    return { ok: true, controllerFactionId: systemId === HIGH ? null : PIRATE };
  } };
  const makeStep = () => {
    const tracker = createLossTracker({ maxPending: 40 });
    w.tracker = tracker;
    env.step = createHuntStep({ store: opened.store, clock, npcSpawn: w.npcSpawn,
      budget: createPhysicalBudget({ limits: { perSystem: 20, global: 40 }, clock }),
      settings: config.playerHunt, maxRetargetsPerPass: 64, getPlayerHunt: () => env.ph,
      getFactionKind: (f) => (f === PIRATE ? "pirate" : null), getFleets: () => ({ repository: fleets }),
      getGraph: () => w.graph, getHuntScene: () => w.scene, getWorld: () => world,
      readStanding: () => ({ ok: true, found: true, standing: 0 }), lossTracker: tracker, lossImportOn: true,
      despawnAll: (sys, list) => (list.length > 0 ? w.npcSpawn.despawn(sys, list) : null), admits: () => true,
      excludedFactionIds: [], logger });
  };
  makeStep();
  env.restart = () => {
    env.ph.stop();
    env.ph = startPh();
    w.npc.clear();
    makeStep();
  };
  const presence = {
    observedSystems: () => [...new Set(w.players.map((p) => p.systemId))],
    getSystemPresence: (id) => {
      const chars = w.players.filter((p) => p.systemId === id).map((p) => ({ characterId: p.characterId,
        name: `Pilot ${p.characterId}`, state: p.state }));
      return { systemId: id, space: chars.filter((x) => x.state === "space").length, characters: chars };
    },
  };
  env.pass = (dt = 0) => {
    clock.advance(dt);
    const out = { refused: {}, huntsStarted: [], huntsEnded: [] };
    env.step.stepPending(clock.now(), out);
    env.step.step(clock.now(), presence, out, 64);
    return out;
  };
  env.tx = (fn) => {
    const r = opened.store.transaction("test", fn);
    assert.ok(r.ok, JSON.stringify(r));
    return r.value;
  };
  env.fleet = (fleetId) => env.tx((db) => fleets.getFleet(db, fleetId)).fleet;
  env.garrison = (key, count = 40, systemId = ORIGIN) => {
    const r = env.tx((db) => fleets.createFleet(db, { factionId: PIRATE, currentSystemId: systemId,
      homeSystemId: systemId, fleetRole: "garrison", composition: [{ hullGroup: "cruiser", count }] }, key));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    return r.fleetId;
  };
  env.rows = () => env.tx((db) => db.prepare("SELECT hunt_id, state, end_reason, system_id, members_json "
    + "FROM world_player_hunts ORDER BY started_at, hunt_id").all());
  env.counters = () => env.step.getStatus().counters;
  env.sortieCounters = () => Object.fromEntries(SORTIE_COUNTERS.map((n) => [n, env.counters()[n]])
    .filter(([, v]) => v !== 0));
  env.travel = () => config.playerHunt.sortie.musterMs + (3 * config.playerHunt.sortie.jumpMs);
  return env;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("SRS1 sortie: no fleet in the pirate system, a 40-ship garrison 3 jumps away -> after muster + "
    + "3 jumps a detachment of maxShips spawns at the gate toward the fleet and hunts; the end of the hunt leaves "
    + "the fleet IDLE at home with the loss imported, no pursuit and no return", () => {
    withStore(driver, (opened) => {
      const env = setup(opened, {}, { pursuitEnabled: true, pursuitRequireContact: false,
        returnHomeEnabled: true, retreatEnabled: true });
      const S = env.config.playerHunt.sortie;
      const fleetId = env.garrison("srs1");
      env.w.player(SYS);
      env.pass(1000);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1 });
      assert.deepStrictEqual(env.rows(), []);
      assert.ok(env.lines.some((l) => l.includes("sortie planned") && l.includes("jumps=3")), env.lines.join("\n"));
      env.pass(env.travel() - 1);
      assert.deepStrictEqual(env.rows(), [], "not before muster + 3 jumps");
      env.pass(1);
      const [row] = env.rows();
      assert.deepStrictEqual([row.state, row.system_id], ["LIVE", SYS]);
      assert.strictEqual(JSON.parse(row.members_json).length, Math.min(S.maxShips, 40 - S.keepShipsMin));
      const spawns = env.w.calls.filter((x) => x[0] === "spawnShip");
      assert.strictEqual(spawns.length, S.maxShips);
      assert.ok(spawns.every((x) => x[1] === SYS && x[2] === "stargate" && x[3] === 50000032), JSON.stringify(spawns));
      const fleet = env.fleet(fleetId);
      assert.deepStrictEqual([fleet.state, fleet.currentSystemId], ["MATERIALIZED", ORIGIN]);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1, sortieSpawned: 1 });

      env.w.kill([...env.w.npc.keys()][0]);
      env.w.player(NEXT);
      for (let i = 0; i < 12 && env.rows()[0].state !== "ENDED"; i += 1) env.pass(15000);
      const [ended] = env.rows();
      assert.deepStrictEqual([ended.state, ended.end_reason], ["ENDED", "TARGET_GONE"], env.lines.join("\n"));
      assert.deepStrictEqual([env.lines.filter((l) => l.includes(" return ")),
        env.w.calls.filter((x) => x[0] === "planInTx")], [[], []]);
      const after = env.fleet(fleetId);
      assert.deepStrictEqual([after.state, after.currentSystemId, after.shipCount, after.operationId],
        ["IDLE", ORIGIN, 39, null]);
      const c = env.counters();
      assert.deepStrictEqual([c.pursuitStarted, c.returnStarted, c.lossImported], [0, 0, 1]);
      assert.deepStrictEqual(env.step.getStatus().pursuits, []);
      env.pass(env.travel());
      assert.strictEqual(env.counters().sortiePlanned, 1, "cooldown per character after the sortie");
    });
  });

  needsDriver("SRS2 retarget: the player jumps on before the arrival -> the detachment enters the new system by "
    + "the gate from the route; a jump to highsec waits the grace and lapses with nothing written", () => {
    withStore(driver, (opened) => {
      const env = setup(opened);
      env.garrison("srs2");
      env.w.player(SYS);
      env.pass(1000);
      env.w.player(NEXT);
      env.pass(env.travel());
      const [row] = env.rows();
      assert.deepStrictEqual([row.state, row.system_id], ["LIVE", NEXT]);
      assert.ok(env.w.calls.filter((x) => x[0] === "spawnShip").every((x) => x[1] === NEXT && x[3] === 50000043));
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1, sortieSpawned: 1, sortieRetargeted: 1 });
    });
    withStore(driver, (opened) => {
      const env = setup(opened);
      env.garrison("srs2-high");
      env.w.player(SYS);
      env.pass(1000);
      env.w.player(HIGH);
      env.pass(env.travel());
      env.pass(env.config.playerHunt.sortie.graceMs - 1);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1 }, "waits in the grace");
      env.pass(1);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1, sortieExpired: 1 });
      assert.deepStrictEqual(env.rows(), []);
      assert.strictEqual(env.w.calls.filter((x) => x[0] === "spawnShip").length, 0);
    });
  });

  needsDriver("SRS3 restart: a planned sortie is RAM only and vanishes; a LIVE sortie ends RESTART in the "
    + "recovery and the fleet is IDLE at home", () => {
    withStore(driver, (opened) => {
      const env = setup(opened);
      const fleetId = env.garrison("srs3-plan");
      env.w.player(SYS);
      env.pass(1000);
      env.restart();
      env.w.player(HIGH);
      env.pass(env.travel());
      assert.deepStrictEqual([env.rows(), env.sortieCounters()], [[], {}]);
      assert.strictEqual(env.fleet(fleetId).state, "IDLE");
    });
    withStore(driver, (opened) => {
      const env = setup(opened);
      const fleetId = env.garrison("srs3-live");
      env.w.player(SYS);
      env.pass(1000);
      env.pass(env.travel());
      assert.strictEqual(env.rows()[0].state, "LIVE");
      env.clock.advance(1000);
      env.restart();
      const [row] = env.rows();
      assert.deepStrictEqual([row.state, row.end_reason], ["ENDED", "RESTART"]);
      const fleet = env.fleet(fleetId);
      assert.deepStrictEqual([fleet.state, fleet.currentSystemId], ["IDLE", ORIGIN]);
    });
  });

  needsDriver("SRS4 flag off = no controller, graph or fleet reads and no sortie counter; maxPerPass, maxActive "
    + "and the cooldown per character hold", () => {
    withStore(driver, (opened) => {
      const env = setup(opened, { enabled: false });
      env.garrison("srs4-off");
      env.w.player(SYS);
      for (let i = 0; i < 3; i += 1) env.pass(env.travel());
      assert.deepStrictEqual([env.rows(), env.sortieCounters(), env.controllerReads,
        env.w.calls.filter((x) => x[0] === "findRoute").length], [[], {}, 0, 0]);
    });
    withStore(driver, (opened) => {
      const env = setup(opened, { maxActive: 1, graceMs: 0, cooldownMs: 600000 });
      env.garrison("srs4-a");
      env.garrison("srs4-b");
      env.w.player(SYS);
      env.w.player(NEXT, CHAR + 1);
      env.pass(1000);
      env.pass(1000);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1 }, "maxActive 1");
      env.w.players = [];
      env.w.player(HIGH);
      env.pass(env.travel());
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1, sortieExpired: 1 });
      env.w.player(SYS);
      env.pass(1000);
      assert.strictEqual(env.counters().sortiePlanned, 1, "cooldown holds");
      env.pass(600000);
      assert.strictEqual(env.counters().sortiePlanned, 2, "cooldown over");
    });
    withStore(driver, (opened) => {
      const env = setup(opened, { maxPerPass: 1 });
      env.garrison("srs4-pass-a");
      env.garrison("srs4-pass-b");
      env.w.player(SYS);
      env.w.player(NEXT, CHAR + 1);
      env.pass(1000);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1 }, "maxPerPass 1");
      env.pass(1000);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 2 }, "the next pass plans the second");
    });
  });

  needsDriver("SRS5 a player in the hunt cooldown: the system waits approachRetryMs without graph or fleet reads; "
    + "another hostile player in the same system still gets the sortie", () => {
    const endedHunt = (env) => {
      const fleetId = env.garrison("srs5-old", 10);
      env.tx((db) => {
        const c = env.ph.claimInTx(db, { fleetId, expectedVersion: 1, characterId: CHAR, systemId: SYS,
          originSystemId: ORIGIN, mode: "SWEEP", standing: 0, at: env.clock.now() });
        assert.strictEqual(c.ok, true, JSON.stringify(c));
        const r = env.ph.endInTx(db, { huntId: c.huntId, at: env.clock.now(), reason: "TIMEOUT" });
        assert.strictEqual(r.ok, true, JSON.stringify(r));
        return r;
      });
    };
    withStore(driver, (opened) => {
      const env = setup(opened);
      endedHunt(env);
      env.w.player(SYS);
      env.pass(1000);
      const reads = () => env.w.calls.filter((x) => x[0] === "getNeighbors").length;
      const first = reads();
      assert.ok(first > 0);
      assert.deepStrictEqual(env.sortieCounters(), { sortieCooldown: 1 });
      env.pass(env.config.playerHunt.approachRetryMs - 1001);
      assert.strictEqual(reads(), first, "no graph read inside approachRetryMs");
      assert.deepStrictEqual(env.sortieCounters(), { sortieCooldown: 1 });
      env.pass(1001);
      assert.ok(reads() > first, "retried after approachRetryMs");
    });
    withStore(driver, (opened) => {
      const env = setup(opened);
      endedHunt(env);
      env.w.player(SYS);
      env.w.player(SYS, CHAR + 1);
      env.pass(1000);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1 });
      assert.ok(env.lines.some((l) => l.includes("sortie planned") && l.includes(`quarry=${CHAR + 1}`)));
    });
  });

  needsDriver("SRS6 a start refused at the arrival lapses after graceMs as START_REFUSED and frees the maxActive "
    + "slot", () => {
    withStore(driver, (opened) => {
      const env = setup(opened, { maxActive: 1, cooldownMs: 0 });
      env.garrison("srs6");
      env.w.player(SYS);
      env.pass(1000);
      env.w.sceneOff = true;
      env.pass(env.travel() + env.config.playerHunt.sortie.graceMs - 1);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1 }, "waits in the grace");
      env.pass(1);
      assert.deepStrictEqual(env.sortieCounters(), { sortiePlanned: 1, sortieRefused: 1, sortieExpired: 1 });
      assert.ok(env.lines.some((l) => l.includes("lapsed - START_REFUSED")));
      assert.deepStrictEqual(env.rows(), []);
      env.w.sceneOff = false;
      env.pass(1000);
      assert.strictEqual(env.counters().sortiePlanned, 2, "the slot is free again");
    });
  });
};
