"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES } = require("../../../lib/fleets/schema");
const { createHostility } = require("../../../lib/battle/data/hostility");
const { REGISTRY_DATA_V1, createFactionRegistry } = require("../../../lib/strategy/registry");
const { createSlotBindings, withDynamicEntries } = require("../../../lib/strategy/dynamicEntries");
const { createFactionRepository } = require("../../../lib/strategy/factionRepository");
const { createTreasuryRepository } = require("../../../lib/economy/treasury/treasuryRepository");
const { createTreasuryService } = require("../../../lib/economy/treasury/treasuryService");
const { createWorldStateRepository } = require("../../../lib/world/worldStateRepository");
const { startOccupation } = require("../../../lib/world/occupation");
const { createStationRepository } = require("../../../lib/stations/stationRepository");
const { createNemesisInTx, markHuntingInTx, retireFactionInTx } = require("../../../lib/nemesis/repository");
const { createViewRegistry } = require("../../../lib/observer/views");
const { createBuildRepository, retireOpenBuildsOfFactionInTx,
  RETIRE_END_REASON } = require("../../../lib/stations/construction/buildRepository");
const { MIGRATIONS } = require("../../../lib/persistence/migrations");
const S = require("../../../lib/strategy/allianceFactions/schema");
const rules = require("../../../lib/strategy/allianceFactions/rules");
const { createAllianceFactionsService } = require("../../../lib/strategy/allianceFactions/service");
const { resolveConfig } = require("../../_support/configCache");
const { harness: H } = require("../../battle/settlement.test");
const { S: SYS } = require("../../graph/fixtures/routeMap.fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const HOUR = 3600000;
const SLOT_A = 590001;
const SLOT_B = 590002;
const ALLY_A = 99100001;
const ALLY_B = 99100002;
const ALLY_C = 99100003;
const R2 = 10000002;
const CTX = Object.freeze({ hullGroups: HULL_GROUPS, fleetRoles: FLEET_ROLES, operationTypes: OPERATION_TYPES,
  hostility: createHostility(), maxFactions: 64, maxCampaignSystems: 40, maxShipsPerFleet: 500,
  maxCompositionEntries: 32, maxResourceUnits: 1000000000 });
const WORLD_LIMITS = Object.freeze({ maxFactionsPerSystem: 8, maxBatchReadIds: 400, maxListLimit: 500 });
const STATION_LIMITS = Object.freeze({ maxPerSystem: 8, maxPerSystemPerFaction: 3, maxPerFaction: 64,
  maxStations: 2000, maxStockItemsPerStation: 256, maxStockQuantity: 1e12, maxDeltasPerChange: 32 });
const AF = Object.freeze({ minPilots: 10, minCorps: 1, minIsk: 0, minAgeMs: 0, maxActive: 2, minGapMs: HOUR,
  releasePerStep: 1, slotCooldownMs: 0, lowForMs: HOUR, dropPilotsPermille: 700 });

function configOf(maxRows, afOver = {}) {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
    EVEJS_LNE_STRATEGY_ALLIANCE_FACTIONS_ENABLED: "1", EVEJS_LNE_TREASURY_ENABLED: "1" } });
  assert.deepStrictEqual(r.errors || [], [], JSON.stringify(r.errors));
  const c = r.config;
  const persistence = maxRows ? { ...c.persistence, maxRowsPerTransaction: maxRows } : c.persistence;
  const af = c.strategy.allianceFactions;
  return { ...c, persistence, strategy: { ...c.strategy,
    allianceFactions: { ...af, ...AF, ...afOver,
      mineralBuy: { ...af.mineralBuy, enabled: false, ...(afOver.mineralBuy || {}) } } } };
}

const alliance = (allianceId, pilots, home, over = {}) => ({ allianceId, state: "ACTIVE", pilots, corps: 3,
  isk: 1e9, foundedAt: 0, factionId: 0, factionGen: 0, executorRegionId: R2, holdingSystemIds: [home], ...over });

