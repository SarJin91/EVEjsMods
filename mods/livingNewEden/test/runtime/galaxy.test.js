"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../_support/configCache");
const { createAdapter } = require("../../lib/adapter");
const { CONTRACT_KEY, readGalaxyContractFrom } = require("../../lib/adapter/galaxyContract");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { createHostility } = require("../../lib/battle/data/hostility");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES } = require("../../lib/fleets/schema");
const { buildGalaxyStatic } = require("../../lib/graph/galaxyStatic");
const { projectTopDown } = require("../../lib/graph/galaxyProjection");
const { buildUniverseGraph } = require("../../lib/graph/universeGraph");
const { startPersistence } = require("../../lib/persistence");
const { buildDefaultServiceDefs, createServiceRegistry } = require("../../lib/runtime/services");
const { startGalaxy } = require("../../lib/runtime/galaxy");
const { registryForGalaxy } = require("../../lib/strategy/galaxyRegistry");
const { startStrategy } = require("../../lib/strategy");
const { createBorderIndex } = require("../../lib/strategy/border");
const { systemListsOf } = require("../../lib/strategy/galaxySystemLists");
const { createFactionRegistry, REGISTRY_DATA_V1 } = require("../../lib/strategy/registry");
const { createManualClock } = require("../../lib/util/clock");
const { startWorld } = require("../../lib/world");
const { useGalaxyCores, getCoreIndex } = require("../../lib/world/core");
const { loadSecurityBand } = require("../graph/fixtures/staticMap.fixture");
const { seedDbFile } = require("../_support/dbTemplate");
const { buildSeason, globalWith, buildWorldData, OUTSIDE, WORMHOLE } = require("../_support/galaxySeason");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START_MS = 1760000000000;
const GRID = 1000;
const TRIGLAVIANS = 500026;
const ROGUE_DRONES = 500025;
const DEATHLESS = 500029;
const STATIC_PATHS = { "space/worldData": buildWorldData, "space/runtime/systemSecurityBand": loadSecurityBand };

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function withTmp(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-gx-"));
  return Promise.resolve().then(() => fn(tmp)).finally(() => {
    useGalaxyCores(null);
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  });
}

function realAdapter(globalObj) {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  const _cache = {};
  for (const [relPath, load] of Object.entries(STATIC_PATHS)) {
    _cache[path.join(found.srcDir, `${relPath}.js`)] = { exports: load() };
  }
  const adapter = createAdapter({ moduleApi: { _cache }, globalObj });
  adapter.setServerSrc(found.srcDir);
  return adapter;
}

function configOf(tmp, env = {}) {
  return resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: tmp, EVEJS_LNE_TREASURY_ENABLED: "0",
    ...env } }).config;
}

function contextOf(tmp, season = buildSeason()) {
  const adapter = realAdapter(globalWith(season));
  const config = configOf(tmp);
  const read = adapter.readStaticMap();
  assert.ok(read.ok, JSON.stringify(read.reason));
  const lines = [];
  return { adapter, config, season, lines, graph: buildUniverseGraph(read.map).graph,
    galaxy: startGalaxy({ config, adapter, logger: { log: (l) => lines.push(l) } }) };
}

function openPersistence(config, driver, clock) {
  const adapter = { loadSqliteDriver: () => ({ ok: true, Database: driver.Database }),
    registerShutdownHook: () => ({ ok: true, unregister() {} }),
    onPersistenceOwnerLost: () => ({ ok: true, unsubscribe() {} }) };
  const dbFile = path.join(config.dataDir, config.persistence.dbFile);
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  seedDbFile(driver, dbFile, { seed: 1 });
  const p = startPersistence({ config, adapter, clock, modDir: MOD_DIR, logger: { log() {}, logError() {} } });
  assert.strictEqual(p.ok, true, JSON.stringify(p.reason));
  return p;
}

