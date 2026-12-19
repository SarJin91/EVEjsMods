"use strict";

const assert = require("node:assert");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

const config = require("../../../config");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../../lib/adapter/sqliteDriver");
const { readStaticMapFrom } = require("../../../lib/adapter/staticMap");
const { buildUniverseGraph } = require("../../../lib/graph/universeGraph");
const { createRouteFinder } = require("../../../lib/graph/routes");
const { openStore } = require("../../../lib/persistence/store");
const { createJournal } = require("../../../lib/persistence/journal");
const { JOURNAL_TABLE } = require("../../../lib/persistence/migrations");
const { planReset, applyReset } = require("../../../lib/persistence/worldReset");
const { createManualClock } = require("../../../lib/util/clock");
const { createRng } = require("../../../lib/util/rng");
const { createIdGenerator } = require("../../../lib/util/ids");
const { createViewRegistry } = require("../../../lib/observer/views");
const { startScheduler } = require("../../../lib/scheduler");
const { startFleets } = require("../../../lib/fleets");
const { createFuel } = require("../../../lib/economy/fuel");
const { createFuelRepository } = require("../../../lib/economy/fuel/fuelRepository");
const FS = require("../../../lib/economy/fuel/schema");
const { startFuelDepots } = require("../../../lib/economy/fuelDepots");
const S = require("../../../lib/economy/fuelDepots/schema");
const { startPayers } = require("../../../lib/economy/payers");
const { CAPSULEER_FACTION_ID } = require("../../../lib/strategy/data/capsuleers");
const { seedDbFile } = require("../../_support/dbTemplate");
const { loadSecurityBand } = require("../../graph/fixtures/staticMap.fixture");
const { S: SYS, rawWorld } = require("../../graph/fixtures/routeMap.fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const START_MS = 1760000000000;
const FACTION = 500019;
const COMPOSITION = Object.freeze([{ hullGroup: "frigate", count: 5 }, { hullGroup: "cruiser", count: 3 }]);
const PER_SHIP = 2;
const PER_JUMP = 8 * PER_SHIP;
const CAPACITY = PER_JUMP * 4;
const AVOID = Object.freeze({ avoidSecClasses: ["highsec", "lowsec"] });
const ISOTOPE = 16274;
const PRICE = 700;
const TREASURY_ISK = 10000000;
const HOLD_MS = 120000;

const CONFIG = Object.freeze({
  enabled: true,
  modules: { scheduler: { enabled: true }, fleets: { enabled: true } },
  scheduler: { maxAttempts: 50, retryBaseMs: 1000, retryMaxMs: 600000, maxOpenEvents: 50000, maxPayloadBytes: 4096,
    intervalMs: 1000, sliceMs: 4, claimBatchSize: 8, catchUpLagMs: 60000, backlogCountCap: 4096,
    chainedHeadroom: 1000 },
  limits: { maxDueEventsPerPass: 64, maxSchedulerWorkMs: 50, maxCatchUpEventsPerPass: 32, maxVirtualFleets: 50 },
  fleets: { maxCompositionEntries: 32, maxShipsPerFleet: 500, maxFleetsPerOperation: 16, maxJsonBytes: 4096,
    maxListLimit: 500, travelTimeFactor: 1, refitMs: 600000, operationMaxOverdueRounds: 12 },
  persistence: { journalMaxPayloadBytes: 8192 },
  observer: {},
});

function resolved(fleetsOn, extraEnv) {
  return config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_FUEL_DEPOTS_ENABLED: "1",
    EVEJS_LNE_FUEL_DEPOTS_FLEETS_ENABLED: fleetsOn ? "1" : "0", ...(extraEnv || {}) } }).config;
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

function fakeSurvival(isotopeIsk) {
  return { fuelOn: () => true, isotopeUnitIsk: () => isotopeIsk || 10, fuelTypeIds: () => [ISOTOPE],
    unitsPerJumpForComposition: (comp) => comp.reduce((n, e) => n + e.count, 0) * PER_SHIP };
}

function fakeTreasury() {
  const t = { balance: TREASURY_ISK, keys: new Map() };
  t.api = {
    readMarketAccountInDb: () => ({ ok: true, mode: "ready", seeded: true, balanceIsk: t.balance, boughtTodayIsk: 0 }),
    settleMarketInTx: (_db, spec, key) => {
      if (t.keys.has(key)) return { ok: true, duplicate: true, balanceIsk: t.balance };
      t.keys.set(key, spec);
      t.balance += spec.salesIsk - spec.buysIsk;
      return { ok: true, duplicate: false, balanceIsk: t.balance };
    },
    readMarketSettledInDb: (_db, key) => ({ ok: true, mode: "ready", found: t.keys.has(key), at: null }),
    refundMarketBuyInTx: (_db, spec, _chargeKey, key) => {
      if (t.keys.has(key)) return { ok: true, duplicate: true, balanceIsk: t.balance };
      t.keys.set(key, spec);
      t.balance += spec.isk;
      return { ok: true, duplicate: false, balanceIsk: t.balance };
    },
  };
  return t;
}

