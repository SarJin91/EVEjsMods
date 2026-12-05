"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { buildUniverseGraph } = require("../../lib/graph/universeGraph");
const { createRouteFinder } = require("../../lib/graph/routes");
const { createJournal } = require("../../lib/persistence/journal");
const { JOURNAL_TABLE } = require("../../lib/persistence/migrations");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createViewRegistry } = require("../../lib/observer/views");
const { startScheduler } = require("../../lib/scheduler");
const { startFleets } = require("../../lib/fleets");
const { startStrategy } = require("../../lib/strategy");
const { startOccupation } = require("../../lib/world/occupation");
const { createWorldStateRepository } = require("../../lib/world/worldStateRepository");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../lib/fleets/schema");
const { createHostility } = require("../../lib/battle/data/hostility");
const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
const { REGISTRY_DATA_V1, createFactionRegistry } = require("../../lib/strategy/registry");
const { createOperationKinds } = require("../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../lib/strategy/data/targetScoring");
const { decideReview } = require("../../lib/strategy/ai");
const { buildPowerTable } = require("../../lib/strategy/ai/strength");
const { evaluateSupplyAndFronts } = require("../../lib/strategy/ai/supply");
const { planBeltRelease } = require("../../lib/strategy/ai/beltRelease");
const { planTerritoryTrim } = require("../../lib/strategy/ai/territoryTrim");
const { createBorderIndex } = require("../../lib/strategy/border");
const { empireBeltParamsOf, trimBorderOf } = require("../../lib/strategy/reviewService");
const { rowBoundsOfConfig } = require("../../lib/strategy/reviewBound");
const { harness: H } = require("../battle/settlement.test");
const { k3StaticMap, system } = require("./fixtures/k3Cluster.fixture");
const config = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const AMARR = 500003;
const SANSHA = 500019;
const SAMINER = 30001721;
const X = 30009002;
const FARTHEST = 30001931;
const AT = 1760000000000;
const HOUR = 3600000;
const I = 900000;
const LIMITS = Object.freeze({ maxFactionsPerSystem: 8, maxBatchReadIds: 400, maxListLimit: 500 });

function mapOf() {
  const map = k3StaticMap({ extra: [system(X, 10000022, 20000999, "nullsec")] });
  map.systems = map.systems.map((s) => (s.id === SAMINER ? { ...s, factionId: AMARR } : s));
  map.gates.push({ fromSystemId: 30001948, toSystemId: X }, { fromSystemId: X, toSystemId: 30001948 });
  return map;
}

const graph = (() => {
  const built = buildUniverseGraph(mapOf());
  assert.ok(built.ok);
  return built.graph;
})();
const registry = (() => {
  const r = createFactionRegistry(REGISTRY_DATA_V1, { hullGroups: HULL_GROUPS, fleetRoles: FLEET_ROLES,
    operationTypes: OPERATION_TYPES, hostility: createHostility(), maxFactions: 64, maxCampaignSystems: 40,
    maxShipsPerFleet: 500, maxCompositionEntries: 32, maxResourceUnits: 1000000000 });
  assert.ok(r.ok);
  return r.registry;
})();
const kinds = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();
const THEATRE = [...registry.getCampaign("k3-stain").systemIds].sort((a, b) => a - b);
const hostility = createHostility();
const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 15, maxBfsSystems: 2000, maxTargetCandidates: 40, targetPickTopK: 3, maxOperationsPerReview: 1,
  maxFleetsPerOperation: 4, maxFleetsPerFaction: 12, maxMobilizationsPerReview: 2, mobilizeResourcePerShip: 10,
  mobilizeReservePerShip: 1, attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8,
  reconWindowMs: HOUR / 2, attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4,
  maxRefitRequestsPerReview: 2, maxTerritoryMarksPerReview: 4, kinds: kinds.list, scoring: TARGET_SCORING_V1,
  powerTable: buildPowerTable(GROUPS), frontLimitCap: 2, routeMaxJumps: 40 });
const BELT = Object.freeze({ enabled: true, maxJumps: 3, theatreExempt: false, releaseEnabled: true,
  releasePerReview: 1 });
