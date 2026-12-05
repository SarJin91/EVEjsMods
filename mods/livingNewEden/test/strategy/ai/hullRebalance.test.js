"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { planHullRebalance, HULLS_REBALANCE_PURPOSE } = require("../../../lib/strategy/ai/hullRebalance");
const { createHullLedger } = require("../../../lib/strategy/ai/hulls");
const { planGarrisonReinforce } = require("../../../lib/strategy/ai/garrison");
const { chooseNextOperation } = require("../../../lib/strategy/ai/operations");
const { planReplenishReturns } = require("../../../lib/strategy/ai/replenishReturn");
const { planLogistics } = require("../../../lib/strategy/ai/logistics");
const { buildPowerTable } = require("../../../lib/strategy/ai/strength");
const { createOperationKinds } = require("../../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../../lib/strategy/data/targetScoring");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../../lib/fleets/schema");
const { GROUPS } = require("../../../lib/battle/data/strengthCatalog");
const { logisticsParamsOf } = require("../../../lib/strategy/reviewService");
const { createRng } = require("../../../lib/util/rng");
const { resolveConfig } = require("../../../config");
const RR = require("./replenishReturn.test");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const HOUR = 3600000;
const AT = 1760000000000;
const GARRISON = Object.freeze([{ hullGroup: "cruiser", count: 4 }, { hullGroup: "battlecruiser", count: 2 }]);
const PROD = Object.freeze({ mobilizeHulls: "required", miningNeedsHulls: false, logisticsNeedsHulls: false,
  hullGroups: ["cruiser", "battlecruiser", "industrial"], freeHullGroups: [], targetStockFleets: 2 });
const LOG = Object.freeze({ maxOpenConvoysPerFaction: 4, maxConvoyJumps: 10, maxCargoItems: 8, minLoadVolume: 50,
  carrierCapacityM3: 1000, volumes: { mineral: 1, hulls: { cruiser: 10, battlecruiser: 20, industrial: 30 },
    unitsPerM3: 1, carrierGroups: ["industrial"] } });
const REBALANCE = Object.freeze({ maxPerReview: 1, maxDemands: 4, maxSourceJumps: 30, keepPermille: 500 });

function snap({ stations, fleets, open, busy }) {
  return { factionId: 7, at: AT,
    faction: { status: "ACTIVE", homeSystemId: null },
    doctrine: { hullsRequired: true, templates: { garrison: GARRISON, logistics: [{ hullGroup: "industrial", count: 1 }] } },
    neighbors: (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= 60),
    stationsMode: "ready", stations: stations.map((s) => ({ systemId: s.systemId, stationId: s.stationId })),
    fleets, fleetsTruncated: false,
    production: { mode: "ready", recipes: {}, inProduction: {}, truncated: false,
      stations: stations.map((s) => ({ stationId: s.stationId, systemId: s.systemId, lines: 1, activeJobs: [],
        minerals: {}, hulls: { ...s.hulls } })) },
    logistics: { mode: "ready", open: open || [], busyFleetIds: busy || [],
      carriers: Object.fromEntries(fleets.map((f) => [f.fleetId, 1])), truncated: false } };
}

const HAULER = Object.freeze({ fleetId: "lf1", fleetRole: "logistics", state: "IDLE", systemId: 28, version: 3,
  composition: [{ hullGroup: "industrial", count: 1 }] });
const STATIONS = Object.freeze([
  { systemId: 18, stationId: "st18", hulls: { cruiser: 2 } },
  { systemId: 30, stationId: "st30", hulls: { cruiser: 6, battlecruiser: 4 } },
  { systemId: 10, stationId: "st10", hulls: { cruiser: 1 } }]);
const GARRISON_DEMAND = Object.freeze({ kind: "garrison", systemId: 20, groups: { cruiser: 4, battlecruiser: 2 },
  maxJumps: 5 });

function run(s, extra) {
  const ledger = createHullLedger(s, { production: PROD });
  const used = new Set();
  const out = planHullRebalance({ snapshot: s, params: { production: PROD, logistics: LOG, hullRebalance: REBALANCE,
    maxBfsSystems: 2000 }, ledger, demands: [GARRISON_DEMAND], reserved: [], chosen: [], used, dispatched: 0,
  ...extra });
  return { out, ledger, used };
}

