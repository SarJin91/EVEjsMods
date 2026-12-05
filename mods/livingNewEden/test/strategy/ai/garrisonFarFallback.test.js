"use strict";

const assert = require("node:assert");

const { planGarrisonReinforce } = require("../../../lib/strategy/ai/garrison");
const { createHullLedger, noteOf } = require("../../../lib/strategy/ai/hulls");
const { buildPowerTable } = require("../../../lib/strategy/ai/strength");
const { createOperationKinds } = require("../../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../../lib/strategy/data/targetScoring");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../../lib/fleets/schema");
const { GROUPS } = require("../../../lib/battle/data/strengthCatalog");
const { COUNTER_NAMES, NOTE_COUNTERS } = require("../../../lib/strategy/reviewService");
const { describeNote } = require("../../../lib/strategy/activity/notes");

const AT = 1760000000000;
const HOUR = 3600000;
const F = 7;
const GARRISON = Object.freeze([{ hullGroup: "cruiser", count: 4 }, { hullGroup: "battlecruiser", count: 2 }]);
const FULL = Object.freeze({ cruiser: 4, battlecruiser: 2 });

const kinds = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();

const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 15, maxBfsSystems: 2000, mobilizeFallbackJumps: 30, mobilizeFallbackMaxSystems: 2000,
  maxTargetCandidates: 40, targetPickTopK: 1, maxOperationsPerReview: 4, maxFleetsPerOperation: 4,
  maxFleetsPerFaction: 12, maxMobilizationsPerReview: 4, mobilizeResourcePerShip: 10, mobilizeReservePerShip: 1,
  attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8, reconWindowMs: HOUR / 2,
  attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4, maxRefitRequestsPerReview: 2,
  kinds: kinds.list, scoring: TARGET_SCORING_V1, powerTable: buildPowerTable(GROUPS), frontLimitCap: 2,
  routeMaxJumps: 40, garrison: { maxPerReview: 4 } });
const HULLS_P = { production: { mobilizeHulls: "required", miningNeedsHulls: false, hullGroups: [...HULL_GROUPS] } };

function snap(posts, stations) {
  const row = (systemId) => ({ systemId, controllerFactionId: F, occupationState: "STABLE", controllerGarrison: 0,
    hostileStations: 0, observed: false });
  return { v: 1, factionId: F, round: 3, at: AT, seed: 11,
    faction: { status: "ACTIVE", homeSystemId: null, doctrineId: "ga", resourceUnits: 100000, reserveUnits: 10000,
      frontLimit: 1, version: 1 },
    entry: { kind: "empire", maxActiveFronts: 1, allies: [], homeRegionIds: [], ownerCorporationId: 1 },
    doctrine: { doctrineId: "ga", canOccupy: true, reachJumps: 30, operationTypes: ["recon", "raid", "reinforce"],
      templates: { garrison: GARRISON } },
    theatre: [], expansion: [],
    neighbors: (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= 60), regionOf: () => null, isHostile: () => false,
    stationsMode: "ready", stations: stations.map((s) => ({ systemId: s.systemId, stationId: s.stationId })),
    systems: posts.map(row), fleets: [], fleetsTruncated: false, operations: [], operationsTruncated: false,
    intel: [], sightings: [], territory: posts.map((systemId) => ({ systemId, detachedSinceAt: null })),
    territoryTruncated: false,
    production: { mode: "ready", recipesVersion: 1, recipes: {}, inProduction: {}, activeJobsTotal: 0, truncated: false,
      stations: stations.map((s) => ({ stationId: s.stationId, systemId: s.systemId, kind: "npc", lines: 1,
        activeJobs: [], minerals: {}, hulls: s.hulls })) } };
}

function plan(s, garrison) {
  const ledger = createHullLedger(s, HULLS_P);
  const out = planGarrisonReinforce({ snapshot: s, supply: { stationSystems: s.stations.map((x) => x.systemId) },
    params: { ...PARAMS, garrison: { ...PARAMS.garrison, ...garrison } }, ledger,
    slots: { operations: 4, mobilizations: 4 }, budget: { resourceUnits: 1e6, reserveUnits: 1e6 } });
  return { out, ledger };
}