function fakePopulation(list) {
  const st = { ok: true, alliances: list, binds: [], unbinds: [], refunds: [] };
  const find = (id) => st.alliances.find((a) => a.allianceId === id);
  return { st, api: {
    allianceFactionStats: () => (st.ok ? { ok: true, state: "running", alliances: st.alliances.map((a) => ({ ...a })) }
      : { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    bindFaction(id, factionId, gen, open) {
      const a = find(id);
      const changed = a.factionId !== factionId || a.factionGen !== gen;
      if (changed) st.binds.push([id, factionId, gen]);
      Object.assign(a, { factionId, factionGen: gen, factionOpen: open === true });
      return { ok: true, changed };
    },
    offerRefund(id, gen, isk) {
      st.refunds.push([id, gen, isk]);
      return { ok: true, credited: true };
    },
    unbindFaction(id) {
      const a = find(id);
      const changed = a.factionId !== 0;
      Object.assign(a, { factionId: 0, factionGen: 0, factionOpen: false });
      st.unbinds.push(id);
      return { ok: true, changed };
    },
  } };
}

function seedSystem(env, systemId, state) {
  const r = env.tx((db) => env.world.applyChange(db, { systemId, expectedVersion: 0, reason: "SEED_CONTROL",
    state: { securityClass: "nullsec", ...state }, influence: [] }, `test:seed:${systemId}`));
  assert.ok(r.ok, JSON.stringify(r));
}

function bootEnv(opened, shared, maxRows, afOver) {
  const env = H.boot(opened, shared);
  const cfg = configOf(maxRows, afOver);
  const slots = createSlotBindings();
  const strategyRegistry = withDynamicEntries(createFactionRegistry(REGISTRY_DATA_V1, { ...CTX,
    enabledFlags: ["allianceFactions"] }).registry, slots);
  const factions = createFactionRepository({ journal: env.journal, limits: { maxResourceUnits:
    cfg.strategy.maxResourceUnits, maxFrontLimit: cfg.limits.maxActiveFrontsPerFaction,
  maxListLimit: cfg.strategy.maxRegistryFactions } });
  const reviews = [];
  const strategy = { registry: strategyRegistry, allianceSlots: slots, repository: factions,
    enqueueReview: (f) => { reviews.push(f); return { ok: true, enqueued: 1 }; } };
  const world = createWorldStateRepository({ journal: env.journal, clock: shared.clock, limits: WORLD_LIMITS });
  const graphService = { getGraph: () => ({ ok: true, graph: shared.graph }) };
  const or = startOccupation({ config: cfg, persistence: { ok: true, store: env.store, journal: env.journal,
    worldSeed: opened.worldSeed }, clock: shared.clock, scheduler: env.scheduler, fleets: env.fleets,
  world: { repository: world }, graph: graphService, getStations: () => null, views: createViewRegistry(),
  nowMs: () => 0 });
  assert.ok(or.ok, JSON.stringify(or));
  const stations = createStationRepository({ journal: env.journal, isKnownFaction: (id) => strategyRegistry.isActive(id),
    hullGroups: HULL_GROUPS, limits: STATION_LIMITS });
  const treasury = createTreasuryService({ store: env.store, config: cfg, clock: shared.clock,
    repository: createTreasuryRepository({ journal: env.journal, clock: shared.clock }),
    hullValues: { version: 1, valueOf: () => 0, all: () => ({}) }, getStrategy: () => ({ registry: strategyRegistry }) });
  const counts = [];
  const make = (pop, store = env.store, extra = {}) => createAllianceFactionsService({ ...extra, store,
    journal: env.journal,
    clock: shared.clock, config: cfg, strategy, telemetry: { count: (n, v) => counts.push([n, v]), gauge() {},
      observe() {} }, logger: null, graph: graphService, getPopulation: () => pop,
    getWorld: () => ({ repository: world }), getOccupation: () => or.occupation,
    getStations: () => ({ repository: stations }), getFleets: () => env.fleets, getTreasury: () => treasury,
    retireHooks: extra.retireHooks || [retireFactionInTx] });
  return { ...env, cfg, strategy, slots, reviews, world, occupation: or.occupation, stations, treasury, counts, make };
}

const bindingOf = (env, slot) => env.tx((db) => db.prepare(`SELECT * FROM ${S.BINDINGS_TABLE} WHERE faction_id = ?`)
  .get(slot));
const systemOf = (env, id) => env.tx((db) => env.world.getSystem(db, id)).system;
const counted = (env, name) => env.counts.filter(([n]) => n === `strategy.allianceFactions.${name}`)
  .reduce((a, [, v]) => a + v, 0);
const nOf = (env, sql, ...args) => Number(env.tx((db) => db.prepare(sql).get(...args)).n);

const helpers = Object.freeze({ bootEnv, seedSystem, fakePopulation, alliance, bindingOf, systemOf, counted, nOf,
  SLOT_A, SLOT_B, ALLY_A, ALLY_B, HOUR });

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("AF1 rules: eligibility gates, candidates by pilots, low and deactivation reasons, activation gate, "
    + "slot pick, home ranking, refund split", () => {
    const cfg = { ...AF, minIsk: 5, minAgeMs: 10 };
    const a = alliance(1, 20, 7, { isk: 5, foundedAt: 0 });
    assert.deepStrictEqual(rules.eligibility(a, cfg, 10), { ok: true });
    assert.strictEqual(rules.eligibility({ ...a, factionId: SLOT_A }, cfg, 10).reason, "bound");
    assert.strictEqual(rules.eligibility({ ...a, pilots: 9 }, cfg, 10).reason, "pilots");
    assert.strictEqual(rules.eligibility({ ...a, isk: 4 }, cfg, 10).reason, "isk");
    assert.strictEqual(rules.eligibility(a, cfg, 9).reason, "age");
    assert.strictEqual(rules.eligibility({ ...a, state: "DISSOLVED" }, cfg, 10).reason, "inactive");
    const c = rules.candidates([alliance(3, 15, 1), alliance(2, 15, 1), alliance(4, 30, 1), alliance(5, 2, 1)],
      AF, 0, new Set([4]));
    assert.deepStrictEqual(c.map((x) => x.allianceId), [2, 3]);

    const b = { lowSince: 0 };
    assert.strictEqual(rules.lowSince(b, alliance(1, 6, 1), AF, 100), 100);
    assert.strictEqual(rules.lowSince({ lowSince: 50 }, alliance(1, 6, 1), AF, 100), 50);
    assert.strictEqual(rules.lowSince({ lowSince: 50 }, alliance(1, 7, 1), AF, 100), 0);
    assert.strictEqual(rules.deactivationReason(b, null, AF, 0), S.REASON.MISSING);
    assert.strictEqual(rules.deactivationReason(b, alliance(1, 20, 1, { state: "DISSOLVED" }), AF, 0),
      S.REASON.DISSOLVED);
    assert.strictEqual(rules.deactivationReason({ lowSince: 1 }, alliance(1, 6, 1), AF, 1 + HOUR), S.REASON.LOW);
    assert.strictEqual(rules.deactivationReason({ lowSince: 1 }, alliance(1, 6, 1), AF, HOUR), S.REASON.NONE);

    const free = (factionId, stateSince) => ({ factionId, state: S.STATE.FREE, stateSince, activatedAt: 0 });
    const live = { factionId: SLOT_A, state: S.STATE.ACTIVE, stateSince: 10, activatedAt: 10 };
    assert.deepStrictEqual(rules.activationGate([live], AF, 10 + HOUR - 1), { ok: false, reason: "gap" });
    assert.deepStrictEqual(rules.activationGate([live], AF, 10 + HOUR), { ok: true });
    assert.deepStrictEqual(rules.activationGate([live, { ...live, factionId: SLOT_B, activatedAt: 0 }], AF,
      10 + HOUR), { ok: false, reason: "maxActive" });
    const retired = { factionId: SLOT_B, state: S.STATE.RETIRED, stateSince: 5, activatedAt: 1 };
    assert.strictEqual(rules.pickSlot([free(590003, 0), free(590002, 0)], AF, 0).factionId, 590002);
    assert.strictEqual(rules.pickSlot([free(590003, 20), retired], AF, 30).factionId, SLOT_B);
    assert.strictEqual(rules.pickSlot([retired], { ...AF, slotCooldownMs: 100 }, 30), null);

    const ranked = rules.pickHome([{ systemId: 9, holding: false, jumps: 1 }, { systemId: 8, holding: false,
      jumps: 1 }, { systemId: 12, holding: true, jumps: 0 }, { systemId: 7, holding: false, jumps: 2 }], new Set([12]));
    assert.deepStrictEqual(ranked.map((x) => x.systemId), [8, 9, 7]);
    assert.deepStrictEqual(rules.refundSplit(100, 30, true), { refund: 30, forfeit: 70 });
    assert.deepStrictEqual(rules.refundSplit(100, 300, true), { refund: 100, forfeit: 0 });
    assert.deepStrictEqual(rules.refundSplit(100, 30, false), { refund: 0, forfeit: 100 });
  });

  needsDriver("AF2 migration 143 alliance-factions: binding table with swept_isk, unique live alliance index, "
    + "population alliance columns", () => H.withStore(driver, async (reopen) => {
    const m = MIGRATIONS.find((x) => x.version === 143);
    assert.strictEqual(m && m.name, "alliance-factions");
    const env = H.boot(reopen(), H.sharedOf());
    const cols = env.tx((db) => db.prepare(`PRAGMA table_info(${S.BINDINGS_TABLE})`).all()).map((c) => c.name);
    assert.deepStrictEqual(cols, ["faction_id", "gen", "state", "alliance_id", "home_system_id", "region_id",
      "reason", "activated_at", "state_since", "low_since", "swept_isk", "refund_isk", "refund_state", "version"]);
    const idx = env.tx((db) => db.prepare("SELECT sql FROM sqlite_master WHERE name = ?")
      .get("world_alliance_factions_alliance")).sql;
    assert.ok(/UNIQUE INDEX/.test(idx) && /state IN \(1, 2\)/.test(idx), idx);
    const pop = env.tx((db) => db.prepare("PRAGMA table_info(world_npc_alliances)").all()).map((c) => c.name);
    for (const c of ["faction_id", "faction_gen", "escrow_isk", "escrow_hulls", "escrow_seq", "refund_gen"]) {
      assert.ok(pop.includes(c), c);
    }
    const insert = (slot, state) => env.store.transaction("test", (db) => db.prepare(`INSERT INTO
      ${S.BINDINGS_TABLE} (faction_id, gen, state, alliance_id, version) VALUES (?, 1, ?, 7, 1)`).run(slot, state));
    assert.strictEqual(insert(SLOT_A, S.STATE.ACTIVE).ok, true);
    assert.strictEqual(insert(SLOT_B, S.STATE.DEACTIVATING).ok, false);
    assert.strictEqual(insert(SLOT_B, S.STATE.RETIRED).ok, true);
  }));

  needsDriver("AF3 activation: one transaction binds slot, faction, home, treasury and HQ; a restarted service "
    + "keeps one activation; reconcile binds the alliance; gap and maxActive refuse", () => H.withStore(driver,
    async (reopen) => {
      const shared = H.sharedOf();
      const env = bootEnv(reopen(), shared);
      seedSystem(env, SYS.N5, {});
      seedSystem(env, SYS.N6, {});
      const T0 = shared.clock.now();
      const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5), alliance(ALLY_B, 40, SYS.N6)]);
      const svc = env.make(pop.api);
      assert.ok(svc.boot().ok);
      assert.strictEqual(nOf(env, `SELECT count(*) AS n FROM ${S.BINDINGS_TABLE} WHERE state = 0`), 8);
      const r1 = svc.check(T0);
      assert.ok(r1.ok, JSON.stringify(r1));
      assert.deepStrictEqual(r1.activated, { slot: SLOT_A, gen: 1, allianceId: ALLY_A });
      const b = bindingOf(env, SLOT_A);
      assert.deepStrictEqual([b.state, b.gen, b.alliance_id, b.home_system_id, b.region_id], [S.STATE.ACTIVE, 1,
        ALLY_A, SYS.N5, R2]);
      const f = env.tx((db) => env.strategy.repository.getFaction(db, SLOT_A)).record;
      assert.deepStrictEqual([f.status, f.homeSystemId, f.frontLimit], ["ACTIVE", SYS.N5, 1]);
      const home = systemOf(env, SYS.N5);
      assert.deepStrictEqual([home.controllerFactionId, home.homeFactionId], [SLOT_A, SLOT_A]);
      const hq = env.tx((db) => env.stations.getStation(db, S.hqStationId(SLOT_A, SYS.N5, 1))).record;
      assert.deepStrictEqual([hq.origin, hq.ownerFactionId, hq.typeId], ["alliance", SLOT_A, 35832]);
      assert.strictEqual(env.strategy.registry.isActive(SLOT_A), true);
      assert.strictEqual(env.strategy.registry.isActive(590008), true);
      assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_faction_treasury WHERE faction_id = ?", SLOT_A), 1);
      assert.deepStrictEqual(pop.st.binds, [[ALLY_A, SLOT_A, 1]]);
      assert.deepStrictEqual(env.reviews, [SLOT_A]);
      assert.strictEqual(env.strategy.registry.getFaction(SLOT_A).hqSystemId, SYS.N5);

      const again = env.make(pop.api);
      assert.ok(again.boot().ok);
      assert.strictEqual(env.strategy.registry.getFaction(SLOT_A).hqSystemId, SYS.N5);
      const r2 = again.check(T0 + 1);
      assert.deepStrictEqual([r2.ok, r2.activated], [true, null]);
      assert.strictEqual(counted(env, "refused.gap"), 1);
      assert.strictEqual(nOf(env, `SELECT count(*) AS n FROM ${S.BINDINGS_TABLE} WHERE state = 1`), 1);
      assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key = ?",
        S.KEY.activate(SLOT_A, 1)), 1);

      const r3 = again.check(T0 + HOUR);
      assert.deepStrictEqual(r3.activated, { slot: SLOT_B, gen: 1, allianceId: ALLY_B });
      assert.strictEqual(systemOf(env, SYS.N6).controllerFactionId, SLOT_B);
      pop.st.alliances.push(alliance(ALLY_C, 30, SYS.N7));
      const r4 = again.check(T0 + 3 * HOUR);
      assert.deepStrictEqual([r4.ok, r4.activated], [true, null]);
      assert.strictEqual(counted(env, "refused.maxActive"), 1);
      env.occupation.stop("test");
    }));

  needsDriver("AF4 dissolved alliance: deactivation, restart after the first release step, then RETIRED with "
    + "refund 0, treasury forfeited, HQ destroyed, intel and nemesis cleaned, alliance unbound", () => H.withStore(
    driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = bootEnv(reopen(), shared);
      seedSystem(env, SYS.N5, {});
      seedSystem(env, SYS.N6, {});
      const T0 = shared.clock.now();
      const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
      const svc = env.make(pop.api);
      assert.ok(svc.boot().ok);
      assert.ok(svc.check(T0).activated);
      const n6 = systemOf(env, SYS.N6);
      assert.ok(env.tx((db) => env.world.applyChange(db, { systemId: SYS.N6, expectedVersion: n6.version,
        reason: "TEST_CAPTURE", state: { controllerFactionId: SLOT_A }, influence: [] }, "test:n6")).ok);
      assert.ok(env.tx((db) => env.treasury.creditIncomeInTx(db, { factionId: SLOT_A, isk: 7000, at: T0 },
        "test:income")).ok);
      env.tx((db) => db.prepare(`INSERT INTO world_faction_recon_losses (faction_id, system_id, losses, last_loss_at,
        cooldown_until, updated_at, version) VALUES (?, ?, 1, ?, ?, ?, 1)`).run(SLOT_A, SYS.N7, T0, T0, T0));
      const nem = env.tx((db) => createNemesisInTx(db, { nemesisId: "nem-af4", characterId: 9001, commanderId: 9002,
        factionId: SLOT_A, gangId: 1, name: null, baseLevel: 1, originRevengeId: "rev-af4", originSystemId: SYS.N5,
        seed: 1, profile: {}, history: [] }, T0));
      assert.ok(nem.ok, JSON.stringify(nem));
      const fleet = env.fleets.createFleet({ factionId: SLOT_A, currentSystemId: SYS.N5, homeSystemId: SYS.N5,
        fleetRole: "invasion", composition: [{ hullGroup: "frigate", count: 3 }] }, "test:af4:fleet");
      assert.ok(fleet.ok, JSON.stringify(fleet));

      pop.st.alliances[0].state = "DISSOLVED";
      const d = svc.check(T0 + 10);
      assert.ok(d.ok, JSON.stringify(d));
      const deact = bindingOf(env, SLOT_A);
      assert.deepStrictEqual([deact.state, deact.reason], [S.STATE.DEACTIVATING, S.REASON.DISSOLVED]);
      assert.strictEqual(env.tx((db) => env.strategy.repository.getFaction(db, SLOT_A)).record.status, "DORMANT");

      assert.ok(svc.check(T0 + 20).ok);
      assert.strictEqual(counted(env, "released"), 1);
      assert.strictEqual(counted(env, "fleetsDisbanded"), 1);
      assert.strictEqual(bindingOf(env, SLOT_A).state, S.STATE.DEACTIVATING);

      const restarted = env.make(pop.api);
      assert.ok(restarted.boot().ok);
      const done = restarted.check(T0 + 30);
      assert.ok(done.ok, JSON.stringify(done));
      const b = bindingOf(env, SLOT_A);
      assert.deepStrictEqual([b.state, b.refund_isk, b.refund_state], [S.STATE.RETIRED, 0, S.REFUND.DONE],
        restarted.getStatus().lastRefusal || "");
      assert.strictEqual(counted(env, "forfeitIsk"), 7000);
      assert.strictEqual(nOf(env, "SELECT isk_balance AS n FROM world_faction_treasury WHERE faction_id = ?",
        SLOT_A), 0);
      for (const id of [SYS.N5, SYS.N6]) {
        const s = systemOf(env, id);
        assert.deepStrictEqual([s.controllerFactionId, s.homeFactionId], [null, null], String(id));
      }
      const hq = env.tx((db) => env.stations.getStation(db, S.hqStationId(SLOT_A, SYS.N5, 1))).record;
      assert.strictEqual(hq.state, "DESTROYED");
      assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_faction_recon_losses WHERE faction_id = ?",
        SLOT_A), 0);
      assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_nemesis WHERE faction_id = ? AND state = "
        + "'ACTIVE'", SLOT_A), 0);
      assert.deepStrictEqual(pop.st.unbinds, [ALLY_A]);
      assert.strictEqual(env.strategy.registry.getFaction(SLOT_A).hqSystemId > 0, false);
      env.occupation.stop("test");
    }));

  needsDriver("AF6 cleanup above maxRowsPerTransaction is pruned in steps; a hunting nemesis and a home taken by "
    + "another faction do not block RETIRED; retire keeps one row budget; other faction rows survive",
  () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = bootEnv(reopen(), shared, 3);
    seedSystem(env, SYS.N5, {});
    const T0 = shared.clock.now();
    const OTHER = 500001;
    const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
    const svc = env.make(pop.api);
    assert.ok(svc.boot().ok);
    assert.ok(svc.check(T0).activated);
    const n5 = systemOf(env, SYS.N5);
    assert.ok(env.tx((db) => env.world.applyChange(db, { systemId: SYS.N5, expectedVersion: n5.version,
      reason: "TEST_CAPTURE", state: { controllerFactionId: OTHER }, influence: [] }, "test:af6:n5")).ok);
    seedSystem(env, SYS.N6, {});
    assert.ok(env.tx((db) => env.world.setHomeInTx(db, SYS.N6, SLOT_A)).changed);
    env.tx((db) => {
      const ins = db.prepare(`INSERT INTO world_faction_intel (faction_id, system_id, observed_at, controller_faction_id,
        hostile_fleets, hostile_ships, hostile_strength, hostile_stations, source, updated_at, version)
        VALUES (?, ?, ?, NULL, 0, 0, 0, 0, 'test', ?, 1)`);
      for (let id = 1; id <= 7; id += 1) ins.run(SLOT_A, id, T0, T0);
      for (let id = 1; id <= 3; id += 1) ins.run(OTHER, id, T0, T0);
    });
    const nem = env.tx((db) => createNemesisInTx(db, { nemesisId: "nem-af6", characterId: 9101, commanderId: 9102,
      factionId: SLOT_A, gangId: 1, name: null, baseLevel: 1, originRevengeId: "rev-af6", originSystemId: SYS.N5,
      seed: 1, profile: {}, history: [] }, T0));
    assert.ok(nem.ok && nem.created, JSON.stringify(nem));
    const hunt = env.tx((db) => markHuntingInTx(db, nem.nemesis, { openRevengeId: "rev-af6-open", history: [] }, T0));
    assert.ok(hunt.ok, JSON.stringify(hunt));
    const nem2 = env.tx((db) => createNemesisInTx(db, { nemesisId: "nem-af6b", characterId: 9103, commanderId: 9104,
      factionId: SLOT_A, gangId: 2, name: null, baseLevel: 1, originRevengeId: "rev-af6b", originSystemId: SYS.N5,
      seed: 2, profile: {}, history: [] }, T0));
    assert.ok(nem2.ok && nem2.created, JSON.stringify(nem2));

    pop.st.alliances[0].state = "DISSOLVED";
    assert.ok(svc.check(T0 + 10).ok);
    assert.strictEqual(bindingOf(env, SLOT_A).state, S.STATE.DEACTIVATING);
    let steps = 0;
    while (bindingOf(env, SLOT_A).state !== S.STATE.RETIRED && steps < 6) {
      steps += 1;
      const r = (steps === 2 ? env.make(pop.api) : svc).check(T0 + 20 + steps);
      assert.ok(r.ok, JSON.stringify(r));
    }
    assert.strictEqual(bindingOf(env, SLOT_A).state, S.STATE.RETIRED, svc.getStatus().lastRefusal || "");
    assert.ok(steps >= 2, String(steps));
    assert.ok(counted(env, "retireDeferred") >= 2, String(counted(env, "retireDeferred")));
    assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_faction_intel WHERE faction_id = ?", SLOT_A), 0);
    assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_faction_intel WHERE faction_id = ?", OTHER), 3);
    assert.strictEqual(systemOf(env, SYS.N6).homeFactionId, null);
    assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_nemesis WHERE faction_id = ? AND state IN "
      + "('ACTIVE', 'HUNTING')", SLOT_A), 0);
    const home = systemOf(env, SYS.N5);
    assert.deepStrictEqual([home.controllerFactionId, home.homeFactionId], [OTHER, null]);
    env.occupation.stop("test");
  }));

  needsDriver("AF5 frozen: population stats refused -> no transaction, frozen counter", () => H.withStore(driver,
    async (reopen) => {
      const shared = H.sharedOf();
      const env = bootEnv(reopen(), shared);
      const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
      let calls = 0;
      const spy = { transaction: (label, fn) => {
        calls += 1;
        return env.store.transaction(label, fn);
      } };
      const svc = env.make(pop.api, spy);
      assert.ok(svc.boot().ok);
      calls = 0;
      pop.st.ok = false;
      const r = svc.check(shared.clock.now());
      assert.deepStrictEqual([r.ok, r.frozen, calls], [true, true, 0]);
      assert.strictEqual(counted(env, "frozen"), 1);
      env.occupation.stop("test");
    }));

  needsDriver("AF7 overlay identity: check fills corporation, EveJS alliance and name from population stats; "
    + "no identity keeps the name only; a half identity is refused", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = bootEnv(reopen(), shared);
    seedSystem(env, SYS.N5, {});
    const T0 = shared.clock.now();
    const EVE_ALLY = 99000777;
    const EVE_CORP = 98000777;
    const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5, { name: "Red Alliance", evejsAllianceId: EVE_ALLY,
      evejsCorporationId: EVE_CORP })]);
    const svc = env.make(pop.api);
    assert.ok(svc.boot().ok);
    assert.strictEqual(env.slots.bindingOf(SLOT_A), null);
    assert.ok(svc.check(T0).activated);
    assert.strictEqual(env.strategy.registry.corporationFor(SLOT_A, "fleet"), EVE_CORP);
    const linked = env.slots.bindingOf(SLOT_A);
    assert.deepStrictEqual([linked.corporationId, linked.evejsAllianceId, linked.name],
      [EVE_CORP, EVE_ALLY, "Red Alliance"]);

    Object.assign(pop.st.alliances[0], { evejsAllianceId: 0, evejsCorporationId: 0 });
    assert.ok(svc.check(T0 + 1).ok);
    assert.strictEqual(env.strategy.registry.corporationFor(SLOT_A, "fleet"), null);
    const bare = env.slots.bindingOf(SLOT_A);
    assert.deepStrictEqual([bare.corporationId, bare.evejsAllianceId, bare.name], [null, null, "Red Alliance"]);

    const half = { allianceId: ALLY_A, gen: 1, homeSystemId: SYS.N5, regionId: R2, corporationId: EVE_CORP,
      name: "Red Alliance" };
    assert.strictEqual(env.slots.replace(new Map([[SLOT_A, half]])).reason, "BINDINGS_INVALID");
    assert.strictEqual(env.slots.replace(new Map([[SLOT_A, { ...half, corporationId: null,
      evejsAllianceId: EVE_ALLY }]])).reason, "BINDINGS_INVALID");
    env.occupation.stop("test");
  }));

  needsDriver("AF8 HQ and built station corporation follow the overlay identity: corp, slot id without identity, "
    + "corp again; stock and faction untouched; an unchanged check writes nothing", () => H.withStore(driver,
    async (reopen) => {
    const shared = H.sharedOf();
    const env = bootEnv(reopen(), shared);
    seedSystem(env, SYS.N5, {});
    const T0 = shared.clock.now();
    const EVE_ALLY = 99000777;
    const EVE_CORP = 98000777;
    const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5, { name: "Red Alliance" })]);
    const svc = env.make(pop.api);
    assert.ok(svc.boot().ok);
    assert.ok(svc.check(T0).activated);
    const stationId = S.hqStationId(SLOT_A, SYS.N5, 1);
    const hqOf = () => env.tx((db) => env.stations.getStation(db, stationId)).record;
    assert.strictEqual(hqOf().ownerCorporationId, SLOT_A);
    const stocked = env.tx((db) => env.stations.applyStockChange(db, { stationId, key: "test:af8:stock",
      reason: "TEST", at: T0, deltas: [{ itemKind: "mineral", itemKey: "type:34", delta: 500 }] }));
    assert.ok(stocked.ok, JSON.stringify(stocked));
    const stock = () => env.tx((db) => env.stations.getStock(db, stationId)).items.map((i) => i.quantity);
    const corpEvents = () => nOf(env, "SELECT count(*) AS n FROM world_event_journal WHERE event_type = ?",
      "STATION_OWNER_CORPORATION");
    const builtId = "st-af8-built";
    const built = env.tx((db) => env.stations.createStation(db, { stationId: builtId, kind: "upwell", typeId: 35832,
      structureFamily: "astrahus", systemId: SYS.N5, ownerFactionId: SLOT_A, ownerCorporationId: SLOT_A,
      origin: "built", at: T0 }, "test:af8:built"));
    assert.ok(built.ok, JSON.stringify(built));
    const builtOf = () => env.tx((db) => env.stations.getStation(db, builtId)).record;

    Object.assign(pop.st.alliances[0], { evejsAllianceId: EVE_ALLY, evejsCorporationId: EVE_CORP });
    assert.ok(svc.check(T0 + 1).ok);
    assert.deepStrictEqual([hqOf().ownerCorporationId, hqOf().ownerFactionId, builtOf().ownerCorporationId],
      [EVE_CORP, SLOT_A, EVE_CORP], svc.getStatus().lastRefusal || "");
    assert.deepStrictEqual(stock(), [500]);

    Object.assign(pop.st.alliances[0], { evejsAllianceId: 0, evejsCorporationId: 0 });
    assert.ok(svc.check(T0 + 2).ok);
    assert.deepStrictEqual([hqOf().ownerCorporationId, builtOf().ownerCorporationId], [SLOT_A, SLOT_A]);

    Object.assign(pop.st.alliances[0], { evejsAllianceId: EVE_ALLY, evejsCorporationId: EVE_CORP });
    assert.ok(svc.check(T0 + 3).ok);
    assert.deepStrictEqual([hqOf().ownerCorporationId, builtOf().ownerCorporationId], [EVE_CORP, EVE_CORP]);
    assert.deepStrictEqual([corpEvents(), counted(env, "stationCorpChanged")], [6, 6]);

    const version = hqOf().version;
    const builtVersion = builtOf().version;
    assert.ok(svc.check(T0 + 4).ok);
    const restarted = env.make(pop.api);
    assert.ok(restarted.boot().ok);
    assert.ok(restarted.check(T0 + 5).ok);
    assert.deepStrictEqual([corpEvents(), hqOf().version, builtOf().version, stock()],
      [6, version, builtVersion, [500]]);
    const r = env.tx((db) => env.stations.setOwnerCorporationInTx(db, { stationId, expectedVersion: version,
      ownerCorporationId: EVE_CORP, key: "test:af8:same", reason: "TEST", at: T0 }));
    assert.strictEqual(r.reason, "SAME_CORPORATION");
    env.occupation.stop("test");
  }));

  needsDriver("AF9 overlay identity change queues sov re-projection of the slot systems; unchanged and boot "
    + "without identity queue nothing; a restart with identity queues again", () => H.withStore(driver,
    async (reopen) => {
      const shared = H.sharedOf();
      const env = bootEnv(reopen(), shared);
      seedSystem(env, SYS.N5, {});
      const T0 = shared.clock.now();
      const calls = [];
      const sov = { requestReproject: (systemId, reason) => {
        calls.push([systemId, reason]);
        return { ok: true, queued: true };
      } };
      const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
      const svc = env.make(pop.api, env.store, { getSovProjection: () => sov });
      assert.ok(svc.boot().ok);
      assert.ok(svc.check(T0).activated);
      assert.deepStrictEqual(calls, []);
      Object.assign(pop.st.alliances[0], { evejsAllianceId: 99000777, evejsCorporationId: 98000777 });
      assert.ok(svc.check(T0 + 1).ok);
      assert.deepStrictEqual(calls, [[SYS.N5, "ALLIANCE_IDENTITY"]]);
      assert.ok(svc.check(T0 + 2).ok);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(counted(env, "sovRequeued"), 1);
      const restarted = env.make(pop.api, env.store, { getSovProjection: () => sov });
      assert.ok(restarted.boot().ok);
      assert.ok(restarted.check(T0 + 3).ok);
      assert.deepStrictEqual(calls.map(([id]) => id), [SYS.N5, SYS.N5]);
      env.occupation.stop("test");
    }));

  needsDriver("AF10 a refused sov re-projection keeps the slot pending and is retried on the next check", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = bootEnv(reopen(), shared);
      seedSystem(env, SYS.N5, {});
      const T0 = shared.clock.now();
      const answers = [{ ok: false, reason: "DEFER_FULL" }, { ok: false, reason: "STOPPED" }];
      const calls = [];
      const sov = { requestReproject: (systemId) => {
        calls.push(systemId);
        return answers.shift() || { ok: true, queued: true };
      } };
      const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
      const svc = env.make(pop.api, env.store, { getSovProjection: () => sov });
      assert.ok(svc.boot().ok);
      assert.ok(svc.check(T0).activated);
      Object.assign(pop.st.alliances[0], { evejsAllianceId: 99000777, evejsCorporationId: 98000777 });
      assert.ok(svc.check(T0 + 1).ok);
      assert.ok(svc.check(T0 + 2).ok);
      assert.strictEqual(counted(env, "sovRequeued"), 0);
      assert.ok(svc.check(T0 + 3).ok);
      assert.ok(svc.check(T0 + 4).ok);
      assert.deepStrictEqual(calls, [SYS.N5, SYS.N5, SYS.N5]);
      assert.strictEqual(counted(env, "sovRequeued"), 1);
      env.occupation.stop("test");
    }));

  needsDriver("AF11 a partial sov refusal retries only the refused system and counts only accepted requests", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = bootEnv(reopen(), shared);
      for (const id of [SYS.N5, SYS.N6, SYS.N7]) seedSystem(env, id, {});
      const T0 = shared.clock.now();
      let refuse = SYS.N6;
      const calls = [];
      const sov = { requestReproject: (systemId) => {
        calls.push(systemId);
        if (systemId === refuse) {
          refuse = null;
          return { ok: false, reason: "DEFER_FULL" };
        }
        return { ok: true, queued: true };
      } };
      const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
      const svc = env.make(pop.api, env.store, { getSovProjection: () => sov });
      assert.ok(svc.boot().ok);
      assert.ok(svc.check(T0).activated);
      for (const id of [SYS.N6, SYS.N7]) {
        const sys = systemOf(env, id);
        assert.ok(env.tx((db) => env.world.applyChange(db, { systemId: id, expectedVersion: sys.version,
          reason: "TEST_CAPTURE", state: { controllerFactionId: SLOT_A }, influence: [] }, `test:af11:${id}`)).ok);
      }
      Object.assign(pop.st.alliances[0], { evejsAllianceId: 99000777, evejsCorporationId: 98000777 });
      assert.ok(svc.check(T0 + 1).ok);
      assert.deepStrictEqual([...calls].sort(), [SYS.N5, SYS.N6, SYS.N7].sort());
      assert.strictEqual(counted(env, "sovRequeued"), 2);
      assert.ok(svc.check(T0 + 2).ok);
      assert.deepStrictEqual(calls.slice(3), [SYS.N6]);
      assert.strictEqual(counted(env, "sovRequeued"), 3);
      assert.ok(svc.check(T0 + 3).ok);
      assert.strictEqual(calls.length, 4);
      env.occupation.stop("test");
    }));

  needsDriver("AF12 wind-down retires the HQ and the built stations of the slot and waits for open builds; "
    + "a repeated check retires nothing twice", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = bootEnv(reopen(), shared);
    seedSystem(env, SYS.N5, {});
    const T0 = shared.clock.now();
    const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
    const builds = { open: true, calls: 0 };
    const construction = { readOpen: (db, slot, opts) => {
      builds.calls += 1;
      assert.deepStrictEqual([slot, opts], [SLOT_A, { limit: 0 }]);
      return { ok: true, truncated: builds.open, builds: [] };
    } };
    const svc = env.make(pop.api, env.store, { getConstruction: () => construction });
    assert.ok(svc.boot().ok);
    assert.ok(svc.check(T0).activated);
    const builtId = "st-af12-built";
    assert.ok(env.tx((db) => env.stations.createStation(db, { stationId: builtId, kind: "upwell", typeId: 35832,
      structureFamily: "astrahus", systemId: SYS.N5, ownerFactionId: SLOT_A, ownerCorporationId: SLOT_A,
      origin: "built", at: T0 }, "test:af12:built")).ok);
    const stateOf = (id) => env.tx((db) => env.stations.getStation(db, id)).record.state;
    const hqId = S.hqStationId(SLOT_A, SYS.N5, 1);

    pop.st.alliances[0].state = "DISSOLVED";
    assert.ok(svc.check(T0 + 10).ok);
    assert.ok(svc.check(T0 + 20).ok);
    assert.deepStrictEqual([stateOf(hqId), stateOf(builtId)], ["DESTROYED", "DESTROYED"],
      svc.getStatus().lastRefusal || "");
    assert.strictEqual(bindingOf(env, SLOT_A).state, S.STATE.DEACTIVATING);
    assert.ok(builds.calls >= 1);
    const retireEvents = () => nOf(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key IN "
      + "(?, ?)", S.KEY.hq(SLOT_A, 1), S.KEY.station(SLOT_A, 1, builtId));
    assert.strictEqual(retireEvents(), 2);

    assert.ok(svc.check(T0 + 30).ok);
    assert.strictEqual(bindingOf(env, SLOT_A).state, S.STATE.DEACTIVATING);
    assert.deepStrictEqual([retireEvents(), counted(env, "stationsRetired")], [2, 2]);

    builds.open = false;
    assert.ok(svc.check(T0 + 40).ok);
    assert.strictEqual(bindingOf(env, SLOT_A).state, S.STATE.RETIRED, svc.getStatus().lastRefusal || "");
    env.occupation.stop("test");
  }));

  needsDriver("AF13 migration 144 alliance-station-types: Astrahus type on live HQ rows without a type only; "
    + "a second run changes nothing", () => H.withStore(driver, async (reopen) => {
    const m = MIGRATIONS.find((x) => x.version === 144);
    assert.strictEqual(m && m.name, "alliance-station-types");
    const shared = H.sharedOf();
    const env = bootEnv(reopen(), shared);
    const T0 = shared.clock.now();
    const make = (stationId, origin) => assert.ok(env.tx((db) => env.stations.createStation(db, { stationId,
      kind: "upwell", typeId: null, structureFamily: "astrahus", systemId: SYS.N5, ownerFactionId: SLOT_A,
      ownerCorporationId: SLOT_A, origin, at: T0 }, `test:af13:${stationId}`)).ok);
    make("hq-live", "alliance");
    make("hq-dead", "alliance");
    make("built-live", "built");
    const dead = env.tx((db) => env.stations.getStation(db, "hq-dead")).record;
    assert.ok(env.tx((db) => env.stations.retireStationInTx(db, { stationId: "hq-dead",
      expectedVersion: dead.version, key: "test:af13:down", reason: "TEST", at: T0 })).ok);
    const rows = () => env.tx((db) => db.prepare("SELECT station_id, type_id, version FROM world_stations "
      + "WHERE station_id IN ('hq-live', 'hq-dead', 'built-live') ORDER BY station_id").all())
      .map((r) => [r.station_id, r.type_id, r.version]);
    const before = rows();
    env.tx((db) => m.up(db));
    const after = rows();
    assert.deepStrictEqual(after, before.map(([id, type, v]) => (id === "hq-live" ? [id, 35832, v + 1]
      : [id, type, v])));
    env.tx((db) => m.up(db));
    assert.deepStrictEqual(rows(), after);
    env.occupation.stop("test");
  }));

  needsDriver("AF14 a v1 doctrine row of an active slot moves to the registry doctrine in one check and queues a "
    + "review; the next check and a restarted service write nothing", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = bootEnv(reopen(), shared);
    seedSystem(env, SYS.N5, {});
    const T0 = shared.clock.now();
    const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
    const target = env.strategy.registry.getFaction(SLOT_A).doctrineId;
    assert.strictEqual(target, "alliance-territorial-v2");
    const first = env.make(pop.api);
    assert.ok(first.boot().ok);
    assert.ok(first.check(T0).activated);
    const record = () => env.tx((db) => env.strategy.repository.getFaction(db, SLOT_A)).record;
    assert.strictEqual(record().doctrineId, target);
    const old = record();
    assert.ok(env.tx((db) => env.strategy.repository.applyFactionChange(db, { factionId: SLOT_A,
      expectedVersion: old.version, key: "test:af14:v1", reason: "TEST", at: T0,
      patch: { doctrineId: "alliance-territorial-v1" } })).ok);

    const svc = env.make(pop.api);
    assert.ok(svc.boot().ok);
    env.reviews.length = 0;
    assert.ok(svc.check(T0 + 1).ok);
    const synced = record();
    assert.strictEqual(synced.doctrineId, target);
    assert.deepStrictEqual(env.reviews, [SLOT_A]);
    assert.strictEqual(svc.getStatus().counters.doctrineSynced, 1);
    const keyed = () => nOf(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key LIKE ?",
      "allyfac:doctrine:%");
    assert.strictEqual(keyed(), 1);
    assert.strictEqual(nOf(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key = ?",
      S.KEY.doctrine(SLOT_A, 1, target)), 1);

    const journalRows = () => nOf(env, "SELECT count(*) AS n FROM world_event_journal");
    const before = journalRows();
    assert.ok(svc.check(T0 + 2).ok);
    const restarted = env.make(pop.api);
    assert.ok(restarted.boot().ok);
    assert.ok(restarted.check(T0 + 3).ok);
    assert.deepStrictEqual([record().version, keyed(), journalRows(), svc.getStatus().counters.doctrineSynced,
      restarted.getStatus().counters.doctrineSynced], [synced.version, 1, before, 1, 0]);
    env.occupation.stop("test");
  }));

  needsDriver("AF15 a wind-down with construction unavailable ends the open builds of the slot at retirement, so "
    + "the next generation cannot finish them", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = bootEnv(reopen(), shared);
    seedSystem(env, SYS.N5, {});
    seedSystem(env, SYS.N6, {});
    const T0 = shared.clock.now();
    const pop = fakePopulation([alliance(ALLY_A, 50, SYS.N5)]);
    const construction = { readOpen: () => ({ ok: false, reason: "CONSTRUCTION_UNAVAILABLE" }) };
    const builds = createBuildRepository({ journal: env.journal });
    const svc = env.make(pop.api, env.store, { getConstruction: () => construction,
      retireHooks: [retireFactionInTx, (tx, f, now, limit) => retireOpenBuildsOfFactionInTx(builds, tx, f, now,
        limit)] });
    assert.ok(svc.boot().ok);
    assert.ok(svc.check(T0).activated);
    const make = (stationId, systemId) => assert.ok(env.tx((db) => builds.createBuild(db, { stationId,
      idempotencyKey: `test:af15:${stationId}`, factionId: SLOT_A, systemId, kitId: "astrahus",
      required: { "item/type:34": 10 }, supplyDeadlineAt: T0 + 100 * HOUR, at: T0 }, `test:af15:${stationId}`)).ok);
    make("st-af15-a", SYS.N5);
    make("st-af15-b", SYS.N6);
    const open = () => env.tx((db) => builds.countOpen(db, { factionId: SLOT_A })).count;
    assert.strictEqual(open(), 2);

    pop.st.alliances[0].state = "DISSOLVED";
    for (let i = 1; i <= 4 && bindingOf(env, SLOT_A).state !== S.STATE.RETIRED; i += 1) {
      assert.ok(svc.check(T0 + i * 10).ok);
    }
    assert.strictEqual(bindingOf(env, SLOT_A).state, S.STATE.RETIRED, svc.getStatus().lastRefusal || "");
    assert.strictEqual(open(), 0);
    const ended = env.tx((db) => builds.getBuild(db, "st-af15-a")).build;
    assert.deepStrictEqual([ended.state, ended.endReason, ended.phaseSeq], ["CANCELLED", RETIRE_END_REASON, 1]);
    const again = env.tx((db) => retireOpenBuildsOfFactionInTx(builds, db, SLOT_A, T0, 10));
    assert.deepStrictEqual(again, { ok: true, retired: 0, remaining: 0 });
    env.occupation.stop("test");
  }));
};

module.exports.helpers = helpers;
