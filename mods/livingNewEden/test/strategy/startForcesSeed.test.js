"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { openStore } = require("../../lib/persistence/store");
const { createJournal } = require("../../lib/persistence/journal");
const { DB_FILE_NAME } = require("../../lib/persistence");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createFleetRepository } = require("../../lib/fleets/fleetRepository");
const { HULL_GROUPS, CAPITAL_HULL_GROUPS } = require("../../lib/fleets/schema");
const { createStationRepository } = require("../../lib/stations/stationRepository");
const { DOCTRINES_V1 } = require("../../lib/strategy/data/doctrines");
const { capitalClassesOf } = require("../../lib/strategy/data/factionHullClasses");
const { planStartForces } = require("../../lib/strategy/startForces/plan");
const { runStartForcesSeed, factionKey } = require("../../lib/strategy/startForces/seed");
const { seedSettingsOf } = require("../../lib/strategy/startForces/index");
const { buildDefaultServiceDefs, createServiceRegistry } = require("../../lib/runtime/services");
const { createWorldStateRepository } = require("../../lib/world/worldStateRepository");
const { createControlSeed } = require("../../lib/world/controlSeed");
const { migratedMemoryDatabase } = require("../_support/memoryTemplate");
const { seedDbFile } = require("../_support/dbTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START_MS = 1760000000000;
const SEED = 5;
const EMPIRE = 500001;
const PIRATE = 500010;
const OTHER = 500011;
const CORP = 1000125;
const EDGES = { 1: [2, 3], 2: [1, 4], 3: [1, 5], 4: [2, 6], 5: [3, 7], 6: [4], 7: [5], 10: [11], 11: [10] };
const CONTROLLERS = new Map([[1, EMPIRE], [2, EMPIRE], [3, OTHER], [4, EMPIRE], [5, EMPIRE], [6, EMPIRE],
  [7, EMPIRE], [10, PIRATE], [11, PIRATE]]);
const STATIONS = [["s-e1", 1, EMPIRE], ["s-e2", 1, EMPIRE], ["s-e3", 4, EMPIRE], ["s-e4", 6, EMPIRE],
  ["s-p1", 10, PIRATE]];
const VALUES = { cruiser: 1e7, battlecruiser: 5e7, battleship: 2e8, logistics: 2e7, ewar: 1e7, dreadnought: 2e9,
  carrier: 1.5e9, force_auxiliary: 1.5e9 };
const FLEET_LIMITS = { maxVirtualFleets: 500, maxCompositionEntries: 32, maxShipsPerFleet: 500,
  maxFleetsPerOperation: 16, maxJsonBytes: 4096, maxListLimit: 500 };
const STATION_LIMITS = { maxPerSystem: 8, maxPerSystemPerFaction: 3, maxPerFaction: 64, maxStations: 2000,
  maxStockItemsPerStation: 256, maxStockQuantity: 1000000000000, maxDeltasPerChange: 32 };

const doctrineOf = (id) => DOCTRINES_V1.find((d) => d.doctrineId === id) || null;
const DEFAULTS = resolveConfig({ settings: {}, envFile: {}, modDir: MOD_DIR, env: {} }).config;

function registryFixture() {
  const entries = [
    { factionId: PIRATE, kind: "pirate", activity: "active", doctrineId: "pirate-territorial-v2", hqSystemId: 10 },
    { factionId: EMPIRE, kind: "empire", activity: "active", doctrineId: "empire-border-defense-v2", hqSystemId: 1 },
    { factionId: 500002, kind: "empire", activity: "passive", doctrineId: null, hqSystemId: 2 },
    { factionId: 590001, kind: "empire", activity: "active", doctrineId: "empire-border-defense-v2", hqSystemId: 5 },
    { factionId: 500026, kind: "invader", activity: "active", doctrineId: "triglavian-invader-v1", hqSystemId: 7 },
  ];
  return { listActiveFactions: () => entries, getDoctrine: doctrineOf, corporationFor: () => CORP };
}

const vertexOf = (id) => Object.freeze({ id, name: `S${id}`, regionId: 10000001, constellationId: 20000001,
  security: -0.4, trueSecurity: -0.4, secClass: "nullsec", factionId: CONTROLLERS.get(id) });
const fakeGraph = () => ({ getNeighbors: (id) => EDGES[id] || [],
  getSystem: (id) => (CONTROLLERS.has(id) ? vertexOf(id) : null),
  getSystemsBySecClass: (c) => (c === "nullsec" ? [...CONTROLLERS.keys()] : []) });
const WORLD_LIMITS = Object.freeze({ maxFactionsPerSystem: 8, maxBatchReadIds: 1000, maxListLimit: 500 });
const controlAdapter = () => ({ readSdeBuild: () => ({ ok: true, build: 3724492 }),
  resolveSystemFactions: (ids) => ({ ok: true, entries: ids.map((systemId) => ({ systemId, factionKey: "mixed",
    factionId: null, source: "unmapped" })) }) });
const fakeWorldRepository = () => ({ getSystem: (tx, id) => ({ ok: true,
  system: CONTROLLERS.has(id) ? { systemId: id, controllerFactionId: CONTROLLERS.get(id) } : null }) });

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function stationRepositoryOf(journal) {
  return createStationRepository({ journal, isKnownFaction: () => true, hullGroups: HULL_GROUPS,
    limits: STATION_LIMITS });
}

function createStations(store, repository) {
  const r = store.transaction("test.stations", (tx) => {
    for (const [stationId, systemId, ownerFactionId] of STATIONS) {
      const c = repository.createStation(tx, { stationId, kind: "upwell", structureFamily: "astrahus", systemId,
        ownerFactionId, ownerCorporationId: CORP, origin: "seed", at: START_MS }, `test:st:${stationId}`);
      assert.ok(c.ok, JSON.stringify(c));
    }
    return true;
  });
  assert.ok(r.ok, JSON.stringify(r));
}

function openEnv(driver, fleetLimits = FLEET_LIMITS) {
  const opened = openStore({ filePath: ":memory:", openDatabase: () => migratedMemoryDatabase(driver, { seed: SEED }),
    exclusiveLock: true, busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => SEED });
  assert.ok(opened.ok, JSON.stringify(opened));
  const clock = createManualClock(START_MS);
  const journal = createJournal({ clock, maxPayloadBytes: 65536, maxRows: 500 });
  const ids = createIdGenerator({ clock, rng: createRng(7) });
  const fleetRepository = createFleetRepository({ journal, clock, ids, worldSeed: SEED, limits: fleetLimits });
  const stationRepository = stationRepositoryOf(journal);
  createStations(opened.store, stationRepository);
  return { store: opened.store, journal, clock, fleetRepository, stationRepository };
}

function seedDeps(env, over = {}) {
  return { store: env.store, journal: env.journal, fleets: { repository: env.fleetRepository },
    strategy: { registry: registryFixture(), repository: { getFaction: () => ({ ok: true, record: null }) } },
    stations: { repository: env.stationRepository }, world: { repository: fakeWorldRepository() },
    graph: fakeGraph(), worldSeed: SEED, worldBirth: { ok: true, fresh: true, bornAt: START_MS, recorded: true },
    clock: env.clock, settings: seedSettingsOf(DEFAULTS), valueOf: (g) => (VALUES[g] === undefined ? null : VALUES[g]),
    ...over };
}

function fleetRows(store) {
  const r = store.transaction("test.read", (tx) => tx.prepare("SELECT faction_id AS f, fleet_role AS role, "
    + "current_system_id AS sys, home_system_id AS home, state, composition_json AS composition FROM virtual_fleets "
    + "ORDER BY faction_id, created_at, fleet_id").all());
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function markerOf(env, factionId) {
  const r = env.store.transaction("test.marker", (tx) => env.journal.findByKey(tx, factionKey(factionId)));
  assert.ok(r.ok && r.value.ok, JSON.stringify(r));
  return r.value.found ? r.value.entry : null;
}

const entriesOf = (composition) => composition.map((e) => `${e.hullGroup}:${e.count}`).sort();

function expectedEmpirePlan() {
  const settings = seedSettingsOf(DEFAULTS);
  const plan = planStartForces({ factionId: EMPIRE, kind: "empire", hqSystemId: 1,
    doctrine: doctrineOf("empire-border-defense-v2"),
    stations: STATIONS.filter((s) => s[2] === EMPIRE).map(([stationId, systemId]) => ({ stationId, systemId })),
    neighbors: fakeGraph().getNeighbors, controllerOf: (id) => CONTROLLERS.get(id) ?? null,
    capitalClasses: capitalClassesOf(EMPIRE), valueOf: (g) => (VALUES[g] === undefined ? null : VALUES[g]),
    worldSeed: SEED }, { ...settings, baseIncomeIskPerDay: DEFAULTS.treasury.baseIncomeIskPerDayEmpire });
  assert.ok(plan.ok, JSON.stringify(plan));
  return plan;
}

function fakeAdapter(driver) {
  return { getProbeReport: () => ({}), getDisabledModules: () => ({}), loadSqliteDriver: () => driver,
    registerShutdownHook: () => ({ ok: true, unregister() {} }),
    onPersistenceOwnerLost: () => ({ ok: true, unsubscribe() {} }) };
}

function fakeProcess() {
  return { once() {}, removeListener() {} };
}

const SERVICE_NAMES = Object.freeze(["persistence", "graph", "world", "fleets", "strategy", "stations",
  "startForces"]);

function serviceStarters() {
  const ready = Promise.resolve(Object.freeze({ state: "running", reason: null }));
  return {
    startGraph: () => ({ ok: true, graph: { whenReady: () => Promise.resolve({ ok: true, graph: fakeGraph() }),
      stop() {} } }),
    startWorld: (deps) => {
      const { store, journal } = deps.persistence;
      const repository = createWorldStateRepository({ journal, clock: deps.clock, limits: WORLD_LIMITS });
      const seed = createControlSeed({ store, journal, repository, graph: deps.graph, adapter: controlAdapter(),
        settings: deps.config.world, clock: deps.clock, logger: deps.logger,
        galaxyOwnerOf: (id) => CONTROLLERS.get(id) ?? null });
      seed.start();
      return { ok: true, world: { repository, seed: Object.freeze({ getStatus: seed.getStatus }),
        stop() { seed.stop(); } } };
    },
    startFleets: (deps) => ({ ok: true, fleets: { stop() {}, countByState: () => ({ ok: true, active: 0 }),
      repository: createFleetRepository({ journal: deps.persistence.journal, clock: deps.clock, ids: deps.ids,
        worldSeed: deps.persistence.worldSeed, limits: FLEET_LIMITS }) } }),
    startStrategy: () => ({ ok: true, strategy: { registry: registryFixture(), whenReady: () => ready, stop() {},
      repository: { getFaction: () => ({ ok: true, record: null }) } } }),
    startStations: (deps) => {
      const repository = stationRepositoryOf(deps.persistence.journal);
      createStations(deps.persistence.store, repository);
      return { ok: true, stations: { whenReady: () => ready, getMode: () => "ready", stop() {}, repository } };
    },
  };
}

async function bootWorld(driver, dataRoot, env = {}) {
  const config = resolveConfig({ settings: {}, envFile: {}, modDir: MOD_DIR,
    env: { EVEJS_DATA_ROOT: dataRoot, EVEJS_LNE_START_FORCES_WORLD_SEED_POLL_MS: "100", ...env } }).config;
  const lines = [];
  const keepAlive = setInterval(() => {}, 50);
  const logger = { log: (m) => lines.push(m), logError: (m) => lines.push(m), debug() {} };
  const defs = buildDefaultServiceDefs(serviceStarters()).filter((d) => SERVICE_NAMES.includes(d.name));
  const registry = createServiceRegistry({ logger, defs, processApi: fakeProcess(), randomSeed: () => 3,
    clock: createManualClock(START_MS) });
  const ctx = { config, adapter: fakeAdapter(driver), modDir: MOD_DIR, logger };
  try {
    const started = registry.startAll(ctx);
    assert.ok(started.ok, lines.join("\n"));
    assert.ok(ctx.startForces, lines.join("\n"));
    const done = await ctx.startForces.whenReady();
    const rows = fleetRows(ctx.persistence.store);
    return { status: done, fleets: rows.length, rows, lines, birth: ctx.worldBirth,
      worldSeed: ctx.world.seed.getStatus().state };
  } finally {
    clearInterval(keepAlive);
    registry.stopAll("test");
  }
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("start-forces-seed-a fresh world: planned fleets stored per faction with a marker, others skipped", () => {
    const env = openEnv(driver);
    try {
      const r = runStartForcesSeed(seedDeps(env));
      assert.ok(r.ok, JSON.stringify(r));
      assert.deepStrictEqual([r.state, r.factions, r.seeded, r.existing, r.failed], ["done", 2, 2, 0, 0],
        JSON.stringify(r));
      const rows = fleetRows(env.store);
      const empire = rows.filter((x) => x.f === EMPIRE);
      const plan = expectedEmpirePlan();
      assert.ok(plan.fleets.length >= 6, JSON.stringify(plan.skipped));
      assert.deepStrictEqual(empire.map((x) => [x.role, x.sys, x.home, x.state]),
        plan.fleets.map((p) => [p.role, p.systemId, p.systemId, "IDLE"]));
      empire.forEach((x, i) => assert.deepStrictEqual(entriesOf(JSON.parse(x.composition)),
        entriesOf(plan.fleets[i].composition)));
      const hq = JSON.parse(empire[0].composition);
      assert.ok(hq.some((e) => CAPITAL_HULL_GROUPS.includes(e.hullGroup)), "capitals in the HQ garrison");
      assert.ok(rows.some((x) => x.f === PIRATE));
      assert.deepStrictEqual([...new Set(rows.map((x) => x.f))], [EMPIRE, PIRATE]);
      assert.strictEqual(r.fleets, rows.length);
      const marker = markerOf(env, EMPIRE);
      assert.strictEqual(marker.eventType, "START_FORCES_SEEDED");
      assert.deepStrictEqual(marker.payload, { planVersion: 1, fleets: empire.length,
        ships: plan.fleets.reduce((n, f) => n + f.ships, 0), capitals: hq.filter((e) => CAPITAL_HULL_GROUPS
          .includes(e.hullGroup)).reduce((n, e) => n + e.count, 0), trimmed: plan.trimmed, stoppedBy: null });
      for (const id of [500002, 590001, 500026]) assert.strictEqual(markerOf(env, id), null, String(id));
    } finally {
      env.store.close("test");
    }
  });

  needsDriver("start-forces-seed-b second pass after a restart adds nothing and counts every faction as existing", () => {
    const env = openEnv(driver);
    try {
      const first = runStartForcesSeed(seedDeps(env));
      assert.ok(first.ok && first.seeded === 2, JSON.stringify(first));
      const before = fleetRows(env.store).length;
      env.clock.advance(60000);
      const again = runStartForcesSeed(seedDeps(env));
      assert.deepStrictEqual([again.ok, again.state, again.seeded, again.existing, again.fleets],
        [true, "done", 0, 2, 0], JSON.stringify(again));
      assert.strictEqual(fleetRows(env.store).length, before);
    } finally {
      env.store.close("test");
    }
  });

  needsDriver("start-forces-seed-d fleet limit mid-way: fleets up to the limit, markers record it, rerun adds none", () => {
    const env = openEnv(driver, { ...FLEET_LIMITS, maxVirtualFleets: 5 });
    try {
      const r = runStartForcesSeed(seedDeps(env));
      assert.ok(r.ok, JSON.stringify(r));
      assert.deepStrictEqual([r.seeded, r.fleets, r.failed], [2, 5, 0], JSON.stringify(r));
      const rows = fleetRows(env.store);
      assert.deepStrictEqual(rows.map((x) => x.f), [EMPIRE, EMPIRE, EMPIRE, EMPIRE, EMPIRE]);
      assert.deepStrictEqual([markerOf(env, EMPIRE).payload.fleets, markerOf(env, EMPIRE).payload.stoppedBy],
        [5, "FLEET_LIMIT"]);
      assert.deepStrictEqual([markerOf(env, PIRATE).payload.fleets, markerOf(env, PIRATE).payload.stoppedBy],
        [0, "FLEET_LIMIT"]);
      const again = runStartForcesSeed(seedDeps(env));
      assert.deepStrictEqual([again.seeded, again.existing, again.fleets], [0, 2, 0]);
      assert.strictEqual(fleetRows(env.store).length, 5);
    } finally {
      env.store.close("test");
    }
  });

  needsDriver("start-forces-seed-f retry counts fleets of seeded factions against maxFleetsTotal; truncated "
    + "station list refuses", () => {
    const env = openEnv(driver);
    try {
      const empireFleets = expectedEmpirePlan().fleets.length;
      const settings = { ...seedSettingsOf(DEFAULTS), maxFleetsTotal: empireFleets };
      const first = runStartForcesSeed(seedDeps(env, { settings: { ...settings, kinds: "empire" } }));
      assert.deepStrictEqual([first.seeded, first.fleets], [1, empireFleets], JSON.stringify(first));
      const retry = runStartForcesSeed(seedDeps(env, { settings }));
      assert.deepStrictEqual([retry.seeded, retry.existing, retry.fleets], [1, 1, 0], JSON.stringify(retry));
      assert.strictEqual(fleetRows(env.store).filter((x) => x.f === PIRATE).length, 0);
      const cut = runStartForcesSeed(seedDeps(env, { stations: { repository: {
        listLiveStations: () => ({ ok: true, records: [], truncated: true }) } } }));
      assert.deepStrictEqual([cut.ok, cut.reason], [false, "STATIONS_TRUNCATED"]);
    } finally {
      env.store.close("test");
    }
  });

  needsDriver("start-forces-seed-e world older than maxWorldAgeMs or the flag off: no fleets and no markers", () => {
    const env = openEnv(driver);
    try {
      const settings = seedSettingsOf(DEFAULTS);
      env.clock.advance(settings.maxWorldAgeMs + 1);
      const old = runStartForcesSeed(seedDeps(env));
      assert.deepStrictEqual([old.ok, old.state, old.fleets], [true, "too_old", 0]);
      const off = runStartForcesSeed(seedDeps(env, { settings: { ...settings, enabled: false } }));
      assert.deepStrictEqual([off.ok, off.state], [true, "off"]);
      const notFresh = runStartForcesSeed(seedDeps(env, { worldBirth: { ok: true, fresh: false, bornAt: START_MS } }));
      assert.deepStrictEqual([notFresh.ok, notFresh.state], [true, "not_fresh"]);
      assert.strictEqual(fleetRows(env.store).length, 0);
      for (const id of [EMPIRE, PIRATE]) assert.strictEqual(markerOf(env, id), null);
    } finally {
      env.store.close("test");
    }
  });

  needsDriver("start-forces-service real database through the service start: new world gets fleets, existing world none",
    async () => {
      const roots = [0, 1, 2].map(() => fs.mkdtempSync(path.join(os.tmpdir(), "lne-sf-")));
      try {
        const unseeded = await bootWorld(driver, roots[2], { EVEJS_LNE_WORLD_SEED_ENABLED: "0" });
        assert.deepStrictEqual([unseeded.status.state, unseeded.status.reason, unseeded.fleets],
          ["skipped", "world_seed_disabled", 0], unseeded.lines.join("\n"));
        assert.ok(unseeded.lines.includes("startForces: skipped world_seed_disabled; next start retries"));

        const fresh = await bootWorld(driver, roots[0]);
        assert.strictEqual(fresh.birth.fresh, true);
        assert.strictEqual(fresh.status.state, "done", fresh.lines.join("\n"));
        assert.ok(fresh.lines.some((l) => l.startsWith("startForces: done fresh=1 factions=2 seeded=2 existing=0 ")),
          fresh.lines.join("\n"));
        assert.ok(fresh.lines.some((l) => /^startForces: seeded f500001:\d+\/\d+\/[1-9] f500010:/.test(l)),
          fresh.lines.join("\n"));
        const empire = fresh.rows.filter((x) => x.f === EMPIRE);
        const stationSystems = new Set(STATIONS.map((s) => s[1]));
        assert.ok(empire.some((x) => x.role === "patrol"), JSON.stringify(empire.map((x) => [x.role, x.sys])));
        assert.ok(empire.some((x) => x.role === "garrison" && !stationSystems.has(x.sys)),
          JSON.stringify(empire.map((x) => [x.role, x.sys])));
        assert.strictEqual(fresh.worldSeed, "done");
        assert.strictEqual(fresh.fleets, fresh.status.result.fleets);
        assert.ok(fresh.fleets >= 8, String(fresh.fleets));

        const existingConfig = resolveConfig({ settings: {}, envFile: {}, modDir: MOD_DIR,
          env: { EVEJS_DATA_ROOT: roots[1] } }).config;
        const file = path.join(existingConfig.dataDir, existingConfig.persistence.dbFile || DB_FILE_NAME);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        seedDbFile(driver, file, { seed: SEED });
        const db = new driver.Database(file);
        try {
          db.prepare("INSERT INTO world_factions (faction_id, status, home_system_id, doctrine_id, resource_units, "
            + "reserve_units, front_limit, registry_version, last_review_at, created_at, updated_at, version) "
            + "VALUES (?, 'ACTIVE', NULL, 'd1', 0, 0, 1, 1, NULL, 0, 0, 1)").run(EMPIRE);
        } finally {
          db.close();
        }
        const existing = await bootWorld(driver, roots[1]);
        assert.strictEqual(existing.birth.fresh, false);
        assert.strictEqual(existing.status.state, "not_fresh");
        assert.ok(existing.lines.some((l) => l.startsWith("startForces: not_fresh fresh=0 ")), existing.lines.join("\n"));
        assert.strictEqual(existing.fleets, 0);
      } finally {
        for (const root of roots) {
          try {
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          } catch (_err) {
          }
        }
      }
    });
};