const OP_KINDS = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();
const POWER = buildPowerTable(GROUPS);
const PLAN_PROD = Object.freeze({ maxJobsPerReview: 8, maxRunsPerJob: 4, maxActiveJobsPerFaction: 8,
  targetStockFleets: 1, mobilizeHulls: "required", miningNeedsHulls: false, mobilizationStations: 1,
  hullGroups: [...HULL_GROUPS] });
const PLAN_PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 15, maxBfsSystems: 2000, mobilizeFallbackJumps: 0, mobilizeFallbackMaxSystems: 2000,
  maxTargetCandidates: 40, targetPickTopK: 1, maxOperationsPerReview: 1, maxFleetsPerOperation: 4,
  maxFleetsPerFaction: 12, maxMobilizationsPerReview: 2, mobilizeResourcePerShip: 10, mobilizeReservePerShip: 1,
  attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8, reconWindowMs: HOUR / 2,
  attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4, maxRefitRequestsPerReview: 2,
  kinds: OP_KINDS.list, scoring: TARGET_SCORING_V1, powerTable: POWER, frontLimitCap: 2, routeMaxJumps: 40,
  production: PLAN_PROD, garrison: { maxPerReview: 1 } });
const prodOf = (stations) => ({ mode: "ready", recipesVersion: 1, recipes: {}, inProduction: {}, activeJobsTotal: 0,
  truncated: false, stations: stations.map((s) => ({ kind: "npc", lines: 2, activeJobs: [], minerals: {}, ...s })) });
const line = (max) => (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= max);

function garrisonScene(hullRebalance) {
  const s = { v: 1, factionId: 7, round: 3, at: AT, seed: 11,
    faction: { status: "ACTIVE", homeSystemId: 2, doctrineId: "ga", resourceUnits: 1e5, reserveUnits: 1e4 },
    doctrine: { doctrineId: "ga", canOccupy: true, operationTypes: ["recon", "reinforce"],
      templates: { garrison: GARRISON } },
    neighbors: line(40), stationsMode: "ready", stations: [{ systemId: 2, stationId: "st2" }],
    systems: [], fleets: [], operations: [], intel: [], sightings: [],
    territory: [{ systemId: 22, detachedSinceAt: null }], territoryTruncated: false, fleetsTruncated: false,
    operationsTruncated: false,
    production: prodOf([{ stationId: "st2", systemId: 2, hulls: { cruiser: 54, battlecruiser: 46 } }]) };
  const params = { ...PLAN_PARAMS, hullRebalance };
  return planGarrisonReinforce({ snapshot: s, supply: { stationSystems: [2] }, params,
    ledger: createHullLedger(s, params), slots: { operations: 2, mobilizations: 3 },
    budget: { resourceUnits: 1e6, reserveUnits: 1e6 } });
}

function operationScene(hullRebalance, far = null) {
  const row = { systemId: 1, controllerFactionId: 9, occupationState: "STABLE", controllerGarrison: 0,
    hostileStations: 0, observed: false };
  const s = { v: 1, factionId: 7, round: 1, at: AT, seed: 1,
    faction: { status: "ACTIVE", homeSystemId: 40, frontLimit: 1 }, entry: { homeRegionIds: [] },
    doctrine: { doctrineId: "mh", canOccupy: false, captureTargets: [], operationTypes: ["recon", "raid"],
      templates: { patrol: [{ hullGroup: "cruiser", count: 2 }], scout: [{ hullGroup: "frigate", count: 1 }] } },
    theatre: [1], expansion: [], neighbors: line(40), regionOf: () => null, isHostile: (x) => x === 9,
    stations: [{ systemId: 10, stationId: "near" }, ...(far ? [{ systemId: 30, stationId: "far" }] : [])],
    systems: [row], fleets: [], operations: [],
    operationsTruncated: false, sightings: [],
    intel: [{ systemId: 1, observedAt: AT - HOUR, hostileFleets: 0, hostileShips: 0, hostileStrength: 0,
      hostileStations: 0, controllerFactionId: 9 }],
    production: prodOf([{ stationId: "near", systemId: 10, hulls: { cruiser: 1 } },
      ...(far ? [{ stationId: "far", systemId: 30, hulls: far }] : [])]) };
  const supply = { frontTargets: [], frontLimit: 1, anchors: [40], stationSystems: [10],
    affordable: { resourceUnits: 1e6, reserveUnits: 1e6 }, reach: new Map([[1, 1]]), captureReach: new Map(),
    captureRoom: null, border: new Map() };
  const params = { ...PLAN_PARAMS, hullRebalance, ...(far ? { mobilizeFallbackJumps: 35 } : {}) };
  return chooseNextOperation(s, supply, params, createRng(1), createHullLedger(s, params));
}