const P_REL = Object.freeze({ ...PARAMS, empireBelt: BELT });

const indexOf = (empireBelt) => createBorderIndex({ registry, getGraph: () => graph, hostility,
  settings: { enabled: true, maxBfsSystems: 2000, routeMaxJumps: 40,
    reach: { empireMaxReachJumps: 10, policeBeltJumps: 4 }, ...(empireBelt === undefined ? {} : { empireBelt }) } });
const relRow = (systemId, over = {}) => ({ systemId, state: "STABLE", capturedAt: AT - HOUR, homeOwn: false, ...over });

function snap(o = {}) {
  const entry = registry.getFaction(AMARR);
  const doctrine = registry.getDoctrine(entry.doctrineId);
  const controllers = new Map(THEATRE.map((id) => [id, SANSHA]));
  const ids = [...new Set([...THEATRE, SAMINER])].sort((a, b) => a - b);
  const belt = indexOf(BELT).beltOf(AMARR);
  return {
    v: 1, factionId: AMARR, round: 7, at: AT, seed: 12345,
    faction: { status: "ACTIVE", homeSystemId: o.home === undefined ? entry.hqSystemId : o.home,
      doctrineId: doctrine.doctrineId, resourceUnits: 20000, reserveUnits: 300, frontLimit: 1, version: 3 },
    entry: { kind: o.kind || entry.kind, maxActiveFronts: entry.maxActiveFronts, allies: [...entry.allies],
      homeRegionIds: [...entry.homeRegionIds], ownerCorporationId: entry.ownerCorporationId },
    doctrine: { doctrineId: doctrine.doctrineId, canOccupy: doctrine.canOccupy,
      operationTypes: [...doctrine.operationTypes], reachJumps: doctrine.reachJumps, templates: doctrine.templates,
      ownSpace: doctrine.ownSpace || null, borderReachKey: doctrine.borderReachKey || null,
      borderTargets: doctrine.borderTargets === true, borderCaptures: doctrine.borderCaptures === true,
      captureTargets: Array.isArray(doctrine.captureTargets) ? [...doctrine.captureTargets] : undefined,
      targetSecClasses: Array.isArray(doctrine.targetSecClasses) ? [...doctrine.targetSecClasses] : undefined,
      confinedToBelt: doctrine.confinedToBelt === true },
    theatre: THEATRE,
    neighbors: (id) => graph.getNeighbors(id),
    regionOf: (id) => (graph.getSystem(id) ? graph.getSystem(id).regionId : null),
    isHostile: (x) => x !== AMARR && !entry.allies.includes(x) && hostility(AMARR, x),
    stationsMode: "ready",
    stations: (o.stations || [SAMINER]).map((systemId, i) => ({ systemId, stationId: `st${i}` })),
    systems: ids.map((systemId) => ({ systemId, controllerFactionId: controllers.get(systemId) || null,
      occupationState: "STABLE", controllerGarrison: 0, hostileStations: 0, observed: false, ownInfluence: 0 })),
    fleets: [], fleetsTruncated: false, operations: [], operationsTruncated: false, intel: [], sightings: [],
    ...(o.border === false ? {} : { border: { mode: "ready", reach: belt.reach, captures: belt.captures === true,
      candidates: [] } }),
    coreOwners: o.coreOwners || new Map(), bastionOwners: o.bastionOwners || new Map(),
    ...(o.release === undefined ? {} : { release: o.release }),
  };
}

const ids = (r) => r.intents.map((i) => i.systemId);

function fakeStations(list) {
  return { getMode: () => "ready", repository: {
    countLiveBySystem(tx, systemIds) {
      const m = new Map();
      for (const s of list) {
        if (!systemIds.includes(s.systemId)) continue;
        const k = `${s.systemId}:${s.factionId}`;
        m.set(k, { systemId: s.systemId, factionId: s.factionId, count: ((m.get(k) || {}).count || 0) + 1 });
      }
      return { ok: true, rows: [...m.values()] };
    },
    listStationsOfFaction(tx, f, opts) {
      return { ok: true, records: list.filter((s) => s.factionId === f && (!opts || !opts.states
        || opts.states.includes(s.state))) };
    },
  } };
}

