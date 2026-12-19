"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { resolveConfig, SCHEMA } = require("../_support/configCache");
const { gankSettingsOf, GANK_V2_DEFAULTS, GANK_V2_KEYS } = require("../../lib/highsecLife/schema");
const { findCompose, readCompose } = require("../config/composeKeys.test");
const { planGank } = require("../../lib/highsecLife/gank/plan");
const { createGank, V1_FIELD_PREFIX, V2_FIELD_PREFIX, v2Key } = require("../../lib/highsecLife/gank/service");
const { gankRetentionMinAgeOf, GANK_RETENTION_CLASSES } = require("../../lib/highsecLife/gank/schema");
const { buildValueTable, victimWeight, pickVictim } = require("../../lib/highsecLife/gank/victims");
const { resolveGank } = require("../../lib/highsecLife/gank/resolve");
const { effectiveSec, isEligible, pickGang, gangAfterGank, gangNameOf } = require("../../lib/highsecLife/gank/gangs");
const { GANG_NAME_PARTS, FREIGHTER_HOLD, TRADE_GOODS } = require("../../lib/highsecLife/gank/data");
const { startWrecks } = require("../../lib/world/wrecks");
const { GANK_FIELD_PREFIX } = require("../../lib/world/wreckSchema");
const { MIGRATIONS, validateMigrations } = require("../../lib/persistence/migrations");
const { TABLE_POLICY } = require("../../lib/persistence/worldReset");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createRng } = require("../../lib/util/rng");
const { createViewRegistry } = require("../../lib/observer/views");
const { createPopulationService } = require("../../lib/population/service");
const { STATE, INTENT, ARCHETYPE } = require("../../lib/population/schema");
const { POPULATION_METHODS, createUnavailablePopulation } = require("../../lib/population");
const { HULL_CLASS_NAMES, hullClassOf } = require("../../lib/population/data/hullPools");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const H = require("../battle/settlement.test").harness;
const PF = require("../population/fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const SYS = 30002768;
const FLAT = Object.freeze(Array.from({ length: 24 }, () => 1000));
const SEED = 424242;
const DAY = 86400000;

function defaults() {
  return resolveConfig({ modDir: MOD_DIR, env: {} }).config;
}

function G(over) {
  const gank = { ...defaults().highsecLife.gank, enabled: true, chancePermille: 1000, systemIds: String(SYS),
    fieldTtlMs: 3600000, ...(over || {}) };
  const r = gankSettingsOf({ highsecLife: { gank } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const R = Object.freeze({ ...GANK_V2_DEFAULTS });
const W = Object.freeze({ valueUnitIsk: 1000000, escortFactorPermille: 300, standingFactorPermille: 500,
  goodStandingMin: 30 });
const SNAP = Object.freeze({ gankers: 2, gankerDps: 450, concordDelayMs: 19000, victimEhp: 12000, escorts: 0,
  maxEscortsCounted: 4, escortEhpPermille: 250, varMinPermille: 850, varMaxPermille: 1150 });

const gang = (over) => ({ gang_id: 1, sec_milli: 0, sec_at: 0, standing_milli: 0, ganks: 0, kills: 0,
  state: "ACTIVE", version: 1, ...(over || {}) });
const cand = (pilotId, over) => ({ pilotId, seq: 1, identityKey: 0, shipTypeId: 648, hullClass: "INDUSTRIAL",
  escorts: 0, standing: 0, ...(over || {}) });

function fakePopulation(candidates) {
  const kills = [];
  return { kills, getStatus: () => ({ state: "running" }),
    gankCandidatesIn: () => candidates,
    killVirtual: (pilotId, systemId, seq, now) => {
      kills.push([pilotId, systemId, seq, now]);
      return { ok: true, applied: true, state: "POD" };
    } };
}

const WRECKS = Object.freeze({ enabled: true, fieldTtlMs: 604800000, decayFloor: 0.25, maxFieldsPerSystem: 3,
  maxFieldsGlobal: 2000, minShipsLost: 1, maxCompositionEntries: 64, salvageYieldFactor: 1, lootYieldFactor: 1 });
const OBSERVER = Object.freeze({ galaxyEnabled: false, galaxyWrecksEnabled: false, galaxyWrecksMaxSystems: 1000,
  galaxyWrecksMaxLines: 6, galaxyWrecksRefreshMs: 60000, galaxyWrecksTierMediumUnits: 50,
  galaxyWrecksTierLargeUnits: 400 });

function bootWrecks(env, shared) {
  const config = { ...H.CONFIG, modules: { ...H.CONFIG.modules, world: { enabled: true } }, wrecks: { ...WRECKS },
    observer: { ...OBSERVER } };
  const r = startWrecks({ config, persistence: { ok: true, store: env.store, journal: env.journal },
    clock: shared.clock, scheduler: env.scheduler, views: createViewRegistry(), nowMs: () => 0 });
  assert.ok(r.ok, JSON.stringify(r));
  return r.wrecks;
}

function v2Service(settings, env, wrecks, population, extra) {
  const rumours = [];
  const made = createGank({ settings, worldSeed: SEED, hourCurvePermille: FLAT,
    describeSystem: () => ({ secClass: "highsec" }), empireFactionOf: () => ({ ok: true, factionId: 500001 }),
    getWrecks: () => wrecks, onRumour: (e) => rumours.push(e) > 0, nowMs: () => 0,
    getPopulation: () => population, getStore: () => env.store, systemSecMilliOf: () => 500,
    concordResponseDelayMs: () => ({ ok: true, ms: 19000 }), ...(extra || {}) });
  assert.ok(made.ok, JSON.stringify(made));
  return { gank: made.gank, rumours };
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("GK1 gank v2 (pure): resolveGank deterministic, more gankers or escorts change the outcome, bad snapshot "
    + "refused; pickVictim seeded, escort and good standing lower the weight, all zero -> NO_VICTIM; value table", () => {
    const src = fs.readFileSync(path.join(MOD_DIR, "lib", "highsecLife", "gank", "resolve.js"), "utf8");
    assert.deepStrictEqual(src.match(/require\("[^"]+"\)/g), ['require("../../util/rng")'], "no I/O in the resolver");
    assert.deepStrictEqual(resolveGank(SNAP, 99), resolveGank(SNAP, 99));
    const killed = resolveGank(SNAP, 99);
    assert.deepStrictEqual([killed.outcome, killed.effectiveEhp, killed.gankersLost], ["VICTIM_KILLED", 12000, 2]);
    assert.ok(killed.damage >= 14535 && killed.damage <= 19665, String(killed.damage));
    const escorted = resolveGank({ ...SNAP, escorts: 9 }, 99);
    assert.deepStrictEqual([escorted.outcome, escorted.effectiveEhp], ["VICTIM_SURVIVED", 24000]);
    assert.strictEqual(resolveGank({ ...SNAP, escorts: 9, gankers: 4 }, 99).outcome, "VICTIM_KILLED");
    assert.strictEqual(resolveGank({ ...SNAP, concordDelayMs: 6000 }, 99).outcome, "VICTIM_SURVIVED");
    assert.deepStrictEqual(resolveGank({ ...SNAP, gankers: 0 }, 1),
      { ok: false, reason: "INVALID_SNAPSHOT", detail: "gankers" });
    assert.strictEqual(resolveGank({ ...SNAP, varMinPermille: 1200 }, 1).reason, "INVALID_SNAPSHOT");

    assert.deepStrictEqual([victimWeight(cand(1), 10000000, W), victimWeight(cand(1, { escorts: 2 }), 10000000, W),
      victimWeight(cand(1, { standing: 50 }), 10000000, W), victimWeight(cand(1), 0, W)], [10000, 3000, 5000, 1000]);
    const table = new Map([[648, { valueIsk: 10000000 }]]);
    const list = [cand(3, { escorts: 2 }), cand(1), cand(2, { standing: 50 })];
    const wins = { 1: 0, 2: 0, 3: 0 };
    for (let s = 1; s <= 300; s += 1) {
      const r = pickVictim(list, table, W, createRng(s));
      assert.deepStrictEqual(r, pickVictim(list, table, W, createRng(s)));
      wins[r.victim.pilotId] += 1;
    }
    assert.ok(wins[1] > wins[2] && wins[2] > wins[3], JSON.stringify(wins));
    assert.ok(wins[1] >= 130 && wins[1] <= 210, `10/18 of 300: ${wins[1]}`);
    assert.deepStrictEqual(pickVictim([cand(1, { escorts: 1 })], null, { ...W, escortFactorPermille: 0 },
      createRng(1)), { ok: false, reason: "NO_VICTIM" });
    assert.deepStrictEqual(pickVictim([], null, W, createRng(1)), { ok: false, reason: "NO_VICTIM" });

    const facts = new Map([[648, { basePrice: 500000, volume: 1 }], [1, { basePrice: 10, volume: 1 }],
      [2, { basePrice: 40, volume: 2 }]]);
    const built = buildValueTable(facts, [{ shipTypeId: 648, key: "badger" }],
      [{ profileId: "p_badger", holdM3: 1000, goods: [{ typeId: 1, weight: 1 }, { typeId: 2, weight: 3 }] }],
      (k) => `p_${k}`);
    assert.strictEqual(built.table.get(648).valueIsk, 517500);
    assert.deepStrictEqual(built.table.get(20185), { valueIsk: 0 });
    assert.ok(built.missing.includes(20185) && built.missing.includes(TRADE_GOODS[0].typeId), String(built.missing));
    assert.ok(TRADE_GOODS.length > 0 && FREIGHTER_HOLD.every((f) => f.goods === TRADE_GOODS));
  });

  test("GK2 gangs (pure): lazy regeneration up to the cap, outlaw only below the system threshold, retire at the "
    + "bottom, NEW with a free slot, NONE at maxGangs, stable gang names", () => {
    assert.strictEqual(effectiveSec(gang({ sec_milli: -3000 }), 5 * DAY, R), -1500);
    assert.strictEqual(effectiveSec(gang({ sec_milli: -3000 }), 100 * DAY, R), 0);
    assert.strictEqual(effectiveSec(gang({ sec_milli: 2000 }), 100 * DAY, R), 2000);
    const outlaw = gang({ sec_milli: -6000, sec_at: 1000 });
    assert.deepStrictEqual([isEligible(outlaw, 600, 1000, R), isEligible(outlaw, 500, 1000, R)], [false, true]);
    assert.strictEqual(isEligible(gang({ state: "RETIRED" }), 500, 0, R), false);
    const after = gangAfterGank(gang({ sec_milli: -8500, ganks: 4, kills: 2, standing_milli: -800 }), true, 7000, R);
    assert.deepStrictEqual(after, { sec_milli: -10000, sec_at: 7000, standing_milli: -1000, ganks: 5, kills: 3,
      state: "RETIRED", retired_at: 7000 });
    assert.strictEqual(gangAfterGank(gang(), false, 1, R).state, "ACTIVE");
    const rng = createRng(5);
    assert.deepStrictEqual(pickGang([], 0, 500, 0, R, rng), { kind: "NEW" });
    assert.deepStrictEqual(pickGang([], R.maxGangs, 500, 0, R, rng), { kind: "NONE", reason: "NO_GANG" });
    const two = [gang({ gang_id: 1, sec_milli: -6000 }), gang({ gang_id: 2, sec_milli: -7000 })];
    assert.deepStrictEqual(pickGang(two, 2, 700, 0, R, rng), { kind: "NONE", reason: "NO_GANG" });
    assert.strictEqual(pickGang(two, 2, 500, 0, R, rng).kind, "EXISTING");
    assert.strictEqual(gangNameOf(SEED, 7), gangNameOf(SEED, 7));
    const [a, b] = gangNameOf(SEED, 7).split(" ");
    assert.ok(GANG_NAME_PARTS[0].includes(a) && GANG_NAME_PARTS[1].includes(b), gangNameOf(SEED, 7));
  });

  needsDriver("GK3 gank v2 store: one transaction = wf:hg2 field, gang, event; again and after a restart -> "
    + "duplicate with one POD; a v1 field of the bucket -> BUCKET_TAKEN; VICTIM_SURVIVED -> gankers only, no POD",
  () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = H.boot(reopen(), shared);
    const wrecks = bootWrecks(env, shared);
    const S = G({ v2Enabled: true, gankerDps: 10000 });
    const B = S.bucketMs;
    const bucket = Math.floor(shared.clock.now() / B) + 1;
    const plan = planGank(SYS, bucket, SEED, FLAT, S);
    const pop = fakePopulation([cand(9001, { seq: 3, identityKey: 77 })]);
    const first = v2Service(S, env, wrecks, pop);
    first.gank.runPass(plan.at);
    const fieldId = `${V2_FIELD_PREFIX}${SYS}:${bucket}`;
    const field = env.tx((db) => db.prepare("SELECT * FROM world_wreck_fields WHERE field_id = ?").get(fieldId));
    assert.ok(field, "the v2 field");
    assert.ok(JSON.parse(field.composition_json).some((r) => r[1] === "industrial" && r[2] === 648), "victim wreck");
    const gangs = env.tx((db) => db.prepare("SELECT * FROM hs_gank_gangs").all());
    assert.deepStrictEqual(gangs.map((g) => [Number(g.gang_id), Number(g.base_system_id), Number(g.sec_milli),
      Number(g.ganks), Number(g.kills), g.state]), [[1, SYS, -1500, 1, 1, "ACTIVE"]]);
    const ev = env.tx((db) => db.prepare("SELECT * FROM hs_gank_events").all());
    assert.deepStrictEqual(ev.map((e) => [e.gank_key, Number(e.victim_pilot_id), Number(e.victim_identity_key),
      e.outcome, e.mode, e.field_id]), [[v2Key(SYS, bucket), 9001, 77, "VICTIM_KILLED", "VIRTUAL", fieldId]]);
    assert.deepStrictEqual(pop.kills, [[9001, SYS, 3, plan.at]]);
    let c = first.gank.getStatus().counters;
    assert.deepStrictEqual([c.created, c.gangCreated, c.victimKilled, c.podApplied], [1, 1, 1, 1]);
    assert.strictEqual(first.rumours[0].shipsLost, 1 + Number(ev[0].gankers));

    first.gank.runPass(plan.at + 1);
    const restart = v2Service(S, env, wrecks, pop);
    restart.gank.runPass(plan.at + 2);
    c = restart.gank.getStatus().counters;
    assert.deepStrictEqual([c.duplicate, c.created, pop.kills.length], [1, 0, 1], "no second POD");
    assert.strictEqual(H.n(env, "SELECT count(*) AS n FROM hs_gank_events"), 1);

    const b2 = bucket + 1;
    const p2 = planGank(SYS, b2, SEED, FLAT, S);
    const v1 = wrecks.placeGankField({ systemId: SYS, bucket: b2, at: p2.at, factionId: 500001,
      victim: { hullGroup: "industrial", typeId: 648 }, gankers: { hullGroup: "destroyer", typeId: 16240, count: 2 },
      ttlMs: S.fieldTtlMs });
    assert.ok(v1.ok && v1.fieldId === `${V1_FIELD_PREFIX}${SYS}:${b2}`, JSON.stringify(v1));
    const taken = v2Service(S, env, wrecks, pop);
    taken.gank.runPass(p2.at);
    assert.strictEqual(taken.gank.getStatus().counters.bucketTaken, 1);
    assert.strictEqual(H.n(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key = ?",
      v2Key(SYS, b2)), 0, "refusal rolls the journal row back");
    assert.strictEqual(H.n(env, "SELECT count(*) AS n FROM hs_gank_events"), 1);

    const b3 = bucket + 2;
    const p3 = planGank(SYS, b3, SEED, FLAT, S);
    const tough = G({ v2Enabled: true, gankerDps: 1, victimEhpIndustrial: 10000000 });
    const survived = v2Service(tough, env, wrecks, pop);
    survived.gank.runPass(p3.at);
    const f3 = env.tx((db) => db.prepare("SELECT * FROM world_wreck_fields WHERE field_id = ?")
      .get(`${V2_FIELD_PREFIX}${SYS}:${b3}`));
    assert.ok(JSON.parse(f3.composition_json).every((r) => r[1] === "destroyer"), f3.composition_json);
    c = survived.gank.getStatus().counters;
    assert.deepStrictEqual([c.victimSurvived, c.podApplied, pop.kills.length], [1, 0, 1]);
    const g1 = env.tx((db) => db.prepare("SELECT ganks, kills, version FROM hs_gank_gangs WHERE gang_id = 1").get());
    assert.deepStrictEqual([Number(g1.ganks), Number(g1.kills), Number(g1.version)], [2, 1, 2]);

    const b4 = bucket + 3;
    const broken = { ...fakePopulation([cand(9002)]), killVirtual: () => ({ ok: false, reason: "ERROR", detail: "boom" }) };
    const errored = v2Service(S, env, wrecks, broken);
    errored.gank.runPass(planGank(SYS, b4, SEED, FLAT, S).at);
    c = errored.gank.getStatus().counters;
    assert.deepStrictEqual([c.created, c.victimKilled, c.failed, c.podApplied], [1, 1, 1, 0]);
    assert.ok(!Object.keys(c).some((k) => k.startsWith("podRefused.") && c[k] > 0), JSON.stringify(c));
  }));

  needsDriver("GK4 population gankCandidatesIn: NOT_RUNNING empty, only ACTIVE/TRAVEL, no live owned, hull classes "
    + "filtered, limit kept, POD leaves the list; facade, stub and POPULATION_METHODS agree", () =>
    PF.withStore(driver, async (store) => {
      const graph = PF.fakeGraph();
      const T0 = 1700000000000;
      const clock = { t: T0, now() { return this.t; } };
      const svc = createPopulationService({ store, worldSeed: SEED, clock,
        settings: PF.settings({ enabled: true, size: 300, seedRowsPerSlice: 100, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 100, near: { enabled: true, attractPermille: 0 },
          live: { trafficEnabled: true } }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }), listStations: PF.listStations,
        buildHubDistance, getPresence: () => ({ getVersion: () => 1, observedSystems: () => [],
          observedWithin: () => ({ ok: true, systems: [] }) }),
        yieldTurn: () => Promise.resolve(), nowMs: () => 0, liveMaxOwned: 12 });
      const SYS6 = PF.sid(6);
      const opts = { factionId: 500001, limit: 300, hullClasses: HULL_CLASS_NAMES };
      assert.deepStrictEqual(svc.gankCandidatesIn(SYS6, opts), []);
      assert.strictEqual(await svc.boot(), "running");
      let now = T0;
      let active = [];
      for (let k = 0; k < 200 && active.length < 3; k += 1) {
        now = T0 + k * 10000;
        svc.runPass(now);
        active = svc.listIn(SYS6, 300).filter((v) => v.state === "ACTIVE");
      }
      assert.ok(active.length >= 3, "three active pilots");
      const owned = active[0];
      assert.strictEqual(svc.claimLive(owned.pilotId, SYS6, now).ok, true);
      const all = svc.gankCandidatesIn(SYS6, opts);
      const views = new Map(svc.listIn(SYS6, 300).map((v) => [v.pilotId, v]));
      assert.ok(all.length >= 2, `candidates ${all.length}`);
      for (const c of all) {
        const v = views.get(c.pilotId);
        assert.ok(v && (v.state === "ACTIVE" || v.state === "TRAVEL"), JSON.stringify(v));
        assert.deepStrictEqual([c.seq, c.shipTypeId, c.hullClass, c.escorts, c.standing],
          [v.seq, v.shipTypeId, HULL_CLASS_NAMES[hullClassOf(v.shipTypeId) - 1], 0, 0]);
        assert.strictEqual(c.identityKey, svc.identityKeyOf(c.pilotId));
      }
      assert.ok(!all.some((c) => c.pilotId === owned.pilotId), "live owned is no candidate");
      const docked = [...views.values()].filter((v) => v.state === "DOCKED").map((v) => v.pilotId);
      assert.ok(!all.some((c) => docked.includes(c.pilotId)), "docked is no candidate");
      const cls = all[0].hullClass;
      assert.ok(svc.gankCandidatesIn(SYS6, { ...opts, hullClasses: [cls] }).every((c) => c.hullClass === cls));
      assert.deepStrictEqual(svc.gankCandidatesIn(SYS6, { ...opts, hullClasses: [] }), []);
      assert.ok(svc.gankCandidatesIn(SYS6, { ...opts, limit: 1 }).length <= 1);
      const victim = all[0];
      assert.deepStrictEqual(svc.killVirtual(victim.pilotId, SYS6, victim.seq, now),
        { ok: true, applied: true, state: "POD" });
      const throwing = { valueOf() { throw new Error("boom"); } };
      assert.deepStrictEqual(svc.killVirtual(throwing, SYS6, 0, now), { ok: false, reason: "ERROR", detail: "boom" });
      assert.ok(!svc.gankCandidatesIn(SYS6, opts).some((c) => c.pilotId === victim.pilotId), "POD leaves");
      svc.stop();
      assert.deepStrictEqual(svc.gankCandidatesIn(SYS6, opts), []);
      const stub = createUnavailablePopulation("disabled_by_config");
      assert.deepStrictEqual(Object.keys(stub).sort(), [...POPULATION_METHODS].sort());
      assert.deepStrictEqual(stub.gankCandidatesIn(SYS6, opts), []);
      assert.ok(POPULATION_METHODS.includes("gankCandidatesIn") && POPULATION_METHODS.includes("killVirtual"));
      const k = svc.getStatus().counters;
      assert.deepStrictEqual([k["virtualKill.applied"], k["virtualKill.refused"], k["virtualKill.failed"]], [1, 0, 1]);
    }));

  test("GK4b population escorts count only combat members in the system; standings on give the candidate standing; "
    + "virtualKill counters", async () => {
    const SYS3 = PF.sid(3);
    const NOW = 1700000000000;
    const FAR = NOW + 1e9;
    const DEST = PF.sid(11);
    const factions = Object.freeze([{ factionId: 500001, kind: "empire", homeRegionIds: [10] },
      { factionId: 500004, kind: "empire", homeRegionIds: [] }, { factionId: 500019, kind: "pirate" }]);
    const row = (id, o) => ({ pilot_id: id, system_id: SYS3, prev_id: 0, dest_id: DEST, home_id: SYS3,
      ship_type_id: 648, archetype: ARCHETYPE.TRADER, intent: INTENT.DOCK, state: STATE.TRAVEL, seq: 1, since_at: NOW,
      due_at: FAR, flags: 0, corp_id: 0, group_id: 0, ...o });
    const rows = new Map();
    const put = (id, o) => rows.set(id, row(id, o));
    const escort = { archetype: ARCHETYPE.RATTER, ship_type_id: 603, group_id: 1 };
    put(1, { group_id: 1 });
    put(2, escort);
    put(3, { ...escort, ship_type_id: 12731 });
    put(4, { ...escort, system_id: PF.sid(4) });
    put(5, { ...escort, state: STATE.POD });
    for (let id = 6; id <= 40; id += 1) put(id, { state: STATE.ACTIVE, dest_id: 0 });
    const db = { rows, meta: { rules_version: 1, size: rows.size, seeded_at: 1, flushed_at: 1 } };
    const tx = { prepare(sql) {
      if (sql.includes("MAX(pilot_id)")) return { get: () => ({ m: Math.max(...db.rows.keys()) }) };
      if (sql.startsWith("SELECT rules_version")) return { get: () => db.meta };
      if (sql.startsWith("SELECT")) return { all: () => [...db.rows.values()].sort((a, b) => a.pilot_id - b.pilot_id) };
      return { run: () => ({ changes: 0 }) };
    } };
    const store = { limits: { maxRowsPerTransaction: 500 }, labelTx() {},
      transaction: (_name, fn) => ({ ok: true, value: fn(tx) }) };
    const graph = PF.fakeGraph();
    const clock = { t: NOW, now() { return this.t; } };
    const contextSources = { readControl: () => ({ ok: true, systems: [] }),
      readOpenBattleSystems: () => ({ ok: true, systemIds: [] }), readOpenEvents: () => ({ ok: true, events: [] }),
      richVeinSystems: () => new Set(), readWreckSystems: () => ({ ok: true, systemIds: [] }),
      readBelts: (ids) => ({ ok: true, counts: new Map(ids.map((id) => [id, 1])) }), pirateFactionIds: [500019],
      hourCurvePermille: null };
    const svc = createPopulationService({ store, worldSeed: SEED, clock,
      settings: PF.settings({ enabled: true, size: rows.size, maxEventsPerPass: 5000, maxPassMs: 50,
        maxRoutesPerPass: 100, context: { enabled: true }, standings: { enabled: true },
        groups: { enabled: true, formPermille: 0, minMembers: 2, maxSize: 4, escortMax: 4, scanPerForm: 32,
          maxFormsPerPass: 16, maxGroups: 500, maxLifetimeMs: 7200000 } }),
      getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }), listStations: PF.listStations,
      buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0, contextSources,
      standingFactions: factions });
    assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
    const st = svc.getStatus();
    assert.deepStrictEqual([st.groups.groups, st.groups.members, st.counters["groups.orphaned"]], [1, 2, 2]);
    assert.deepStrictEqual([hullClassOf(603), hullClassOf(12731), hullClassOf(648)].map((c) => HULL_CLASS_NAMES[c - 1]),
      ["FRIGATE", "DST", "INDUSTRIAL"]);

    const S = svc.standings();
    assert.ok(S, JSON.stringify(st.standings));
    let best = null;
    for (const f of factions) {
      const opts = { factionId: f.factionId, limit: 300, hullClasses: HULL_CLASS_NAMES };
      const all = svc.gankCandidatesIn(SYS3, opts);
      const ids = all.map((c) => c.pilotId);
      assert.ok(ids.includes(1) && !ids.includes(2) && !ids.includes(3) && !ids.includes(4) && !ids.includes(5),
        JSON.stringify(ids));
      for (const c of all) {
        assert.strictEqual(c.escorts, c.pilotId === 1 ? 1 : 0, `escorts of ${c.pilotId}`);
        assert.strictEqual(c.standing, S.standingOf(S.profileOf(c.pilotId), f.factionId), `standing of ${c.pilotId}`);
        if (c.standing >= W.goodStandingMin && (!best || c.standing > best.standing)) best = c;
      }
    }
    assert.ok(best && best.standing !== 0, "a candidate with good standing to the system faction");

    assert.deepStrictEqual(svc.killVirtual(2, SYS3, 1, NOW), { ok: false, reason: "GROUP_MEMBER" });
    const victim = svc.pilot(best.pilotId);
    assert.deepStrictEqual(svc.killVirtual(best.pilotId, SYS3, victim.seq, NOW), { ok: true, applied: true, state: "POD" });
    const k = svc.getStatus().counters;
    assert.deepStrictEqual([k["virtualKill.applied"], k["virtualKill.refused"], k["virtualKill.failed"]], [1, 1, 0]);
    svc.stop();
  });

  test("GK5 flag off is v1: same placeGankField call, no population, store or adapter call; facts: vendor CONCORD "
    + "delay export, consumer highsecLife.gank, migration highsec-gank without gaps, reset policy", () => {
    const S = G();
    assert.strictEqual(S.v2Enabled, false);
    assert.ok(!Object.prototype.hasOwnProperty.call(S, "maxGangs"), "v2 keys are not read with the flag off");
    const touched = [];
    const spy = (name) => () => {
      touched.push(name);
      throw new Error(`${name} called`);
    };
    const calls = [];
    const made = createGank({ settings: S, worldSeed: SEED, hourCurvePermille: FLAT,
      describeSystem: () => ({ secClass: "highsec" }), empireFactionOf: () => ({ ok: true, factionId: 500001 }),
      getWrecks: () => ({ placeGankField: (p) => {
        calls.push(p);
        return { ok: true, duplicate: false, fieldId: `wf:hg:${p.systemId}:${p.bucket}` };
      }, placeGankFieldWith: spy("placeGankFieldWith") }),
      onRumour: () => true, nowMs: () => 0, getPopulation: spy("getPopulation"), getStore: spy("getStore"),
      systemSecMilliOf: spy("systemSecMilliOf"), concordResponseDelayMs: spy("concordResponseDelayMs"),
      readItemTypeFacts: spy("readItemTypeFacts"), getPresence: spy("getPresence") });
    assert.ok(made.ok, JSON.stringify(made));
    const bucket = 5000;
    const plan = planGank(SYS, bucket, SEED, FLAT, S);
    made.gank.runPass(plan.at);
    assert.deepStrictEqual(calls, [{ systemId: SYS, bucket, at: plan.at, factionId: 500001,
      victim: { hullGroup: plan.victimKind, typeId: plan.victimKind === "freighter" ? 20185 : 648 },
      gankers: { hullGroup: "destroyer", typeId: 16240, count: plan.gankers }, ttlMs: S.fieldTtlMs }]);
    assert.deepStrictEqual(touched, []);
    assert.strictEqual(V1_FIELD_PREFIX, GANK_FIELD_PREFIX);

    const bad = gankSettingsOf({ highsecLife: { gank: { ...defaults().highsecLife.gank, v2Enabled: true,
      damageVarMinPermille: 1000, damageVarMaxPermille: 1000, retireSecMilli: -5000 } } });
    assert.deepStrictEqual(bad, { ok: false, reason: "INVALID_SETTINGS", detail: "gank.retireSecMilli>=outlawSecMilli" });

    const crime = fs.readFileSync(path.join(SERVER_SRC, "services", "security", "crimewatchState.js"), "utf8");
    assert.match(crime, /\r?\n\s*getConcordResponseDelayMsForSystem,\r?\n/);
    const consumers = (p, name) => GAME_MODULES.filter((m) => m.path === p)
      .flatMap((m) => m.symbols.filter((s) => s.name === name).flatMap((s) => s.consumers));
    assert.ok(consumers("services/security/crimewatchState", "getConcordResponseDelayMsForSystem")
      .includes("highsecLife.gank"));
    assert.ok(consumers("space/worldData", "getSolarSystemByID").includes("highsecLife.gank"));
    assert.ok(validateMigrations(MIGRATIONS).ok);
    const m = MIGRATIONS.find((x) => x.name === "highsec-gank");
    assert.deepStrictEqual([m && m.version, MIGRATIONS.indexOf(m) + 1], [134, 134]);
    assert.deepStrictEqual([TABLE_POLICY.hs_gank_gangs, TABLE_POLICY.hs_gank_events], ["WIPE", "WIPE"]);

    const rows = SCHEMA.filter((r) => r.key === "highsecLife.gank.v2Enabled"
      || Object.prototype.hasOwnProperty.call(GANK_V2_KEYS, r.key.replace("highsecLife.gank.", "")));
    assert.strictEqual(rows.length, 27);
    for (const r of rows.filter((x) => x.type === "integer")) {
      const [def, min, max] = GANK_V2_KEYS[r.key.replace("highsecLife.gank.", "")];
      assert.deepStrictEqual([r.default, r.min, r.max], [def, min, max], r.key);
    }
    const warn = (env) => resolveConfig({ modDir: MOD_DIR, env }).warnings.filter((w) => w.includes("v2Enabled"));
    assert.deepStrictEqual(warn({ EVEJS_LNE_HIGHSEC_LIFE_GANK_V2_ENABLED: "1" }),
      ["highsecLife.gank.v2Enabled without highsecLife.gank.enabled - v2 has no effect"]);
    assert.ok(warn({ EVEJS_LNE_HIGHSEC_LIFE_GANK_V2_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_GANK_ENABLED: "1" })
      .includes("highsecLife.gank.v2Enabled without population.enabled - no victims (noPopulation)"));
    const on = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_HIGHSEC_LIFE_GANK_V2_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_GANK_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_GANK_MAX_GANGS: "3" } }).config;
    const v2 = gankSettingsOf(on);
    assert.ok(v2.ok, JSON.stringify(v2));
    assert.deepStrictEqual([v2.settings.v2Enabled, v2.settings.maxGangs, v2.settings.pruneMaxRows], [true, 3, 16]);
    const gankOn = { EVEJS_LNE_HIGHSEC_LIFE_GANK_V2_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_GANK_ENABLED: "1" };
    const invalid = (env) => resolveConfig({ modDir: MOD_DIR, env: { ...gankOn, ...env } }).warnings
      .filter((w) => w.startsWith("highsecLife.gank has invalid settings"));
    assert.deepStrictEqual(invalid({}), []);
    assert.deepStrictEqual(invalid({ EVEJS_LNE_HIGHSEC_LIFE_GANK_RETIRE_SEC_MILLI: "-5000" }),
      ["highsecLife.gank has invalid settings (gank.retireSecMilli>=outlawSecMilli) - the whole gank stays off (v1 too)"]);
    assert.deepStrictEqual(invalid({ EVEJS_LNE_HIGHSEC_LIFE_GANK_DAMAGE_VAR_MIN_PERMILLE: "1000",
      EVEJS_LNE_HIGHSEC_LIFE_GANK_DAMAGE_VAR_MAX_PERMILLE: "1000" }), []);
    assert.deepStrictEqual(invalid({ EVEJS_LNE_HIGHSEC_LIFE_GANK_OUTLAW_SEC_MILLI: "-9500",
      EVEJS_LNE_HIGHSEC_LIFE_GANK_V2_ENABLED: "0" }), []);

    const composeFile = findCompose();
    if (composeFile) {
      const { env } = readCompose(composeFile);
      const text = fs.readFileSync(composeFile, "utf8");
      const missing = rows.filter((r) => !Object.prototype.hasOwnProperty.call(env, r.env)
        || !text.includes(`\${${r.env}:-`)).map((r) => r.env);
      assert.deepStrictEqual(missing, []);
      assert.strictEqual(env.EVEJS_LNE_HIGHSEC_LIFE_GANK_V2_ENABLED, "0");
    }
  });

  test("GK6 gank retention min age: defaults give eventRetentionMs, a long bucket and field ttl give the window, "
    + "missing or bad gank settings give 0; three frozen journal classes", () => {
    const config = defaults();
    const g = config.highsecLife.gank;
    assert.strictEqual(gankRetentionMinAgeOf(config), g.eventRetentionMs);
    assert.strictEqual(g.eventRetentionMs, 7 * DAY);
    const wide = { ...g, bucketMs: DAY, fieldTtlMs: 7 * DAY, eventRetentionMs: DAY };
    assert.strictEqual(gankRetentionMinAgeOf({ highsecLife: { gank: wide } }),
      2 * DAY + 7 * DAY + g.liveWaitMs + 2 * g.liveMaxMs);
    const { liveWaitMs: _w, liveMaxMs: _m, ...noLive } = wide;
    assert.strictEqual(gankRetentionMinAgeOf({ highsecLife: { gank: noLive } }), 9 * DAY);
    assert.strictEqual(gankRetentionMinAgeOf({}), 0);
    assert.strictEqual(gankRetentionMinAgeOf(null), 0);
    assert.strictEqual(gankRetentionMinAgeOf({ highsecLife: {} }), 0);
    for (const k of ["eventRetentionMs", "bucketMs", "fieldTtlMs"]) {
      assert.strictEqual(gankRetentionMinAgeOf({ highsecLife: { gank: { ...g, [k]: 0 } } }), 0, k);
      assert.strictEqual(gankRetentionMinAgeOf({ highsecLife: { gank: { ...g, [k]: 1.5 } } }), 0, k);
    }
    assert.ok(Object.isFrozen(GANK_RETENTION_CLASSES) && GANK_RETENTION_CLASSES.every(Object.isFrozen));
    assert.deepStrictEqual(GANK_RETENTION_CLASSES.map((c) => [c.id, c.table, c.prefix, c.family, c.guard("k"),
      c.minAgeOf(config)]), [
      ["journal-hsgank", "journal", "hsgank:", "T", "k", g.eventRetentionMs],
      ["journal-hsgank2", "journal", "hsgank2:", "T", "k", g.eventRetentionMs],
      ["journal-hsgank2-live", "journal", "hsgank2l:", "T", "k", g.eventRetentionMs]]);
  });

  needsDriver("GK7 an old gank bucket is not settled again after a restart once its journal rows are gone; a restart "
    + "inside the bucket window gives duplicate", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = H.boot(reopen(), shared);
    const wrecks = bootWrecks(env, shared);
    const S = G({ v2Enabled: true, gankerDps: 10000 });
    const bucket = Math.floor(shared.clock.now() / S.bucketMs) + 1;
    const plan = planGank(SYS, bucket, SEED, FLAT, S);
    const pop = fakePopulation([cand(9001, { seq: 3, identityKey: 77 })]);
    const placed = [];
    const spied = { ...wrecks, placeGankFieldWith: (p, effect) => {
      placed.push(p.bucket);
      return wrecks.placeGankFieldWith(p, effect);
    } };
    shared.clock.set(plan.at);
    v2Service(S, env, spied, pop).gank.runPass(plan.at);
    const key = v2Key(SYS, bucket);
    const journalRows = () => H.n(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key = ? "
      + "OR idempotency_key LIKE ?", key, `${key}:%`);
    assert.strictEqual(H.n(env, "SELECT count(*) AS n FROM hs_gank_events WHERE bucket = ?", bucket), 1);
    assert.ok(journalRows() >= 1, "claim row in the journal");

    const inWindow = v2Service(S, env, spied, pop);
    inWindow.gank.runPass(plan.at + 1);
    let c = inWindow.gank.getStatus().counters;
    assert.deepStrictEqual([c.duplicate, c.created, pop.kills.length], [1, 0, 1]);

    env.tx((db) => db.prepare("DELETE FROM world_event_journal WHERE idempotency_key = ? OR idempotency_key LIKE ?")
      .run(key, `${key}:%`));
    assert.strictEqual(journalRows(), 0);
    const minAge = gankRetentionMinAgeOf({ highsecLife: { gank: S } });
    assert.ok(minAge >= S.eventRetentionMs, String(minAge));
    const later = shared.clock.advance(minAge);
    placed.length = 0;
    const restarted = v2Service(S, env, spied, pop);
    restarted.gank.runPass(later);
    c = restarted.gank.getStatus().counters;
    assert.ok(!placed.includes(bucket), JSON.stringify(placed));
    assert.strictEqual(journalRows(), 0, "no new claim for the old bucket");
    assert.ok(H.n(env, "SELECT count(*) AS n FROM hs_gank_events WHERE bucket = ?", bucket) <= 1);
    const current = Math.floor(later / S.bucketMs);
    assert.strictEqual(c.created, H.n(env, "SELECT count(*) AS n FROM hs_gank_events WHERE bucket = ?", current));
    assert.ok(placed.every((b) => b === current), JSON.stringify(placed));
  }));
};