function fakeGame() {
  const g = { depots: new Map(), stacks: new Map(), receipts: new Set(), effects: new Map(), wallets: new Map(),
    standings: new Map(), crashOnce: new Set() };
  g.addDepot = (itemId, systemId, ownerId, units, standing) => {
    g.depots.set(itemId, { itemId, typeId: 33474, systemId, ownerId, active: true, reinforced: false, inSpace: true });
    g.stacks.set(itemId * 10, { depot: itemId, typeId: ISOTOPE, units });
    g.standings.set(ownerId, standing === undefined ? 0 : standing);
  };
  const effect = (key) => {
    g.effects.set(key, (g.effects.get(key) || 0) + 1);
    if (g.crashOnce.has(key)) {
      g.crashOnce.delete(key);
      throw new Error(`crash after ${key}`);
    }
  };
  g.seam = {
    checkSeams: () => ({ ok: true }),
    readDepot: (itemId) => (g.depots.has(itemId) ? { ok: true, depot: g.depots.get(itemId) }
      : { ok: false, reason: "NOT_FOUND" }),
    measureRange: (characterId, itemId) => ({ ok: true, systemId: g.depots.get(itemId).systemId, shipId: 1,
      shipTypeId: 1, distanceMeters: 100 }),
    readDepotLines: (itemId, o) => ({ ok: true, truncated: false, lines: [...g.stacks]
      .filter(([, s]) => s.depot === itemId && s.units > 0 && o.typeIds.includes(s.typeId))
      .map(([id, s]) => ({ itemId: id, typeId: s.typeId, units: s.units })) }),
    readReceipt: (key) => ({ ok: true, found: g.receipts.has(key) }),
    consumeUnits: (spec) => {
      if (g.receipts.has(spec.receiptKey)) return { ok: true, duplicate: true };
      const stack = g.stacks.get(spec.itemId);
      if (!stack || stack.units < spec.units) return { ok: false, reason: "INSUFFICIENT_ITEMS", permanent: true };
      stack.units -= spec.units;
      g.receipts.add(spec.receiptKey);
      effect(spec.receiptKey);
      return { ok: true, duplicate: false };
    },
    adjustWallet: async (spec) => {
      if (g.receipts.has(spec.key)) return { ok: true, duplicate: true };
      g.wallets.set(spec.characterId, (g.wallets.get(spec.characterId) || 0) + spec.amountIsk);
      g.receipts.add(spec.key);
      effect(spec.key);
      return { ok: true, duplicate: false };
    },
    retireReceipts: () => ({ ok: true, removed: 0 }),
  };
  g.adapter = { fuelDepotSpace: g.seam,
    readItemTypeFacts: (typeIds) => ({ ok: true, facts: new Map(typeIds.map((t) => [t, { volume: 1 }])) }),
    readCharacterStanding: (characterId) => ({ ok: true, found: true, standing: g.standings.get(characterId) || 0 }) };
  return g;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needs = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  async function withStore(fn) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fstop-"));
    const stores = [];
    const openNew = () => {
      const file = path.join(tmp, `world${stores.length + 1}.sqlite`);
      seedDbFile(driver, file, { seed: 1 });
      const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 50, randomSeed: () => 1 });
      if (!opened.ok) throw new Error(JSON.stringify(opened));
      stores.push(opened.store);
      return opened;
    };
    try {
      return await fn(openNew);
    } finally {
      for (const s of stores) s.close("test_cleanup");
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (_err) {}
    }
  }

  function boot(opened, opts) {
    const o = opts || {};
    const clock = o.clock || createManualClock(START_MS);
    const ids = createIdGenerator({ clock, rng: createRng(o.seed || 5) });
    const cfg = resolved(o.fleetsOn !== false, o.env);
    const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
    const sr = startScheduler({ config: CONFIG, persistence: { ok: true, store: opened.store }, clock, ids,
      nowMs: () => 0 });
    if (!sr.ok) throw new Error(JSON.stringify(sr));
    const fr = startFleets({ config: CONFIG, persistence: { ok: true, store: opened.store, journal,
      worldSeed: opened.worldSeed }, clock, ids, scheduler: sr.scheduler,
    graph: { getGraph: () => ({ ok: true, graph: o.graph }) }, views: createViewRegistry() });
    if (!fr.ok) throw new Error(JSON.stringify(fr));
    const counts = {};
    const telemetry = { count: (name, n) => { counts[name] = (counts[name] || 0) + n; } };
    const env = { store: opened.store, scheduler: sr.scheduler, fleets: fr.fleets, journal, clock, counts,
      fuel: null, depots: null, service: null };
    const survival = fakeSurvival(o.isotopeIsk);
    const fd = startFuelDepots({ config: { fuelDepots: cfg.fuelDepots, survival: cfg.survival, payers: cfg.payers },
      persistence: { ok: true, store: opened.store, journal, worldSeed: opened.worldSeed }, clock,
      scheduler: sr.scheduler, getSurvival: () => survival, adapter: o.game.adapter, telemetry,
      getTreasury: () => o.treasury.api, getFuel: () => env.fuel });
    if (!fd.ok) throw new Error(JSON.stringify(fd));
    env.depots = fd.fuelDepots;
    env.service = fd.service;
    const fuel = createFuel({ fleets: fr.fleets, survival, scheduler: sr.scheduler, store: opened.store, journal,
      config: { survival: cfg.survival, fleets: CONFIG.fleets, graph: { routeMaxJumps: 40 },
        fuelDepots: cfg.fuelDepots, payers: cfg.payers }, clock, telemetry, getTreasury: () => o.treasury.api,
      getDepotChannel: () => env.depots, getTrade: () => o.trade || null, getStations: () => o.stations || null });
    if (!fuel.ok) throw new Error(JSON.stringify(fuel));
    env.fuel = fuel.fuel;
    env.tx = (fn) => {
      const r = opened.store.transaction("test", fn);
      if (!r.ok) throw new Error(JSON.stringify(r));
      return r.value;
    };
    env.rows = (sql, ...args) => env.tx((db) => db.prepare(sql).all(...args));
    env.settle = async (until) => {
      for (let i = 0; i < 200; i += 1) {
        await env.scheduler.runPass();
        await env.service.idle();
        if (until()) return;
        clock.advance(300000);
      }
    };
    env.stop = () => {
      env.fuel.stop();
      env.depots.stop();
      env.fleets.stop();
      env.scheduler.stop("test");
    };
    return env;
  }

  function fleetWithTank(env, tag, tankUnits, factionId = FACTION) {
    const created = env.fleets.createFleet({ factionId, currentSystemId: SYS.N0, homeSystemId: SYS.N9,
      fleetRole: "invasion", composition: COMPOSITION }, `${tag}:create`);
    if (!created.ok) throw new Error(JSON.stringify(created));
    const op = env.fleets.createOperation({ operationType: "invasion", factionId, originSystemId: SYS.N0,
      targetSystemId: SYS.N9, objective: "capture", fleets: [{ fleetId: created.fleetId, expectedVersion: 1 }] },
    `${tag}:op`);
    if (!op.ok) throw new Error(JSON.stringify(op));
    const repo = createFuelRepository({ journal: env.journal });
    env.tx((db) => {
      const seeded = repo.seedIfMissingInTx(db, { factionId, units: 1000, at: START_MS },
        FS.seedKey(factionId));
      assert.ok(seeded.ok, JSON.stringify(seeded));
      if (tankUnits !== null) {
        const w = repo.writeTankInTx(db, { fleetId: created.fleetId, units: tankUnits, capacity: CAPACITY,
          at: START_MS });
        assert.ok(w.ok, JSON.stringify(w));
      }
    });
    return created.fleetId;
  }

  function openDepots(env, game) {
    const out = new Map();
    for (const d of game.depots.values()) {
      const r = env.depots.openDepot({ characterId: d.ownerId, itemId: d.itemId, unitPriceIsk: PRICE, at: START_MS });
      assert.ok(r.ok, JSON.stringify(r));
      out.set(d.itemId, r.depotId);
    }
    return out;
  }

  const tankOf = (env, fleetId) => env.rows(`SELECT * FROM ${FS.FLEET_TANKS_TABLE} WHERE fleet_id = ?`, fleetId)[0];
  const salesOf = (env) => env.rows(`SELECT * FROM ${S.SALES_TABLE} ORDER BY sale_id`);
  const reserveUnits = (env, factionId = FACTION) => env.rows(`SELECT units FROM ${FS.RESERVES_TABLE} `
    + "WHERE faction_id = ?", factionId)[0].units;

  function plan(env, fleetId, key) {
    const r = env.fleets.planTravel({ fleetId, targetSystemId: SYS.N7, constraints: AVOID }, key);
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(r.jumps, 3);
    return r;
  }

  needs("fleet-stops: a tank of 1.5 jumps on a 3 jump route stops at the friendly depot of the 2nd system, books "
    + "the sale due on arrival there and lengthens the leg by the hold; off plans as before", async () => {
    await withStore(async (openNew) => {
      const graph = fixtureGraph();
      const game = fakeGame();
      game.addDepot(7001, SYS.N0, 90000001, 1000, -8);
      game.addDepot(7002, SYS.N5, 90000002, 1000, 2);
      const treasury = fakeTreasury();
      const env = boot(openNew(), { graph, game, treasury });
      const depotIds = openDepots(env, game);
      const fleetId = fleetWithTank(env, "fs1", PER_JUMP * 1.5);
      const r = plan(env, fleetId, "fs1:plan");

      const offGame = fakeGame();
      offGame.addDepot(7002, SYS.N5, 90000002, 1000, 2);
      const off = boot(openNew(), { graph, game: offGame, treasury: fakeTreasury(), fleetsOn: false });
      openDepots(off, offGame);
      const offFleet = fleetWithTank(off, "fs1", null);
      const r0 = plan(off, offFleet, "fs1:plan");
      assert.deepStrictEqual([salesOf(off).length, tankOf(off, offFleet), reserveUnits(off)],
        [0, undefined, 1000 - 3 * PER_JUMP]);

      const sales = salesOf(env);
      assert.strictEqual(sales.length, 1);
      const sale = sales[0];
      const jumpMs0 = r0.jumpMs;
      assert.deepStrictEqual([sale.sale_id, sale.depot_id, sale.buyer_kind, sale.buyer_id, sale.units, sale.state,
        sale.next_step_at], [S.fleetSaleId(FACTION, fleetId, r.legSeq), depotIds.get(7002), "faction", FACTION,
        CAPACITY, S.RESERVED, r.departAt + jumpMs0]);
      assert.strictEqual(tankOf(env, fleetId).units, 0);
      assert.strictEqual(reserveUnits(env), 1000 - (3 * PER_JUMP - PER_JUMP * 1.5));
      const extra = r.arriveAt - r0.arriveAt;
      assert.ok(extra >= HOLD_MS && extra < HOLD_MS + 3, `extra ${extra}`);
      assert.strictEqual(env.counts["fuelDepots.stops.planned"], 1);
      env.stop();
      off.stop();
    });
  });

  needs("fleet-stops: a tank at 60 percent stops only once it falls below half, at a depot picked the same way for "
    + "the same seed", async () => {
    await withStore(async (openNew) => {
      const graph = fixtureGraph();
      const picked = [];
      for (let i = 0; i < 2; i += 1) {
        const game = fakeGame();
        game.addDepot(7001, SYS.N0, 90000001, 1000);
        game.addDepot(7002, SYS.N5, 90000002, 1000);
        game.addDepot(7003, SYS.N5, 90000003, 1000);
        const env = boot(openNew(), { graph, game, treasury: fakeTreasury() });
        const depotIds = openDepots(env, game);
        const fleetId = fleetWithTank(env, "fs2", Math.ceil(CAPACITY * 0.6));
        const r = plan(env, fleetId, "fs2:plan");
        const sales = salesOf(env);
        assert.strictEqual(sales.length, 1);
        assert.notStrictEqual(sales[0].depot_id, depotIds.get(7001));
        assert.strictEqual(sales[0].next_step_at, r.departAt + (r.jumpMs - Math.ceil(HOLD_MS / 3)));
        picked.push([fleetId, sales[0].depot_id]);
        env.stop();
      }
      assert.deepStrictEqual(picked[1], picked[0]);
    });
  });

  needs("fleet-stops: a restart after the charge delivers into the tank once and the tank ends full", async () => {
    await withStore(async (openNew) => {
      const graph = fixtureGraph();
      const game = fakeGame();
      game.addDepot(7002, SYS.N5, 90000002, 1000);
      const treasury = fakeTreasury();
      const opened = openNew();
      const clock = createManualClock(START_MS);
      let env = boot(opened, { graph, game, treasury, clock, seed: 31 });
      openDepots(env, game);
      const fleetId = fleetWithTank(env, "fs3", PER_JUMP);
      const r = plan(env, fleetId, "fs3:plan");
      const saleId = S.fleetSaleId(FACTION, fleetId, r.legSeq);
      const stackKey = `lne-fdep:${saleId}:consume:70020`;
      game.crashOnce.add(stackKey);
      const saleState = () => env.rows(`SELECT state FROM ${S.SALES_TABLE} WHERE sale_id = ?`, saleId)[0].state;
      await env.settle(() => game.effects.has(stackKey));
      assert.strictEqual(saleState(), S.CHARGED);
      env.stop();
      env = boot(opened, { graph, game, treasury, clock, seed: 32 });
      await env.settle(() => saleState() === S.DONE);
      assert.strictEqual(saleState(), S.DONE);
      assert.strictEqual(tankOf(env, fleetId).units, CAPACITY);
      assert.strictEqual(game.stacks.get(70020).units, 1000 - CAPACITY);
      for (const [key, n] of game.effects) assert.strictEqual(n, 1, key);
      assert.strictEqual(game.wallets.get(90000002), CAPACITY * PRICE);
      assert.strictEqual(TREASURY_ISK - treasury.balance, CAPACITY * PRICE);
      assert.strictEqual(env.rows(`SELECT count(*) AS n FROM ${JOURNAL_TABLE} WHERE idempotency_key = ?`,
        `lne-fdep:${saleId}:tank`)[0].n, 1);
      env.stop();
    });
  });

  needs("fleet-stops: no depot on the route and an empty tank fall back to the reserve and its GATE_FUEL_SHORT",
    async () => {
      await withStore(async (openNew) => {
        const game = fakeGame();
        const env = boot(openNew(), { graph: fixtureGraph(), game, treasury: fakeTreasury() });
        const fleetId = fleetWithTank(env, "fs4", 0);
        const repo = createFuelRepository({ journal: env.journal });
        env.tx((db) => repo.debitInTx(db, { factionId: FACTION, units: 1000 - 5, partial: true, at: START_MS }));
        const before = env.fleets.getFleet(fleetId).fleet;
        const r = env.fleets.planTravel({ fleetId, targetSystemId: SYS.N7, constraints: AVOID }, "fs4:plan");
        assert.deepStrictEqual([r.ok, r.reason], [false, FS.GATE_FUEL_SHORT]);
        assert.deepStrictEqual(env.fleets.getFleet(fleetId).fleet, before);
        assert.deepStrictEqual([tankOf(env, fleetId).units, reserveUnits(env), salesOf(env).length], [0, 5, 0]);
        env.stop();
      });
    });

  function destroyFleet(env, fleetId) {
    const f0 = env.fleets.getFleet(fleetId).fleet;
    const engaged = env.fleets.transition({ fleetId, expectedVersion: f0.version, from: f0.state, to: "ENGAGED" },
      `${fleetId}:engage`);
    assert.ok(engaged.ok, JSON.stringify(engaged));
    const lost = env.tx((db) => env.fleets.repository.applyLosses(db, { fleetId, expectedVersion: engaged.version,
      losses: f0.composition.map((e) => ({ hullGroup: e.hullGroup, count: e.count })) }, `${fleetId}:losses`));
    assert.deepStrictEqual([lost.ok, lost.destroyed], [true, true], JSON.stringify(lost));
  }

  needs("fleet-stops: a treasury charge whose step write was lost is refunded after the fleet dies, both on the next "
    + "step and when the sweep finds the sale past its quote time", async () => {
    await withStore(async (openNew) => {
      const graph = fixtureGraph();
      for (const viaSweep of [false, true]) {
        const game = fakeGame();
        game.addDepot(7002, SYS.N5, 90000002, 1000);
        const treasury = fakeTreasury();
        const env = boot(openNew(), { graph, game, treasury });
        openDepots(env, game);
        const fleetId = fleetWithTank(env, "fs5", PER_JUMP);
        const r = plan(env, fleetId, "fs5:plan");
        const saleId = S.fleetSaleId(FACTION, fleetId, r.legSeq);
        const sale0 = salesOf(env)[0];
        treasury.api.settleMarketInTx(null, { factionId: FACTION, salesIsk: 0, buysIsk: sale0.isk_total,
          at: START_MS }, `lne-fdep:${saleId}:charge`);
        destroyFleet(env, fleetId);
        assert.strictEqual(tankOf(env, fleetId), undefined);
        if (viaSweep) {
          env.tx((db) => db.prepare("DELETE FROM world_scheduled_events WHERE event_type = ? AND aggregate_id = ?")
            .run(S.SALE_EVENT_TYPE, saleId));
        }
        const sale = () => env.rows(`SELECT * FROM ${S.SALES_TABLE} WHERE sale_id = ?`, saleId)[0];
        await env.settle(() => sale().state === S.CANCELLED);
        assert.deepStrictEqual([sale().state, treasury.balance, treasury.keys.has(`lne-fdep:${saleId}:refund`)],
          [S.CANCELLED, TREASURY_ISK, true],
        viaSweep ? "sweep" : "step");
        env.stop();
      }
    });
  });

  needs("fleet-stops: a fleet destroyed in battle or disbanded drops its tank in the same write, an orphan tank reads "
    + "as gone and a world reset wipes the remaining tanks without drift", async () => {
    await withStore(async (openNew) => {
      const opened = openNew();
      const env = boot(opened, { graph: fixtureGraph(), game: fakeGame(), treasury: fakeTreasury() });
      assert.deepStrictEqual(env.rows("SELECT name FROM sqlite_master WHERE type = 'trigger'"), []);
      const dead = fleetWithTank(env, "fs6a", PER_JUMP);
      const alive = fleetWithTank(env, "fs6b", PER_JUMP);
      const disbanded = fleetWithTank(env, "fs6c", PER_JUMP);
      destroyFleet(env, dead);
      const d0 = env.fleets.getFleet(disbanded).fleet;
      const idle = env.fleets.transition({ fleetId: disbanded, expectedVersion: d0.version, from: d0.state,
        to: "IDLE" }, "fs6c:idle");
      assert.ok(idle.ok, JSON.stringify(idle));
      const gone = env.tx((db) => env.fleets.repository.disband(db, { fleetId: disbanded,
        expectedVersion: idle.version, systemId: SYS.N0, fleetRole: "invasion" }, "fs6c:disband"));
      assert.ok(gone.ok, JSON.stringify(gone));
      assert.deepStrictEqual([tankOf(env, dead), tankOf(env, disbanded), tankOf(env, alive).units],
        [undefined, undefined, PER_JUMP]);
      assert.strictEqual(env.fuel.getStatus().dropOnDestroy, true);
      const repo = createFuelRepository({ journal: env.journal });
      env.tx((db) => repo.writeTankInTx(db, { fleetId: dead, units: PER_JUMP, capacity: CAPACITY, at: START_MS }));
      assert.deepStrictEqual(env.tx((db) => env.fuel.readFleetTankInTx(db, dead)), { ok: true, tank: null });
      assert.strictEqual(env.tx((db) => env.fuel.readFleetTankInTx(db, alive)).tank.units, PER_JUMP);
      env.stop();
      opened.store.close("reset");
      const raw = new driver.Database(opened.store.filePath);
      try {
        const reset = applyReset(raw, planReset(raw), { now: START_MS });
        assert.ok(reset.ok, JSON.stringify(reset));
        assert.strictEqual(raw.prepare(`SELECT count(*) AS n FROM ${FS.FLEET_TANKS_TABLE}`).get().n, 0);
      } finally {
        raw.close();
      }
    });
  });

  const DEFICIT = 40 * PER_JUMP - 5;
  const reserveSales = (env) => salesOf(env).filter((s) => s.sale_id.startsWith("f:"));

  function strand(env, tag) {
    const fleetId = fleetWithTank(env, tag, 0);
    const repo = createFuelRepository({ journal: env.journal });
    env.tx((db) => repo.debitInTx(db, { factionId: FACTION, units: 1000 - 5, partial: true, at: START_MS }));
    const r = env.fleets.planTravel({ fleetId, targetSystemId: SYS.N7, constraints: AVOID }, `${tag}:plan`);
    assert.deepStrictEqual([r.ok, r.reason], [false, FS.GATE_FUEL_SHORT]);
    return fleetId;
  }

  function enqueuePurchase(env) {
    const due = env.clock.now();
    const e = env.scheduler.enqueue(FS.PURCHASE_EVENT, FACTION, due, { factionId: FACTION },
      FS.purchaseEventKey(FACTION, due));
    assert.ok(e.ok, JSON.stringify(e));
    return due;
  }

  needs("fleet-stops: a fleet refused a jump for fuel lets the next fuel purchase buy at the depot in its system; the "
    + "reserve, the treasury and the owner settle once and the next leg flies", async () => {
    await withStore(async (openNew) => {
      const game = fakeGame();
      game.addDepot(7001, SYS.N0, 90000001, 1000);
      const treasury = fakeTreasury();
      const env = boot(openNew(), { graph: fixtureGraph(), game, treasury });
      const depotIds = openDepots(env, game);
      const fleetId = strand(env, "fs7");
      const due = enqueuePurchase(env);
      const saleId = S.reserveSaleId(FACTION, due, depotIds.get(7001));
      const sale = () => env.rows(`SELECT * FROM ${S.SALES_TABLE} WHERE sale_id = ?`, saleId)[0];
      await env.settle(() => sale() !== undefined && sale().state === S.DONE);
      assert.deepStrictEqual([sale().state, sale().buyer_kind, sale().units, reserveSales(env).length],
        [S.DONE, "faction", DEFICIT, 1]);
      assert.strictEqual(reserveUnits(env), 5 + DEFICIT);
      assert.strictEqual(TREASURY_ISK - treasury.balance, DEFICIT * PRICE);
      assert.strictEqual(game.wallets.get(90000001), DEFICIT * PRICE);
      assert.strictEqual(game.stacks.get(70010).units, 1000 - DEFICIT);
      assert.strictEqual(env.rows(`SELECT count(*) AS n FROM ${JOURNAL_TABLE} WHERE idempotency_key = ?`,
        `lne-fdep:${saleId}:credit`)[0].n, 1);
      const next = env.fleets.planTravel({ fleetId, targetSystemId: SYS.N7, constraints: AVOID }, "fs7:replan");
      assert.ok(next.ok, JSON.stringify(next));
      env.stop();
    });
  });

  needs("fleet-stops: a reserve sale stuck before delivery counts against the next fuel purchase, so a later slot "
    + "books no second depot sale and no treasury top-up", async () => {
    await withStore(async (openNew) => {
      const game = fakeGame();
      game.addDepot(7001, SYS.N0, 90000001, 1000);
      const treasury = fakeTreasury();
      const env = boot(openNew(), { graph: fixtureGraph(), game, treasury });
      const depotIds = openDepots(env, game);
      strand(env, "fs11");
      game.seam.consumeUnits = () => ({ ok: false, reason: "BUSY" });
      const due = enqueuePurchase(env);
      const first = S.reserveSaleId(FACTION, due, depotIds.get(7001));
      const state = () => (env.rows(`SELECT state FROM ${S.SALES_TABLE} WHERE sale_id = ?`, first)[0] || {}).state;
      await env.settle(() => state() === S.CHARGED);
      env.tx((db) => db.prepare("DELETE FROM world_scheduled_events WHERE event_type = ?").run(S.SALE_EVENT_TYPE));
      const spent = TREASURY_ISK - treasury.balance;
      assert.deepStrictEqual([state(), spent], [S.CHARGED, DEFICIT * PRICE]);
      env.depots.noteStranded(FACTION, SYS.N0);
      env.clock.advance(resolved(true).survival.fuel.purchaseIntervalMs);
      enqueuePurchase(env);
      await env.scheduler.runPass();
      await env.service.idle();
      assert.deepStrictEqual([reserveSales(env).map((s) => s.sale_id), state(), reserveUnits(env),
        TREASURY_ISK - treasury.balance], [[first], S.CHARGED, 5, spent]);
      env.stop();
    });
  });

  needs("fleet-stops: open isotope buy offers cover part of the deficit, the depot sells what it has of the rest and "
    + "the treasury buys the remainder in the same slot", async () => {
    await withStore(async (openNew) => {
      const OFFERED = 200;
      const STOCK = 100;
      const game = fakeGame();
      game.addDepot(7001, SYS.N0, 90000001, STOCK);
      const trade = { getMode: () => "run", planOfferInTx: () => ({ ok: false, reason: "TRADE_REFUSED" }),
        offers: { listOpenBuysOfTypes: () => ({ ok: true, truncated: false,
          offers: [{ stationId: "st-1", quantity: OFFERED, deliveredQuantity: 0 }] }) } };
      const stations = { getMode: () => "ready", repository: { listStationsOfFaction: () => ({ ok: true,
        records: [{ stationId: "st-1", kind: "npc", systemId: SYS.N0, ownerCorporationId: 1000001 }] }) } };
      const env = boot(openNew(), { graph: fixtureGraph(), game, treasury: fakeTreasury(), trade, stations });
      openDepots(env, game);
      strand(env, "fs12");
      enqueuePurchase(env);
      await env.scheduler.runPass();
      await env.service.idle();
      assert.deepStrictEqual([reserveSales(env).map((s) => s.units), reserveUnits(env)],
        [[STOCK], 5 + DEFICIT - OFFERED - STOCK]);
      env.stop();
    });
  });

  needs("fleet-stops: isotopes gone from the depot after the purchase refund the treasury and leave the reserve",
    async () => {
      await withStore(async (openNew) => {
        const game = fakeGame();
        game.addDepot(7001, SYS.N0, 90000001, 1000);
        const treasury = fakeTreasury();
        const env = boot(openNew(), { graph: fixtureGraph(), game, treasury });
        const depotIds = openDepots(env, game);
        strand(env, "fs8");
        const due = enqueuePurchase(env);
        await env.scheduler.runPass();
        const saleId = S.reserveSaleId(FACTION, due, depotIds.get(7001));
        assert.deepStrictEqual(reserveSales(env).map((s) => s.sale_id), [saleId]);
        game.stacks.get(70010).units = 0;
        const sale = () => env.rows(`SELECT * FROM ${S.SALES_TABLE} WHERE sale_id = ?`, saleId)[0];
        await env.settle(() => sale().state === S.CANCELLED);
        assert.deepStrictEqual([sale().state, treasury.balance, treasury.keys.has(`lne-fdep:${saleId}:refund`),
          reserveUnits(env), game.wallets.get(90000001)], [S.CANCELLED, TREASURY_ISK, true, 5, undefined]);
        env.stop();
      });
    });

  needs("fleet-stops: the stranded systems are bounded per faction and the depot channel is skipped when fleets are "
    + "off; the treasury buys as before", async () => {
    await withStore(async (openNew) => {
      for (const variant of ["bounded", "off"]) {
        const game = fakeGame();
        game.addDepot(7001, SYS.N0, 90000001, 1000);
        const treasury = fakeTreasury();
        const env = boot(openNew(), { graph: fixtureGraph(), game, treasury, fleetsOn: variant !== "off" });
        openDepots(env, game);
        strand(env, `fs9${variant}`);
        if (variant === "bounded") {
          const max = resolved(true).fuelDepots.fleets.maxSystemsPerFaction;
          for (let i = 1; i <= max; i += 1) env.depots.noteStranded(FACTION, 30900000 + i);
        }
        enqueuePurchase(env);
        await env.settle(() => reserveUnits(env) > 5);
        assert.deepStrictEqual([reserveSales(env).length, reserveUnits(env), TREASURY_ISK - treasury.balance],
          [0, 5 + DEFICIT, DEFICIT * 10], variant);
        env.stop();
      }
    });
  });

  needs("fleet-stops: the depot sweep removes tanks of missing or destroyed fleets and keeps live ones; a taken "
    + "destroy slot is logged", async () => {
    await withStore(async (openNew) => {
      const env = boot(openNew(), { graph: fixtureGraph(), game: fakeGame(), treasury: fakeTreasury() });
      const alive = fleetWithTank(env, "fs10a", PER_JUMP);
      const dead = fleetWithTank(env, "fs10b", PER_JUMP);
      destroyFleet(env, dead);
      const repo = createFuelRepository({ journal: env.journal });
      env.tx((db) => {
        for (const id of [dead, "ghost-fleet"]) {
          const w = repo.writeTankInTx(db, { fleetId: id, units: PER_JUMP, capacity: CAPACITY, at: START_MS });
          assert.ok(w.ok, JSON.stringify(w));
        }
      });
      const swept = env.service.onSweep({ dueAt: START_MS }, { anchorAt: START_MS });
      assert.ok(swept.ok, JSON.stringify(swept));
      assert.deepStrictEqual(env.rows(`SELECT fleet_id FROM ${FS.FLEET_TANKS_TABLE}`).map((r) => r.fleet_id), [alive]);
      assert.strictEqual(env.service.getStatus().tanksPruned, 2);
      env.fuel.stop();
      assert.ok(env.fleets.repository.setDestroyedListener(() => ({ ok: true })).ok);
      const lines = [];
      const cfg = resolved(true);
      const again = createFuel({ fleets: env.fleets, survival: fakeSurvival(), scheduler: env.scheduler,
        store: env.store, journal: env.journal, config: { survival: cfg.survival, fleets: CONFIG.fleets,
          graph: { routeMaxJumps: 40 }, fuelDepots: cfg.fuelDepots }, clock: env.clock, log: (l) => lines.push(l) });
      assert.ok(again.ok, JSON.stringify(again));
      assert.strictEqual(again.fuel.getStatus().dropOnDestroy, false);
      assert.strictEqual(lines.filter((l) => l.includes("fleet tanks are not dropped")).length, 1);
      again.fuel.stop();
      env.fleets.repository.setDestroyedListener(null);
      env.stop();
    });
  });

  const CORP_SLOT = 3;
  const CORP_ISK = 10000000;
  const WALLET_ISOTOPE_ISK = 500;
  const PAYERS_ON = Object.freeze({ EVEJS_LNE_PAYERS_ENABLED: "1" });

  function capsuleerFleet(env, tag, tankUnits) {
    const fleetId = fleetWithTank(env, tag, tankUnits, CAPSULEER_FACTION_ID);
    env.tx((db) => {
      db.prepare("INSERT INTO world_capsuleer_corps (corp_slot, faction_id, name, ticker, state, base_system_id, "
        + "base_station_id, race_faction_id, isk_balance, fleets_bought, seed, founded_at, created_at, updated_at, "
        + "version) VALUES (?, ?, 'Test Corp', 'TST', 'ACTIVE', ?, 60000001, 500001, ?, 0, 1, ?, ?, ?, 1)")
        .run(CORP_SLOT, CAPSULEER_FACTION_ID, SYS.N9, CORP_ISK, START_MS, START_MS, START_MS);
      db.prepare("INSERT INTO world_capsuleer_trips (trip_id, idempotency_key, kind, corp_slot, fleet_id, "
        + "origin_system_id, base_system_id, state, phase_seq, watch_round, kills, isk_earned, dispatched_at, "
        + "created_at, updated_at, version) VALUES (?, ?, 'rat', ?, ?, ?, ?, 'OUTBOUND', 0, 0, 0, 0, ?, ?, ?, 1)")
        .run(`${tag}-trip`, `${tag}-trip`, CORP_SLOT, fleetId, SYS.N0, SYS.N9, START_MS, START_MS, START_MS);
    });
    return fleetId;
  }

  const corpIsk = (env) => env.rows("SELECT isk_balance FROM world_capsuleer_corps WHERE corp_slot = ?",
    CORP_SLOT)[0].isk_balance;
  const saleRow = (env, saleId) => env.rows(`SELECT * FROM ${S.SALES_TABLE} WHERE sale_id = ?`, saleId)[0];

  needs("fleet-stops: with payers on a capsuleer fleet pays the leg remainder and the station sale from its "
    + "corporation wallet; the faction treasury and reserve stay as they were", async () => {
    await withStore(async (openNew) => {
      const game = fakeGame();
      game.addDepot(7002, SYS.N5, 90000002, 1000);
      const treasury = fakeTreasury();
      const env = boot(openNew(), { graph: fixtureGraph(), game, treasury, env: PAYERS_ON,
        isotopeIsk: WALLET_ISOTOPE_ISK });
      openDepots(env, game);
      const fleetId = capsuleerFleet(env, "fs13", PER_JUMP * 1.5);
      const r = plan(env, fleetId, "fs13:plan");
      const saleId = S.fleetSaleId(CAPSULEER_FACTION_ID, fleetId, r.legSeq);
      const planned = saleRow(env, saleId);
      assert.deepStrictEqual([planned.buyer_kind, planned.buyer_id], ["capsuleer", CORP_SLOT]);
      const legIsk = Math.ceil(PER_JUMP * 1.5 * WALLET_ISOTOPE_ISK);
      assert.strictEqual(corpIsk(env), CORP_ISK - legIsk);
      await env.settle(() => saleRow(env, saleId).state === S.DONE);
      const sale = saleRow(env, saleId);
      assert.deepStrictEqual([sale.state, CORP_ISK - legIsk - corpIsk(env), treasury.balance, treasury.keys.size,
        reserveUnits(env, CAPSULEER_FACTION_ID), tankOf(env, fleetId).units, game.wallets.get(90000002)],
      [S.DONE, sale.isk_total, TREASURY_ISK, 0, 1000, CAPACITY, CAPACITY * PRICE]);
      env.stop();
    });
  });

  needs("fleet-stops: with payers on the daily ISK cap of a station owner stops the next NPC buy there and counts "
    + "the cap hit", async () => {
    await withStore(async (openNew) => {
      const game = fakeGame();
      game.addDepot(7002, SYS.N5, 90000002, 1000);
      const env = boot(openNew(), { graph: fixtureGraph(), game, treasury: fakeTreasury(),
        isotopeIsk: WALLET_ISOTOPE_ISK,
        env: { ...PAYERS_ON, EVEJS_LNE_FUEL_DEPOTS_NPC_BUYS_MAX_DAILY_ISK_PER_OWNER: String(CAPACITY * PRICE) } });
      openDepots(env, game);
      plan(env, fleetWithTank(env, "fs14a", PER_JUMP * 1.5), "fs14a:plan");
      plan(env, fleetWithTank(env, "fs14b", PER_JUMP * 1.5), "fs14b:plan");
      assert.deepStrictEqual([salesOf(env).map((s) => s.isk_total), env.counts["fuelDepots.npcBuys.capHit.owner"]],
        [[CAPACITY * PRICE], 1]);
      env.stop();
    });
  });

  needs("fleet-stops: with payers on an NPC fleet skips a station priced above the isotope price cap", async () => {
    await withStore(async (openNew) => {
      const game = fakeGame();
      game.addDepot(7002, SYS.N5, 90000002, 1000);
      const env = boot(openNew(), { graph: fixtureGraph(), game, treasury: fakeTreasury(), env: PAYERS_ON });
      openDepots(env, game);
      plan(env, fleetWithTank(env, "fs15", PER_JUMP * 1.5), "fs15:plan");
      assert.deepStrictEqual([salesOf(env).length, env.counts["fuelDepots.npcBuys.capHit.price"]], [0, 1]);
      env.stop();
    });
  });

  needs("fleet-stops: a capsuleer wallet charge whose step write was lost is refunded after the fleet dies and the "
    + "corporation balance ends unchanged", async () => {
    await withStore(async (openNew) => {
      const game = fakeGame();
      game.addDepot(7002, SYS.N5, 90000002, 1000);
      const treasury = fakeTreasury();
      const env = boot(openNew(), { graph: fixtureGraph(), game, treasury, env: PAYERS_ON,
        isotopeIsk: WALLET_ISOTOPE_ISK });
      openDepots(env, game);
      const fleetId = capsuleerFleet(env, "fs16", PER_JUMP);
      const r = plan(env, fleetId, "fs16:plan");
      const saleId = S.fleetSaleId(CAPSULEER_FACTION_ID, fleetId, r.legSeq);
      const before = corpIsk(env);
      const isk = saleRow(env, saleId).isk_total;
      const payers = startPayers({ config: { payers: { enabled: true } }, journal: env.journal, clock: env.clock });
      const charged = env.tx((db) => payers.debitInTx(db, { kind: "capsuleer", id: CORP_SLOT },
        { isk, at: START_MS, flow: "fuel" }, `lne-fdep:${saleId}:charge`));
      assert.ok(charged.ok, JSON.stringify(charged));
      assert.strictEqual(corpIsk(env), before - isk);
      destroyFleet(env, fleetId);
      await env.settle(() => saleRow(env, saleId).state === S.CANCELLED);
      const refunds = env.rows(`SELECT count(*) AS n FROM ${JOURNAL_TABLE} WHERE idempotency_key = ?`,
        `lne-fdep:${saleId}:refund`)[0].n;
      assert.deepStrictEqual([saleRow(env, saleId).state, corpIsk(env), refunds, treasury.balance],
        [S.CANCELLED, before, 1, TREASURY_ISK]);
      env.stop();
    });
  });
};
