"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { planPatrols } = require("../../lib/strategy/ai/patrol");
const { ownSpaceBandOf, pickOwnSpaceTarget, OWN_SPACE_PATROL_PURPOSE } = require("../../lib/strategy/ai/ownSpacePatrol");
const { decideReview } = require("../../lib/strategy/ai");
const { createBorderIndex } = require("../../lib/strategy/border");
const { ownSpacePatrolParamsOf, ownSpaceSystemsOf, OWN_SPACE_PATROL_PARAM_KEYS, NOTE_COUNTERS, COUNTER_NAMES } =
  require("../../lib/strategy/reviewService");
const { buildPowerTable, strengthOf } = require("../../lib/strategy/ai/strength");
const { createOperationKinds } = require("../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../lib/strategy/data/targetScoring");
const { FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../lib/fleets/schema");
const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const AT = 1760000000000;
const HOUR = 3600000;
const F = 7;
const HOSTILE = 9;
const HUB = 22;

const kinds = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();
const POWER = buildPowerTable(GROUPS);
const SIX = [{ hullGroup: "cruiser", typeId: null, count: 6 }];
const PATROL = Object.freeze({ windowMs: HOUR, idleMs: HOUR / 2, minShips: 6, garrisonMaxJumps: 2, scoutMaxJumps: 5,
  maxGarrisonsPerPost: 3, garrisonFleetsTarget: 2, maxOpenPickets: 0, roleMaxJumps: 6, roleMaxEnemyRatio: 1.5 });
const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 8, maxBfsSystems: 2000, mobilizeFallbackJumps: 0, mobilizeFallbackMaxSystems: 2000,
  maxTargetCandidates: 40, targetPickTopK: 1, maxOperationsPerReview: 2, maxFleetsPerOperation: 4,
  maxFleetsPerFaction: 12, maxMobilizationsPerReview: 3, mobilizeResourcePerShip: 10, mobilizeReservePerShip: 1,
  attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8, reconWindowMs: HOUR / 2,
  attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4, maxRefitRequestsPerReview: 2,
  returnAfterIdleMs: HOUR / 2, returnWindowMs: 2 * HOUR, maxReturnsPerReview: 4,
  returnFleetRoles: [...kinds.get("return").fleetRoles],
  kinds: kinds.list, scoring: TARGET_SCORING_V1, powerTable: POWER, frontLimitCap: 2, routeMaxJumps: 40,
  patrol: PATROL });
const OWN = (o = {}) => Object.freeze({ highsecPermille: 1000, lowsecPermille: 0, excludeSystemIds: [HUB],
  maxPerReview: 2, ...o });

const HIGHSEC = new Set([17, 18, 21, HUB, 23, 30]);
const LOWSEC = new Set([24, 25]);

function snap(o = {}) {
  const row = (systemId, controllerFactionId) => ({ systemId, controllerFactionId, occupationState: "STABLE",
    controllerGarrison: 0, hostileStations: 0, observed: false });
  const s = { v: 1, factionId: F, round: 3, at: AT, seed: o.seed === undefined ? 11 : o.seed,
    faction: { status: "ACTIVE", homeSystemId: 20, doctrineId: "emp", resourceUnits: 100000,
      reserveUnits: 10000, frontLimit: 1, version: 1 },
    entry: { kind: o.kind || "empire", maxActiveFronts: 1, allies: [], homeRegionIds: [], ownerCorporationId: 1 },
    doctrine: { doctrineId: "emp", canOccupy: true, reachJumps: 30, returnToBase: false,
      operationTypes: ["patrol", "return"],
      templates: { patrol: [{ hullGroup: "cruiser", count: 2 }] } },
    theatre: [], expansion: [],
    neighbors: (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= 40), regionOf: () => null,
    isHostile: (x) => x === HOSTILE,
    stationsMode: "ready", stations: [{ systemId: 20, stationId: "st20" }],
    systems: [row(26, HOSTILE), row(27, null)],
    fleets: o.fleets || [], fleetsTruncated: false, operations: [], operationsTruncated: false, intel: [],
    sightings: [], occupations: [], territory: [], territoryTruncated: false };
  if (o.own !== null) s.ownSpaceSystems = o.own || { highsec: HIGHSEC, lowsec: LOWSEC };
  return s;
}