function logisticsScene(hullRebalance) {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
  const s = { v: 1, factionId: 7, round: 7, at: AT, seed: 1,
    faction: { status: "ACTIVE", homeSystemId: 20, doctrineId: "d", resourceUnits: 20000, reserveUnits: 300 },
    doctrine: { doctrineId: "d", canOccupy: false, operationTypes: [], reachJumps: 10,
      templates: { invasion: [{ hullGroup: "cruiser", count: 5 }], logistics: [{ hullGroup: "industrial", count: 2 }] } },
    stationsMode: "ready", stations: [{ systemId: 20, stationId: "stM" }, { systemId: 25, stationId: "stS" }],
    systems: [], neighbors: line(40), regionOf: () => null, isHostile: () => false,
    fleets: [{ fleetId: "lf1", state: "IDLE", fleetRole: "logistics", systemId: 25, refitPending: false, version: 1,
      composition: [{ hullGroup: "industrial", count: 2 }] }],
    production: prodOf([{ stationId: "stM", systemId: 20, activeJobs: [{ hullGroup: "cruiser", runs: 1 }] },
      { stationId: "stS", systemId: 25, hulls: { cruiser: 9 }, lines: 0 }]),
    logistics: { mode: "ready", open: [], busyFleetIds: [], truncated: false, carriers: { lf1: 2 } } };
  const params = { production: PLAN_PROD, maxBfsSystems: 2000, maxAssemblyJumps: 15, mobilizeResourcePerShip: 1,
    mobilizeReservePerShip: 0, logistics: logisticsParamsOf(r.config, null), hullRebalance };
  return planLogistics(s, { frontTargets: [], affordable: { resourceUnits: 10000, reserveUnits: 1000 } }, params,
    { intents: [] }, createHullLedger(s, params), null);
}

