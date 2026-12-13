"use strict";

const assert = require("node:assert");

const { markPostHolders, planGuardPosts, POSTED } = require("../../../lib/strategy/ai/guardPosts");
const { decideReview, decideReactive } = require("../../../lib/strategy/ai");
const { buildPowerTable, strengthOf } = require("../../../lib/strategy/ai/strength");
const { createOperationKinds } = require("../../../lib/strategy/kinds");
const { OPERATION_KINDS_VERSION, OPERATION_KINDS_V1 } = require("../../../lib/strategy/data/operationKinds");
const { TARGET_SCORING_V1 } = require("../../../lib/strategy/data/targetScoring");
const { FLEET_ROLES, OPERATION_TYPES, OBJECTIVES } = require("../../../lib/fleets/schema");
const { GROUPS } = require("../../../lib/battle/data/strengthCatalog");
const GP = require("../../../lib/guardPosts/policy");
const GS = require("../../../lib/guardPosts/schema");
const SPEC_STATES = require("../../../lib/strategy/ai/guardPostSpec");

const AT = 1760000000000;
const HOUR = 3600000;
const F = 7;
const HOSTILE = 9;
const POST_SYS = 17;
const TARGET = 14;
const CARRIER = 23757;
const CAPITAL_ISK = 900;

const kinds = (() => {
  const k = createOperationKinds({ version: OPERATION_KINDS_VERSION, kinds: OPERATION_KINDS_V1 },
    { operationTypes: OPERATION_TYPES, objectives: OBJECTIVES, fleetRoles: FLEET_ROLES });
  assert.ok(k.ok, JSON.stringify(k));
  return k.kinds;
})();
const POWER = buildPowerTable(GROUPS);
const BIG = [{ hullGroup: "cruiser", typeId: null, count: 4 }];
const GUARD = Object.freeze({ refillHours: 24, refillLossPct: 40, reviewBatch: 20, maxMobilizationsPerReview: 1,
  moveWindowMs: 2 * HOUR, escortTemplate: { battleship: 2, cruiser: 1 }, escortEliteBattleships: 2,
  escortNullCapitals: ["carrier"], escortCapitalCostIsk: CAPITAL_ISK });
const PARAMS = Object.freeze({ maxReachJumps: 10, supplyChainJumps: 10, captureRangeFromStationJumps: 5,
  maxAssemblyJumps: 8, maxBfsSystems: 2000, mobilizeFallbackJumps: 0, mobilizeFallbackMaxSystems: 2000,
  maxTargetCandidates: 40, targetPickTopK: 1, maxOperationsPerReview: 2, maxFleetsPerOperation: 4,
  maxFleetsPerFaction: 12, maxMobilizationsPerReview: 3, mobilizeResourcePerShip: 10, mobilizeReservePerShip: 1,
  attackStrengthRatio: 1.2, intelTtlMs: 6 * HOUR, maxObservationsPerReview: 8, reconWindowMs: HOUR / 2,
  attackWindowMs: 2 * HOUR, operationGraceMs: HOUR, maxHousekeepingPerReview: 4, maxRefitRequestsPerReview: 2,
  returnAfterIdleMs: HOUR / 2, returnWindowMs: 2 * HOUR, maxReturnsPerReview: 3, returnFleetRoles: ["patrol"],
  kinds: kinds.list, scoring: TARGET_SCORING_V1, powerTable: POWER, frontLimitCap: 3, routeMaxJumps: 40,
  guardPosts: GUARD });
const SPEC = GP.normalizeSpec({ template: { battleship: 2, cruiser: 1 }, capitals: ["carrier"], prepaid: ["carrier"],
  orbitMarginMeters: 5000, leashMeters: 150000 });

const post = (extra = {}) => ({ postId: 1, version: 1, anchorKind: "tower", anchorRef: 11, systemId: POST_SYS,
  fleetId: null, state: "FORMING", refillAfter: null, spec: SPEC, ...extra });
const fleet = (fleetId, extra = {}) => ({ fleetId, version: 2, state: "IDLE", fleetRole: "patrol", systemId: POST_SYS,
  refitPending: false, shipCount: 4, strength: strengthOf(BIG, POWER), operationId: null, legSeq: 0,
  homeSystemId: 20, composition: BIG, updatedAt: AT - 2 * HOUR, ...extra });