const runTx = (store, fn) => {
  const r = store.transaction("test", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
};

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("GX1 galaxy graph: no system or gate outside the galaxy and Pochven, wormhole space stays, the map draws the "
    + "positions of the season; without the contract every system stays", () => {
    const season = buildSeason();
    const build = (globalObj) => {
      const r = realAdapter(globalObj).readStaticMap();
      assert.ok(r.ok, r.reason);
      return buildUniverseGraph(r.map).graph;
    };
    const graph = build(globalWith(season));
    const inside = new Set([...season.systems, ...season.pochven].map((s) => s.id));
    const ids = [...graph.getSystemIds()];
    assert.deepStrictEqual(ids.filter((id) => !inside.has(id)), [WORMHOLE]);
    assert.strictEqual(ids.length, inside.size + 1);
    assert.ok(ids.every((id) => (graph.getNeighbors(id) || []).every((nb) => inside.has(nb))));
    const drawn = buildGalaxyStatic(graph, { gridSize: GRID });
    const positions = new Map([...season.systems, ...season.pochven].map(({ id, x, y, z }) => [id, { x, y, z }]));
    const expected = projectTopDown(drawn.systems.id.map((id) => positions.get(id)), GRID);
    assert.strictEqual(drawn.systems.count, inside.size);
    assert.deepStrictEqual([drawn.systems.x, drawn.systems.y], [Array.from(expected.x), Array.from(expected.y)]);

    const before = build({});
    assert.deepStrictEqual([...before.getSystemIds()].filter((id) => !inside.has(id)), [...OUTSIDE, WORMHOLE]);
    assert.strictEqual(realAdapter({}).readGalaxyContract().reason, "ABSENT");
  });

  test("GX2 galaxy registry: accepted by the faction registry; capitals, start stations, cores and border sources lie "
    + "on own territory; factions without territory are inactive, the Triglavians stay", () => withTmp((tmp) => {
    const { galaxy, season, graph, config } = contextOf(tmp);
    const built = createFactionRegistry(galaxy.registryData, { hullGroups: HULL_GROUPS, fleetRoles: FLEET_ROLES,
      operationTypes: OPERATION_TYPES, hostility: createHostility(), maxFactions: 64, maxCampaignSystems: 40,
      maxShipsPerFleet: 500, maxCompositionEntries: 32, maxResourceUnits: 1000000000, enabledFlags: ["hive"] });
    assert.ok(built.ok, JSON.stringify(built));
    const owner = new Map(season.systems.map((s) => [s.id, s.factionId]));
    const border = createBorderIndex({ registry: built.registry, getGraph: () => graph,
      settings: { enabled: true, maxBfsSystems: 5000, routeMaxJumps: 40, reach: {} } });
    const regions = [];
    for (const { factionId, capitalId } of season.factions) {
      const entry = built.registry.getFaction(factionId);
      assert.strictEqual(entry.hqSystemId, capitalId);
      assert.strictEqual(owner.get(capitalId), factionId);
      assert.ok(entry.startStations.every((s) => owner.get(s.systemId) === factionId), String(factionId));
      assert.ok(entry.startStations.length <= config.galaxy.maxStartStations);
      assert.strictEqual(entry.startStations.length > 0, factionId !== ROGUE_DRONES, String(factionId));
      regions.push(...entry.homeRegionIds);
      const line = border.lineOf(factionId);
      if (line.mode === "ready") assert.ok(line.line.every((x) => owner.get(x.systemId) === factionId));
      assert.deepStrictEqual(getCoreIndex(configOf(tmp, { EVEJS_LNE_HIVE_ENABLED: "1",
        EVEJS_LNE_WORLD_CORE_PROTECTION_ENABLED: "1" })).systems.get(capitalId), factionId);
    }
    assert.strictEqual(new Set(regions).size, regions.length, "a region belongs to one faction");
    const territorial = season.factions.map((f) => f.factionId);
    const active = built.registry.listActiveFactions().map((f) => f.factionId);
    assert.deepStrictEqual(active.filter((id) => !territorial.includes(id)), [TRIGLAVIANS]);
    assert.ok(territorial.every((id) => active.includes(id)), active.join(","));
    assert.deepStrictEqual(built.registry.listCampaigns(), []);
  }));

  needsDriver("GX3 galaxy seed: with the default seed scope every system of every zone goes to the faction of the season",
    () => withTmp(async (tmp) => {
      const { galaxy, season, graph, config, lines } = contextOf(tmp);
      const clock = createManualClock(START_MS);
      const persistence = openPersistence(config, driver, clock);
      try {
        const queue = [];
        const defer = (fn) => {
          queue.push(fn);
          return { cancel() {} };
        };
        const adapter = { resolveSystemFactions: (ids) => ({ ok: true, entries: ids.map((systemId) => ({ systemId,
          factionKey: "mordus", factionId: 500018, source: "faction_id" })) }),
        readSdeBuild: () => ({ ok: true, build: 1 }), readFactionNames: () => ({ ok: true, names: new Map() }) };
        const started = startWorld({ config, persistence, clock, galaxy, adapter, defer, nowMs: () => 0,
          graph: { whenReady: () => Promise.resolve({ ok: true, graph }), getGraph: () => ({ ok: true, graph }) },
          getGovernor: () => null, logger: { log: (l) => lines.push(l) } });
        assert.ok(started.ok, JSON.stringify(started));
        await new Promise((resolve) => setImmediate(resolve));
        while (queue.length > 0) queue.shift()();
        const rows = runTx(persistence.store, (tx) => tx.prepare(
          "SELECT system_id, controller_faction_id FROM world_system_state").all());
        const controller = new Map(rows.map((r) => [Number(r.system_id), Number(r.controller_faction_id)]));
        const wrong = season.systems.filter((s) => controller.get(s.id) !== s.factionId);
        assert.deepStrictEqual(wrong.map((s) => [s.id, s.zone]).slice(0, 5), [], lines.join("\n"));
        assert.strictEqual(config.world.seedScope, "nullsec");
        assert.ok(lines.includes("control seed: galaxy scope=highsec+lowsec+nullsec (world.seedScope=nullsec)"),
          lines.join("\n"));
        started.world.stop("test");
        const strategy = startStrategy({ config, persistence, clock, galaxy, adapter, logger: { log() {} } });
        assert.ok(strategy.ok, JSON.stringify(strategy));
        assert.strictEqual(strategy.strategy.registry.territoryBySystem, true);
        strategy.strategy.stop("test");
      } finally {
        persistence.store.close("test_cleanup");
      }
    }));

  needsDriver("GX4 galaxy world: a world seeded on another map keeps its rows while world and strategy stay off, in "
    + "both directions; the same galaxy starts again; an unreadable contract keeps both off", () => withTmp((tmp) => {
    const running = { world: 0, strategy: 0 };
    const starters = {
      startWorld: () => ({ ok: true, world: { stop() {}, getStatus: () => ({}) } }),
      startStrategy: () => ({ ok: true, strategy: { stop() {}, getStatus: () => ({}) } }),
      startObserver: () => ({ ok: true, observer: { stop() {} } }),
    };
    const start = (dir, season, work, globalObj = season ? globalWith(season) : {}) => {
      const config = configOf(path.join(tmp, dir));
      const dbFile = path.join(config.dataDir, config.persistence.dbFile);
      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      seedDbFile(driver, dbFile, { seed: 1 });
      const off = Object.fromEntries(Object.entries(config.modules).map(([name, m]) => [name, { ...m,
        enabled: ["persistence", "world", "strategy"].includes(name) }]));
      const lines = [];
      const logger = { log: (l) => lines.push(l), logError: (l) => lines.push(l), debug() {} };
      const read = realAdapter(globalObj);
      const adapter = { getProbeReport: () => ({}), getDisabledModules: () => ({}),
        loadSqliteDriver: () => ({ ok: true, Database: driver.Database }),
        registerShutdownHook: () => ({ ok: true, unregister() {} }),
        onPersistenceOwnerLost: () => ({ ok: true, unsubscribe() {} }), readGalaxyContract: read.readGalaxyContract };
      const registry = createServiceRegistry({ logger, starters, clock: createManualClock(START_MS),
        processApi: { once() {}, removeListener() {} }, randomSeed: () => 3 });
      const ctx = { config: { ...config, modules: off }, adapter, modDir: MOD_DIR, logger };
      const result = registry.startAll(ctx);
      try {
        assert.ok(result.ok, lines.join("\n"));
        assert.strictEqual(ctx.persistence.ok, true, lines.join("\n"));
        if (work) work(ctx.persistence.store);
        const rows = runTx(ctx.persistence.store, (tx) => tx.prepare("SELECT * FROM world_system_state").all());
        const states = result.status.services.filter((s) => Object.hasOwn(running, s.name))
          .map((s) => [s.name, s.state, s.reason || null]);
        return { states, rows: JSON.parse(JSON.stringify(rows)), lines };
      } finally {
        registry.stopAll("test");
      }
    };
    const on = [["world", "running", null], ["strategy", "running", null]];
    const refused = (reason) => [["world", "disabled", reason], ["strategy", "disabled", reason]];
    const season = buildSeason();

    const old = start("old", null, (store) => runTx(store, (tx) => tx.prepare("INSERT INTO world_system_state "
      + "(system_id, security_class, controller_faction_id, occupation_state, threat_level, last_state_change_at, "
      + "updated_at, version) VALUES (30000142, 'highsec', 500001, 'STABLE', 0, 1, 1, 1)").run()));
    assert.deepStrictEqual([old.states, old.rows.length], [on, 1], old.lines.join("\n"));
    const blocked = start("old", season);
    assert.deepStrictEqual(blocked.states, refused("WORLD_SEEDED_WITHOUT_GALAXY"));
    assert.deepStrictEqual(blocked.rows, old.rows);
    assert.ok(blocked.lines.some((l) => l.startsWith("galaxy: WORLD_SEEDED_WITHOUT_GALAXY")), blocked.lines.join("\n"));

    assert.deepStrictEqual(start("new", season).states, on);
    assert.deepStrictEqual(start("new", season).states, on);
    assert.deepStrictEqual(start("new", buildSeason("hash-b")).states, refused("WORLD_SEEDED_WITH_OTHER_GALAXY"));
    assert.deepStrictEqual(start("new", null).states, refused("WORLD_SEEDED_WITH_GALAXY"));

    for (const [contract, reason] of [
      [{ apiVersion: 2, season: () => season }, "GALAXY_CONTRACT_API_VERSION"],
      [{ apiVersion: 1, season: () => ({ ...season, factions: [] }) }, "GALAXY_CONTRACT_INVALID"],
      [null, "GALAXY_CONTRACT_INVALID"],
    ]) {
      const unread = start("fresh", null, null, { [CONTRACT_KEY]: contract });
      assert.deepStrictEqual([unread.states.map((s) => s.slice(0, 2)), unread.rows],
        [[["world", "disabled"], ["strategy", "disabled"]], []], unread.lines.join("\n"));
      assert.ok(unread.states.every((s) => s[2].startsWith(reason)), JSON.stringify(unread.states));
      assert.ok(unread.lines.some((l) => l.startsWith(`galaxy: ${reason}`)), unread.lines.join("\n"));
    }
    assert.deepStrictEqual(start("fresh", season).states, on);
  }));

  needsDriver("GX5 galaxy refusal: only the backup runs on the saved world and no row of a fleet, a pilot or a "
    + "corporation changes; without the contract every service runs", () => withTmp((tmp) => {
    const TABLES = ["virtual_fleets", "world_npc_pilots", "world_free_corps"];
    const dbFileOf = (dir) => {
      const config = configOf(path.join(tmp, dir));
      return path.join(config.dataDir, config.persistence.dbFile);
    };
    const withDb = (dir, fn) => {
      fs.mkdirSync(path.dirname(dbFileOf(dir)), { recursive: true });
      seedDbFile(driver, dbFileOf(dir), { seed: 1 });
      const db = new driver.Database(dbFileOf(dir));
      try {
        return fn(db);
      } finally {
        db.close();
      }
    };
    const addRow = (dir, table, values = {}) => withDb(dir, (db) => {
      db.pragma("ignore_check_constraints = ON");
      db.pragma("foreign_keys = OFF");
      const row = Object.fromEntries(db.pragma(`table_info(${table})`)
        .map((c) => [c.name, /TEXT/i.test(c.type) ? "x" : 1]));
      Object.assign(row, values);
      const names = Object.keys(row);
      db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
        .run(...Object.values(row));
    });
    const rowsOf = (dir) => withDb(dir, (db) => TABLES.map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
    const start = (dir, globalObj) => {
      fs.mkdirSync(path.dirname(dbFileOf(dir)), { recursive: true });
      seedDbFile(driver, dbFileOf(dir), { seed: 1 });
      const started = [];
      const defs = buildDefaultServiceDefs().map((def) => (def.name === "persistence" ? def : { ...def, stop() {},
        onUnavailable() {}, start(ctx) {
          started.push(def.name);
          if (def.requires.includes("persistence") && def.name !== "backup") {
            runTx(ctx.persistence.store, (tx) => {
              for (const t of TABLES) tx.prepare(`DELETE FROM ${t}`).run();
            });
          }
          return { ok: true };
        } }));
      const config = configOf(path.join(tmp, dir));
      const modules = Object.fromEntries(Object.entries(config.modules).map(([name, m]) => [name, { ...m,
        enabled: true }]));
      const read = realAdapter(globalObj);
      const adapter = { getProbeReport: () => ({}), getDisabledModules: () => ({}),
        loadSqliteDriver: () => ({ ok: true, Database: driver.Database }),
        registerShutdownHook: () => ({ ok: true, unregister() {} }),
        onPersistenceOwnerLost: () => ({ ok: true, unsubscribe() {} }), readGalaxyContract: read.readGalaxyContract };
      const lines = [];
      const registry = createServiceRegistry({ defs, logger: { log: (l) => lines.push(l), logError: (l) => lines.push(l),
        debug() {} }, clock: createManualClock(START_MS), processApi: { once() {}, removeListener() {} },
      randomSeed: () => 3 });
      const result = registry.startAll({ config: { ...config, modules }, adapter, modDir: MOD_DIR, logger: { log() {} } });
      registry.stopAll("test");
      assert.ok(result.ok, lines.join("\n"));
      const saved = defs.filter((d) => d.requires.includes("persistence")).map((d) => d.name);
      return { onSaved: started.filter((name) => saved.includes(name)), saved, lines,
        reasons: new Set(result.status.services.filter((s) => saved.includes(s.name) && s.name !== "backup")
          .map((s) => s.reason)) };
    };
    const season = buildSeason();
    const here = globalWith(season);

    for (const table of TABLES) addRow("old", table, table === "world_free_corps" ? { home_system_id: 30000142 } : {});
    const before = rowsOf("old");
    assert.ok(before.every((rows) => rows.length === 1));
    const old = start("old", here);
    assert.deepStrictEqual([old.onSaved, [...old.reasons]], [["backup"], ["WORLD_SEEDED_WITHOUT_GALAXY"]]);
    assert.deepStrictEqual(rowsOf("old"), before);
    const line = old.lines.filter((l) => l.startsWith("galaxy: WORLD_SEEDED"));
    assert.deepStrictEqual(line, ["galaxy: WORLD_SEEDED_WITHOUT_GALAXY; every service that writes to the saved world "
      + "stays off, its factions, fleets, pilots and corporations do not change"]);

    const fresh = start("fresh", { [CONTRACT_KEY]: null });
    assert.deepStrictEqual([fresh.onSaved, [...fresh.reasons]], [["backup"], ["GALAXY_CONTRACT_INVALID"]]);
    assert.deepStrictEqual(rowsOf("fresh"), [[], [], []]);

    for (const [table, values, reason] of [
      ["virtual_fleets", {}, "WORLD_SEEDED_WITHOUT_GALAXY"],
      ["world_npc_pilots", {}, "WORLD_SEEDED_WITHOUT_GALAXY"],
      ["world_npc_corps", {}, "WORLD_SEEDED_WITHOUT_GALAXY"],
      ["world_free_corps", { home_system_id: 30000142 }, "WORLD_SEEDED_WITHOUT_GALAXY"],
      ["world_free_corps", { home_system_id: season.systems[0].id }, null],
    ]) {
      const dir = `${table}-${reason}`;
      addRow(dir, table, values);
      const r = start(dir, here);
      assert.deepStrictEqual([...r.reasons], [reason], dir);
      const asksForReset = r.lines.some((l) => l.includes("resetWorld.js with --galaxy"));
      assert.strictEqual(asksForReset, table === "world_free_corps" && reason !== null, r.lines.join("\n"));
    }

    const normal = start("old", {});
    assert.deepStrictEqual(normal.onSaved, normal.saved.filter((name) => name !== "persistence"));
  }));

  test("GX6 galaxy lists: hubs, gank pipes and starter systems lie in highsec of the galaxy, the same for any row "
    + "order, and only lists that nobody has set use them", () => withTmp((tmp) => {
    const season = buildSeason();
    const stations = REGISTRY_DATA_V1.catalog.flatMap((entry) => entry.stations);
    const limits = { maxHubs: 5, maxGankSystems: 4, maxRookieSystems: 8 };
    const lists = systemListsOf(season, stations, limits);
    const system = new Map(season.systems.map((s) => [s.id, s]));
    const withStation = new Set(stations.map(([, systemId]) => systemId));
    const factions = new Set(season.systems.filter((s) => s.zone === "high").map((s) => s.factionId));
    assert.ok(factions.size > 1);
    for (const ids of Object.values(lists)) {
      assert.ok(ids.length > 0 && new Set(ids).size === ids.length, JSON.stringify(lists));
      assert.ok(ids.every((id) => system.get(id).zone === "high"), JSON.stringify(lists));
    }
    assert.deepStrictEqual(new Set(lists.hubs.map((id) => system.get(id).factionId)), factions);
    assert.strictEqual(lists.hubs.length, factions.size);
    assert.ok([...lists.hubs, ...lists.rookies].every((id) => withStation.has(id)));
    assert.ok(lists.gankPipes.every((id) => !lists.hubs.includes(id)));
    const flipped = { ...season, systems: [...season.systems].reverse(), factions: [...season.factions].reverse(),
      links: season.links.map((l) => ({ ...l, a: l.b, b: l.a })).reverse() };
    assert.deepStrictEqual(systemListsOf(flipped, [...stations].reverse(), limits), lists);
    const fewer = systemListsOf(season, stations, { maxHubs: 2, maxGankSystems: 1, maxRookieSystems: 1 });
    assert.deepStrictEqual([fewer.hubs, fewer.gankPipes.length, fewer.rookies.length], [lists.hubs.slice(0, 2), 1, 1]);

    const usedBy = (globalObj, env = {}) => {
      const resolved = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: tmp, ...env } });
      const lines = [];
      const registry = createServiceRegistry({ defs: [], logger: { log: (l) => lines.push(l) } });
      const ctx = { config: resolved.config, configSources: resolved.sources, modDir: MOD_DIR,
        adapter: { getProbeReport: () => ({}), getDisabledModules: () => ({}),
          registerShutdownHook: () => ({ ok: false, reason: "test" }),
          readGalaxyContract: realAdapter(globalObj).readGalaxyContract } };
      assert.ok(registry.startAll(ctx).ok, lines.join("\n"));
      registry.stopAll("test");
      const { highsecLife, hubs, population, freeCorps } = ctx.config;
      return { given: resolved.config, ctx, lines, lists: [highsecLife.hubSystemIds, hubs.primarySystemIds,
        population.hubSystemIds, freeCorps.whCorps.haul.hubSystemIds, highsecLife.gank.systemIds,
        population.lifecycle.rookieSystemIds] };
    };
    const hubs = lists.hubs.join(",");
    const derived = [hubs, hubs, hubs, hubs, lists.gankPipes.join(","), lists.rookies.join(",")];
    const here = usedBy(globalWith(season));
    assert.deepStrictEqual(here.lists, derived);
    assert.strictEqual(here.ctx.config.highsecLife.gank.pollMs, here.given.highsecLife.gank.pollMs);
    assert.ok(here.lines.includes(`galaxy: lists hubs=${lists.hubs.length} main=${lists.hubs[0]} `
      + `gank=${lists.gankPipes.length} rookie=${lists.rookies.length}`), here.lines.join("\n"));
    const same = here.given.hubs.primarySystemIds;
    const set = usedBy(globalWith(season), { EVEJS_LNE_HUBS_PRIMARY_SYSTEM_IDS: same,
      EVEJS_LNE_HIGHSEC_LIFE_HUB_SYSTEM_IDS: "" });
    assert.deepStrictEqual(set.lists, [hubs, same, ...derived.slice(2)], "a set value wins even when it equals the default");
    const normal = usedBy({});
    assert.strictEqual(normal.ctx.config, normal.given);
  }));

  test("GX7 galaxy zarzakh: a season with Zarzakh brings it into the scope and keeps the Deathless Circle, a season "
    + "without it leaves both out, a bad entry is refused", () => withTmp((tmp) => {
    const zarzakhId = OUTSIDE[0];
    const read = (season) => readGalaxyContractFrom(buildWorldData(), globalWith(season));
    const plain = read(buildSeason());
    assert.ok(plain.ok);
    assert.strictEqual(plain.inScope(zarzakhId), false);
    const withIt = read(buildSeason("hash-a", { zarzakh: true }));
    assert.ok(withIt.ok);
    assert.deepStrictEqual([withIt.inScope(zarzakhId), withIt.isInGalaxy(zarzakhId)], [true, false]);
    assert.deepStrictEqual(read({ ...buildSeason(), zarzakh: { id: "x" } }), { ok: false, reason: "INVALID",
      detail: "zarzakh" });

    const coreConfig = configOf(tmp, { EVEJS_LNE_HIVE_ENABLED: "1", EVEJS_LNE_WORLD_CORE_PROTECTION_ENABLED: "1" });
    const { galaxy, season, graph, lines } = contextOf(tmp, buildSeason("hash-a", { zarzakh: true }));
    assert.ok([...graph.getSystemIds()].includes(zarzakhId));
    const built = createFactionRegistry(galaxy.registryData, { hullGroups: HULL_GROUPS, fleetRoles: FLEET_ROLES,
      operationTypes: OPERATION_TYPES, hostility: createHostility(), maxFactions: 64, maxCampaignSystems: 40,
      maxShipsPerFleet: 500, maxCompositionEntries: 32, maxResourceUnits: 1000000000, enabledFlags: ["hive"] });
    assert.ok(built.ok, JSON.stringify(built));
    const territorial = season.factions.map((f) => f.factionId);
    const active = built.registry.listActiveFactions().map((f) => f.factionId);
    assert.deepStrictEqual(active.filter((id) => !territorial.includes(id)).sort(), [TRIGLAVIANS, DEATHLESS]);
    const deathless = built.registry.getFaction(DEATHLESS);
    assert.deepStrictEqual([deathless.hqSystemId, [...deathless.homeRegionIds]], [zarzakhId, [10001000]]);
    assert.ok(!galaxy.droppedFactionIds.includes(DEATHLESS));
    assert.strictEqual(getCoreIndex(coreConfig).systems.get(zarzakhId), DEATHLESS);
    const on = lines.find((l) => l.startsWith("galaxy: on "));
    assert.ok(on && !on.includes(String(DEATHLESS)), lines.join("\n"));

    const old = contextOf(tmp);
    assert.ok(![...old.graph.getSystemIds()].includes(zarzakhId));
    assert.ok(old.galaxy.droppedFactionIds.includes(DEATHLESS));
    assert.strictEqual(getCoreIndex(coreConfig).systems.get(zarzakhId), undefined);
  }));

  test("GX8 galaxy start stations: one station per system first, the capital leads, nearer systems before farther "
    + "ones, extra stations in a used system only after every system has one", () => {
    const factionId = 500001;
    const capital = 30001000;
    const systems = [[capital, 0], [30001001, 1], [30001002, 2], [30001003, 3], [30001004, 4]]
      .map(([id, distCapital]) => ({ id, factionId, distCapital }));
    const rows = [
      [60000005, capital, 1000001], [60000001, capital, 1000001], [60000002, capital, 1000001],
      [60000003, capital, 1000001], [60000004, capital, 1000001],
      [60000013, 30001003, 1000001], [60000011, 30001001, 1000001], [60000012, 30001002, 1000001],
    ];
    const season = { factions: [{ factionId, capitalId: capital }], systems };
    const startOf = (limit) => registryForGalaxy(REGISTRY_DATA_V1, season, (id) => (id === factionId ? rows : []),
      { regionOf: () => 10000001, maxStartStations: limit }).data.factions
      .find((f) => f.factionId === factionId).startStations;
    const five = startOf(5);
    assert.deepStrictEqual(five.map((s) => s.systemId), [capital, 30001001, 30001002, 30001003, capital]);
    assert.deepStrictEqual(five.map((s) => s.stationId), [60000001, 60000011, 60000012, 60000013, 60000002]);
    assert.strictEqual(new Set(startOf(4).map((s) => s.systemId)).size, 4);
    assert.deepStrictEqual(startOf(2).map((s) => s.systemId), [capital, 30001001]);
  });
};
