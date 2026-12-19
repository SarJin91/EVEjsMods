"use strict";

const assert = require("node:assert");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

const config = require("../../config");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { readStaticMapFrom } = require("../../lib/adapter/staticMap");
const { buildUniverseGraph } = require("../../lib/graph/universeGraph");
const { createRouteFinder } = require("../../lib/graph/routes");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createViewRegistry } = require("../../lib/observer/views");
const { startScheduler } = require("../../lib/scheduler");
const { startFleets } = require("../../lib/fleets");
const { buildLeg, gateJumpsOf } = require("../../lib/fleets/travel");
const { startTreasury } = require("../../lib/economy/treasury");
const { createSurvivalRules } = require("../../lib/survival");
const { createFuel } = require("../../lib/economy/fuel");
const { createFuelRepository } = require("../../lib/economy/fuel/fuelRepository");
const { createFuelService } = require("../../lib/economy/fuel/fuelService");
const FS = require("../../lib/economy/fuel/schema");
const { loadSecurityBand } = require("../graph/fixtures/staticMap.fixture");
const { S, rawWorld } = require("../graph/fixtures/routeMap.fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START_MS = 1760000000000;
const FACTION = 500019;
const COMPOSITION = Object.freeze([{ hullGroup: "frigate", count: 5 }, { hullGroup: "cruiser", count: 3 }]);
const SHIPS = 8;
const PER_SHIP = 2;
const PER_JUMP = SHIPS * PER_SHIP;
const AVOID = Object.freeze({ avoidSecClasses: ["highsec", "lowsec"] });

const CONFIG = Object.freeze({
  enabled: true,
  modules: { scheduler: { enabled: true }, fleets: { enabled: true } },
  scheduler: { maxAttempts: 5, retryBaseMs: 1000, retryMaxMs: 600000, maxOpenEvents: 50000, maxPayloadBytes: 4096,
    intervalMs: 1000, sliceMs: 4, claimBatchSize: 8, catchUpLagMs: 60000, backlogCountCap: 4096,
    chainedHeadroom: 1000 },
  limits: { maxDueEventsPerPass: 64, maxSchedulerWorkMs: 8, maxCatchUpEventsPerPass: 32, maxVirtualFleets: 50 },
  fleets: { maxCompositionEntries: 32, maxShipsPerFleet: 500, maxFleetsPerOperation: 16, maxJsonBytes: 4096,
    maxListLimit: 500, travelTimeFactor: 1, refitMs: 600000, operationMaxOverdueRounds: 12 },
  persistence: { journalMaxPayloadBytes: 8192 },
  observer: {},
});

function survivalConfig(overrides = {}) {
  const out = {};
  for (const row of config.SCHEMA) {
    if (!row.key.startsWith("survival.")) continue;
    const parts = row.key.split(".");
    let node = out;
    for (const part of parts.slice(0, -1)) node = node[part] || (node[part] = {});
    node[parts[parts.length - 1]] = Object.prototype.hasOwnProperty.call(overrides, row.key)
      ? overrides[row.key] : row.default;
  }
  return out.survival;
}

const SEEDED_TREASURY = Object.freeze({
  readMarketAccountInDb: () => ({ ok: true, mode: "ready", seeded: true, balanceIsk: 0, boughtTodayIsk: 0 }),
  settleMarketInTx: () => ({ ok: false, reason: "TREASURY_INSUFFICIENT" }),
});

const ROUTE_MAX_JUMPS = 40;
const fuelConfig = (overrides) => ({ survival: survivalConfig(overrides), fleets: CONFIG.fleets,
  graph: { routeMaxJumps: ROUTE_MAX_JUMPS } });

function fakeSurvival({ on = true, price = 10 } = {}) {
  return { fuelOn: () => on, isotopeUnitIsk: () => (on ? price : null),
    unitsPerJumpForComposition: (comp) => (on ? comp.reduce((n, e) => n + e.count, 0) * PER_SHIP : 0) };
}

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function fixtureGraph() {
  const read = readStaticMapFrom({ ensureLoaded: () => rawWorld() }, loadSecurityBand());
  if (read.ok !== true) throw new Error(JSON.stringify(read));
  const built = buildUniverseGraph(read.map);
  if (built.ok !== true) throw new Error(JSON.stringify(built));
  const finder = createRouteFinder(built.graph, { cacheSize: 64, maxJumps: 40 });
  return Object.freeze({ ...built.graph, ...finder.publicApi });
}

async function withStores(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fuel-"));
  const open = [];
  let n = 0;
  const openNew = () => {
    n += 1;
    const file = path.join(tmp, `world${n}.sqlite`);
    seedDbFile(driver, file, { seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1 });
    if (!opened.ok) throw new Error(JSON.stringify(opened));
    open.push(opened.store);
    return opened;
  };
  try {
    return await fn(openNew);
  } finally {
    for (const s of open) s.close("test_cleanup");
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (_err) {}
  }
}

function boot(opened, extra = {}) {
  const clock = createManualClock(START_MS);
  const ids = createIdGenerator({ clock, rng: createRng(5) });
  const graph = extra.graph || fixtureGraph();
  const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
  const sr = startScheduler({ config: CONFIG, persistence: { ok: true, store: opened.store }, clock, ids,
    nowMs: () => 0 });
  if (!sr.ok) throw new Error(JSON.stringify(sr));
  const fr = startFleets({ config: CONFIG, persistence: { ok: true, store: opened.store, journal,
    worldSeed: opened.worldSeed }, clock, ids, scheduler: sr.scheduler,
  graph: { getGraph: () => ({ ok: true, graph }) }, views: createViewRegistry() });
  if (!fr.ok) throw new Error(JSON.stringify(fr));
  const env = { store: opened.store, scheduler: sr.scheduler, fleets: fr.fleets, journal, clock, fuel: null };
  env.attachFuel = (survival, overrides, more = {}) => {
    const r = createFuel({ fleets: env.fleets, survival, scheduler: env.scheduler, store: env.store, journal,
      config: fuelConfig(overrides), clock, telemetry: null, getTreasury: () => SEEDED_TREASURY, ...more });
    assert.ok(r.ok, JSON.stringify(r));
    env.fuel = r.fuel;
    return r.fuel;
  };
  if (extra.survival !== undefined) env.attachFuel(extra.survival, extra.overrides);
  return env;
}

function tx(env, fn) {
  const r = env.store.transaction("test", fn);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.value;
}

const rows = (env, sql, ...args) => tx(env, (db) => db.prepare(sql).all(...args));
const reserveOf = (env) => rows(env, `SELECT * FROM ${FS.RESERVES_TABLE} WHERE faction_id = ?`, FACTION)[0] || null;

function seedReserve(env, units) {
  const repo = createFuelRepository({ journal: env.journal });
  const r = tx(env, (db) => repo.seedIfMissingInTx(db, { factionId: FACTION, units, at: START_MS },
    FS.seedKey(FACTION)));
  assert.ok(r.ok && r.seeded, JSON.stringify(r));
  return repo;
}

function fundedTreasury(env, isk) {
  const cfg = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_TREASURY_ENABLED: "1" } }).config;
  const t = startTreasury({ config: cfg, persistence: { ok: true, store: env.store, journal: env.journal },
    clock: env.clock, getTrade: () => null });
  assert.ok(t.ok, JSON.stringify(t));
  tx(env, (db) => {
    const s = t.treasury.seedAllianceInTx(db, FACTION, START_MS);
    assert.ok(s.ok, JSON.stringify(s));
    const c = t.treasury.creditIncomeInTx(db, { factionId: FACTION, isk, at: START_MS }, "fuel-test:income");
    assert.ok(c.ok, JSON.stringify(c));
  });
  return t.treasury;
}

