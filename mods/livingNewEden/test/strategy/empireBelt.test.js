"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { buildUniverseGraph } = require("../../lib/graph/universeGraph");
const { createRng } = require("../../lib/util/rng");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../lib/fleets/schema");
const { createHostility } = require("../../lib/battle/data/hostility");
const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
const { REGISTRY_DATA_V1, createFactionRegistry } = require("../../lib/strategy/registry");
const { createOperationKinds } = require("../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../lib/strategy/data/targetScoring");
const { decideReview } = require("../../lib/strategy/ai");
const { bfs } = require("../../lib/strategy/ai/bfs");
const { buildPowerTable, strengthOf } = require("../../lib/strategy/ai/strength");
const { evaluateSupplyAndFronts, beltCaptureOnly } = require("../../lib/strategy/ai/supply");
const { borderCandidates } = require("../../lib/strategy/ai/border");
const { planTerritoryMarks } = require("../../lib/strategy/ai/housekeeping");
const { planConstruction } = require("../../lib/strategy/ai/construction");
const { createBorderIndex } = require("../../lib/strategy/border");
const { empireBeltParamsOf, constructionBeltOf, constructionTargetableOf,
  readOutpostSites } = require("../../lib/strategy/reviewService");
const { computeBeltTable } = require("../../tools/beltReach");
const { k3StaticMap, system } = require("./fixtures/k3Cluster.fixture");
const config = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const AMARR = 500003;
const CONCORD = 500006;
const SANSHA = 500019;
const SAMINER = 30001721;
const X = 30009002;
const AT = 1760000000000;
const HOUR = 3600000;

const graph = (() => {
  const map = k3StaticMap({ extra: [system(X, 10000022, 20000999, "nullsec")] });
  map.systems = map.systems.map((s) => (s.id === SAMINER ? { ...s, factionId: AMARR } : s));
  map.gates.push({ fromSystemId: 30001948, toSystemId: X }, { fromSystemId: X, toSystemId: 30001948 });
  const built = buildUniverseGraph(map);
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
const POWER = buildPowerTable(GROUPS);
const THEATRE = [...registry.getCampaign("k3-stain").systemIds].sort((a, b) => a - b);
const hostility = createHostility();
const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 15, maxBfsSystems: 2000, maxTargetCandidates: 40, targetPickTopK: 3, maxOperationsPerReview: 1,
  maxFleetsPerOperation: 4, maxFleetsPerFaction: 12, maxMobilizationsPerReview: 2, mobilizeResourcePerShip: 10,
  mobilizeReservePerShip: 1, attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8,
  reconWindowMs: HOUR / 2, attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4,
  maxRefitRequestsPerReview: 2, maxTerritoryMarksPerReview: 4, kinds: kinds.list, scoring: TARGET_SCORING_V1,
  powerTable: POWER, frontLimitCap: 2, routeMaxJumps: 40 });
const BELT_ON = Object.freeze({ enabled: true, maxJumps: 3, theatreExempt: false });
const P_ON = Object.freeze({ ...PARAMS, empireBelt: BELT_ON });
const COMP = Object.freeze([{ hullGroup: "cruiser", typeId: null, count: 4 }]);

const indexOf = (empireBelt) => createBorderIndex({ registry, getGraph: () => graph, hostility,
  settings: { enabled: true, maxBfsSystems: 2000, routeMaxJumps: 40,
    reach: { empireMaxReachJumps: 10, policeBeltJumps: 4 }, ...(empireBelt === undefined ? {} : { empireBelt }) } });
const dist = (starts, max) => bfs(starts, (id) => graph.getNeighbors(id), { maxJumps: max, maxSystems: 5000 });
const sorted = (m) => [...m.entries()].sort((a, b) => a[0] - b[0]);
const fleet = (fleetId, systemId, extra = {}) => ({ fleetId, version: 1, state: "IDLE", fleetRole: "invasion",
  systemId, refitPending: false, shipCount: 4, strength: strengthOf(COMP, POWER), operationId: null, legSeq: 0,
  homeSystemId: systemId, ...extra });
const freshIntel = (systemId, controllerFactionId = SANSHA) => ({ systemId, observedAt: AT - HOUR, hostileFleets: 0,
  hostileShips: 0, hostileStrength: 0, hostileStations: 0, controllerFactionId });