const pf = (fleetId, systemId = 20) => ({ fleetId, version: 2, state: "IDLE", fleetRole: "patrol", systemId,
  refitPending: false, shipCount: 6, strength: strengthOf(SIX, POWER), operationId: null, legSeq: 0,
  homeSystemId: 20, updatedAt: AT - 2 * HOUR });
const SUPPLY = { stationSystems: [20], reach: new Map([[26, 6], [27, 7]]), frontTargets: [] };
const plan = (s, own, room = 4) => planPatrols(s, SUPPLY, { ...PARAMS, ownSpacePatrol: own }, new Set(), room);
const legs = (r) => r.intents.map((i) => [i.fleets[0].fleetId, i.target.systemId, i.purpose || null,
  i.ownSpaceBand || null]);

module.exports = ({ test }) => {
  test("OS1 ownSpaceBandOf: 2000 (seed, fleetId) pairs at 600/250 -> highsec 600 +- 40, lowsec 250 +- 40, null the "
    + "rest; 1000/0 always highsec; 0/0 always null; deterministic", () => {
    const P = { highsecPermille: 600, lowsecPermille: 250 };
    const count = { highsec: 0, lowsec: 0, none: 0 };
    for (let i = 0; i < 2000; i += 1) {
      const band = ownSpaceBandOf(1000 + i, `fl${i}`, P);
      assert.strictEqual(band, ownSpaceBandOf(1000 + i, `fl${i}`, P));
      count[band === null ? "none" : band] += 1;
    }
    assert.ok(Math.abs(count.highsec / 2 - 600) <= 40, JSON.stringify(count));
    assert.ok(Math.abs(count.lowsec / 2 - 250) <= 40, JSON.stringify(count));
    assert.strictEqual(count.highsec + count.lowsec + count.none, 2000);
    for (let i = 0; i < 200; i += 1) {
      assert.strictEqual(ownSpaceBandOf(i, `fl${i}`, { highsecPermille: 1000, lowsecPermille: 0 }), "highsec");
      assert.strictEqual(ownSpaceBandOf(i, `fl${i}`, { highsecPermille: 0, lowsecPermille: 0 }), null);
    }
  });

  test("OS2 planPatrols with ownSpacePatrol: LAUNCH patrol into the own band (purpose, ownSpaceBand), hub never a "
    + "target, maxPerReview, no candidate -> nullsec logic + note, no ownSpaceSystems -> note, pirate unchanged", () => {
    const one = plan(snap({ fleets: [pf("p1")] }), OWN());
    assert.strictEqual(one.intents.length, 1);
    const [fleetId, target, purpose, band] = legs(one)[0];
    assert.deepStrictEqual([fleetId, purpose, band], ["p1", OWN_SPACE_PATROL_PURPOSE, "highsec"]);
    assert.ok(HIGHSEC.has(target) && target !== HUB && target !== 30, String(target));
    assert.strictEqual(one.intents[0].kind, "patrol");
    assert.deepStrictEqual(one.ownSpace, { highsec: 1, lowsec: 0, hubSkipped: 1 });
    assert.ok(one.notes.includes("OWN_SPACE_PATROL_HUB_SKIPPED"), JSON.stringify(one.notes));
    for (let seed = 1; seed <= 60; seed += 1) {
      const r = plan(snap({ seed, fleets: [pf("p1")] }), OWN());
      assert.notStrictEqual(r.intents[0].target.systemId, HUB, `seed ${seed}`);
      assert.strictEqual(r.ownSpace.hubSkipped, 1);
    }

    const three = plan(snap({ fleets: [pf("p1"), pf("p2"), pf("p3")] }), OWN());
    const l3 = legs(three);
    assert.strictEqual(l3.length, 3, JSON.stringify(l3));
    assert.strictEqual(l3.filter((l) => l[2] === OWN_SPACE_PATROL_PURPOSE).length, 2, JSON.stringify(l3));
    assert.deepStrictEqual(l3[2], ["p3", 26, null, null], "the third fleet takes the nullsec logic");
    assert.strictEqual(new Set(l3.map((l) => l[1])).size, 3, "distinct targets");
    assert.deepStrictEqual(legs(plan(snap({ fleets: [pf("p1"), pf("p2")] }), OWN({ maxPerReview: 0 }))),
      [["p1", 26, null, null]], "maxPerReview 0 = nullsec logic only");

    const low = plan(snap({ fleets: [pf("p1")] }), OWN({ highsecPermille: 0, lowsecPermille: 1000 }));
    assert.strictEqual(legs(low)[0][3], "lowsec");
    assert.ok(LOWSEC.has(low.intents[0].target.systemId));

    const empty = plan(snap({ fleets: [pf("p1")], own: { highsec: new Set(), lowsec: new Set() } }), OWN());
    assert.deepStrictEqual(legs(empty), [["p1", 26, null, null]]);
    assert.ok(empty.notes.includes("OWN_SPACE_PATROL_NO_TARGET"), JSON.stringify(empty.notes));
    assert.deepStrictEqual(empty.ownSpace, { highsec: 0, lowsec: 0, hubSkipped: 0 });

    const missing = plan(snap({ fleets: [pf("p1")], own: null }), OWN());
    assert.deepStrictEqual(legs(missing), [["p1", 26, null, null]]);
    assert.ok(missing.notes.includes("OWN_SPACE_PATROL_OFF"), JSON.stringify(missing.notes));

    const off = plan(snap({ fleets: [pf("p1")], kind: "pirate" }), null);
    const pirate = plan(snap({ fleets: [pf("p1")], kind: "pirate" }), OWN());
    assert.deepStrictEqual([pirate.intents, pirate.notes], [off.intents, off.notes]);

    const pick = pickOwnSpaceTarget(new Map([[20, 0], [21, 1], [HUB, 2], [23, 3]]), HIGHSEC, (id) => id === 21,
      new Set([HUB]), 5, "p1");
    assert.deepStrictEqual(pick, { systemId: 23, hubSkipped: 1 });
  });

  test("OS3 flag off = today: ownSpacePatrol null with and without ownSpaceSystems -> the same decision, no "
    + "ownSpacePatrol field; params null by default; border.ownSpaceOf own systems only, cached, sets untouched", () => {
    const fleets = [pf("p1"), pf("p2")];
    const { patrol: _p, ...base } = PARAMS;
    const before = decideReview(snap({ fleets, own: null }), { ...base, patrol: PATROL });
    const off = decideReview(snap({ fleets }), { ...PARAMS, ownSpacePatrol: null });
    assert.strictEqual(before.outcome, "REVIEWED", before.reason);
    assert.deepStrictEqual(off, before);
    assert.ok(!Object.prototype.hasOwnProperty.call(off, "ownSpacePatrol"));
    assert.ok(!off.notes.some((n) => n.startsWith("OWN_SPACE_PATROL")));

    assert.strictEqual(ownSpacePatrolParamsOf({ strategy: {} }), null);
    assert.strictEqual(ownSpacePatrolParamsOf({ strategy: { ownSpacePatrol: { enabled: false } } }), null);
    const on = ownSpacePatrolParamsOf({ strategy: { ownSpacePatrol: { enabled: true, highsecPermille: 700,
      lowsecPermille: 900, excludeSystemIds: "30000142, 30002187,30000142", maxPerReview: 20 } } });
    assert.deepStrictEqual({ ...on, excludeSystemIds: [...on.excludeSystemIds] }, { highsecPermille: 700,
      lowsecPermille: 300, excludeSystemIds: [30000142, 30002187], maxPerReview: 8 });
    assert.deepStrictEqual(Object.keys(on), [...OWN_SPACE_PATROL_PARAM_KEYS]);
    const dflt = ownSpacePatrolParamsOf({ strategy: { ownSpacePatrol: { enabled: true } } });
    assert.deepStrictEqual([dflt.highsecPermille, dflt.lowsecPermille, dflt.excludeSystemIds.length,
      dflt.maxPerReview], [600, 250, 0, 2]);
    assert.strictEqual(NOTE_COUNTERS.OWN_SPACE_PATROL_NO_TARGET, "ownSpacePatrolNoTarget");
    assert.ok(COUNTER_NAMES.includes("ownSpacePatrolNoTarget"));

    const ALLY = 2;
    const sys = { 1: ["highsec", F], 2: ["highsec", F], 3: ["lowsec", F], 4: ["highsec", ALLY], 5: ["nullsec", F],
      6: ["lowsec", ALLY] };
    let calls = 0;
    const g = { getSystemsBySecClass: (c) => {
      calls += 1;
      return Object.keys(sys).map(Number).filter((id) => sys[id][0] === c);
    }, getSystem: (id) => (sys[id] ? { systemId: id, secClass: sys[id][0], factionId: sys[id][1] } : null),
    getNeighbors: () => [] };
    const doctrines = { own: { ownSpace: { secClasses: ["highsec", "lowsec"], sovereignty: "friendly" } },
      none: { ownSpace: null } };
    const entries = { [F]: { doctrineId: "own", homeRegionIds: [] }, 3: { doctrineId: "none", homeRegionIds: [] } };
    const reg = { getFaction: (f) => entries[f] || null, isActive: () => true, getDoctrine: (d) => doctrines[d] };
    const index = createBorderIndex({ registry: reg, getGraph: () => g, settings: {}, hostility: () => false });
    const r = index.ownSpaceOf(F);
    assert.deepStrictEqual([r.ok, r.mode, [...r.highsec], [...r.lowsec]], [true, "ready", [1, 2], [3]]);
    assert.strictEqual(index.ownSpaceOf(F), r);
    assert.strictEqual(calls, 2, "second read from the cache");
    assert.deepStrictEqual({ ...index.ownSpaceOf(3) }, { ok: true, mode: "off", reason: "NO_OWN_SPACE" });
    assert.deepStrictEqual({ ...createBorderIndex({ registry: reg, getGraph: () => null, settings: {} }).ownSpaceOf(F) },
      { ok: false, reason: "GRAPH_NOT_READY" });

    const params = { ...PARAMS, ownSpacePatrol: OWN() };
    assert.deepStrictEqual(ownSpaceSystemsOf(params, { kind: "empire" }, index, F), { highsec: r.highsec,
      lowsec: r.lowsec });
    assert.strictEqual(ownSpaceSystemsOf(params, { kind: "pirate" }, index, F), null);
    assert.strictEqual(ownSpaceSystemsOf({ ...PARAMS, ownSpacePatrol: null }, { kind: "empire" }, index, F), null);
    assert.strictEqual(ownSpaceSystemsOf(params, { kind: "empire" }, {}, F), null);
    assert.strictEqual(ownSpaceSystemsOf(params, { kind: "empire" }, index, 3), null);

    const sizes = [HIGHSEC.size, LOWSEC.size];
    const d = decideReview(snap({ fleets }), params);
    assert.strictEqual(d.outcome, "REVIEWED", d.reason);
    assert.deepStrictEqual([HIGHSEC.size, LOWSEC.size], sizes);
    assert.ok(d.ownSpacePatrol && d.ownSpacePatrol.highsec === 2, JSON.stringify(d.ownSpacePatrol));
  });

  test("OS4 restart: the same snapshot -> the same decision; another seed changes the pick for some fleet in 20 seeds",
    () => {
      const params = { ...PARAMS, ownSpacePatrol: OWN({ highsecPermille: 600, lowsecPermille: 250 }) };
      const fleets = [pf("p1"), pf("p2")];
      assert.deepStrictEqual(decideReview(snap({ fleets }), params), decideReview(snap({ fleets }), params));
      const picks = (seed) => JSON.stringify(decideReview(snap({ seed, fleets }), params).intents
        .filter((i) => i.type === "LAUNCH").map((i) => [i.fleets[0].fleetId, i.target.systemId, i.ownSpaceBand || null]));
      const first = picks(1);
      let changed = false;
      for (let seed = 2; seed <= 20 && !changed; seed += 1) changed = picks(seed) !== first;
      assert.ok(changed, first);
    });

  test("OS6 config strategy.ownSpacePatrol.*: defaults (off, 600, 250, 5 hubs, 2), clamps, hub list check, "
    + "warnings for a sum above 1000 and for patrols off; params from the resolved config", () => {
    const res = (env) => resolveConfig({ modDir: MOD_DIR, env });
    const P = "EVEJS_LNE_STRATEGY_OWN_SPACE_PATROL_";
    const d = res({});
    assert.deepStrictEqual({ ...d.config.strategy.ownSpacePatrol }, { enabled: false, highsecPermille: 600,
      lowsecPermille: 250, excludeSystemIds: "30000142,30002187,30002659,30002510,30002053", maxPerReview: 2 });
    assert.strictEqual(ownSpacePatrolParamsOf(d.config), null);
    const warns = (r) => r.warnings.filter((w) => w.startsWith("strategy.ownSpacePatrol."));
    assert.deepStrictEqual(warns(d), []);
    const on = res({ [`${P}ENABLED`]: "1" });
    assert.deepStrictEqual(warns(on), []);
    const p = ownSpacePatrolParamsOf(on.config);
    assert.deepStrictEqual([...p.excludeSystemIds], [30000142, 30002187, 30002659, 30002510, 30002053]);
    assert.deepStrictEqual([p.highsecPermille, p.lowsecPermille, p.maxPerReview], [600, 250, 2]);
    const clamped = res({ [`${P}HIGHSEC_PERMILLE`]: "2000", [`${P}MAX_PER_REVIEW`]: "99" }).config.strategy
      .ownSpacePatrol;
    assert.deepStrictEqual([clamped.highsecPermille, clamped.maxPerReview], [1000, 8]);
    const bad = res({ [`${P}EXCLUDE_SYSTEM_IDS`]: "abc" });
    assert.strictEqual(bad.config.strategy.ownSpacePatrol.excludeSystemIds,
      "30000142,30002187,30002659,30002510,30002053");
    const sum = res({ [`${P}HIGHSEC_PERMILLE`]: "700", [`${P}LOWSEC_PERMILLE`]: "500" });
    assert.strictEqual(warns(sum).length, 1, JSON.stringify(sum.warnings));
    assert.ok(warns(sum)[0].includes("lowsec gets 300"), warns(sum)[0]);
    const noPatrol = res({ [`${P}ENABLED`]: "1", EVEJS_LNE_STRATEGY_PATROL_ROLE_SORTIE_ENABLED: "0" });
    assert.strictEqual(warns(noPatrol).length, 1, JSON.stringify(noPatrol.warnings));
    assert.deepStrictEqual(warns(res({ EVEJS_LNE_STRATEGY_PATROL_ROLE_SORTIE_ENABLED: "0" })), []);
  });

  test("OS5 the operation kind patrol has no occupation signal and no capture", () => {
    const k = OPERATION_KINDS_V1.find((x) => x.kind === "patrol");
    assert.ok(k);
    assert.strictEqual(k.occupationSignal, null);
    assert.strictEqual(k.captures, false);
    assert.strictEqual(k.opensFront, false);
  });
};
