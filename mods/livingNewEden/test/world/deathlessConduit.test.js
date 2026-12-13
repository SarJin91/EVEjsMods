"use strict";

const assert = require("node:assert");

const { harness: H } = require("./invasions.test");
const S = require("../../lib/world/invasions/schema");
const R = require("../../lib/world/invasions/invasionRepository");
const OCC = require("../../lib/world/occupation/schema");
const P = require("../../lib/world/invasions/rollPlanner");
const M = require("../../lib/world/invasions/invasionMachine");
const { planConduit, conduitPoolOf } = require("../../lib/world/invasions/conduit");
const { PROFILES, INVADER_PROFILES_VERSION, effectiveProfileOf } = require("../../lib/world/invasions/data/invaderProfiles");
const { INVADER_EMPOWERED_OVERLAYS } = require("../../lib/strategy/data/invaderEconomy");
const { deriveSeed, createRng } = require("../../lib/util/rng");
const { buildUniverseGraph } = require("../../lib/graph/universeGraph");
const { k3StaticMap } = require("../strategy/fixtures/k3Cluster.fixture");

const DEATHLESS = 500029;
const TRIG = 500026;
const ON = Object.freeze({ empoweredFactionIds: new Set(Object.keys(INVADER_EMPOWERED_OVERLAYS).map(Number)) });
const OFF = Object.freeze({ empoweredFactionIds: new Set() });
const profileOf = (factionId) => PROFILES.find((p) => p.factionId === factionId);

function smallGraph() {
  const sys = (id, secClass) => [id, { systemId: id, secClass, regionId: 10000001 }];
  const systems = new Map([sys(100, "nullsec"), sys(101, "nullsec"), sys(102, "nullsec"), sys(103, "nullsec"),
    sys(104, "nullsec"), sys(105, "lowsec"), sys(106, "lowsec"), sys(107, "nullsec"), sys(200, "nullsec")]);
  const edges = new Map([[100, [101, 102]], [101, [100, 103]], [102, [100]], [103, [101, 104]], [104, [103, 105]],
    [105, [104, 106]], [106, [105, 107]], [107, [106]], [200, []]]);
  return {
    getSystem: (id) => systems.get(id) || null,
    getNeighbors: (id) => (systems.has(id) ? edges.get(id) : null),
    getSystemsBySecClass: (c) => [...systems.values()].filter((s) => s.secClass === c).map((s) => s.systemId),
  };
}

const C = { conduitChancePermille: 1000, conduitMaxActive: 2, conduitMaxSpawnsPerDay: 2, conduitIskPerSpawn: 2e10,
  conduitReserveIsk: 2e11, conduitPoolFleetsPerSpawn: 3, conduitBonusFleetsMax: 3, conduitIskPerBonusFleet: 1e10,
  target: { weightFree: 1, weightActive: 1, weightControlled: 1 } };

function decide(pool, round) {
  const sampledSystems = P.sampleTargets(pool, createRng(deriveSeed(1, "invasions", "conduit-sample", round)), 3);
  const snap = { round, factionId: DEATHLESS, profileId: "deathless-conduit-v1", captureRangeJumps: 1,
    packageFleets: 5, maxPackageFleets: 8, conduitOpen: 0, spawnedToday: 0, balanceIsk: 3e11, accountMode: "NORMAL",
    poolFleets: [{ fleetId: "p1" }, { fleetId: "p2" }, { fleetId: "p3" }], poolTruncated: false, stationsReady: true,
    sampled: sampledSystems.map((systemId) => ({ systemId,
      row: { occupationState: "STABLE", controllerFactionId: null }, category: "free" })) };
  return planConduit(snap, C, createRng(deriveSeed(1, "invasions", "conduit", round)));
}

function withdrawingView(keepsConquest) {
  return { invasion: { state: S.STATE_WITHDRAWING, stepSeq: 4, factionId: DEATHLESS, version: 1, withdrawAt: 0,
    withdrawRound: 0 }, payloadSeq: 4, holders: 2, holdersTruncated: false, at: 1000,
  liveFleets: [{ fleetId: "f1", state: "MOVING", operationId: "op", systemId: 31 }],
  beachhead: { controller: DEATHLESS, capturedAt: 10, occupationState: OCC.STABLE }, beachheadSystemId: 31,
  keepsConquest };
}

