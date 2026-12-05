"use strict";

const assert = require("node:assert");
const crypto = require("node:crypto");

const { decideReview } = require("../../lib/strategy/ai");
const { reviewRhythmOf } = require("../../lib/strategy/reviewService");
const { buildPowerTable, strengthOf } = require("../../lib/strategy/ai/strength");
const { createOperationKinds } = require("../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../lib/strategy/data/targetScoring");
const { FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../lib/fleets/schema");
const { SIEGE_ROLES } = require("../../lib/stations/siege/schema");
const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
const { createUnavailableRhythm } = require("../../lib/rhythm");
const { scaledThreshold } = require("../../lib/rhythm/curve");
const { deriveSeed } = require("../../lib/util/rng");

const AT = 1760000000000;
const HOUR = 3600000;
const F = 7;
const HOSTILE = 9;
const WORLD_SEED = 4242;

const kinds = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();
const POWER = buildPowerTable(GROUPS);
const PS = Object.freeze({ fleetRoles: SIEGE_ROLES, maxDispatchPerReview: 1, dispatchMaxJumps: 3,
  dispatchDpsMargin: 1.5, groups: Object.freeze({ cruiser: Object.freeze({ dps: 100, applicationFactor: 1 }) }) });
const HR = Object.freeze({ factionKinds: Object.freeze(["pirate"]), maxDispatchPerReview: 1, dispatchMaxJumps: 3,
  maxTargetsReadPerReview: 8 });
const RAID = Object.freeze({ maxPerReview: 1, windowMs: HOUR, maxJumps: 5, minShips: 3, minShipRatioPermille: 1000,
  minShiftLeftMs: HOUR / 2, highsec: false, maxFleetsScanned: 12 });
const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 8, maxBfsSystems: 2000, mobilizeFallbackJumps: 0, mobilizeFallbackMaxSystems: 2000,
  maxTargetCandidates: 40, targetPickTopK: 1, maxOperationsPerReview: 6, maxFleetsPerOperation: 4,
  maxFleetsPerFaction: 12, maxMobilizationsPerReview: 3, mobilizeResourcePerShip: 10, mobilizeReservePerShip: 1,
  attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8, reconWindowMs: HOUR / 2,
  attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4, maxRefitRequestsPerReview: 2,
  returnAfterIdleMs: HOUR / 2, returnWindowMs: 2 * HOUR, maxReturnsPerReview: 3,
  returnFleetRoles: [...kinds.get("return").fleetRoles],
  kinds: kinds.list, scoring: TARGET_SCORING_V1, powerTable: POWER, frontLimitCap: 2, routeMaxJumps: 40,
  siege: null, playerSiege: PS, harvestRaid: HR, minerRaid: RAID });

function fleet(fleetId, systemId, count, fleetRole = "invasion") {
  const composition = [{ hullGroup: "cruiser", typeId: null, count }];
  return { fleetId, version: 2, state: "IDLE", fleetRole, systemId, refitPending: false, shipCount: count,
    strength: strengthOf(composition, POWER), composition, operationId: null, legSeq: 0, homeSystemId: 20,
    updatedAt: AT - 2 * HOUR };
}

function snap(rhythm) {
  const row = (systemId, controllerFactionId) => ({ systemId, controllerFactionId, occupationState: "STABLE",
    controllerGarrison: 0, hostileStations: 0, observed: false });
  return { v: 1, factionId: F, round: 3, at: AT, seed: 11,
    faction: { status: "ACTIVE", homeSystemId: 20, doctrineId: "rh", resourceUnits: 100000, reserveUnits: 10000,
      frontLimit: 1, version: 1 },
    entry: { kind: "pirate", maxActiveFronts: 1, allies: [], homeRegionIds: [], ownerCorporationId: 1 },
    doctrine: { doctrineId: "rh", canOccupy: false, reachJumps: 30, returnToBase: true,
      operationTypes: ["recon", "raid", "return", "structure_assault", "harvest_raid"],
      templates: { scout: [{ hullGroup: "frigate", count: 1 }], patrol: [{ hullGroup: "cruiser", count: 2 }] } },
    theatre: [14], expansion: [],
    neighbors: (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= 40), regionOf: () => null,
    isHostile: (x) => x === HOSTILE,
    stationsMode: "ready", stations: [{ systemId: 20, stationId: "st20" }],
    systems: [row(14, HOSTILE), row(20, F)],
    fleets: [fleet("big", 21, 18), fleet("far", 18, 4), fleet("r20", 20, 6, "patrol"), fleet("sc", 20, 1, "scout")],
    fleetsTruncated: false, operations: [], operationsTruncated: false,
    intel: [], sightings: [], occupations: [], territory: [], territoryTruncated: false,
    siege: { mode: "off", attacking: [], defending: [], truncated: false },
    playerSiege: { mode: "ready", attacking: [], truncated: false,
      targets: [{ systemId: 22, structureId: 1035000022, ownerCorpId: 98000001, requiredDps: 1000 }] },
    harvestRaid: { mode: "ready", open: 0, truncated: false,
      targets: [{ targetKind: "metenox", targetId: 9019, systemId: 17, ownerCorpId: 98000001, lootVolumeM3: 300 }] },
    minerTargets: { truncated: false, targets: [{ tripId: "t24", factionId: HOSTILE, fleetId: "m24", systemId: 24,
      secClass: "lowsec", miningEndsAt: AT + 2 * HOUR, ships: 3 }] },
    ...(rhythm === undefined ? {} : { rhythm }) };
}