function snap(o = {}) {
  const row = (systemId, controllerFactionId) => ({ systemId, controllerFactionId, occupationState: "STABLE",
    controllerGarrison: 0, hostileStations: 0, observed: true });
  return { v: 1, factionId: F, round: 3, at: AT, seed: 11,
    faction: { status: "ACTIVE", homeSystemId: 20, doctrineId: "gp", resourceUnits: 100000, reserveUnits: 10000,
      frontLimit: 3, version: 1 },
    entry: { kind: "empire", maxActiveFronts: 3, allies: [], homeRegionIds: [], ownerCorporationId: 1 },
    doctrine: { doctrineId: "gp", canOccupy: true, reachJumps: 30, returnToBase: o.returnToBase === true,
      operationTypes: o.operationTypes || ["patrol"],
      templates: { scout: [{ hullGroup: "frigate", count: 1 }], patrol: [{ hullGroup: "cruiser", count: 2 }] } },
    theatre: [], expansion: [],
    neighbors: (id) => [id - 1, id + 1].filter((x) => x >= 1 && x <= 40), regionOf: () => null,
    isHostile: (x) => x === HOSTILE,
    stationsMode: "ready", stations: [{ systemId: 20, stationId: "st20" }],
    systems: [row(TARGET, HOSTILE), row(POST_SYS, F), row(20, F), row(15, null), row(16, null)],
    fleets: o.fleets || [], fleetsTruncated: false, operations: [], operationsTruncated: false,
    intel: [], sightings: [], occupations: [], territory: [], territoryTruncated: false, threats: o.threats,
    guardPosts: { mode: "ready", truncated: false, posts: o.posts || [] } };
}

const launched = (d) => d.intents.filter((i) => i.type === "LAUNCH").flatMap((i) => i.fleets.map((f) => f.fleetId));

function ledgerOf(stock) {
  const left = new Map(Object.entries(stock));
  return { needs: () => true, available: (_st, g) => left.get(g) || 0,
    take: (_st, hulls) => {
      for (const h of hulls) {
        const g = h.itemKey.slice("group:".length);
        left.set(g, (left.get(g) || 0) - h.count);
      }
    } };
}

function planSnap(posts, o = {}) {
  return { at: AT, fleets: o.fleets || [], capitalClasses: { carrier: CARRIER },
    production: { stations: [{ stationId: "st20", systemId: 20 }] },
    treasury: { mode: "ready", accountMode: "NORMAL", balanceIsk: o.balance === undefined ? 10000 : o.balance,
      valueByGroup: {} }, guardPosts: { mode: "ready", posts } };
}

const plan = (s, stock, extra = {}) => planGuardPosts(s, { ...PARAMS, production: { freeHullGroups: [] } },
  { ledger: ledgerOf(stock), used: new Set(), launches: 1, mobilizations: 3,
    budget: { resourceUnits: 100000, reserveUnits: 10000 }, ...extra });

