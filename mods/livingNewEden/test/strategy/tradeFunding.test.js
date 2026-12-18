"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { buildUniverseGraph } = require("../../lib/graph/universeGraph");
const { createRouteFinder } = require("../../lib/graph/routes");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../lib/fleets/schema");
const { createHostility } = require("../../lib/battle/data/hostility");
const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
const { REGISTRY_DATA_V1, createFactionRegistry } = require("../../lib/strategy/registry");
const { createOperationKinds } = require("../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../lib/strategy/data/targetScoring");
const { buildPowerTable } = require("../../lib/strategy/ai/strength");
const { decideReview } = require("../../lib/strategy/ai");
const { relabelTradeFunding } = require("../../lib/strategy/ai/trade");
const { createHullValueTable } = require("../../lib/economy/treasury/hullValues");
const { createRecipeTable, recipeParamsOf } = require("../../lib/economy/production/recipes");
const { REF_PRICE_MILLI, HULL_VALUE_FACTOR_PERMILLE } = require("../../lib/economy/data/mineralRefPrices");
const { treasuryParamsOf } = require("../../lib/strategy/reviewService");
const RECIPES = require("../../lib/economy/data/hullRecipes");
const { k3StaticMap } = require("./fixtures/k3Cluster.fixture");
const config = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const AMARR = 500003;
const SANSHA = 500019;
const SAMINER = 30001721;
const AT = 1760000000000;
const HOUR = 3600000;
const SHORT = "TRADE_BUDGET_SHORT:";
const FUNDING = "TRADE_BUDGET_FUNDING:";

const graph = (() => {
  const built = buildUniverseGraph(k3StaticMap());
  assert.ok(built.ok);
  return Object.freeze({ ...built.graph, ...createRouteFinder(built.graph, { cacheSize: 16, maxJumps: 40 }).publicApi });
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

const TREASURY = treasuryParamsOf(config.resolveConfig({ modDir: MOD_DIR,
  env: { EVEJS_LNE_TREASURY_ENABLED: "1" } }).config);
const VALUES = (() => {
  const c = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
  return createHullValueTable(createRecipeTable(RECIPES, recipeParamsOf(c.production)), REF_PRICE_MILLI,
    HULL_VALUE_FACTOR_PERMILLE).all();
})();
const PROD = Object.freeze({ maxJobsPerReview: 8, maxRunsPerJob: 2, maxActiveJobsPerFaction: 64, targetStockFleets: 4,
  mobilizeHulls: "required", miningNeedsHulls: false, logisticsNeedsHulls: false, mobilizationStations: 1,
  hullGroups: [...HULL_GROUPS] });
const TRADE = Object.freeze({ premiumPermille: 1100, askCapPermille: 980, maxOffersPerReview: 4,
  maxCancelsPerReview: 4, maxOpenOffersPerFaction: 32, maxOpenOffersPerStation: 8, maxQuantityPerOffer: 10000000,
  minIskPerOffer: 100000, maxIskPerOffer: 200000000, offerTtlMs: 259200000, factoryRunsTarget: 2,
  maxUnitPriceMilli: 1000000000000, priceCacheMs: 3600000 });
const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 15, maxBfsSystems: 2000, maxTargetCandidates: 40, targetPickTopK: 3, maxOperationsPerReview: 1,
  maxFleetsPerOperation: 4, maxFleetsPerFaction: 12, maxMobilizationsPerReview: 2, mobilizeResourcePerShip: 10,
  mobilizeReservePerShip: 1, attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8,
  reconWindowMs: HOUR / 2, attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4,
  maxRefitRequestsPerReview: 2, kinds: kinds.list, scoring: TARGET_SCORING_V1, powerTable: buildPowerTable(GROUPS),
  frontLimitCap: 2, routeMaxJumps: 40, maxCapturedSystemsPerFaction: 24, captureRequiresAdjacency: true,
  defense: { enabled: true, maxPerReview: 1 }, maxThreatsRead: 32, maxLostHomeRead: 32, production: PROD,
  treasury: TREASURY, trade: TRADE });

const recipes = Object.fromEntries(Object.entries(RECIPES.GROUPS).map(([g, r]) => [g, { minerals: r.minerals }]));
const QUOTES = Object.fromEntries([34, 35, 36, 37, 38, 39, 40].map((t) => [`type:${t}`,
  { ok: true, unitMilli: 5000, refMilli: 5000, capMilli: 10000, source: "bid", capped: false }]));

