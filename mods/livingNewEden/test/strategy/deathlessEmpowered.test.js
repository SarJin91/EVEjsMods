"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { decideReview } = require("../../lib/strategy/ai");
const { invaderRaidAnchorsOf, invaderDoctrineOverlay, invaderEntryFronts, invaderEmpoweredOverlay } =
  require("../../lib/strategy/ai/invaderEconomy");
const { buildPowerTable, strengthOf } = require("../../lib/strategy/ai/strength");
const { createOperationKinds } = require("../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../lib/strategy/data/targetScoring");
const { DOCTRINES_V1 } = require("../../lib/strategy/data/doctrines");
const { FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../lib/fleets/schema");
const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
const { invaderEconomyParamsOf, invaderFactionParamsOf } = require("../../lib/strategy/reviewService");
const { describeNote } = require("../../lib/strategy/activity/notes");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const AT = 1760000000000;
const HOUR = 3600000;
const TRIG = 500026;
const DTH = 500029;
const HOSTILE = 9;
const HQ = 5;
const OWN = 6;

const BASE = { EVEJS_DATA_ROOT: "x", EVEJS_LNE_INVADER_ECONOMY_ENABLED: "1",
  EVEJS_LNE_INVADER_ECONOMY_RAIDS_ENABLED: "1", EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_MAX_RAID_FRONTS: "2",
  EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_MAX_ACTIVE_FRONTS: "3" };
const ON = { ...BASE, EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_EMPOWERED: "1" };

const kinds = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();
const POWER = buildPowerTable(GROUPS);
const WING = [{ hullGroup: "cruiser", typeId: null, count: 6 }];

const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 15,
  maxAssemblyJumps: 15, maxBfsSystems: 2000, mobilizeFallbackJumps: 0, mobilizeFallbackMaxSystems: 2000,
  maxTargetCandidates: 40, targetPickTopK: 1, maxOperationsPerReview: 2, maxFleetsPerOperation: 4,
  maxFleetsPerFaction: 32, maxMobilizationsPerReview: 3, mobilizeResourcePerShip: 10, mobilizeReservePerShip: 1,
  attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 12, reconWindowMs: HOUR / 2,
  attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4, maxRefitRequestsPerReview: 2,
  kinds: kinds.list, scoring: TARGET_SCORING_V1, powerTable: POWER, frontLimitCap: 6, routeMaxJumps: 40,
  maxCapturedSystemsPerFaction: 150, captureRequiresAdjacency: true, footholdHold: null,
  hunt: Object.freeze({ enabled: true, maxHuntersPerFaction: 2, strikeMaxJumps: 5, dwellMs: 300000,
    maxBfsSystems: 500 }),
  capsuleerPursuit: Object.freeze({ maxPerReview: 1, maxJumps: 6, minShipRatioPermille: 1500, windowMs: HOUR,
    readLimit: 64, maxFleetsScanned: 32 }) });

const DOCTRINE = { [TRIG]: DOCTRINES_V1.find((x) => x.doctrineId === "triglavian-invader-v1"),
  [DTH]: DOCTRINES_V1.find((x) => x.doctrineId === "deathless-invader-v1") };
const HOME = Object.freeze([{ systemId: HQ, jumps: 3, home: true }]);

const resolve = (env) => {
  const r = resolveConfig({ modDir: MOD_DIR, env });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r;
};
const row = (systemId, controllerFactionId) => ({ systemId, controllerFactionId, occupationState: "STABLE",
  controllerGarrison: 0, hostileStations: 0, observed: false, ownInfluence: 0 });
const intelOf = (systemId) => ({ systemId, observedAt: AT - HOUR, hostileFleets: 0, hostileShips: 0,
  hostileStrength: 0, hostileStations: 0, controllerFactionId: HOSTILE });
const fleet = (fleetId, systemId) => ({ fleetId, version: 2, state: "IDLE", fleetRole: "invasion", systemId,
  refitPending: false, shipCount: 6, strength: strengthOf(WING, POWER), operationId: null, legSeq: 0,
  homeSystemId: systemId, updatedAt: AT - HOUR });