async function boot(opened) {
  const clock = createManualClock(AT);
  const idGen = createIdGenerator({ clock, rng: createRng(5) });
  const built = buildUniverseGraph(mapOf());
  assert.ok(built.ok);
  const g = Object.freeze({ ...built.graph, ...createRouteFinder(built.graph, { cacheSize: 64, maxJumps: 40 })
    .publicApi });
  const graphService = { whenReady: () => Promise.resolve({ ok: true, graph: g }), getGraph: () => ({ ok: true, graph: g }) };
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
    EVEJS_LNE_STRATEGY_ACTIVE_FACTIONS: String(AMARR), EVEJS_LNE_STRATEGY_CAMPAIGNS: "none",
    EVEJS_LNE_UPKEEP_ENABLED: "0", EVEJS_LNE_STRATEGY_EMPIRE_BELT_ENABLED: "1",
    EVEJS_LNE_STRATEGY_EMPIRE_BELT_RELEASE_ENABLED: "1" } });
  assert.deepStrictEqual(r.errors || [], []);
  const cfg = r.config;
  const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const persistence = { ok: true, store: opened.store, journal, worldSeed: opened.worldSeed };
  const tx = (fn) => {
    const t = opened.store.transaction("test", fn);
    assert.ok(t.ok, JSON.stringify(t));
    return t.value;
  };
  const repo = createWorldStateRepository({ journal, clock, limits: LIMITS });
  const stale = new Set();
  const world = { repository: { ...repo, getSystem(db, id, opts) {
    const got = repo.getSystem(db, id, opts);
    return stale.has(id) && got.ok && got.system ? { ...got, system: { ...got.system, capturedAt: null } } : got;
  } } };
  const stations = fakeStations([{ stationId: "st:amarr", systemId: SAMINER, factionId: AMARR, state: "ONLINE" }]);
  const sr = startScheduler({ config: cfg, persistence: { ok: true, store: opened.store }, clock, ids: idGen,
    nowMs: () => 0 });
  assert.ok(sr.ok);
  const fr = startFleets({ config: cfg, persistence, clock, ids: idGen, scheduler: sr.scheduler, graph: graphService,
    presence: null, views: createViewRegistry(), getStations: () => stations });
  assert.ok(fr.ok);
  const or = startOccupation({ config: cfg, persistence, clock, scheduler: sr.scheduler, fleets: fr.fleets, world,
    graph: graphService, getStations: () => stations, nowMs: () => 0 });
  assert.ok(or.ok, JSON.stringify(or));
  const lines = [];
  const counts = [];
  const telemetry = { count: (name, n) => counts.push([name, n]), gauge() {}, hooks: {} };
  const st = startStrategy({ config: cfg, persistence, clock, graph: graphService, world, scheduler: sr.scheduler,
    fleets: fr.fleets, getStations: () => stations, getOccupation: () => or.occupation, views: createViewRegistry(),
    telemetry, logger: { log: (l) => lines.push(l) } });
  assert.ok(st.ok, JSON.stringify(st));
  await st.strategy.whenReady();
  return { clock, journal, tx, repo, stale, scheduler: sr.scheduler, occupation: or.occupation,
    strategy: st.strategy, lines, counts };
}

function seedCaptured(env, systemId) {
  const r = env.tx((db) => env.repo.applyChange(db, { systemId, expectedVersion: 0, reason: "SEED_CONTROL",
    state: { securityClass: "nullsec", controllerFactionId: AMARR },
    influence: [{ factionId: AMARR, influenceScore: 60 }] }, `world:seed:v1:${systemId}`));
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(env.tx((db) => env.repo.applyChange(db, { systemId, expectedVersion: 1, reason: "TEST_CAPTURED",
    state: { capturedAt: AT } }, `test:captured:${systemId}`)).ok);
  assert.ok(env.tx((db) => env.repo.clearHomeInTx(db, systemId, AMARR)).ok);
}

async function passesAt(env, at) {
  env.clock.set(at);
  for (let i = 0; i < 20; i += 1) {
    const r = await env.scheduler.runPass();
    assert.ok(r.ok, JSON.stringify(r));
    if (!r.jobs) return;
  }
}