function snap(factionId, o = {}) {
  const entry = registry.getFaction(factionId);
  const doctrine = registry.getDoctrine(entry.doctrineId);
  const controllers = o.controllers || new Map(THEATRE.map((id) => [id, SANSHA]));
  const ids = [...new Set([...THEATRE, ...controllers.keys(), SAMINER])].sort((a, b) => a - b);
  return {
    v: 1, factionId, round: 7, at: AT, seed: o.seed === undefined ? 12345 : o.seed,
    faction: { status: "ACTIVE", homeSystemId: o.home === undefined ? entry.hqSystemId : o.home,
      doctrineId: doctrine.doctrineId, resourceUnits: 20000, reserveUnits: 300, frontLimit: 1, version: 3 },
    entry: { kind: entry.kind, maxActiveFronts: entry.maxActiveFronts, allies: [...entry.allies],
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
    isHostile: (x) => x !== factionId && !entry.allies.includes(x) && hostility(factionId, x),
    stationsMode: "ready",
    stations: (o.stations || [SAMINER]).map((systemId, i) => ({ systemId, stationId: `st${i}` })),
    systems: ids.map((systemId) => ({ systemId, controllerFactionId: controllers.has(systemId)
      ? controllers.get(systemId) : null, occupationState: "STABLE", controllerGarrison: 0, hostileStations: 0,
    observed: false, ownInfluence: 0 })),
    fleets: o.fleets || [], fleetsTruncated: false, operations: [], operationsTruncated: false,
    intel: [...controllers.keys()].map((id) => freshIntel(id, controllers.get(id))), sightings: [],
  };
}

function withBorder(s, belt) {
  if (!belt || belt.mode !== "ready") return s;
  s.border = { mode: "ready", reach: belt.reach, captures: belt.captures === true,
    candidates: borderCandidates({ reach: belt.reach, theatre: THEATRE, expansion: [],
      secClasses: s.doctrine.targetSecClasses || [], getSystem: (id) => graph.getSystem(id), limit: 64 }) };
  return s;
}

module.exports = ({ test }) => {
  test("EB1 empire belt depth: flag on caps the empire belt at min(empireMaxReachJumps, maxJumps); flag off and "
    + "the police belt of CONCORD stay as before; a pirate has no belt", () => {
    const off = indexOf(undefined).beltOf(AMARR);
    assert.deepStrictEqual([off.mode, off.jumps, off.reach.get(X)], ["ready", 10, 7]);
    assert.deepStrictEqual(indexOf({ enabled: false, maxJumps: 3 }).beltOf(AMARR), off);
    const on = indexOf(BELT_ON).beltOf(AMARR);
    assert.deepStrictEqual([on.mode, on.jumps, on.captures, on.reach.has(X)], ["ready", 3, true, false]);
    assert.ok(on.reach.size > 0 && Math.max(...on.reach.values()) <= 3);
    assert.deepStrictEqual(sorted(on.reach), sorted(off.reach).filter(([, j]) => j <= 3));
    assert.strictEqual(indexOf({ ...BELT_ON, maxJumps: 15 }).beltOf(AMARR).jumps, 10, "min with empireMaxReachJumps");
    assert.strictEqual(indexOf({ ...BELT_ON, maxJumps: 0 }).beltOf(AMARR).reach.size, 0);
    assert.deepStrictEqual(indexOf(BELT_ON).beltOf(CONCORD), indexOf(undefined).beltOf(CONCORD));
    assert.deepStrictEqual(indexOf(BELT_ON).beltOf(SANSHA), { ok: true, mode: "off", reason: "NO_OWN_SPACE" });
  });

  test("EB2 capture range: flag on = the belt only (no system reached only from stations); theatreExempt adds "
    + "theatre systems in the station range; a system outside the belt gets TERRITORY_MARK detached", () => {
    const belt = indexOf(BELT_ON).beltOf(AMARR);
    const s = withBorder(snap(AMARR), belt);
    const fromStations = dist([SAMINER], PARAMS.captureRangeFromStationJumps);
    const stationOnly = [...fromStations.keys()].filter((id) => !belt.reach.has(id));
    assert.ok(stationOnly.length > 0, "fixture has systems in the station range outside the belt");
    const off = evaluateSupplyAndFronts(s, PARAMS);
    const on = evaluateSupplyAndFronts(s, P_ON);
    assert.ok(stationOnly.every((id) => off.captureReach.has(id)));
    assert.deepStrictEqual(stationOnly.filter((id) => on.captureReach.has(id)), []);
    assert.deepStrictEqual(sorted(on.captureReach), sorted(belt.reach));
    const theatreOut = THEATRE.filter((id) => fromStations.has(id) && !belt.reach.has(id));
    assert.ok(theatreOut.length > 0, "fixture has theatre systems in the station range outside the belt");
    const ex = evaluateSupplyAndFronts(s, { ...PARAMS, empireBelt: { ...BELT_ON, theatreExempt: true } });
    assert.ok(theatreOut.every((id) => ex.captureReach.get(id) === fromStations.get(id)));
    assert.deepStrictEqual(stationOnly.filter((id) => ex.captureReach.has(id) && !THEATRE.includes(id)), []);
    const T = stationOnly[0];
    const marked = { ...s, territory: [{ systemId: T, detachedSinceAt: null }], territoryTruncated: false };
    assert.deepStrictEqual(planTerritoryMarks(marked, on, PARAMS), [{ type: "TERRITORY_MARK", systemId: T,
      detached: true }]);
    assert.deepStrictEqual(planTerritoryMarks(marked, off, PARAMS), []);
  });

  test("EB3 station building in the belt only: targetable rejects a nullsec system outside the belt; outpost "
    + "and planner sites outside the belt are skipped; no belt filter when off or for a non-capturing belt", () => {
    const belt = indexOf(BELT_ON).beltOf(AMARR);
    const border = { mode: "ready", reach: belt.reach, captures: true };
    const inBelt = constructionBeltOf(P_ON, border, "ready");
    assert.strictEqual(typeof inBelt, "function");
    assert.strictEqual(constructionBeltOf(PARAMS, border, "ready"), null);
    assert.strictEqual(constructionBeltOf(P_ON, border, "pending"), null);
    assert.strictEqual(constructionBeltOf(P_ON, { ...border, captures: false }, "ready"), null);
    const inside = [...belt.reach.keys()].find((id) => graph.getSystem(id).secClass === "nullsec");
    assert.ok(inside !== undefined);
    const targetable = constructionTargetableOf(graph, inBelt);
    assert.deepStrictEqual([targetable(inside), targetable(X)], [true, false]);
    assert.deepStrictEqual([constructionTargetableOf(graph, null)(inside), constructionTargetableOf(graph, null)(X)],
      [true, true]);

    const SEC = { 1: "nullsec", 2: "nullsec", 3: "nullsec", 10: "nullsec", 12: "nullsec", 13: "nullsec" };
    const NBR = { 1: [2, 10], 2: [1, 3, 12], 3: [2, 13] };
    const g = { getSystem: (id) => (SEC[id] ? { secClass: SEC[id] } : null), getNeighbors: (id) => NBR[id] || [] };
    const OUT = { outpostsEnabled: true, outpostKinds: "empire", outpostEveryMs: 96 * HOUR, outpostMaxCandidates: 16,
      outpostMinBorderNeighbours: 1 };
    const input = { C: OUT, factionId: AMARR, entry: { kind: "empire" },
      doctrine: { canOccupy: true, expandsBeyondTheatre: false }, territory: [{ systemId: 2 }, { systemId: 3 }],
      stations: [], open: [], sinceLastBuildMs: null, graph: g,
      repository: { countLiveBySystem: () => ({ ok: true, rows: [] }) } };
    const ids = (r) => r.outposts.sites.map((x) => x.systemId);
    assert.deepStrictEqual(ids(readOutpostSites({}, input)), [2, 3]);
    assert.deepStrictEqual(ids(readOutpostSites({}, { ...input, inBelt: (id) => id !== 2 })), [3]);

    const C = { maxBuildsPerReview: 1, maxOpenBuildsPerFaction: 1, maxPerSystem: 8, maxPerSystemPerFaction: 3,
      requireKitInStock: false, outpostMaxOpen: 1, outpostMaxStations: 4, maxOpenBuildsTotal: 64,
      maxLiveStationsTotal: 100000, minGapMs: 0 };
    const site = (systemId, borderNeighbours) => ({ systemId, borderNeighbours, liveStations: 0, ownLiveStations: 0 });
    const plan = (extra) => planConstruction({ ...snap(AMARR), doctrine: { canOccupy: true, expandsBeyondTheatre: false },
      construction: { mode: "ready", kit: { kitId: "k", items: {} }, open: [], truncated: false, openTotal: 0,
        liveTotal: 0, sinceLastBuildMs: null, outposts: { mode: "ready", sites: [site(X, 3), site(inside, 1)] },
        ...extra } }, {}, { construction: C });
    assert.deepStrictEqual(plan({}).intents.map((i) => i.systemId), [X]);
    assert.deepStrictEqual(plan({ siteAllowed: inBelt }).intents.map((i) => i.systemId), [inside]);
  });

  test("EB4 flag off = the review intents of today; pirates and CONCORD unchanged with the flag on; config "
    + "defaults off and clamps maxJumps", () => {
    const r = config.resolveConfig({ modDir: MOD_DIR, env: {} });
    assert.deepStrictEqual(r.errors, []);
    assert.deepStrictEqual({ ...r.config.strategy.empireBelt }, { enabled: false, maxJumps: 3, theatreExempt: false,
      releaseEnabled: false, releasePerReview: 1 });
    assert.strictEqual(empireBeltParamsOf(r.config), null);
    const on = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_STRATEGY_EMPIRE_BELT_ENABLED: "1",
      EVEJS_LNE_STRATEGY_EMPIRE_BELT_MAX_JUMPS: "40" } });
    assert.deepStrictEqual({ ...empireBeltParamsOf(on.config) }, { enabled: true, maxJumps: 15, theatreExempt: false,
      releaseEnabled: false, releasePerReview: 1 });
    const zero = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_STRATEGY_EMPIRE_BELT_ENABLED: "1",
      EVEJS_LNE_STRATEGY_EMPIRE_BELT_MAX_JUMPS: "0" } });
    const zeroParams = empireBeltParamsOf(zero.config);
    assert.strictEqual(zeroParams.maxJumps, 1, "maxJumps 0 clamps to 1");
    const zeroBelt = indexOf(zeroParams).beltOf(AMARR);
    assert.ok(zeroBelt.reach.size > 0 && Math.max(...zeroBelt.reach.values()) <= 1, "clamped belt is not empty");
    assert.ok(beltCaptureOnly({ empireBelt: zeroParams }, zeroBelt, "ready"),
      "clamped belt keeps the belt-only capture range");

    const beltOff = indexOf(undefined).beltOf(AMARR);
    const rng = createRng(20261201);
    let launched = 0;
    for (let n = 0; n < 40; n += 1) {
      const pick = rng.pick([AMARR, SANSHA, CONCORD]);
      const controllers = new Map(THEATRE.map((id) => [id, rng.pick([SANSHA, SANSHA, AMARR, null])]));
      const stations = pick === AMARR ? [SAMINER] : (pick === SANSHA ? [30001868] : [30001718]);
      const fleets = [fleet(`f${n}`, stations[0]), fleet(`g${n}`, rng.pick(THEATRE), { fleetRole: "scout" })];
      const s = snap(pick, { controllers, stations, fleets, seed: rng.nextUint32(),
        home: pick === CONCORD ? 30001718 : undefined });
      if (pick === AMARR) withBorder(s, beltOff);
      if (pick === CONCORD) withBorder(s, indexOf(BELT_ON).beltOf(CONCORD));
      const today = decideReview(s, PARAMS);
      assert.strictEqual(today.outcome, "REVIEWED", JSON.stringify(today.reason));
      launched += today.intents.filter((i) => i.type === "LAUNCH").length;
      assert.deepStrictEqual(decideReview(s, { ...PARAMS, empireBelt: empireBeltParamsOf(r.config) }), today, `off ${n}`);
      if (pick !== AMARR) assert.deepStrictEqual(decideReview(s, P_ON), today, `faction ${pick} with the flag on`);
    }
    assert.ok(launched > 5, `launches ${launched}`);
  });

  test("EB5 beltReach table (pure): rows only for empire belt doctrines, belt and targets grow with the depth", () => {
    const rows = computeBeltTable({ graph, registry, hostility, depths: [1, 3, 10], routeMaxJumps: 40,
      maxBfsSystems: 2000 });
    const amarr = rows.find((x) => x.factionId === AMARR);
    assert.ok(amarr && !rows.some((x) => x.factionId === SANSHA || x.factionId === CONCORD));
    const sizes = amarr.cells.map((c) => c.beltSystems);
    assert.deepStrictEqual(sizes, [1, 3, 10].map((d) => indexOf({ enabled: true, maxJumps: d }).beltOf(AMARR).reach.size));
    assert.ok(amarr.cells.every((c) => c.nullsecTargets <= c.beltSystems));
  });
};