function doctrineOf(f, E, footholds) {
  const base = invaderEmpoweredOverlay(DOCTRINE[f], E);
  return invaderRaidAnchorsOf(footholds, E).length > 0 ? invaderDoctrineOverlay(base, E) : base;
}

function snap(f, E, o = {}) {
  const footholds = o.footholds || HOME;
  const doctrine = o.doctrine || doctrineOf(f, E, footholds);
  const hostile = o.hostile || [8];
  return { v: 1, factionId: f, round: 3, at: AT, seed: 11,
    faction: { status: "ACTIVE", homeSystemId: HQ, doctrineId: DOCTRINE[f].doctrineId,
      resourceUnits: 100000, reserveUnits: 10000, frontLimit: 6, version: 1 },
    entry: { kind: "invader", maxActiveFronts: invaderEntryFronts(1, E), allies: [], homeRegionIds: [],
      ownerCorporationId: 1 },
    doctrine, theatre: [], expansion: [],
    raidTargets: doctrine.raidsBeyondTheatre === true ? hostile : [],
    border: { mode: "off", reach: null, captures: false, candidates: [], rejected: 0 },
    neighbors: (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= 12), regionOf: () => null,
    isHostile: (x) => x === HOSTILE,
    stationsMode: "ready", stations: [], captureAnchors: [],
    systems: [row(HQ, f), row(OWN, f), ...hostile.map((id) => row(id, HOSTILE))],
    fleets: o.fleets || [fleet("w1", HQ), fleet("w2", HQ)], fleetsTruncated: false,
    operations: [], operationsTruncated: false, intel: hostile.map(intelOf), sightings: [],
    occupations: [], territory: [], territoryTruncated: false, capturedIds: [], footholds,
    ...(o.huntReady ? { huntReady: true } : {}),
    ...(o.capsuleerTargets ? { capsuleerTargets: o.capsuleerTargets } : {}) };
}

const launches = (d) => d.intents.filter((i) => i.type === "LAUNCH").map((i) => [i.kind, i.target.systemId]);