const routeOf = (out) => out.intents.map((i) => [i.type, i.kind, i.target.systemId,
  i.mobilize.map((m) => [m.type, m.systemId, m.stationId])]);

module.exports = ({ test }) => {
  test("GF1 far fallback off (or no searches) -> intents and notes as before: holder 20 jumps away is out of reach", () => {
    const s = snap([22], [{ systemId: 2, stationId: "st2", hulls: FULL }]);
    const off = plan(s, {});
    assert.deepStrictEqual([off.out.intents, off.out.notes], [[], ["GARRISON_HULLS_OUT_OF_REACH"]]);
    assert.deepStrictEqual(plan(s, { farFallback: 0 }).out, off.out);
    const short = snap([22], [{ systemId: 2, stationId: "st2", hulls: FULL }]);
    const shortRun = planGarrisonReinforce({ snapshot: short, supply: { stationSystems: [2] },
      params: { ...PARAMS, mobilizeFallbackJumps: 15, garrison: { maxPerReview: 4, farFallback: 2 } },
      ledger: createHullLedger(short, HULLS_P), slots: { operations: 4, mobilizations: 4 },
      budget: { resourceUnits: 1e6, reserveUnits: 1e6 } });
    assert.deepStrictEqual(shortRun, off.out);
  });

  test("GF2 far fallback on, full set 20 jumps away -> MOBILIZE there + LAUNCH garrison, GARRISON_MOBILIZE_FAR, "
    + "hulls taken; dictionary + counter", () => {
    const s = snap([22], [{ systemId: 2, stationId: "st2", hulls: FULL }]);
    const { out, ledger } = plan(s, { farFallback: 2 });
    assert.deepStrictEqual(routeOf(out), [["LAUNCH", "garrison", 22, [["MOBILIZE", 2, "st2"]]]]);
    assert.deepStrictEqual(out.notes, ["GARRISON_MOBILIZE_FAR", "GARRISON_REINFORCE:22"]);
    assert.deepStrictEqual([ledger.available("st2", "cruiser"), ledger.available("st2", "battlecruiser")], [0, 0]);
    const d = describeNote("GARRISON_MOBILIZE_FAR");
    assert.deepStrictEqual([d.known, d.category], [true, describeNote("GARRISON_REINFORCE").category]);
    assert.strictEqual(NOTE_COUNTERS.GARRISON_MOBILIZE_FAR, "garrisonMobilizeFar");
    assert.ok(COUNTER_NAMES.includes("garrisonMobilizeFar"));
  });

  test("GF3 far fallback on, full set only 35 jumps away -> GARRISON_HULLS_OUT_OF_REACH, no intent", () => {
    const s = snap([40], [{ systemId: 5, stationId: "st5", hulls: FULL }]);
    const { out } = plan(s, { farFallback: 2 });
    assert.deepStrictEqual([out.intents, out.notes], [[], ["GARRISON_HULLS_OUT_OF_REACH"]]);
  });

  test("GF4 search limit: 3 far posts, farFallback 2 -> 2 far mobilizations, the third post out of reach; "
    + "empty candidate list -> NO_HULLS_NO_STATION", () => {
    const stations = [{ systemId: 2, stationId: "st2", hulls: { cruiser: 12, battlecruiser: 6 } }];
    const { out } = plan(snap([22, 23, 24], stations), { farFallback: 2 });
    assert.deepStrictEqual(out.intents.map((i) => i.target.systemId), [22, 23]);
    assert.deepStrictEqual(out.notes, ["GARRISON_MOBILIZE_FAR", "GARRISON_REINFORCE:22", "GARRISON_REINFORCE:23",
      "GARRISON_HULLS_OUT_OF_REACH"]);
    const hulls = [{ itemKey: "group:cruiser", count: 1 }];
    assert.strictEqual(noteOf(hulls, [], () => 0, { cruiser: 1 }), "NO_HULLS_NO_STATION");
    assert.strictEqual(noteOf([], [], () => 0, {}), "NO_HULLS_NO_STATION");
    assert.deepStrictEqual([describeNote("NO_HULLS_NO_STATION").known, describeNote("NO_HULLS_NO_STATION").category],
      [true, describeNote("NO_HULLS").category]);
  });
};
