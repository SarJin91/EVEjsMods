"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { buildUniverseGraph } = require("../../lib/graph/universeGraph");
const { createViewRegistry } = require("../../lib/observer/views");
const { startScheduler } = require("../../lib/scheduler");
const { startFleets } = require("../../lib/fleets");
const { startStrategy } = require("../../lib/strategy");
const { startOccupation } = require("../../lib/world/occupation");
const { createWorldStateRepository } = require("../../lib/world/worldStateRepository");
const { TRIM_EVENT } = require("../../lib/strategy/territoryTrimService");
const { RESTORE_EVENT, restoreKey, DONE_KEY, systemsPerPass } = require("../../lib/strategy/territoryRestoreService");
const { REGISTRY_DATA_V1 } = require("../../lib/strategy/registry");
const { resolveConfig } = require("../../config");
const { harness: H } = require("../battle/settlement.test");
const { k3StaticMap } = require("./fixtures/k3Cluster.fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START = 1760000000000;
const AMARR = 500003;
const MINMATAR = 500002;
const p = (n) => 30000000 + n;
const BACK = [p(1954), p(1953), p(1955), p(1952)];
const OTHER_OWNER = p(1951);
const HELD = p(1948);
const RELEASED = p(1949);
const KEPT = p(1957);
const TRIMMED = [...BACK, OTHER_OWNER, HELD, RELEASED];
const LIMITS = Object.freeze({ maxFactionsPerSystem: 8, maxBatchReadIds: 400, maxListLimit: 500 });
const MAX_ROWS = 16;

function galaxyOf(sovCalls) {
  const owner = new Map([...BACK, HELD, RELEASED, KEPT].map((id) => [id, AMARR]));
  owner.set(OTHER_OWNER, MINMATAR);
  return { active: true, registryData: { ...REGISTRY_DATA_V1, territoryBySystem: true }, droppedFactionIds: [],
    ownerOf: (id) => owner.get(id) || null, checkWorld: () => ({ ok: true }), sovCalls };
}

let bootCount = 0;

async function boot(opened, env, galaxy) {
  const clock = createManualClock(START);
  bootCount += 1;
  const ids = createIdGenerator({ clock, rng: createRng(5 + bootCount) });
  const built = buildUniverseGraph(k3StaticMap());
  assert.ok(built.ok);
  const graph = built.graph;
  const graphService = { whenReady: () => Promise.resolve({ ok: true, graph }), getGraph: () => ({ ok: true, graph }) };
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
    EVEJS_LNE_STRATEGY_ACTIVE_FACTIONS: String(AMARR), EVEJS_LNE_STRATEGY_CAMPAIGNS: "none",
    EVEJS_LNE_STRATEGY_BORDER_ENABLED: "0", EVEJS_LNE_STRATEGY_TRIM_RESTORE_MAX_ROWS: String(MAX_ROWS), ...env } });
  assert.deepStrictEqual(r.errors || [], []);
  const config = r.config;
  const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const persistence = { ok: true, store: opened.store, journal, worldSeed: opened.worldSeed };
  const tx = (fn) => {
    const t = opened.store.transaction("test", fn);
    assert.ok(t.ok, JSON.stringify(t));
    return t.value;
  };
  const repo = createWorldStateRepository({ journal, clock, limits: LIMITS });
  const world = { repository: repo };
  const stations = { getMode: () => "ready", repository: {
    countLiveBySystem: () => ({ ok: true, rows: [] }),
    listStationsOfFaction: () => ({ ok: true, records: [] }) } };
  const sr = startScheduler({ config, persistence: { ok: true, store: opened.store }, clock, ids, nowMs: () => 0 });
  assert.ok(sr.ok);
  const fr = startFleets({ config, persistence, clock, ids, scheduler: sr.scheduler, graph: graphService,
    presence: null, views: createViewRegistry(), getStations: () => stations });
  assert.ok(fr.ok);
  const or = startOccupation({ config, persistence, clock, scheduler: sr.scheduler, fleets: fr.fleets, world,
    graph: graphService, getStations: () => stations, nowMs: () => 0 });
  assert.ok(or.ok, JSON.stringify(or));
  const lines = [];
  const sov = galaxy ? { requestReproject: (id, reason) => galaxy.sovCalls.push([id, reason]) } : null;
  const st = startStrategy({ config, persistence, clock, graph: graphService, world, scheduler: sr.scheduler,
    fleets: fr.fleets, getStations: () => stations, getOccupation: () => or.occupation, views: createViewRegistry(),
    getSovProjection: () => sov, logger: { log: (l) => lines.push(l) }, ...(galaxy ? { galaxy } : {}) });
  assert.ok(st.ok, JSON.stringify(st));
  await st.strategy.whenReady();
  return { clock, config, journal, tx, repo, scheduler: sr.scheduler, lines,
    stop() {
      st.strategy.stop("test");
      or.occupation.stop("test");
    } };
}

async function passes(env) {
  for (let i = 0; i < 40; i += 1) {
    const r = await env.scheduler.runPass();
    assert.ok(r.ok, JSON.stringify(r));
    if (!r.jobs) return;
  }
}

function seed(env, systemId) {
  const r = env.tx((db) => env.repo.applyChange(db, { systemId, expectedVersion: 0, reason: "SEED_CONTROL",
    state: { securityClass: "nullsec", controllerFactionId: AMARR },
    influence: [{ factionId: AMARR, influenceScore: 60 }] }, `world:seed:v1:${systemId}`));
  assert.ok(r.ok, JSON.stringify(r));
}

const systemOf = (env, id) => env.tx((db) => env.repo.getSystem(db, id)).system;