module.exports = ({ test }) => {
  test("hull-rebalance-scattered-garrison-ships-surplus-to-nearest-post-station", () => {
    const { out, ledger, used } = run(snap({ stations: STATIONS, fleets: [HAULER] }));
    assert.deepStrictEqual(out.intents, [{ type: "CONVOY_DISPATCH", slot: 0, fleetId: "lf1", expectedVersion: 3,
      purpose: HULLS_REBALANCE_PURPOSE, sourceStationId: "st30", destStationId: "st18",
      items: [{ itemKind: "hull", itemKey: "group:cruiser", quantity: 2 },
        { itemKind: "hull", itemKey: "group:battlecruiser", quantity: 2 }] }]);
    assert.deepStrictEqual(out.notes, ["HULLS_REBALANCE"]);
    assert.deepStrictEqual([ledger.available("st30", "cruiser"), ledger.available("st30", "battlecruiser")], [4, 2]);
    assert.ok(used.has("lf1"));
    assert.deepStrictEqual(run(snap({ stations: STATIONS, fleets: [HAULER] })).out, out);
  });

  test("hull-rebalance-mobilization-station-keeps-half-of-its-buffer", () => {
    const stations = [{ systemId: 18, stationId: "st18", hulls: {} },
      { systemId: 30, stationId: "st30", hulls: { cruiser: 8, battlecruiser: 4 } }];
    const big = { ...GARRISON_DEMAND, groups: { cruiser: 8, battlecruiser: 4 } };
    const { out } = run(snap({ stations, fleets: [HAULER] }), { demands: [big], chosen: ["st30"] });
    assert.strictEqual(out.intents.length, 1);
    assert.deepStrictEqual(out.intents[0].items, [{ itemKind: "hull", itemKey: "group:cruiser", quantity: 4 },
      { itemKind: "hull", itemKey: "group:battlecruiser", quantity: 2 }]);
  });

  test("hull-rebalance-open-convoy-to-destination-covers-need", () => {
    const open = [{ fleetId: "lf9", purpose: "HULLS_TO_FRONT", sourceStationId: "st10", destStationId: "st18",
      items: { "hull/group:cruiser": 2, "hull/group:battlecruiser": 2 } }];
    const { out, ledger } = run(snap({ stations: STATIONS, fleets: [HAULER], open }));
    assert.deepStrictEqual(out, { intents: [], notes: ["REBALANCE_IN_TRANSIT"] });
    assert.strictEqual(ledger.available("st30", "cruiser"), 6);
  });

  test("hull-rebalance-no-carrier-and-small-surplus-against-need-gives-no-convoy", () => {
    const { out, ledger } = run(snap({ stations: STATIONS, fleets: [HAULER], busy: ["lf1"] }));
    assert.deepStrictEqual(out, { intents: [], notes: ["REBALANCE_NO_CARRIER"] });
    assert.strictEqual(ledger.available("st30", "cruiser"), 6);

    const thin = [{ systemId: 18, stationId: "st18", hulls: {} },
      { systemId: 30, stationId: "st30", hulls: { cruiser: 1 } }, { systemId: 40, stationId: "st40", hulls: {} }];
    const cruisers = { ...GARRISON_DEMAND, groups: { cruiser: 4 } };
    const small = run(snap({ stations: thin, fleets: [HAULER] }), { demands: [cruisers] });
    assert.deepStrictEqual(small.out, { intents: [], notes: ["REBALANCE_SMALL_LOAD"] });
    assert.deepStrictEqual([small.ledger.available("st30", "cruiser"), small.used.size], [1, 0]);

    const second = { kind: "garrison", systemId: 41, groups: { cruiser: 4 }, maxJumps: 1 };
    const capped = run(snap({ stations: thin, fleets: [HAULER] }), { demands: [cruisers, second] });
    assert.deepStrictEqual(capped.out, { intents: [], notes: ["REBALANCE_LIMIT", "REBALANCE_SMALL_LOAD"] });
  });

  test("hull-rebalance-off-keeps-four-planners-bit-for-bit-and-on-only-adds-demand-fields", () => {
    const { out, ledger, used } = run(snap({ stations: STATIONS, fleets: [HAULER] }),
      { params: { production: PROD, logistics: LOG, hullRebalance: null, maxBfsSystems: 2000 } });
    assert.deepStrictEqual(out, { intents: [], notes: [] });
    assert.deepStrictEqual([ledger.available("st30", "cruiser"), used.size], [6, 0]);

    const added = ["hullDemand", "reserved", "chosen"];
    const strip = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !added.includes(k) && k !== "localLedger"));
    const both = (call) => {
      const off = call(null);
      const on = call(REBALANCE);
      assert.deepStrictEqual(added.filter((k) => k in off), []);
      assert.deepStrictEqual(strip(on), strip(off));
      return on;
    };

    const g = both(garrisonScene);
    assert.deepStrictEqual(g.notes, ["GARRISON_HULLS_OUT_OF_REACH"]);
    assert.deepStrictEqual(g.hullDemand, [{ kind: "garrison", systemId: 22, groups: { battlecruiser: 2, cruiser: 4 },
      maxJumps: 15 }]);

    const o = both(operationScene);
    assert.ok(o.notes.includes("NO_HULLS:cruiser"), JSON.stringify(o.notes));
    assert.ok(o.hullDemand.length >= 1 && o.hullDemand.every((d) => d.kind === "operation" && d.systemId === 1
      && d.maxJumps === 15), JSON.stringify(o.hullDemand));
    assert.strictEqual(o.hullDemand.find((d) => d.groups.cruiser).groups.cruiser, 2);
    const farOk = both((h) => operationScene(h, { cruiser: 10 }));
    assert.ok(farOk.notes.includes("MOBILIZE_FAR"), JSON.stringify(farOk.notes));
    assert.deepStrictEqual(farOk.hullDemand, []);

    const R = RR.harness;
    const rr = (stations) => (h) => planReplenishReturns(R.snap({ stations, fleets: [R.fleet("f1", 2, 2)] }),
      { ...R.PARAMS, replenishReturn: R.RR_ON, hullRebalance: h },
      createHullLedger(R.snap({ stations }), R.PARAMS), new Set());
    const noStock = both(rr([R.st("st10", 10, { frigate: 9 })]));
    assert.deepStrictEqual([noStock.notes, noStock.hullDemand, noStock.reserved], [["REPLENISH_RETURN_NO_STOCK"],
      [{ kind: "replenish", systemId: 2, groups: { cruiser: 8 }, maxJumps: 15 }], []]);
    const promised = both(rr([R.st("st10", 10, { cruiser: 20 })]));
    assert.deepStrictEqual([promised.hullDemand, promised.reserved],
      [[], [{ stationId: "st10", hullGroup: "cruiser", count: 8 }]]);

    const l = both(logisticsScene);
    assert.ok(Array.isArray(l.chosen) && l.chosen.length > 0, JSON.stringify(l.notes));
    assert.deepStrictEqual(l.chosen, [...l.chosen].sort());
  });
};