const launches = (d, kind) => d.intents.filter((i) => i.type === "LAUNCH" && i.kind === kind);
const hashOf = (d) => crypto.createHash("sha256").update(JSON.stringify(d)).digest("hex");

function fakeRhythm(permille, prime) {
  return { available: true, entityPermille: () => permille, isPrime: (kind) => (kind === "CAPSULEER" ? prime : true) };
}

module.exports = ({ test }) => {
  test("SRH1 strategy off-hours: canOpenFront false, no new operation, no miner raid, note RHYTHM_OFF_HOURS; "
    + "player structure attacks stay", () => {
    const base = decideReview(snap(), PARAMS);
    assert.strictEqual(base.outcome, "REVIEWED", JSON.stringify(base));
    assert.deepStrictEqual([launches(base, "recon").length, launches(base, "gank").length], [1, 1], "contrast");
    const off = decideReview(snap({ offHours: true, defenderOffHours: false }), PARAMS);
    assert.strictEqual(off.outcome, "REVIEWED", JSON.stringify(off));
    assert.strictEqual(off.supply.canOpenFront, false);
    assert.deepStrictEqual([launches(off, "recon").length, launches(off, "gank").length], [0, 0],
      JSON.stringify(off.intents));
    assert.deepStrictEqual([launches(off, "structure_assault").length, launches(off, "harvest_raid").length], [1, 1]);
    assert.ok(off.notes.includes("RHYTHM_OFF_HOURS") && !off.notes.includes("RHYTHM_DEFENDER_OFF_HOURS"),
      JSON.stringify(off.notes));
  });

  test("SRH2 strategy defender off-hours: no structure_assault and no harvest_raid, note "
    + "RHYTHM_DEFENDER_OFF_HOURS; fronts and miner raids stay", () => {
    const d = decideReview(snap({ offHours: false, defenderOffHours: true }), PARAMS);
    assert.strictEqual(d.outcome, "REVIEWED", JSON.stringify(d));
    assert.deepStrictEqual([launches(d, "structure_assault").length, launches(d, "harvest_raid").length], [0, 0],
      JSON.stringify(d.intents));
    assert.deepStrictEqual([launches(d, "recon").length, launches(d, "gank").length], [1, 1]);
    assert.ok(d.notes.includes("RHYTHM_DEFENDER_OFF_HOURS") && !d.notes.includes("RHYTHM_OFF_HOURS"),
      JSON.stringify(d.notes));
  });

  test("SRH3 strategy prime time, flag off, no facade, unavailable facade: decision identical to the path without "
    + "rhythm; roll uses the derived seed against eff", () => {
    const base = hashOf(decideReview(snap(), PARAMS));
    assert.strictEqual(hashOf(decideReview(snap({ offHours: false, defenderOffHours: false }), PARAMS)), base);
    const at = { worldSeed: WORLD_SEED, factionId: F, round: 3, at: AT, weightPermille: 1000 };
    assert.strictEqual(reviewRhythmOf(null, at), null);
    assert.strictEqual(reviewRhythmOf(createUnavailableRhythm("RHYTHM_DISABLED"), at), null);
    assert.strictEqual(reviewRhythmOf({ available: true, entityPermille: () => { throw new Error("boom"); } }, at),
      null);
    const roll = deriveSeed(WORLD_SEED, "rhythm", "strategy", F, 3) % 1000;
    assert.strictEqual(scaledThreshold(1000, roll, 1000), roll);
    assert.deepStrictEqual(reviewRhythmOf(fakeRhythm(roll, true), at), { offHours: true, defenderOffHours: false });
    assert.deepStrictEqual(reviewRhythmOf(fakeRhythm(roll + 1, false), at),
      { offHours: false, defenderOffHours: true });
    assert.deepStrictEqual(reviewRhythmOf(fakeRhythm(0, true), { ...at, weightPermille: 0 }),
      { offHours: false, defenderOffHours: false });
  });
};