module.exports = ({ test }) => {
  test("DE1 flag off: params of 500029 and 500026 equal the config without the key; the overlay keeps the reference; "
    + "the Deathless plan equal", () => {
    const without = resolve(BASE).config;
    const off = resolve({ ...BASE, EVEJS_LNE_INVADER_ECONOMY_DEATHLESS_EMPOWERED: "0" }).config;
    assert.strictEqual(without.invaderEconomy.deathlessEmpowered, false);
    assert.strictEqual(without.invaderEconomy.deathlessEmpoweredReachJumps, 4);
    for (const f of [DTH, TRIG]) {
      const E = invaderEconomyParamsOf(off, f, HQ);
      assert.deepStrictEqual(E, invaderEconomyParamsOf(without, f, HQ));
      assert.ok(!("empowered" in E), JSON.stringify(E));
      assert.strictEqual(invaderEmpoweredOverlay(DOCTRINE[f], E), DOCTRINE[f], "the same reference");
    }
    const E = invaderEconomyParamsOf(off, DTH, HQ);
    const params = invaderFactionParamsOf(PARAMS, E);
    const s = snap(DTH, E, { huntReady: true });
    assert.strictEqual(s.doctrine, DOCTRINE[DTH], "no raid anchor without the overlay");
    const d = decideReview(s, params);
    assert.strictEqual(d.outcome, "REVIEWED", d.reason);
    assert.deepStrictEqual(d, decideReview({ ...s, doctrine: { ...DOCTRINE[DTH], huntFromHome: false } }, params));
    assert.deepStrictEqual(launches(d), []);
    assert.ok(!d.notes.includes("INVADER_EMPOWERED"), JSON.stringify(d.notes));
  });

  test("DE2 flag on, 500026: params and decision equal the flag off", () => {
    const off = resolve(BASE).config;
    const on = resolve(ON).config;
    const E = invaderEconomyParamsOf(on, TRIG, HQ);
    assert.deepStrictEqual(E, invaderEconomyParamsOf(off, TRIG, HQ));
    assert.ok(!("empowered" in E));
    const footholds = [{ systemId: 4, jumps: 1 }];
    const d = decideReview(snap(TRIG, E, { footholds }), invaderFactionParamsOf(PARAMS, E));
    const Eoff = invaderEconomyParamsOf(off, TRIG, HQ);
    assert.deepStrictEqual(d, decideReview(snap(TRIG, Eoff, { footholds }), invaderFactionParamsOf(PARAMS, Eoff)));
  });

  test("DE3 flag on, 500029: HQ foothold anchors raids, LAUNCH raid to the hostile system, INVADER_EMPOWERED note", () => {
    const cfg = resolve(ON).config;
    const E = invaderEconomyParamsOf(cfg, DTH, HQ);
    assert.strictEqual(E.empowered.reachJumps, 4);
    assert.deepStrictEqual(invaderRaidAnchorsOf(HOME, E), [HQ]);
    const s = snap(DTH, E);
    assert.deepStrictEqual([...s.doctrine.operationTypes], ["recon", "invasion", "raid", "defense"]);
    assert.deepStrictEqual([s.doctrine.fieldsHunters, s.doctrine.huntFromHome, s.doctrine.raidsBeyondTheatre],
      [true, true, true]);
    assert.deepStrictEqual([...DOCTRINE[DTH].operationTypes], ["recon", "invasion"], "registry doctrine untouched");
    const d = decideReview(s, invaderFactionParamsOf(PARAMS, E));
    assert.strictEqual(d.outcome, "REVIEWED", d.reason);
    assert.ok(launches(d).some(([k, t]) => k === "raid" && t === 8), JSON.stringify(d.intents));
    assert.ok(!d.notes.includes("INVADER_RAIDS_NO_FOOTHOLDS"), JSON.stringify(d.notes));
    assert.ok(d.notes.includes("INVADER_EMPOWERED"), JSON.stringify(d.notes));
    assert.ok(describeNote("INVADER_EMPOWERED"), "note registered");
  });

  test("DE4 flag on, 500029, huntReady without stations: MOBILIZE hunter at the HQ with stationId null; a capsuleer "
    + "in an own system -> pursuit LAUNCH", () => {
    const E = invaderEconomyParamsOf(resolve(ON).config, DTH, HQ);
    const s = snap(DTH, E, { huntReady: true, hostile: [11],
      capsuleerTargets: { targets: [{ systemId: OWN, fleetId: "c6", ships: 1 }], truncated: false } });
    const d = decideReview(s, invaderFactionParamsOf(PARAMS, E));
    assert.strictEqual(d.outcome, "REVIEWED", d.reason);
    const hunter = d.intents.find((i) => i.type === "MOBILIZE" && i.role === "hunter");
    assert.ok(hunter, JSON.stringify(d.intents));
    assert.deepStrictEqual([hunter.systemId, hunter.stationId, hunter.hulls], [HQ, null, []]);
    assert.ok(!d.notes.includes("HUNT_NO_STATION"), JSON.stringify(d.notes));
    assert.ok(d.intents.some((i) => i.type === "LAUNCH" && i.purpose === "CAPSULEER_PURSUIT"
      && i.target.systemId === OWN), JSON.stringify(d.intents));
  });

  test("DE5 resolveConfig with the flag on and invasions.refitAtHomeEnabled off warns about the flag", () => {
    const r = resolve({ ...ON, EVEJS_LNE_INVASIONS_REFIT_AT_HOME_ENABLED: "0" });
    const hits = (r.warnings || []).filter((w) => w.includes("invaderEconomy.deathlessEmpowered"));
    assert.ok(hits.some((w) => w.includes("refitAtHomeEnabled")), JSON.stringify(hits));
    assert.ok(hits.some((w) => w.includes("no HQ anchor")), JSON.stringify(hits));
    const quiet = resolve(BASE);
    assert.deepStrictEqual((quiet.warnings || []).filter((w) => w.includes("deathlessEmpowered")), []);
  });
};