function drainReserve(env, at) {
  const repo = createFuelRepository({ journal: env.journal });
  const left = reserveOf(env).units;
  tx(env, (db) => repo.debitInTx(db, { factionId: FACTION, units: left, partial: true, at }));
  assert.strictEqual(reserveOf(env).units, 0);
  return repo;
}

const eventOf = (env, key) => rows(env, "SELECT state, outcome FROM world_scheduled_events WHERE idempotency_key = ?",
  key)[0];

function fleetOf(env, fleetId) {
  const r = env.fleets.getFleet(fleetId);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.fleet;
}

function orderedFleet(env, tag, opts = {}) {
  const created = env.fleets.createFleet({ factionId: FACTION, currentSystemId: opts.from || S.N0,
    homeSystemId: opts.home === undefined ? S.N0 : opts.home, fleetRole: opts.role || "invasion",
    composition: COMPOSITION }, `${tag}:create`);
  if (!created.ok) throw new Error(JSON.stringify(created));
  const op = env.fleets.createOperation({ operationType: "invasion", factionId: FACTION,
    originSystemId: opts.from || S.N0, targetSystemId: S.N9, objective: "capture",
    fleets: [{ fleetId: created.fleetId, expectedVersion: 1 }] }, `${tag}:op`);
  if (!op.ok) throw new Error(JSON.stringify(op));
  return created.fleetId;
}