function snap(tradeEligible) {
  const entry = registry.getFaction(AMARR);
  const doctrine = registry.getDoctrine(entry.doctrineId);
  const ids = [...new Set([...THEATRE, SAMINER])].sort((a, b) => a - b);
  const station = { stationId: "st0", systemId: SAMINER, kind: "npc", ownerCorporationId: 1000001 };
  return {
    v: 1, factionId: AMARR, round: 7, at: AT, seed: 12345,
    faction: { status: "ACTIVE", homeSystemId: entry.hqSystemId, doctrineId: doctrine.doctrineId,
      resourceUnits: 20000, reserveUnits: 300, frontLimit: 1, version: 3 },
    entry: { kind: entry.kind, maxActiveFronts: entry.maxActiveFronts, allies: [...entry.allies],
      homeRegionIds: [...entry.homeRegionIds], ownerCorporationId: entry.ownerCorporationId },
    doctrine: { doctrineId: doctrine.doctrineId, canOccupy: doctrine.canOccupy,
      operationTypes: [...doctrine.operationTypes], reachJumps: doctrine.reachJumps, templates: doctrine.templates,
      fieldsDefense: doctrine.fieldsDefense, captureTargets: doctrine.captureTargets },
    theatre: THEATRE,
    neighbors: (id) => graph.getNeighbors(id),
    regionOf: (id) => (graph.getSystem(id) ? graph.getSystem(id).regionId : null),
    isHostile: (x) => x !== AMARR && !entry.allies.includes(x) && hostility(AMARR, x),
    stationsMode: "ready",
    stations: [{ systemId: SAMINER, stationId: "st0", kind: "npc", ownerCorporationId: 1000001 }],
    captureAnchors: [SAMINER],
    systems: ids.map((systemId) => ({ systemId, controllerFactionId: THEATRE.includes(systemId) ? SANSHA : null,
      occupationState: "STABLE", controllerGarrison: 0, hostileStations: 0, observed: false, homeFactionId: null })),
    fleets: [], fleetsTruncated: false, operations: [], operationsTruncated: false,
    intel: [], sightings: [],
    threats: { mode: "off", items: [] },
    lostHome: { mode: "off", systemIds: [] },
    capturedIds: [],
    upkeep: { mode: "off" },
    territoryTruncated: false,
    occupations: [],
    production: { mode: "ready", recipesVersion: 1, recipes, inProduction: {}, activeJobsTotal: 0, truncated: false,
      stations: [{ ...station, lines: 16, activeJobs: [], minerals: {}, hulls: {} }] },
    logistics: { mode: "ready", open: [], busyFleetIds: [], carriers: {}, truncated: false },
    trade: { mode: "ready", galaxy: { open: 0, factions: 7 }, budget: { availableIsk: 0, reservedIsk: 0 },
      open: [], openTruncated: false, stations: [station], quotes: QUOTES, privateQuotes: {}, suppliers: [] },
    treasury: { mode: "ready", seeded: true, kind: "empire", initialIsk: 5e12, balanceIsk: 4e12, accountMode: "NORMAL",
      paidUntil: AT - HOUR, valueByGroup: VALUES, tradeHeldIsk: 0, tradeEligible,
      factionTradeOutToday: 0, galaxyTradeOutToday: 0 },
  };
}

const treasuryIntent = (d) => d.intents.find((i) => i.type === "TREASURY");
const withoutTreasury = (d) => d.intents.filter((i) => i.type !== "TREASURY");

module.exports = ({ test }) => {
  test("trade-funding: a review that funds the trade budget from the treasury labels the empty budget as "
    + "TRADE_BUDGET_FUNDING; without funding TRADE_BUDGET_SHORT stays; intents are untouched", () => {
    const funded = decideReview(snap(true), PARAMS);
    const unfunded = decideReview(snap(false), PARAMS);
    assert.deepStrictEqual([funded.outcome, unfunded.outcome], ["REVIEWED", "REVIEWED"],
      `${funded.reason} ${unfunded.reason}`);
    assert.ok(treasuryIntent(funded).tradeWantIsk > 0, JSON.stringify(treasuryIntent(funded)));
    assert.strictEqual(treasuryIntent(unfunded).tradeWantIsk, 0);

    const shortOf = (d) => d.notes.filter((n) => n.startsWith(SHORT));
    const fundingOf = (d) => d.notes.filter((n) => n.startsWith(FUNDING));
    assert.ok(shortOf(unfunded).length > 0, JSON.stringify(unfunded.notes));
    assert.deepStrictEqual(fundingOf(unfunded), []);
    assert.deepStrictEqual(shortOf(funded), [], JSON.stringify(funded.notes));
    assert.deepStrictEqual(fundingOf(funded), shortOf(unfunded).map((n) => `${FUNDING}${n.slice(SHORT.length)}`));

    assert.deepStrictEqual(withoutTreasury(funded), withoutTreasury(unfunded));
    const { tradeWantIsk: _a, ...fundedTreasury } = treasuryIntent(funded);
    const { tradeWantIsk: _b, ...unfundedTreasury } = treasuryIntent(unfunded);
    assert.deepStrictEqual(fundedTreasury, unfundedTreasury);
    assert.deepStrictEqual(relabelTradeFunding(funded.notes, false), funded.notes);
  });
};