const STEP_PARAMS = { holdMinFleets: 1, checkIntervalMs: 60000, withdrawRetryMs: 60000, withdrawMaxRounds: 5 };

module.exports = ({ test, skip }) => {
  test("DC1 effectiveProfileOf: flag off returns the same reference, flag on gives the Deathless profile "
    + "keepsConquest true and leaves the other invaders untouched", () => {
    const dth = profileOf(DEATHLESS);
    assert.strictEqual(effectiveProfileOf(dth, OFF), dth);
    assert.strictEqual(effectiveProfileOf(dth, undefined), dth);
    const on = effectiveProfileOf(dth, ON);
    assert.notStrictEqual(on, dth);
    assert.strictEqual(on.keepsConquest, true);
    assert.ok(Object.isFrozen(on));
    assert.deepStrictEqual({ ...on, keepsConquest: false }, { ...dth });
    for (const f of [TRIG, 500021, 500024]) assert.strictEqual(effectiveProfileOf(profileOf(f), ON), profileOf(f));
    assert.strictEqual(effectiveProfileOf(undefined, ON), undefined);
    assert.strictEqual(INVADER_PROFILES_VERSION, 7);
  });

  test("DC2 decideStep: a STABLE Deathless beachhead on withdrawal is kept with the flag on and abandoned with it "
    + "off", () => {
    const keepOf = (flags) => M.decideStep(withdrawingView(effectiveProfileOf(profileOf(DEATHLESS), flags)
      .keepsConquest === true), STEP_PARAMS);
    const on = keepOf(ON);
    const off = keepOf(OFF);
    assert.deepStrictEqual([on.action, on.keep, on.abandon], ["WITHDRAW_ROUND", [31], []]);
    assert.deepStrictEqual([off.action, off.keep, off.abandon], ["WITHDRAW_ROUND", [], [31]]);
  });

  test("DC3 conduit pool: flag on with reach 3 holds only systems within 3 jumps of the HQ, without the HQ, and the "
    + "target is in it; flag off keeps candidatePool and the same decision for the same seed", () => {
    const graph = smallGraph();
    const spec = { factionId: DEATHLESS, hq: 100, reachJumps: 3, maxSystems: 2000 };
    const on = conduitPoolOf(graph, { ...spec, empoweredFactionIds: ON.empoweredFactionIds });
    assert.deepStrictEqual(on, { pool: [101, 102, 103, 104], near: true });
    for (const round of [1, 2, 3, 4, 5]) {
      const d = decide(on.pool, round);
      assert.strictEqual(d.outcome, "SPAWN", JSON.stringify(d));
      assert.ok(on.pool.includes(d.targetSystemId), `round ${round} target ${d.targetSystemId}`);
    }
    const off = conduitPoolOf(graph, { ...spec, empoweredFactionIds: OFF.empoweredFactionIds });
    assert.deepStrictEqual(off, { pool: P.candidatePool(graph), near: false });
    assert.deepStrictEqual(off.pool, [100, 101, 102, 103, 104, 107, 200]);
    for (const round of [1, 2, 3, 4, 5]) assert.deepStrictEqual(decide(off.pool, round), decide(P.candidatePool(graph), round));
    assert.strictEqual(conduitPoolOf(graph, { ...spec, reachJumps: 0, empoweredFactionIds: ON.empoweredFactionIds })
      .near, false, "reach 0 keeps the galaxy pool");
    assert.strictEqual(conduitPoolOf(graph, { ...spec, factionId: TRIG, empoweredFactionIds: ON.empoweredFactionIds })
      .near, false, "other factions keep the galaxy pool");
  });

  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("DC4 Triglavian conduit with the Deathless flag on: roll decision, spawn plan and keepsConquest equal "
    + "the flag off run", async () => {
    const base = { EVEJS_LNE_INVASIONS_ENABLED: "true", EVEJS_LNE_INVASIONS_ROLL_INTERVAL_MS: "3600000",
      EVEJS_LNE_INVASIONS_CHANCE_PERMILLE: "0", EVEJS_LNE_INVASIONS_AVOID_CAMPAIGN_THEATRES: "false",
      EVEJS_LNE_INVADER_ECONOMY_ENABLED: "1", EVEJS_LNE_INVADER_ECONOMY_HOME_POOL_ENABLED: "1",
      EVEJS_LNE_INVADER_ECONOMY_CONDUIT_ENABLED: "1", EVEJS_LNE_INVADER_ECONOMY_TRIGLAVIAN_CONDUIT_CHANCE_PERMILLE: "1000" };
    const HQ = 30002797;
    const runs = [];
    for (const vars of [base, { ...base, EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_EMPOWERED: "1" }]) {
      await H.withStore(driver, async (reopen) => {
        const env = H.bootFull(reopen(), H.configOf(vars), { getTreasury: () => ({
          readMercAccountInDb: () => ({ ok: true, mode: "ready", seeded: true, balanceIsk: 2.5e11,
            accountMode: "NORMAL" }),
          chargeWarSpendInTx: () => ({ ok: true, duplicate: false, balanceIsk: 2e11 }) }) });
        H.seedK3Systems(env.repo, env.storeResult, "SEED_K3");
        for (let i = 0; i < 3; i += 1) {
          const r = H.tx(env.storeResult, (db) => env.fleets.repository.createFleet(db, { factionId: TRIG,
            corporationId: env.strategy.registry.corporationFor(TRIG, "garrison"), currentSystemId: HQ,
            homeSystemId: HQ, fleetRole: "garrison", doctrineId: "triglavian-invader-v1",
            composition: [{ hullGroup: "cruiser", count: 4 }] }, `test:pool:${i}`));
          assert.ok(r.ok, JSON.stringify(r));
        }
        const I = env.invasionsConfig.invasions.rollIntervalMs;
        const phi = deriveSeed(env.storeResult.worldSeed || 0, "invasions", "conduit-phase") % I;
        const round = Math.floor((env.clock.now() - phi) / I) + 1;
        env.clock.set(round * I + phi);
        for (let i = 0; i < 6; i += 1) await env.scheduler.runPass();
        const st = env.invasions.getStatus();
        const row = H.tx(env.storeResult, (db) => R.getInvasion(db, S.conduitInvasionId(round))).invasion;
        const { "conduit.nearPool": near, ...counters } = st.counters;
        runs.push({ decision: st.lastConduitDecision, plan: row && JSON.parse(row.plan_json), counters, near,
          beachhead: row && row.beachhead_system_id });
        ["invasions", "occupation", "strategy", "battle", "scheduler"].forEach((k) => env[k].stop("test"));
      });
    }
    assert.strictEqual(runs[0].decision.outcome, "SPAWN", JSON.stringify(runs[0].decision));
    assert.strictEqual(runs[0].plan.keepsConquest, true);
    assert.deepStrictEqual([runs[0].near, runs[1].near], [undefined, 0]);
    assert.deepStrictEqual(runs[1], { ...runs[0], near: 0 });
  });

  needsDriver("DC5 Deathless conduit through the service: flag on targets the pool around the HQ and the step view "
    + "keeps the conquest, flag off keeps the galaxy pool and a step view without the keep", async () => {
    const HQ = 30001894;
    const conduitEnv = { CONDUIT_MAX_ACTIVE: "2", CONDUIT_CHANCE_PERMILLE: "1000", CONDUIT_MAX_SPAWNS_PER_DAY: "2",
      CONDUIT_ISK_PER_SPAWN: "20000000000", CONDUIT_RESERVE_ISK: "200000000000", CONDUIT_POOL_FLEETS_PER_SPAWN: "3",
      CONDUIT_BONUS_FLEETS_MAX: "3", CONDUIT_ISK_PER_BONUS_FLEET: "10000000000", HOME_FLEETS_MAX: "8" };
    const base = { EVEJS_LNE_INVASIONS_ENABLED: "true", EVEJS_LNE_INVASIONS_ROLL_INTERVAL_MS: "3600000",
      EVEJS_LNE_INVASIONS_CHANCE_PERMILLE: "0", EVEJS_LNE_INVASIONS_AVOID_CAMPAIGN_THEATRES: "false",
      EVEJS_LNE_INVADER_ECONOMY_ENABLED: "1", EVEJS_LNE_INVADER_ECONOMY_HOME_POOL_ENABLED: "1",
      EVEJS_LNE_INVADER_ECONOMY_CONDUIT_ENABLED: "1", EVEJS_LNE_INVADER_ECONOMY_TRIGLAVIAN_CONDUIT_MAX_ACTIVE: "0",
      ...Object.fromEntries(Object.entries(conduitEnv).map(([k, v]) => [`EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_${k}`, v])) };
    const near = conduitPoolOf(buildUniverseGraph(k3StaticMap({})).graph, { factionId: DEATHLESS, hq: HQ, reachJumps: 4, maxSystems: 2000,
      empoweredFactionIds: ON.empoweredFactionIds }).pool;
    const wrapStrategy = (s) => {
      const reg = s.registry;
      const registry = Object.create(reg, { getFaction: { value: (f) => {
        const e = reg.getFaction(f);
        return f === DEATHLESS && e ? { ...e, hqSystemId: HQ } : e;
      } } });
      return Object.create(s, { registry: { value: registry } });
    };
    const runs = [];
    const origDecide = M.decideStep;
    try {
      for (const vars of [{ ...base, EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_EMPOWERED: "1" }, base]) {
        const views = [];
        M.decideStep = (view, params) => {
          if (view && view.invasion && view.invasion.factionId === DEATHLESS) views.push(view.keepsConquest);
          return origDecide(view, params);
        };
        await H.withStore(driver, async (reopen) => {
          const env = H.bootFull(reopen(), H.configOf(vars), { wrapStrategy, getTreasury: () => ({
            readMercAccountInDb: () => ({ ok: true, mode: "ready", seeded: true, balanceIsk: 2.5e11,
              accountMode: "NORMAL" }),
            chargeWarSpendInTx: () => ({ ok: true, duplicate: false, balanceIsk: 2e11 }) }) });
          H.seedK3Systems(env.repo, env.storeResult, "SEED_K3");
          for (let i = 0; i < 3; i += 1) {
            const r = H.tx(env.storeResult, (db) => env.fleets.repository.createFleet(db, { factionId: DEATHLESS,
              corporationId: env.strategy.registry.corporationFor(DEATHLESS, "garrison"), currentSystemId: HQ,
              homeSystemId: HQ, fleetRole: "garrison", doctrineId: "deathless-invader-v1",
              composition: [{ hullGroup: "cruiser", count: 4 }] }, `test:dth-pool:${i}`));
            assert.ok(r.ok, JSON.stringify(r));
          }
          const I = env.invasionsConfig.invasions.rollIntervalMs;
          const phi = deriveSeed(env.storeResult.worldSeed || 0, "invasions", "conduit-phase") % I;
          const round = Math.floor((env.clock.now() - phi) / I) + 1;
          env.clock.set(round * I + phi);
          for (let i = 0; i < 6; i += 1) await env.scheduler.runPass();
          const st = env.invasions.getStatus();
          const decision = st.lastConduitDecision;
          const nearCount = st.counters["conduit.nearPool"];
          for (let h = 0; h < 4 && views.length === 0; h += 1) {
            env.clock.set(env.clock.now() + I);
            for (let i = 0; i < 6; i += 1) await env.scheduler.runPass();
          }
          const row = H.tx(env.storeResult, (db) => R.getInvasion(db, S.conduitInvasionId(round))).invasion;
          runs.push({ decision, near: nearCount, plan: row && JSON.parse(row.plan_json),
            beachhead: row && row.beachhead_system_id, views: [...views] });
          ["invasions", "occupation", "strategy", "battle", "scheduler"].forEach((k) => env[k].stop("test"));
        });
      }
    } finally {
      M.decideStep = origDecide;
    }
    const [on, off] = runs;
    assert.strictEqual(on.decision.outcome, "SPAWN", JSON.stringify(on.decision));
    assert.strictEqual(on.decision.factionId, DEATHLESS);
    assert.ok(on.near > 0, `nearPool ${on.near}`);
    assert.ok(near.includes(on.beachhead), `beachhead ${on.beachhead} outside ${near}`);
    assert.strictEqual(on.plan.keepsConquest, true);
    assert.ok(on.views.length > 0 && on.views.every((k) => k === true), JSON.stringify(on.views));
    assert.strictEqual(off.near, undefined);
    assert.strictEqual(off.decision.outcome, "SPAWN", JSON.stringify(off.decision));
    assert.strictEqual(off.plan.keepsConquest, false);
    assert.ok(off.views.length > 0 && off.views.every((k) => k === false), JSON.stringify(off.views));
  });

  needsDriver("DC6 Deathless withdrawal through the service: a STABLE beachhead stays Deathless with the flag on and "
    + "is abandoned with it off", async () => {
    const base = { EVEJS_LNE_INVASIONS_ENABLED: "true", EVEJS_LNE_INVASIONS_CHANCE_PERMILLE: "0",
      EVEJS_LNE_INVASIONS_CHECK_INTERVAL_MS: "60000", EVEJS_LNE_INVASIONS_ROLL_INTERVAL_MS: "3600000",
      EVEJS_LNE_INVASIONS_HOLD_MIN_FLEETS: "1", EVEJS_LNE_INVASIONS_WITHDRAW_RETRY_MS: "60000",
      EVEJS_LNE_INVASIONS_WITHDRAW_MAX_ROUNDS: "3", EVEJS_LNE_INVADER_ECONOMY_ENABLED: "1" };
    const BEACHHEAD = 30001867;
    const id = "inv-dc6-deathless";
    const ends = [];
    for (const vars of [{ ...base, EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_EMPOWERED: "1" }, base]) {
      await H.withStore(driver, async (reopen) => {
        const env = H.bootFull(reopen(), H.configOf(vars));
        const sr = env.storeResult;
        const at = env.clock.now();
        const change = (expectedVersion, state, influence, key) => {
          const r = H.tx(sr, (db) => env.repo.applyChange(db, { systemId: BEACHHEAD, expectedVersion,
            reason: "SEED_STABLE", state, influence }, key));
          assert.ok(r.ok, JSON.stringify(r));
        };
        change(0, { securityClass: "nullsec", controllerFactionId: null }, [], "dc6:create");
        change(1, { controllerFactionId: DEATHLESS, occupationState: OCC.STABLE, capturedAt: at - H.DAY },
          [{ factionId: DEATHLESS, influenceScore: 60 }], "dc6:stable");
        const fleet = H.tx(sr, (db) => env.fleets.repository.createFleet(db, { factionId: DEATHLESS,
          corporationId: env.strategy.registry.corporationFor(DEATHLESS, "invasion"), currentSystemId: BEACHHEAD,
          homeSystemId: BEACHHEAD, fleetRole: "invasion", doctrineId: null,
          composition: [{ hullGroup: "cruiser", count: 2 }] }, S.fleetKey(id, 0)));
        assert.ok(fleet.ok, JSON.stringify(fleet));
        const inserted = H.tx(sr, (db) => R.insertInvasionInTx(db, { invasionId: id, idempotencyKey: S.spawnKey(id),
          rollRound: 0, factionId: DEATHLESS, profileId: "deathless-conduit-v1", beachheadSystemId: BEACHHEAD,
          captureRangeJumps: 1, fleetIds: [fleet.fleetId], plan: { v: 1 }, startedAt: at, withdrawAt: at }));
        assert.ok(inserted.ok, JSON.stringify(inserted));
        const interval = env.invasionsConfig.invasions.checkIntervalMs;
        H.tx(sr, (db) => env.scheduler.enqueue(S.EVENT_TYPE_STEP, id, at + interval,
          { invasionId: id, seq: 0, trigger: "tick" },
          S.stepKey(id, 0, interval, Math.floor((at + interval) / interval)), { tx: db, chained: true }));
        const rowOf = () => H.tx(sr, (db) => R.getInvasion(db, id)).invasion;
        for (let i = 1; i <= 6 && rowOf().state !== S.STATE_ENDED; i += 1) {
          env.clock.set(at + i * interval);
          await env.scheduler.runPass();
        }
        const c = env.invasions.getStatus().counters;
        const sys = H.tx(sr, (db) => env.repo.getSystem(db, BEACHHEAD, { includeInfluence: false })).system;
        ends.push({ state: rowOf().state, controller: sys.controllerFactionId, started: c.withdrawStarted,
          kept: c.withdrawKeptConquest, abandoned: c.withdrawAbandoned });
        ["invasions", "occupation", "strategy", "battle", "scheduler"].forEach((k) => env[k].stop("test"));
      });
    }
    assert.deepStrictEqual(ends, [
      { state: S.STATE_ENDED, controller: DEATHLESS, started: 1, kept: 1, abandoned: 0 },
      { state: S.STATE_ENDED, controller: null, started: 1, kept: 0, abandoned: 1 },
    ]);
  });
};
