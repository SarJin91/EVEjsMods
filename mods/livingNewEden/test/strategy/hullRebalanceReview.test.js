"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { decideReview } = require("../../lib/strategy/ai");
const { createHullLedger } = require("../../lib/strategy/ai/hulls");
const { HULLS_REBALANCE_PURPOSE, ledgerAfterPlanned, planHullRebalance } =
  require("../../lib/strategy/ai/hullRebalance");
const { buildPowerTable } = require("../../lib/strategy/ai/strength");
const { createOperationKinds } = require("../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../lib/strategy/data/targetScoring");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../lib/fleets/schema");
const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
const { logisticsParamsOf, hullRebalanceParamsOf, COUNTER_NAMES, NOTE_COUNTERS } =
  require("../../lib/strategy/reviewService");
const { reviewRowBound, REVIEW_ROWS, CONVOY_DISPATCH_BASE_ROWS } = require("../../lib/strategy/reviewRows");
const { describeNote } = require("../../lib/strategy/activity/notes");
const { resolveConfig } = require("../../config");
const { harness: H } = require("../battle/settlement.test");
const { harness: L } = require("../economy/logistics.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const AT = 1760000000000;
const HOUR = 3600000;
const F = 7;
const POST = 22;
const GARRISON = Object.freeze([{ hullGroup: "cruiser", count: 4 }, { hullGroup: "battlecruiser", count: 2 }]);
const REBALANCE_KEYS = Object.freeze({ rebalanceEnabled: true, rebalanceMaxPerReview: 1, rebalanceMaxDemands: 4,
  rebalanceMaxSourceJumps: 30, rebalanceKeepPermille: 500 });

const kinds = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();

const config = (() => {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.config;
})();
const withKeys = (keys) => ({ ...config, logistics: { ...config.logistics, ...keys } });
const ON = hullRebalanceParamsOf(withKeys(REBALANCE_KEYS));

const PROD = Object.freeze({ maxJobsPerReview: 0, maxRunsPerJob: 4, maxActiveJobsPerFaction: 8, targetStockFleets: 1,
  mobilizeHulls: "required", miningNeedsHulls: false, logisticsNeedsHulls: false, mobilizationStations: 1,
  hullGroups: [...HULL_GROUPS], freeHullGroups: [] });

function paramsOf(hullRebalance) {
  return { maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
    maxAssemblyJumps: 15, maxBfsSystems: 2000, mobilizeFallbackJumps: 0, mobilizeFallbackMaxSystems: 2000,
    maxTargetCandidates: 40, targetPickTopK: 1, maxOperationsPerReview: 2, maxFleetsPerOperation: 4,
    maxFleetsPerFaction: 12, maxMobilizationsPerReview: 3, mobilizeResourcePerShip: 10, mobilizeReservePerShip: 1,
    attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8, reconWindowMs: HOUR / 2,
    attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4, maxRefitRequestsPerReview: 2,
    kinds: kinds.list, scoring: TARGET_SCORING_V1, powerTable: buildPowerTable(GROUPS), frontLimitCap: 2,
    routeMaxJumps: 40, production: PROD, garrison: { maxPerReview: 1 },
    logistics: logisticsParamsOf(config, null), hullRebalance };
}

const STATIONS = Object.freeze([
  { stationId: "st2", systemId: 2, hulls: { cruiser: 12, battlecruiser: 6 } },
  { stationId: "st18", systemId: 18, hulls: { cruiser: 2 } }]);
const HAULER = Object.freeze({ fleetId: "lf1", version: 4, state: "IDLE", fleetRole: "logistics", systemId: 3,
  refitPending: false, shipCount: 2, operationId: null, legSeq: 0, homeSystemId: 3, updatedAt: AT - HOUR,
  composition: [{ hullGroup: "industrial", typeId: null, count: 2 }] });

function snap() {
  const row = (systemId) => ({ systemId, controllerFactionId: F, occupationState: "STABLE", controllerGarrison: 0,
    hostileStations: 0, observed: false });
  return { v: 1, factionId: F, round: 3, at: AT, seed: 11,
    faction: { status: "ACTIVE", homeSystemId: 2, doctrineId: "ga", resourceUnits: 100000, reserveUnits: 10000,
      frontLimit: 1, version: 1 },
    entry: { kind: "empire", maxActiveFronts: 1, allies: [], homeRegionIds: [], ownerCorporationId: 1 },
    doctrine: { doctrineId: "ga", canOccupy: true, reachJumps: 30, operationTypes: ["recon", "raid", "reinforce"],
      templates: { garrison: GARRISON, logistics: [{ hullGroup: "industrial", count: 2 }] } },
    theatre: [], expansion: [],
    neighbors: (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= 40), regionOf: () => null,
    isHostile: () => false,
    stationsMode: "ready", stations: STATIONS.map((s) => ({ systemId: s.systemId, stationId: s.stationId })),
    systems: [row(2), row(18), row(POST)], fleets: [{ ...HAULER }], fleetsTruncated: false, operations: [],
    operationsTruncated: false, intel: [], sightings: [],
    territory: [{ systemId: POST, detachedSinceAt: null }], territoryTruncated: false,
    production: { mode: "ready", recipesVersion: 1, recipes: {}, inProduction: {}, activeJobsTotal: 0,
      truncated: false, stations: STATIONS.map((s) => ({ stationId: s.stationId, systemId: s.systemId, kind: "npc",
        lines: 1, activeJobs: [], minerals: {}, hulls: { ...s.hulls } })) },
    logistics: { mode: "ready", open: [], busyFleetIds: [], truncated: false, carriers: { lf1: 2 } } };
}

const rebalanceOf = (d) => d.intents.filter((i) => i.type === "CONVOY_DISPATCH"
  && i.purpose === HULLS_REBALANCE_PURPOSE);
const EXPECTED = Object.freeze({ type: "CONVOY_DISPATCH", slot: 0, fleetId: "lf1", expectedVersion: 4,
  purpose: HULLS_REBALANCE_PURPOSE, sourceStationId: "st2", destStationId: "st18",
  items: [{ itemKind: "hull", itemKey: "group:cruiser", quantity: 2 },
    { itemKind: "hull", itemKey: "group:battlecruiser", quantity: 2 }] });

function freshDecideWithoutPlanner() {
  const aiPath = require.resolve("../../lib/strategy/ai");
  const planPath = require.resolve("../../lib/strategy/ai/hullRebalance");
  const [aiEntry, planEntry] = [require.cache[aiPath], require.cache[planPath]];
  try {
    delete require.cache[aiPath];
    require.cache[planPath] = { ...planEntry, exports: { ...planEntry.exports,
      planHullRebalance: () => ({ intents: [], notes: [] }) } };
    return require("../../lib/strategy/ai").decideReview;
  } finally {
    require.cache[aiPath] = aiEntry;
    require.cache[planPath] = planEntry;
  }
}

module.exports = ({ test, skip }) => {
  test("hull-rebalance-review-flag-off-keeps-the-decision-and-on-adds-one-convoy-before-treasury", () => {
    assert.strictEqual(hullRebalanceParamsOf(config), null);
    assert.deepStrictEqual({ ...ON }, { maxPerReview: 1, maxDemands: 4, maxSourceJumps: 30, keepPermille: 500 });
    assert.strictEqual(hullRebalanceParamsOf(withKeys({ ...REBALANCE_KEYS, convoysEnabled: false })), null);

    const off = decideReview(snap(), paramsOf(null));
    assert.strictEqual(off.outcome, "REVIEWED", JSON.stringify(off.reason));
    assert.ok(off.notes.includes("GARRISON_HULLS_OUT_OF_REACH"), JSON.stringify(off.notes));
    assert.deepStrictEqual(rebalanceOf(off), []);
    const noPlanner = freshDecideWithoutPlanner();
    assert.notStrictEqual(noPlanner, decideReview, "a fresh ai/index");
    assert.strictEqual(JSON.stringify(off), JSON.stringify(noPlanner(snap(), paramsOf(null))));
    assert.strictEqual(JSON.stringify(off), JSON.stringify(noPlanner(snap(), paramsOf(ON))), "on = off + planner");

    const on = decideReview(snap(), paramsOf(ON));
    assert.strictEqual(on.outcome, "REVIEWED", JSON.stringify(on.reason));
    assert.deepStrictEqual(rebalanceOf(on), [EXPECTED]);
    const at = on.intents.findIndex((i) => i.purpose === HULLS_REBALANCE_PURPOSE);
    assert.strictEqual(at, on.intents.length - 2, "after demobilize and before treasury and touch");
    assert.deepStrictEqual(on.intents.filter((_, i) => i !== at), off.intents);
    assert.deepStrictEqual(on.notes, [...off.notes, "HULLS_REBALANCE"]);

    const s = snap();
    const planned = [{ type: "CONVOY_DISPATCH", fleetId: "lf9", purpose: "HULLS_TO_MOBILIZATION",
      sourceStationId: "st2", destStationId: "st5", items: [{ itemKind: "hull", itemKey: "group:battlecruiser",
        quantity: 6 }] },
    { type: "MOBILIZE", stationId: "st2", hulls: [{ itemKey: "group:cruiser", count: 12 }] }];
    const ledger = createHullLedger(s, { production: PROD });
    const after = ledgerAfterPlanned(ledger, planned);
    assert.deepStrictEqual([after.available("st2", "battlecruiser"), after.available("st2", "cruiser")], [0, 0]);
    assert.deepStrictEqual([ledger.available("st2", "battlecruiser"), ledger.available("st2", "cruiser")], [6, 12]);
    const demand = { kind: "garrison", systemId: POST, groups: { cruiser: 4, battlecruiser: 2 }, maxJumps: 15 };
    const plan = (extra) => planHullRebalance({ snapshot: s, params: paramsOf(ON), ledger: after, demands: [demand],
      reserved: [], chosen: [], used: new Set(), dispatched: 1, ...extra });
    assert.deepStrictEqual(plan({}), { intents: [], notes: ["REBALANCE_NO_SOURCE"] });
    const toDest = [{ ...planned[0], destStationId: "st18", items: [{ itemKind: "hull", itemKey: "group:cruiser",
      quantity: 2 }, { itemKind: "hull", itemKey: "group:battlecruiser", quantity: 2 }] }];
    assert.deepStrictEqual(plan({ planned: toDest }), { intents: [], notes: ["REBALANCE_IN_TRANSIT"] });
  });

  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("hull-rebalance-review-convoy-passes-dispatch-and-delivers-hulls-to-the-destination-station",
    () => H.withStore(driver, async (reopen) => {
      const intent = rebalanceOf(decideReview(snap(), paramsOf(ON)))[0];
      assert.deepStrictEqual(intent, EXPECTED);
      const shared = H.sharedOf();
      const env = await L.boot(reopen(), shared);
      assert.strictEqual(env.logistics.getMode(), "ready");
      const t0 = shared.clock.now();
      L.addStation(env, intent.sourceStationId, H.S.N5, t0);
      L.addStation(env, intent.destStationId, H.S.N0, t0);
      L.putStock(env, intent.sourceStationId, [{ itemKind: "hull", itemKey: "group:cruiser", delta: 12 },
        { itemKind: "hull", itemKey: "group:battlecruiser", delta: 6 }], "test:stock:source", t0);
      L.putStock(env, intent.destStationId, [{ itemKind: "hull", itemKey: "group:cruiser", delta: 2 }],
        "test:stock:dest", t0);
      const fleetId = L.newConvoyFleet(env, "rebalance", H.S.N5);
      const spec = { factionId: H.FACTION_A, fleetId, expectedVersion: L.fleetOf(env, fleetId).version,
        purpose: intent.purpose, sourceStationId: intent.sourceStationId, destStationId: intent.destStationId,
        items: intent.items, at: t0 };
      const d = env.tx((db) => env.logistics.dispatchInTx(db, spec, "strategy:review:test:rebalance"));
      assert.deepStrictEqual([d.ok, d.state], [true, "IN_TRANSIT"], JSON.stringify(d));
      assert.deepStrictEqual(L.stockOf(env, intent.sourceStationId),
        { "hull/group:battlecruiser": 4, "hull/group:cruiser": 10 });
      const again = env.tx((db) => env.logistics.dispatchInTx(db, spec, "strategy:review:test:rebalance"));
      assert.deepStrictEqual([again.ok, again.duplicate], [true, true]);
      const c = await L.untilEnded(env, shared, d.convoyId);
      assert.deepStrictEqual([c.state, c.purpose, c.deliveredStationId], ["DELIVERED", HULLS_REBALANCE_PURPOSE,
        intent.destStationId]);
      assert.deepStrictEqual(L.stockOf(env, intent.destStationId),
        { "hull/group:battlecruiser": 2, "hull/group:cruiser": 4 });
    }));

  test("hull-rebalance-review-row-bound-counters-and-notes", () => {
    const base = { maxObservationsPerReview: 0, maxHousekeepingPerReview: 0, maxRefitRequestsPerReview: 0,
      maxOperationsPerReview: 0, maxMobilizationsPerReview: 0, maxFleetsPerOperation: 0 };
    const l = config.logistics;
    const bound = (keys) => reviewRowBound(base, null, null, null, { ...l, ...keys });
    assert.strictEqual(bound({}), reviewRowBound(base, null, null, null, l));
    assert.strictEqual(bound({ ...REBALANCE_KEYS, rebalanceEnabled: false }), bound({}));
    assert.strictEqual(bound(REBALANCE_KEYS) - bound({}), REBALANCE_KEYS.rebalanceMaxPerReview
      * (REVIEW_ROWS.launchWrapper + CONVOY_DISPATCH_BASE_ROWS + l.maxCargoItems + l.pruneBatch));
    assert.strictEqual(bound({ ...REBALANCE_KEYS, rebalanceMaxPerReview: 3 }) - bound({}),
      3 * (REVIEW_ROWS.launchWrapper + CONVOY_DISPATCH_BASE_ROWS + l.maxCargoItems + l.pruneBatch));

    for (const c of ["rebalanceConvoys", "rebalanceNoSource", "rebalanceNoCarrier", "rebalanceNoDest"]) {
      assert.ok(COUNTER_NAMES.includes(c), c);
    }
    assert.deepStrictEqual([NOTE_COUNTERS.REBALANCE_NO_SOURCE, NOTE_COUNTERS.REBALANCE_NO_CARRIER,
      NOTE_COUNTERS.REBALANCE_NO_DEST], ["rebalanceNoSource", "rebalanceNoCarrier", "rebalanceNoDest"]);
    for (const n of ["HULLS_REBALANCE", "REBALANCE_IN_TRANSIT", "REBALANCE_NO_SOURCE", "REBALANCE_NO_CARRIER",
      "REBALANCE_NO_DEST", "REBALANCE_SMALL_LOAD", "REBALANCE_LIMIT", "REBALANCE_CONVOY_LIMIT"]) {
      assert.ok(describeNote(n).known, n);
    }
  });
};