function planOk(env, input, key) {
  const r = env.fleets.planTravel(input, key);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("FU1 without Outlands a leg plans exactly as before and no reserve row appears", async () => {
    await withStores(driver, async (openNew) => {
      const plain = boot(openNew());
      const absent = createSurvivalRules({ read: () => ({ ok: false, reason: "ABSENT" }),
        config: { survival: survivalConfig() }, clock: { now: () => START_MS } });
      const withAbsent = boot(openNew(), { survival: absent });
      const fuelOff = boot(openNew(), { survival: fakeSurvival(), overrides: { "survival.fuel.enabled": false } });
      assert.ok(withAbsent.fuel !== null && fuelOff.fuel !== null, "fuel hook registered");
      const results = [plain, withAbsent, fuelOff].map((env) => {
        const fleetId = orderedFleet(env, "fu1");
        const r = planOk(env, { fleetId, targetSystemId: S.N5, constraints: AVOID }, "fu1:plan");
        return { r, fleet: fleetOf(env, fleetId) };
      });
      assert.deepStrictEqual(results[1], results[0]);
      assert.deepStrictEqual(results[2], results[0]);
      for (const env of [withAbsent, fuelOff]) {
        assert.strictEqual(rows(env, `SELECT count(*) AS n FROM ${FS.RESERVES_TABLE}`)[0].n, 0);
      }
    });
  });

  needsDriver("FU2 a leg charges units per jump times the gate jumps, a wormhole edge is free", async () => {
    await withStores(driver, async (openNew) => {
      const env = boot(openNew(), { survival: fakeSurvival() });
      const seen = [];
      env.fleets.addLegCostHook((_tx, leg) => {
        seen.push(leg.gateJumps);
        return { ok: true };
      });
      const fleetId = orderedFleet(env, "fu2");
      const r = planOk(env, { fleetId, targetSystemId: S.N5, constraints: AVOID }, "fu2:plan");
      assert.deepStrictEqual(seen, [r.jumps]);
      const seed = survivalConfig()["fuel"].seedMinUnits;
      const row = reserveOf(env);
      assert.deepStrictEqual([row.seeded_units, row.units, row.spent_total],
        [seed, seed - PER_JUMP * r.jumps, PER_JUMP * r.jumps]);

      const base = { systems: [1, 2, 3, 4], departAt: 0, jumpMs: 10, graphVersion: 1, mode: "travel",
        observed: true };
      const gate = buildLeg(base);
      const wh = buildLeg({ ...base, constraints: { wormholes: true },
        wormholeEdges: [{ i: 1, pairKey: "wh:1-2", expiresAt: 0 }] });
      assert.ok(gate.ok && wh.ok, JSON.stringify([gate, wh]));
      assert.deepStrictEqual([gateJumpsOf(gate.leg), gateJumpsOf(wh.leg)], [3, 2]);
    });
  });

  needsDriver("FU3 a short reserve refuses an invasion leg and rolls the whole leg back", async () => {
    await withStores(driver, async (openNew) => {
      const env = boot(openNew(), { survival: fakeSurvival() });
      seedReserve(env, 5);
      const fleetId = orderedFleet(env, "fu3");
      const before = fleetOf(env, fleetId);
      const r = env.fleets.planTravel({ fleetId, targetSystemId: S.N5, constraints: AVOID }, "fu3:plan");
      assert.deepStrictEqual([r.ok, r.reason], [false, "GATE_FUEL_SHORT"]);
      assert.deepStrictEqual(fleetOf(env, fleetId), before);
      assert.strictEqual(rows(env, "SELECT count(*) AS n FROM world_scheduled_events WHERE event_type = ?",
        "FLEET_ARRIVAL")[0].n, 0);
      const row = reserveOf(env);
      assert.deepStrictEqual([row.units, row.version, row.spent_total], [5, 1, 0]);
      const view = tx(env, (db) => env.fuel.readFactionFuelInTx(db, FACTION));
      assert.deepStrictEqual({ ...view.fuel }, { units: 5, jumpsLeft: 0, spentTotal: 0, boughtTotal: 0,
        shortfallTotal: 0, refused: 1 });
    });
  });

  needsDriver("FU3b a faction of an exempt kind jumps on a short reserve without paying", async () => {
    await withStores(driver, async (openNew) => {
      const kinds = new Map([[FACTION, "hive"]]);
      const registry = { getFaction: (id) => (kinds.has(id) ? { factionId: id, kind: kinds.get(id) } : null) };
      const env = boot(openNew());
      env.attachFuel(fakeSurvival(), {}, { getRegistry: () => registry });
      seedReserve(env, 5);
      const hive = orderedFleet(env, "fu3b");
      planOk(env, { fleetId: hive, targetSystemId: S.N5, constraints: AVOID }, "fu3b:plan");
      assert.strictEqual(fleetOf(env, hive).state, "TRAVELLING");
      const row = reserveOf(env);
      assert.deepStrictEqual([row.units, row.version, row.spent_total], [5, 1, 0]);
      assert.strictEqual(env.fuel.getStatus().exempt, 1);

      kinds.set(FACTION, "pirate");
      const pirate = orderedFleet(env, "fu3b-pirate");
      const refused = env.fleets.planTravel({ fleetId: pirate, targetSystemId: S.N5, constraints: AVOID },
        "fu3b-pirate:plan");
      assert.deepStrictEqual([refused.ok, refused.reason], [false, "GATE_FUEL_SHORT"]);
    });
  });

  needsDriver("FU3c a faction with no ready treasury and no offer station jumps free, any fuel source refuses", async () => {
    await withStores(driver, async (openNew) => {
      const registry = { getFaction: (id) => ({ factionId: id, kind: "neutral" }) };
      const holder = { treasury: null, stations: [] };
      const trade = { getMode: () => "run", planOfferInTx: () => ({ ok: false }),
        offers: { listOpenBuysOfTypes: () => ({ ok: true, offers: [] }) } };
      const stations = { getMode: () => "ready",
        repository: { listStationsOfFaction: () => ({ ok: true, records: holder.stations }) } };
      const env = boot(openNew());
      env.attachFuel({ ...fakeSurvival(), fuelTypeIds: () => [16274] }, {}, { getRegistry: () => registry,
        getTreasury: () => holder.treasury, getTrade: () => trade, getStations: () => stations });
      seedReserve(env, 5);
      const free = orderedFleet(env, "fu3c");
      planOk(env, { fleetId: free, targetSystemId: S.N5, constraints: AVOID }, "fu3c:plan");
      assert.strictEqual(fleetOf(env, free).state, "TRAVELLING");
      assert.deepStrictEqual([reserveOf(env).units, reserveOf(env).spent_total], [5, 0]);
      assert.strictEqual(env.fuel.getStatus().exempt, 1);

      holder.stations = [{ stationId: 60000001, kind: "npc", systemId: S.N0, ownerCorporationId: 1000001 }];
      const viaStation = orderedFleet(env, "fu3c-station");
      const r1 = env.fleets.planTravel({ fleetId: viaStation, targetSystemId: S.N5, constraints: AVOID },
        "fu3c-station:plan");
      assert.deepStrictEqual([r1.ok, r1.reason], [false, "GATE_FUEL_SHORT"]);

      holder.stations = [];
      holder.treasury = fundedTreasury(env, 1);
      const viaTreasury = orderedFleet(env, "fu3c-treasury");
      const r2 = env.fleets.planTravel({ fleetId: viaTreasury, targetSystemId: S.N5, constraints: AVOID },
        "fu3c-treasury:plan");
      assert.deepStrictEqual([r2.ok, r2.reason], [false, "GATE_FUEL_SHORT"]);
      assert.strictEqual(env.fuel.getStatus().exempt, 1);
    });
  });

  const strandedSources = (treasury) => {
    const calls = { stations: 0 };
    const trade = { getMode: () => "run", planOfferInTx: () => ({ ok: false }),
      offers: { listOpenBuysOfTypes: () => ({ ok: true, offers: [] }) } };
    const stations = { getMode: () => "ready", repository: { listStationsOfFaction: () => {
      calls.stations += 1;
      return { ok: true, records: [] };
    } } };
    const deps = { getRegistry: () => ({ getFaction: (id) => ({ factionId: id, kind: "neutral" }) }),
      getTreasury: () => treasury, getTrade: () => trade, getStations: () => stations };
    return { calls, deps, survival: { ...fakeSurvival(), fuelTypeIds: () => [16274] } };
  };

  needsDriver("FU3d a stranded faction pays from its reserve first and jumps free only when it runs short", async () => {
    await withStores(driver, async (openNew) => {
      const src = strandedSources(null);
      const env = boot(openNew());
      env.attachFuel(src.survival, {}, src.deps);
      seedReserve(env, 1000);
      const paying = orderedFleet(env, "fu3d");
      const leg = planOk(env, { fleetId: paying, targetSystemId: S.N5, constraints: AVOID }, "fu3d:plan");
      assert.deepStrictEqual([reserveOf(env).spent_total, env.fuel.getStatus().exempt], [PER_JUMP * leg.jumps, 0]);

      drainReserve(env, START_MS);
      const free = orderedFleet(env, "fu3d-free");
      planOk(env, { fleetId: free, targetSystemId: S.N5, constraints: AVOID }, "fu3d-free:plan");
      assert.strictEqual(fleetOf(env, free).state, "TRAVELLING");
      assert.strictEqual(env.fuel.getStatus().exempt, 1);
    });
  });

  needsDriver("FU3e a failed treasury read gives no exemption and sets lastError", async () => {
    await withStores(driver, async (openNew) => {
      const broken = { readMarketAccountInDb: () => ({ ok: false, reason: "TREASURY_READ_BROKEN" }),
        settleMarketInTx: () => ({ ok: false, reason: "TREASURY_READ_BROKEN" }) };
      const src = strandedSources(broken);
      const env = boot(openNew());
      env.attachFuel(src.survival, {}, src.deps);
      seedReserve(env, 5);
      const fleetId = orderedFleet(env, "fu3e");
      const r = env.fleets.planTravel({ fleetId, targetSystemId: S.N5, constraints: AVOID }, "fu3e:plan");
      assert.deepStrictEqual([r.ok, r.reason], [false, "GATE_FUEL_SHORT"]);
      const status = env.fuel.getStatus();
      assert.strictEqual(status.exempt, 0);
      assert.match(String(status.lastError), /TREASURY_READ_BROKEN/);
    });
  });

  needsDriver("FU3f with the treasury off in config the stranded result is cached between legs", async () => {
    await withStores(driver, async (openNew) => {
      const src = strandedSources(null);
      const env = boot(openNew());
      env.attachFuel(src.survival, {}, { ...src.deps, config: { ...fuelConfig({}), treasury: { enabled: false } } });
      seedReserve(env, 5);
      for (const tag of ["fu3f-a", "fu3f-b"]) {
        const fleetId = orderedFleet(env, tag);
        planOk(env, { fleetId, targetSystemId: S.N5, constraints: AVOID }, `${tag}:plan`);
      }
      assert.deepStrictEqual([env.fuel.getStatus().exempt, src.calls.stations], [2, 1]);
    });
  });

  needsDriver("FU4 retreat, the way home and an unrefused role travel on an empty reserve", async () => {
    await withStores(driver, async (openNew) => {
      const env = boot(openNew(), { survival: fakeSurvival() });
      seedReserve(env, 1000);
      const invader = orderedFleet(env, "fu4a", { home: null });
      const out = planOk(env, { fleetId: invader, targetSystemId: S.N5, constraints: AVOID }, "fu4a:plan");
      env.clock.set(out.arriveAt);
      const pass = await env.scheduler.runPass();
      assert.ok(pass.ok, JSON.stringify(pass));
      assert.strictEqual(fleetOf(env, invader).state, "STAGED");
      const repo = createFuelRepository({ journal: env.journal });
      const left = reserveOf(env).units;
      tx(env, (db) => repo.debitInTx(db, { factionId: FACTION, units: left, partial: true, at: out.arriveAt }));
      assert.strictEqual(reserveOf(env).units, 0);

      const back = env.fleets.retreat({ fleetId: invader, targetSystemId: S.N0, constraints: AVOID },
        "fu4a:retreat");
      assert.strictEqual(back.ok, true, JSON.stringify(back));
      const home = orderedFleet(env, "fu4b", { from: S.N5, home: S.N0 });
      const homeLeg = planOk(env, { fleetId: home, targetSystemId: S.N0, constraints: AVOID }, "fu4b:plan");
      const hauler = orderedFleet(env, "fu4c", { role: "logistics" });
      const haul = planOk(env, { fleetId: hauler, targetSystemId: S.N5, constraints: AVOID }, "fu4c:plan");
      const row = reserveOf(env);
      assert.strictEqual(row.units, 0);
      assert.strictEqual(row.shortfall_total, PER_JUMP * (back.jumps + homeLeg.jumps + haul.jumps));
    });
  });

  needsDriver("FU5 a repeated leg key charges once and a restart does not seed again", async () => {
    await withStores(driver, async (openNew) => {
      const env = boot(openNew(), { survival: fakeSurvival() });
      const fleetId = orderedFleet(env, "fu5");
      const first = planOk(env, { fleetId, targetSystemId: S.N5, constraints: AVOID }, "fu5:plan");
      const again = planOk(env, { fleetId, targetSystemId: S.N5, constraints: AVOID }, "fu5:plan");
      assert.strictEqual(again.duplicate, true);
      const charged = reserveOf(env);
      assert.strictEqual(charged.spent_total, PER_JUMP * first.jumps);

      env.fuel.stop();
      const restarted = env.attachFuel(fakeSurvival());
      const other = orderedFleet(env, "fu5b");
      const next = planOk(env, { fleetId: other, targetSystemId: S.N5, constraints: AVOID }, "fu5b:plan");
      const row = reserveOf(env);
      assert.strictEqual(row.seeded_units, charged.seeded_units);
      assert.strictEqual(row.spent_total, PER_JUMP * (first.jumps + next.jumps));
      assert.strictEqual(restarted.getStatus().seeded, 0);
      assert.strictEqual(rows(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key = ?",
        FS.seedKey(FACTION))[0].n, 1);
    });
  });

  needsDriver("FU6 a purchase buys the deficit at the isotope price within the spend cap, once per key", async () => {
    await withStores(driver, async (openNew) => {
      const env = boot(openNew());
      const treasury = fundedTreasury(env, 1000);
      const repository = seedReserve(env, 100);
      orderedFleet(env, "fu6");
      const settings = fuelConfig({ "survival.fuel.maxSpendPermille": 200 });
      const service = createFuelService({ survival: fakeSurvival({ price: 9.5 }), journal: env.journal, repository,
        fleetRepository: env.fleets.repository, scheduler: env.scheduler, getTreasury: () => treasury,
        config: settings });
      const interval = settings.survival.fuel.purchaseIntervalMs;
      const ev = { eventType: FS.PURCHASE_EVENT, dueAt: START_MS, payload: { factionId: FACTION } };
      const res = service.onPurchase(ev, { anchorAt: START_MS });
      assert.strictEqual(res.ok, true, JSON.stringify(res));
      assert.strictEqual(res.reschedule.dueAt, (Math.floor(START_MS / interval) + 1) * interval);
      const bought = tx(env, (db) => res.effect(db));
      assert.deepStrictEqual({ units: bought.units, isk: bought.isk }, { units: 20, isk: 200 });
      const account = () => tx(env, (db) => treasury.readMarketAccountInDb(db, FACTION, START_MS));
      assert.deepStrictEqual([account().balanceIsk, account().boughtTodayIsk], [800, 200]);
      assert.deepStrictEqual([reserveOf(env).units, reserveOf(env).bought_total], [120, 20]);

      const repeat = tx(env, (db) => service.onPurchase(ev, { anchorAt: START_MS }).effect(db));
      assert.strictEqual(repeat.duplicate, true);
      assert.deepStrictEqual([account().balanceIsk, reserveOf(env).units], [800, 120]);
    });
  });

  needsDriver("FU7 a fleet in flight replans a broken route on an empty reserve without a charge", async () => {
    await withStores(driver, async (openNew) => {
      let broken = false;
      const base = fixtureGraph();
      const graph = Object.freeze({ ...base, validateRoute: (route) => (broken && route[1] === S.N5
        ? { ok: false, reason: "BROKEN_EDGE", at: 1 } : base.validateRoute(route)) });
      const env = boot(openNew(), { survival: fakeSurvival(), graph });
      seedReserve(env, 1000);
      const fleetId = orderedFleet(env, "fu7");
      const plan = planOk(env, { fleetId, targetSystemId: S.N9, constraints: AVOID }, "fu7:plan");
      drainReserve(env, plan.departAt);
      const before = reserveOf(env);
      broken = true;
      env.clock.set(plan.arriveAt);
      const pass = await env.scheduler.runPass();
      assert.ok(pass.ok, JSON.stringify(pass));
      const ev = eventOf(env, `arrival:${fleetId}:1`);
      assert.strictEqual(ev.state, "DONE", JSON.stringify(ev));
      assert.ok(["REPLANNED", "HALTED"].includes(ev.outcome), JSON.stringify(ev));
      assert.deepStrictEqual(reserveOf(env), before);
    });
  });

  needsDriver("FU8 a leg longer than the reserve target still departs on a new world and after a purchase", async () => {
    await withStores(driver, async (openNew) => {
      const overrides = { "survival.fuel.seedJumps": 1, "survival.fuel.reserveTargetJumps": 1,
        "survival.fuel.seedMinUnits": 0, "survival.fuel.maxSpendPermille": 1000 };
      const env = boot(openNew(), { survival: fakeSurvival(), overrides });
      const first = orderedFleet(env, "fu8a");
      const leg = planOk(env, { fleetId: first, targetSystemId: S.N9, constraints: AVOID }, "fu8a:plan");
      assert.ok(leg.jumps > 1, JSON.stringify(leg));
      assert.strictEqual(reserveOf(env).seeded_units, ROUTE_MAX_JUMPS * PER_JUMP);

      const repository = drainReserve(env, leg.departAt);
      const second = orderedFleet(env, "fu8b");
      const refused = env.fleets.planTravel({ fleetId: second, targetSystemId: S.N9, constraints: AVOID }, "fu8b:try");
      assert.deepStrictEqual([refused.ok, refused.reason], [false, "GATE_FUEL_SHORT"]);

      const treasury = fundedTreasury(env, 1000000);
      const service = createFuelService({ survival: fakeSurvival(), journal: env.journal, repository,
        fleetRepository: env.fleets.repository, scheduler: env.scheduler, getTreasury: () => treasury,
        config: fuelConfig(overrides) });
      const ev = { eventType: FS.PURCHASE_EVENT, dueAt: START_MS, payload: { factionId: FACTION } };
      const bought = tx(env, (db) => service.onPurchase(ev, { anchorAt: START_MS }).effect(db));
      assert.strictEqual(bought.units, ROUTE_MAX_JUMPS * 2 * PER_JUMP);
      planOk(env, { fleetId: second, targetSystemId: S.N9, constraints: AVOID }, "fu8b:plan");
    });
  });
};