module.exports = ({ test }) => {
  test("GPA1 markPostHolders marks only IDLE fleets of open posts and nothing when guard posts are off", () => {
    const s = snap({ fleets: [fleet("a"), fleet("b", { state: "TRAVELLING" }), fleet("c")],
      posts: [post({ fleetId: "a", state: "HELD" }), post({ postId: 2, fleetId: "b", state: "HELD" })] });
    const pseudo = new Map();
    assert.deepStrictEqual([markPostHolders(s, PARAMS, pseudo), [...pseudo.entries()]],
      [["GPOST_HOLD"], [["a", POSTED]]]);
    const off = new Map();
    assert.deepStrictEqual([markPostHolders(s, { ...PARAMS, guardPosts: null }, off), off.size], [[], 0]);
    assert.deepStrictEqual([SPEC_STATES.FORMING, SPEC_STATES.UNDERSTRENGTH], [GS.FORMING, GS.UNDERSTRENGTH]);
  });

  test("GPA2 a posted fleet makes no sortie, no merge, no return and no defense; once released it does", () => {
    const patrol = { windowMs: HOUR, idleMs: HOUR, minShips: 1, garrisonMaxJumps: 4, scoutMaxJumps: 4,
      maxGarrisonsPerPost: 2, maxOpenPickets: 0, scoutReserve: 0, roleMaxJumps: 3, roleMaxEnemyRatio: 1,
      garrisonFleetsTarget: 1 };
    const held = [post({ fleetId: "a", state: "HELD" })];
    const sortie = (posts) => launched(decideReview(snap({ fleets: [fleet("a")], posts }), { ...PARAMS, patrol }));
    assert.deepStrictEqual([sortie(held), sortie([])], [[], ["a"]]);

    const merge = { roles: ["patrol"], maxPerReview: 2, maxShipsPerFleet: 100 };
    const merged = (posts) => decideReview(snap({ fleets: [fleet("a"), fleet("b")], posts }), { ...PARAMS, merge })
      .intents.filter((i) => i.type === "MERGE").length;
    assert.deepStrictEqual([merged(held), merged([])], [0, 1]);

    const back = (posts) => launched(decideReview(snap({ returnToBase: true, operationTypes: ["return"],
      fleets: [fleet("a")], posts }), PARAMS));
    assert.deepStrictEqual([back(held), back([])], [[], ["a"]]);

    const threats = { mode: "ready", truncated: false, items: [{ systemId: 20, state: "INVASION", occupier: HOSTILE,
      occupierStrength: 1, phaseDueAt: AT + HOUR }] };
    const params = { ...PARAMS, defense: { enabled: true, maxPerReview: 1 } };
    const defend = (posts) => {
      const s = snap({ operationTypes: ["defense"], threats, fleets: [fleet("a")], posts });
      const reactive = { v: 1, factionId: F, round: 3, at: AT, doctrine: s.doctrine, fleets: s.fleets, operations: [],
        operationsTruncated: false, occupations: [], threats, siege: null, neighbors: s.neighbors,
        reactive: { room: 4 }, guardPosts: s.guardPosts };
      return [launched(decideReview(s, params)), launched(decideReactive(reactive, params))];
    };
    assert.deepStrictEqual([defend(held), defend([])], [[[], []], [["a"], ["a"]]]);
  });

  test("GPA3 a FORMING post mobilizes once with the prepaid capital credited; after the attach the next review "
    + "plans nothing; a fleet away from the post is sent back", () => {
    const stock = { battleship: 2, cruiser: 1 };
    const first = plan(planSnap([post()]), stock);
    const mob = first.intents.filter((i) => i.type === "MOBILIZE");
    assert.deepStrictEqual(mob.map((i) => [i.role, i.systemId, i.homeSystemId, i.stationId, i.guardPost]),
      [["garrison", 20, POST_SYS, "st20", { postId: 1, expectedVersion: 1, credit: ["carrier"], buyIsk: 0 }]]);
    assert.deepStrictEqual(mob[0].composition, [{ hullGroup: "battleship", typeId: null, count: 2 },
      { hullGroup: "cruiser", typeId: null, count: 1 }, { hullGroup: "carrier", typeId: CARRIER, count: 1 }]);
    const attached = post({ version: 2, fleetId: "g1" });
    const second = plan(planSnap([attached], { fleets: [fleet("g1", { systemId: POST_SYS })] }), stock);
    assert.deepStrictEqual(second.intents, []);
    const away = plan(planSnap([attached], { fleets: [fleet("g1", { systemId: 20 })] }), stock);
    assert.deepStrictEqual(away.intents.map((i) => [i.type, i.kind, i.target.systemId, i.fleets[0].fleetId, i.dueAt]),
      [["LAUNCH", "patrol", POST_SYS, "g1", AT + GUARD.moveWindowMs]]);
    const short = plan(planSnap([post()]), { battleship: 1, cruiser: 1 });
    assert.deepStrictEqual([short.intents, short.notes], [[], ["GPOST_NO_HULLS"]]);
  });

  test("GPA4 an UNDERSTRENGTH post refills only at refillAfter and buys a missing capital; no funds -> no "
    + "mobilize; guard posts off -> no planner", () => {
    const weak = post({ version: 4, fleetId: "g1", state: "UNDERSTRENGTH", refillAfter: AT + HOUR });
    const stock = { battleship: 2, cruiser: 1 };
    const early = plan(planSnap([weak]), stock);
    const due = plan({ ...planSnap([weak]), at: AT + HOUR }, stock);
    const mob = due.intents.filter((i) => i.type === "MOBILIZE");
    assert.deepStrictEqual([early.intents.filter((i) => i.type === "MOBILIZE").length,
      mob.map((i) => i.guardPost)], [0, [{ postId: 1, expectedVersion: 4, credit: ["carrier"], buyIsk: CAPITAL_ISK }]]);
    const broke = plan({ ...planSnap([weak], { balance: CAPITAL_ISK - 1 }), at: AT + HOUR }, stock);
    assert.deepStrictEqual([broke.intents, broke.notes], [[], ["GPOST_BROKE"]]);
    const off = planGuardPosts(planSnap([post()]), { ...PARAMS, guardPosts: null }, { ledger: ledgerOf(stock),
      mobilizations: 3, launches: 1, budget: { resourceUnits: 100000, reserveUnits: 10000 } });
    assert.deepStrictEqual(off.intents, []);
  });

  test("GPA6 a post without a readable spec still holds its fleet but is never refilled and its fleet never sent", () => {
    const bad = post({ version: 4, fleetId: "a", state: "UNDERSTRENGTH", refillAfter: AT, spec: null });
    const pseudo = new Map();
    assert.deepStrictEqual([markPostHolders(snap({ fleets: [fleet("a")], posts: [bad] }), PARAMS, pseudo),
      pseudo.get("a")], [["GPOST_HOLD"], POSTED]);
    const r = plan(planSnap([bad], { fleets: [fleet("a", { systemId: 20 })] }), { battleship: 2, cruiser: 1, carrier: 1 });
    assert.deepStrictEqual([r.intents, r.notes], [[], []]);
  });

  test("GPA5 a FORMING post whose unpaid capital sits in another station than the subcaps credits prepaid and "
    + "missing capitals and buys only the unpaid one", () => {
    const spec = GP.normalizeSpec({ template: { battleship: 2, cruiser: 1 }, capitals: ["carrier", "dreadnought"],
      prepaid: ["dreadnought"], orbitMarginMeters: 5000, leashMeters: 150000 });
    const stock = { stA: { carrier: 1 }, stB: { battleship: 2, cruiser: 1 } };
    const ledger = { needs: () => true, available: (st, g) => (stock[st] && stock[st][g]) || 0, take: () => {} };
    const s = { ...planSnap([post({ spec })]), capitalClasses: { carrier: CARRIER, dreadnought: CARRIER + 1 },
      production: { stations: [{ stationId: "stA", systemId: 20 }, { stationId: "stB", systemId: 21 }] } };
    s.treasury = { ...s.treasury, valueByGroup: { carrier: CAPITAL_ISK, dreadnought: 2 * CAPITAL_ISK } };
    const params = { ...PARAMS, guardPosts: { ...GUARD, escortNullCapitals: ["carrier", "dreadnought"] },
      production: { freeHullGroups: [] } };
    const r = planGuardPosts(s, params, { ledger, used: new Set(), launches: 1, mobilizations: 3,
      budget: { resourceUnits: 100000, reserveUnits: 10000 } });
    const mob = r.intents.filter((i) => i.type === "MOBILIZE");
    assert.deepStrictEqual(mob.map((i) => [i.stationId, i.guardPost]), [["stB", { postId: 1, expectedVersion: 1,
      credit: ["carrier", "dreadnought"], buyIsk: CAPITAL_ISK }]], JSON.stringify(r.notes));
    const broke = planGuardPosts({ ...s, treasury: { ...s.treasury, balanceIsk: CAPITAL_ISK - 1 } }, params,
      { ledger, used: new Set(), launches: 1, mobilizations: 3, budget: { resourceUnits: 100000, reserveUnits: 10000 } });
    assert.deepStrictEqual([broke.intents, broke.notes], [[], ["GPOST_BROKE"]]);
  });
};