const systemOf = (env, id) => env.tx((db) => env.repo.getSystem(db, id)).system;
const countOf = (env, name) => env.counts.filter(([n]) => n === name).reduce((a, [, n]) => a + n, 0);
const releaseRows = (env) => env.tx((db) => db.prepare(`SELECT idempotency_key AS k, aggregate_type AS at,
  aggregate_id AS ai, event_type AS et, payload FROM ${JOURNAL_TABLE} WHERE idempotency_key LIKE ?
  ORDER BY journal_id`).all("strategy:review:%:TERRITORY_RELEASE"));

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("BR1 planner: a captured STABLE system outside the belt -> TERRITORY_RELEASE; core, bastion, home, own "
    + "station, theatre with theatreExempt stay; one per review, farthest first, tie -> lower systemId", () => {
    const s0 = snap();
    const supply = evaluateSupplyAndFronts(s0, P_REL);
    assert.ok(![X, 30001928, 30001949, FARTHEST].some((id) => supply.captureReach.has(id)));
    const tie = planBeltRelease({ ...s0, release: { mode: "ready", truncated: false,
      rows: [relRow(30001949), relRow(X), relRow(30001928)] } }, supply, P_REL, { exclude: new Set() });
    assert.deepStrictEqual(tie, { intents: [{ type: "TERRITORY_RELEASE", systemId: 30001928, jumps: 4 }],
      notes: ["BELT_RELEASE_PLANNED"] });
    const rows = [relRow(X), relRow(FARTHEST), relRow(30001950), relRow(30001929, { capturedAt: null }),
      relRow(30001927, { state: "OCCUPIED" })];
    const far = planBeltRelease({ ...s0, release: { mode: "ready", truncated: true, rows } }, supply,
      { ...P_REL, empireBelt: { ...BELT, releasePerReview: 8 } }, { exclude: new Set() });
    assert.deepStrictEqual(far.intents.map((i) => [i.systemId, i.jumps]), [[FARTHEST, 18], [30001950, 5], [X, 4]]);
    assert.deepStrictEqual(far.notes, ["BELT_RELEASE_PLANNED", "BELT_RELEASE_TRUNCATED"]);

    const CORE = 30001924;
    const BASTION = 30001930;
    const HOME = 30001926;
    const STATION = 30001923;
    const protectedRows = [relRow(CORE), relRow(BASTION), relRow(HOME), relRow(STATION), relRow(30001925,
      { homeOwn: true })];
    const sp = snap({ home: HOME, stations: [SAMINER, STATION], coreOwners: new Map([[CORE, AMARR]]),
      bastionOwners: new Map([[BASTION, AMARR]]) });
    const kept = planBeltRelease({ ...sp, release: { mode: "ready", truncated: false, rows: protectedRows } },
      evaluateSupplyAndFronts(sp, P_REL), P_REL, { exclude: new Set() });
    assert.deepStrictEqual(kept, { intents: [], notes: [] });
    const foreignCore = planBeltRelease({ ...sp, coreOwners: new Map([[CORE, SANSHA]]),
      release: { mode: "ready", truncated: false, rows: [relRow(CORE)] } }, evaluateSupplyAndFronts(sp, P_REL),
    P_REL, { exclude: new Set() });
    assert.deepStrictEqual(ids(foreignCore), [CORE], "a core of another faction is no protection");

    const THEATRE_FAR = 30001899;
    assert.ok(THEATRE.includes(THEATRE_FAR));
    const exempt = { ...P_REL, empireBelt: { ...BELT, theatreExempt: true } };
    const st = { ...s0, release: { mode: "ready", truncated: false, rows: [relRow(THEATRE_FAR)] } };
    assert.deepStrictEqual(ids(planBeltRelease(st, supply, P_REL, { exclude: new Set() })), [THEATRE_FAR]);
    assert.deepStrictEqual(ids(planBeltRelease(st, evaluateSupplyAndFronts(st, exempt), exempt,
      { exclude: new Set() })), []);

    const full = { ...s0, release: { mode: "ready", truncated: false, rows } };
    const d = decideReview(full, P_REL);
    assert.strictEqual(d.outcome, "REVIEWED", JSON.stringify(d.reason));
    assert.deepStrictEqual(d.intents.filter((i) => i.type === "TERRITORY_RELEASE"),
      [{ type: "TERRITORY_RELEASE", systemId: FARTHEST, jumps: 18 }]);
    assert.ok(d.notes.includes("BELT_RELEASE_PLANNED"));
    assert.deepStrictEqual(decideReview(full, P_REL), d, "same snapshot = same decision");
  });

  test("BR2 gates: belt params null or releaseEnabled false = the decision of today; belt not ready, a pirate "
    + "entry and a system abandoned by upkeep in the same review -> no release", () => {
    const rows = [relRow(X), relRow(FARTHEST)];
    const plain = snap();
    const withRelease = snap({ release: { mode: "ready", truncated: true, rows } });
    for (const p of [PARAMS, { ...PARAMS, empireBelt: null },
      { ...PARAMS, empireBelt: { ...BELT, releaseEnabled: false } }]) {
      const today = decideReview(plain, p);
      assert.deepStrictEqual(decideReview(withRelease, p), today);
    }
    const supply = evaluateSupplyAndFronts(withRelease, P_REL);
    const none = { intents: [], notes: [] };
    const noBelt = snap({ border: false, release: { mode: "ready", truncated: false, rows } });
    assert.deepStrictEqual(planBeltRelease(noBelt, evaluateSupplyAndFronts(noBelt, P_REL), P_REL,
      { exclude: new Set() }), none);
    assert.deepStrictEqual(planBeltRelease({ ...withRelease, stationsMode: "pending" }, supply, P_REL,
      { exclude: new Set() }), none);
    assert.deepStrictEqual(planBeltRelease(snap({ kind: "pirate", release: withRelease.release }), supply, P_REL,
      { exclude: new Set() }), none);
    assert.deepStrictEqual(planBeltRelease(withRelease, supply, { ...P_REL, empireBelt: { ...BELT,
      releasePerReview: 0 } }, { exclude: new Set() }), none);
    assert.deepStrictEqual(ids(planBeltRelease(withRelease, supply, P_REL, { exclude: new Set([FARTHEST]) })), [X]);
  });

  needsDriver("BR3 review apply: the farthest captured system is released (free, previous Amarr), "
    + "strategy.beltReleaseSystems 1; a replay = duplicate without a new row version; a row changed before the "
    + "apply -> BELT_RELEASE_STALE, row unchanged", () => H.withStore(driver, async (reopen) => {
    const env = await boot(reopen());
    seedCaptured(env, X);
    seedCaptured(env, FARTHEST);
    let t = AT;
    while (releaseRows(env).length === 0 && t < AT + 4 * I) {
      t += I / 3;
      await passesAt(env, t);
    }
    const done = releaseRows(env);
    assert.strictEqual(done.length, 1, env.lines.join("\n"));
    const s = systemOf(env, FARTHEST);
    assert.deepStrictEqual([s.controllerFactionId, s.previousControllerFactionId, s.occupationState],
      [null, AMARR, "STABLE"]);
    assert.strictEqual(systemOf(env, X).controllerFactionId, AMARR);
    assert.strictEqual(countOf(env, "strategy.beltReleaseSystems"), 1);
    assert.ok(env.lines.some((l) => l.includes(`belt release ${FARTHEST} jumps=`)), env.lines.join("\n"));

    const ik = done[0].k;
    const version = s.version;
    const replay = env.tx((db) => env.journal.applyOnce(db, { key: ik, aggregate: { type: done[0].at,
      id: done[0].ai }, eventType: done[0].et, payload: JSON.parse(done[0].payload) }, () => {
      throw new Error("replay must not apply");
    }));
    assert.deepStrictEqual([replay.ok, replay.duplicate], [true, true]);
    const again = env.tx((db) => env.occupation.abandonInTx(db, { systemId: FARTHEST, at: t, factionId: AMARR },
      `${ik}:release:${FARTHEST}`));
    assert.deepStrictEqual([again.ok, again.duplicate], [true, true]);
    assert.strictEqual(systemOf(env, FARTHEST).version, version);

    const before = systemOf(env, X);
    env.stale.add(X);
    const until = t + 4 * I;
    while (countOf(env, "strategy.beltReleaseRefused") === 0 && t < until) {
      t += I / 3;
      await passesAt(env, t);
    }
    assert.strictEqual(countOf(env, "strategy.beltReleaseRefused"), 1, env.lines.join("\n"));
    assert.strictEqual(env.strategy.getStatus().ai.review.lastRefusal, "TERRITORY_RELEASE:BELT_RELEASE_STALE");
    const after = systemOf(env, X);
    assert.deepStrictEqual([after.controllerFactionId, after.version], [AMARR, before.version]);
    assert.strictEqual(countOf(env, "strategy.beltReleaseSystems"), 1);
    env.strategy.stop("test");
    env.occupation.stop("test");
  }));

  test("BR4 trim with the belt flag: trimBorder (full belt) protects systems outside the capped belt; "
    + "trimBorder failed -> TRIM_BELT_UNAVAILABLE; no trimBorder -> as before; fullBeltOf ignores the cap; a pirate "
    + "or an off index gets no trimBorder, only a belt error or a throw marks it failed", () => {
    const EDGES = [[100, 101], [101, 102], [102, 103], [103, 104], [104, 105], [105, 106], [106, 107], [107, 108],
      [103, 201], [201, 202], [202, 203], [203, 204], [203, 205], [203, 206]];
    const ADJ = new Map();
    for (const [a, b] of EDGES) {
      ADJ.set(a, [...(ADJ.get(a) || []), b]);
      ADJ.set(b, [...(ADJ.get(b) || []), a]);
    }
    const P = { territoryTrimEnabled: true, startTerritoryJumps: 2, maxTrimsPerReview: 32,
      captureRangeFromStationJumps: 5, routeMaxJumps: 40, maxBfsSystems: 2000 };
    const row = (systemId, over = {}) => ({ systemId, state: "STABLE", capturedAt: null, ...over });
    const trim = { mode: "ready", anchors: [100, 108], rows: [101, 102, 103, 104, 106, 108, 201, 203, 204, 205, 206]
      .map((id) => row(id)), afterSystemId: 0, nextAfterSystemId: 500, passClean: true };
    const s = (over = {}) => ({ factionId: 500011, faction: { homeSystemId: 205 }, neighbors: (id) => ADJ.get(id) || [],
      theatre: [201], border: { mode: "ready", reach: new Map([[204, 1]]) }, trim, ...over });
    const today = planTerritoryTrim(s(), P);
    assert.deepStrictEqual(today.intents, [{ type: "TERRITORY_TRIM", systemIds: [103, 104, 203, 206] }]);
    const kept = planTerritoryTrim(s({ trimBorder: { mode: "ready", reach: new Map([[204, 1], [203, 2], [206, 3]]) } }),
      P);
    assert.deepStrictEqual(kept.intents, [{ type: "TERRITORY_TRIM", systemIds: [103, 104] }]);
    assert.deepStrictEqual(planTerritoryTrim(s({ trimBorder: { mode: "failed" } }), P),
      { intents: [], notes: ["TRIM_BELT_UNAVAILABLE"], cursor: null });

    const capped = indexOf(BELT);
    const plain = indexOf(undefined);
    assert.deepStrictEqual([...capped.fullBeltOf(AMARR).reach.entries()].sort((a, b) => a[0] - b[0]),
      [...plain.beltOf(AMARR).reach.entries()].sort((a, b) => a[0] - b[0]));
    assert.strictEqual(capped.beltOf(AMARR).jumps, 3);
    assert.strictEqual(capped.fullBeltOf(AMARR).jumps, 10);

    const trimParams = { trim: P, empireBelt: BELT };
    const ready = { mode: "ready" };
    const amarrBorder = { mode: "ready", reach: capped.beltOf(AMARR).reach };
    assert.deepStrictEqual(trimBorderOf(trimParams, amarrBorder, ready, () => capped.fullBeltOf(AMARR)),
      { mode: "ready", reach: capped.fullBeltOf(AMARR).reach });
    assert.deepStrictEqual(capped.fullBeltOf(SANSHA), { ok: true, mode: "off", reason: "NO_OWN_SPACE" });
    const pirateBorder = { mode: "off", reach: null };
    assert.strictEqual(trimBorderOf(trimParams, pirateBorder, ready, () => capped.fullBeltOf(SANSHA)), null);
    assert.strictEqual(trimBorderOf(trimParams, amarrBorder, ready, () => capped.fullBeltOf(SANSHA)), null,
      "an index result ok:true mode:off adds no trimBorder");
    const offIndex = createBorderIndex({ registry, getGraph: () => graph, hostility,
      settings: { enabled: false, empireBelt: BELT } });
    assert.strictEqual(trimBorderOf(trimParams, amarrBorder, ready, () => offIndex.fullBeltOf(AMARR)), null);
    assert.deepStrictEqual(trimBorderOf(trimParams, amarrBorder, ready, () => ({ ok: false,
      reason: "GRAPH_NOT_READY" })), { mode: "failed" });
    assert.deepStrictEqual(trimBorderOf(trimParams, amarrBorder, ready, () => {
      throw new Error("boom");
    }), { mode: "failed" });
    assert.strictEqual(trimBorderOf({ trim: P, empireBelt: null }, amarrBorder, ready,
      () => capped.fullBeltOf(AMARR)), null);
    assert.strictEqual(trimBorderOf(trimParams, amarrBorder, { mode: "done" }, () => capped.fullBeltOf(AMARR)), null);

    const pirateTrim = s({ border: pirateBorder });
    const pirateBorderOfTrim = trimBorderOf(trimParams, pirateBorder, ready, () => capped.fullBeltOf(SANSHA));
    assert.deepStrictEqual(planTerritoryTrim(pirateBorderOfTrim === null ? pirateTrim
      : { ...pirateTrim, trimBorder: pirateBorderOfTrim }, P), planTerritoryTrim(pirateTrim, P),
    "pirate trim with the belt flag on = as with the flag off");
    assert.ok(planTerritoryTrim(pirateTrim, P).intents.length > 0);
  });

  test("BR5 config and row bound: defaults false / 1, releasePerReview clamps to 8, warning without the belt "
    + "flag; the review bound grows by releasePerReview x (trim system rows + maxFactionsPerSystem) only with "
    + "both flags on", () => {
    const base = config.resolveConfig({ modDir: MOD_DIR, env: {} });
    assert.deepStrictEqual(base.errors, []);
    const E = base.config.strategy.empireBelt;
    assert.deepStrictEqual([E.releaseEnabled, E.releasePerReview], [false, 1]);
    const on = (env) => config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_STRATEGY_EMPIRE_BELT_ENABLED: "1",
      ...env } });
    const clamped = on({ EVEJS_LNE_STRATEGY_EMPIRE_BELT_RELEASE_ENABLED: "1",
      EVEJS_LNE_STRATEGY_EMPIRE_BELT_RELEASE_PER_REVIEW: "20" });
    assert.deepStrictEqual({ ...empireBeltParamsOf(clamped.config) }, { enabled: true, maxJumps: 3,
      theatreExempt: false, releaseEnabled: true, releasePerReview: 8 });
    const lone = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_STRATEGY_EMPIRE_BELT_RELEASE_ENABLED: "1" } });
    assert.ok(lone.warnings.some((w) => w.startsWith("strategy.empireBelt.releaseEnabled with")), lone.warnings.join("\n"));
    assert.ok(!base.warnings.some((w) => w.startsWith("strategy.empireBelt.releaseEnabled")));

    const review = (r) => rowBoundsOfConfig(r.config).review;
    const mfs = base.config.world.maxFactionsPerSystem;
    assert.strictEqual(review(on({})), review(base));
    assert.strictEqual(review(lone), review(base));
    assert.strictEqual(review(on({ EVEJS_LNE_STRATEGY_EMPIRE_BELT_RELEASE_ENABLED: "1" })) - review(base), 4 + mfs);
    assert.strictEqual(review(clamped) - review(base), 8 * (4 + mfs));
  });
};