function setState(env, id, state, key) {
  const s = systemOf(env, id);
  const r = env.tx((db) => env.repo.applyChange(db, { systemId: id, expectedVersion: s.version, reason: "TEST_TAKE",
    state }, key));
  assert.ok(r.ok, JSON.stringify(r));
}

const restoreJobs = (env) => env.tx((db) => db.prepare("SELECT idempotency_key AS k, state FROM "
  + "world_scheduled_events WHERE event_type = ? ORDER BY idempotency_key").all(RESTORE_EVENT));

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("TR1 trim restore: a trimmed galaxy world gets back only the systems the generator gave the faction, "
    + "taken or foreign systems stay, a second start changes nothing, every pass stays in the row budget",
  () => H.withStore(driver, async (reopen) => {
    let opened = reopen();
    const first = await boot(opened, { EVEJS_LNE_STRATEGY_AI_ENABLED: "1" });
    for (const id of [...TRIMMED, KEPT]) seed(first, id);
    assert.ok(first.scheduler.enqueue(TRIM_EVENT, String(AMARR), START, { factionId: AMARR, round: 0,
      systemIds: TRIMMED }, "test:trim:batch:0").ok);
    await passes(first);
    for (const id of TRIMMED) {
      const s = systemOf(first, id);
      assert.deepStrictEqual([s.controllerFactionId, s.previousControllerFactionId, s.homeFactionId],
        [null, AMARR, null], String(id));
    }
    setState(first, HELD, { controllerFactionId: MINMATAR, capturedAt: START }, "test:take:held");
    setState(first, RELEASED, { controllerFactionId: MINMATAR, capturedAt: START }, "test:take:released");
    setState(first, RELEASED, { controllerFactionId: null, capturedAt: null, previousControllerFactionId: MINMATAR },
      "test:release:released");
    first.stop();
    opened.store.close("test");

    const sovCalls = [];
    opened = reopen();
    const second = await boot(opened, { EVEJS_LNE_STRATEGY_AI_ENABLED: "0" }, galaxyOf(sovCalls));
    const untouched = [OTHER_OWNER, HELD, RELEASED, KEPT].map((id) => systemOf(second, id));
    await passes(second);
    for (const id of BACK) {
      const s = systemOf(second, id);
      assert.deepStrictEqual([s.controllerFactionId, s.previousControllerFactionId, s.homeFactionId,
        s.occupationState, s.capturedAt], [AMARR, null, AMARR, "STABLE", null], String(id));
      const own = s.influence.find((x) => x.factionId === AMARR);
      assert.strictEqual(own.influenceScore, second.config.world.seedControllerInfluence, String(id));
      assert.ok(second.tx((db) => second.repo.isApplied(db, restoreKey(AMARR, id))).applied, String(id));
    }
    assert.deepStrictEqual([OTHER_OWNER, HELD, RELEASED, KEPT].map((id) => systemOf(second, id)), untouched);
    assert.deepStrictEqual(sovCalls.map(([id]) => id).sort(), [...BACK].sort());
    const perPass = systemsPerPass(MAX_ROWS);
    const pages = second.lines.filter((l) => l.startsWith("strategy: trim restore page="));
    assert.ok(pages.length >= Math.ceil(BACK.length / perPass), second.lines.join("\n"));
    for (const line of pages) assert.ok(Number(/restored=(\d+)/.exec(line)[1]) <= perPass, line);
    assert.ok(restoreJobs(second).length >= Math.ceil(TRIMMED.length / perPass));
    assert.ok(restoreJobs(second).every((j) => j.state === "DONE"), JSON.stringify(restoreJobs(second)));
    assert.ok(second.lines.includes(`strategy: trim restore done restored=${BACK.length} (${AMARR}:${BACK.length}) `
      + "skipped=3 refused=0"), second.lines.join("\n"));
    assert.ok(second.tx((db) => second.journal.findByKey(db, DONE_KEY)).found);
    second.stop();
    opened.store.close("test");

    opened = reopen();
    const third = await boot(opened, { EVEJS_LNE_STRATEGY_AI_ENABLED: "0" }, galaxyOf([]));
    const before = [...TRIMMED, KEPT].map((id) => systemOf(third, id));
    const jobs = restoreJobs(third).length;
    await passes(third);
    assert.deepStrictEqual([...TRIMMED, KEPT].map((id) => systemOf(third, id)), before);
    assert.strictEqual(restoreJobs(third).length, jobs);
    assert.deepStrictEqual(third.lines.filter((l) => l.startsWith("strategy: trim restore")), []);
    third.stop();
  }));

  needsDriver("TR2 trim restore off: strategy.trimRestoreEnabled=0 leaves the trimmed systems free",
    () => H.withStore(driver, async (reopen) => {
      let opened = reopen();
      const first = await boot(opened, { EVEJS_LNE_STRATEGY_AI_ENABLED: "1" });
      for (const id of BACK) seed(first, id);
      assert.ok(first.scheduler.enqueue(TRIM_EVENT, String(AMARR), START, { factionId: AMARR, round: 0,
        systemIds: BACK }, "test:trim:batch:0").ok);
      await passes(first);
      first.stop();
      opened.store.close("test");
      opened = reopen();
      const off = await boot(opened, { EVEJS_LNE_STRATEGY_AI_ENABLED: "0",
        EVEJS_LNE_STRATEGY_TRIM_RESTORE_ENABLED: "0" }, galaxyOf([]));
      await passes(off);
      assert.ok(BACK.every((id) => systemOf(off, id).controllerFactionId === null));
      assert.strictEqual(restoreJobs(off).length, 0);
      off.stop();
    }));
};
