"use strict";

const assert = require("node:assert");

const { harness: H } = require("../battle/settlement.test");
const { harness: P } = require("./presenceStep.test");
const PR = require("../../lib/fleetExposure/presenceRules");
const { planStartForces } = require("../../lib/strategy/startForces/plan");
const { DOCTRINES_V1 } = require("../../lib/strategy/data/doctrines");
const { capitalClassesOf } = require("../../lib/strategy/data/factionHullClasses");

const { S, FACTION_A } = H;
const EIGHT = Object.freeze([{ hullGroup: "frigate", count: 8 }]);
const FLOOR = Object.freeze({ enabled: true, maxFleetsPerSystem: 1, maxShips: 5, minGapMs: 60000 });

function floorSetup(reopen, opts = {}) {
  const gov = { floor: { ok: true }, calls: [], mode: "OVERLOADED" };
  const lines = [];
  const t = P.setup(reopen, {
    settings: { maxShipsPerFleet: 32, playerFloor: { ...FLOOR, ...(opts.floor || {}) } },
    deps: () => ({
      admitsFloor: (...args) => {
        gov.calls.push(args);
        return gov.floor;
      },
      governorMode: () => gov.mode,
      logger: { log: (l) => lines.push(l) },
    }),
  });
  t.gov.admits = false;
  return Object.assign(t, { floorGov: gov, lines });
}

function fleetOfRole(t, tag, systemId, role, composition = EIGHT) {
  const r = t.env.fleets.createFleet({ factionId: FACTION_A, currentSystemId: systemId, homeSystemId: systemId,
    fleetRole: role, composition }, `${tag}:create`);
  assert.ok(r.ok, JSON.stringify(r));
  return r.fleetId;
}

function stagedGarrison(t, tag, systemId) {
  const id = fleetOfRole(t, tag, systemId, "garrison", [{ hullGroup: "frigate", count: 2 }]);
  const op = t.env.fleets.createOperation({ operationType: "invasion", factionId: FACTION_A, originSystemId: systemId,
    targetSystemId: systemId, objective: "capture", dueAt: null, fleets: [{ fleetId: id, expectedVersion: 1 }] },
  `${tag}:op`);
  assert.ok(op.ok, JSON.stringify(op));
  const f = t.fleetOf(id);
  const st = t.env.tx((db) => t.env.fleets.repository.transition(db, { fleetId: id, expectedVersion: f.version,
    from: f.state, to: "STAGED", patch: {} }, `${tag}:stage`));
  assert.ok(st.ok, JSON.stringify(st));
  return id;
}

const floorCounters = (c) => [c.presenceFloorStarted, c.presenceFloorShips, c.presenceFloorRefused,
  c.presenceFloorGap, c.presenceFloorNoCandidate];

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("PF1: governor holds OPERATIONAL, floor grants -> one garrison at the station with at most maxShips "
    + "ships; a second pass before minGapMs counts presenceFloorGap and starts nothing", () => H.withStore(driver,
    async (reopen) => {
      const t = floorSetup(reopen);
      const a = fleetOfRole(t, "pf1a", S.N0, "garrison");
      const b = fleetOfRole(t, "pf1b", S.N0, "garrison");
      t.w.player(S.N0);
      const out = t.pass();
      const first = [a, b].sort()[0];
      const shown = t.step.getStatus().entries;
      assert.deepStrictEqual(shown.map((e) => [e.fleetId, e.ships, e.anchorKind]), [[first, 5, "station"]]);
      assert.deepStrictEqual(t.floorGov.calls, [[`presence:${S.N0}`]], "one key argument, no clock");
      assert.deepStrictEqual(floorCounters(t.counters()), [1, 5, 0, 0, 0]);
      assert.strictEqual(t.counters().presenceRefusedGovernor, 1);
      assert.strictEqual(out.refused["presence:GOVERNOR"], 1);
      assert.ok(t.lines.some((l) => l === `fleetExposure: presence floor ${first} in ${S.N0} ships=5 mode=OVERLOADED`));
      t.pass(t.settings.scanIntervalMs);
      assert.strictEqual(t.step.getStatus().entries.length, 1, "no second fleet");
      assert.deepStrictEqual(floorCounters(t.counters()), [1, 5, 0, 1, 0]);
      assert.strictEqual(t.floorGov.calls.length, 1);
      assert.strictEqual(t.step.getStatus().entries[0].ships, 5, "the frozen plan keeps the floor ships");
    }));

  needsDriver("PF2: a floor refusal counts presenceFloorRefused with its reason and spawns nothing", () => H.withStore(
    driver, async (reopen) => {
      const t = floorSetup(reopen);
      t.floorGov.floor = { ok: false, reason: "FLOOR_BUDGET" };
      fleetOfRole(t, "pf2", S.N0, "garrison");
      t.w.player(S.N0);
      const out = t.pass();
      assert.strictEqual(t.w.count("spawnShip"), 0);
      assert.deepStrictEqual(floorCounters(t.counters()), [0, 0, 1, 0, 0]);
      assert.strictEqual(out.refused["presenceFloorRefused.FLOOR_BUDGET"], 1);
      assert.strictEqual(t.counters().presenceRefusedGovernor, 1);
    }));

  needsDriver("PF3: a patrol fleet or a garrison anchored at a gate is no floor candidate", () => H.withStore(driver,
    async (reopen) => {
      const t = floorSetup(reopen);
      fleetOfRole(t, "pf3p", S.N0, "patrol");
      stagedGarrison(t, "pf3s", S.N0);
      t.w.player(S.N0);
      t.pass();
      assert.strictEqual(t.w.count("spawnShip"), 0);
      assert.deepStrictEqual(floorCounters(t.counters()), [0, 0, 0, 0, 1]);
      assert.strictEqual(t.floorGov.calls.length, 0);
    }));

  needsDriver("PF4: playerFloor.enabled=false keeps the frozen pass unchanged", () => H.withStore(driver,
    async (reopen) => {
      const t = floorSetup(reopen, { floor: { enabled: false } });
      fleetOfRole(t, "pf4", S.N0, "garrison");
      t.w.player(S.N0);
      const out = t.pass();
      assert.strictEqual(t.w.count("spawnShip"), 0);
      assert.strictEqual(t.floorGov.calls.length, 0);
      assert.deepStrictEqual(out.refused, { "presence:GOVERNOR": 1 });
      const c = t.counters();
      assert.deepStrictEqual(floorCounters(c), [0, 0, 0, 0, 0]);
      assert.deepStrictEqual([c.presenceStarted, c.presenceShips, c.presenceRefusedGovernor], [0, 0, 1]);
      assert.deepStrictEqual(t.step.getStatus().hidden[S.N0].map((h) => h.reason), ["GOVERNOR"]);
    }));

  test("PF5: start forces HQ and station garrisons are floor candidates (role garrison, presence spot, detachment, "
    + "station first)", () => {
    const params = { kinds: "empire", capitalKinds: "empire", capitalClasses: "dreadnought,carrier,force_auxiliary",
      invasionFleets: 0, stationGarrisons: 1, gateGarrisons: 0, patrolFleets: 0, maxJumpsFromCapital: 5,
      compositionScale: 1, capitalsPerFaction: 1, maxUpkeepIncomePermille: 1000, fleetUpkeepPermillePerDay: 0,
      baseIncomeIskPerDay: 8e9, incomeIskPerStationPerDay: 5e8, costPerShipPermille: 0, incomePerStation: 10,
      maxBfsSystems: 100, maxShipsPerFleet: 500, maxCompositionEntries: 32 };
    const edges = { 1: [2], 2: [1] };
    const plan = planStartForces({ factionId: 500001, kind: "empire", hqSystemId: 1,
      doctrine: DOCTRINES_V1.find((d) => d.doctrineId === "empire-border-defense-v2"),
      stations: [{ stationId: "60000001", systemId: 1 }, { stationId: "60000002", systemId: 2 }],
      neighbors: (id) => edges[id] || [], controllerOf: () => 500001, capitalClasses: capitalClassesOf(500001),
      valueOf: () => 1e7, worldSeed: 7 }, params);
    assert.ok(plan.ok, JSON.stringify(plan));
    const garrisons = plan.fleets.filter((f) => f.slot === "HQ_GARRISON" || f.slot === "STATION_GARRISON");
    assert.deepStrictEqual(garrisons.map((f) => f.slot).sort(), ["HQ_GARRISON", "STATION_GARRISON"]);
    for (const [i, p] of garrisons.entries()) {
      const fleet = { fleetId: `f-${i}`, state: "IDLE", fleetRole: p.role, composition: p.composition,
        currentSystemId: p.systemId };
      assert.strictEqual(fleet.fleetRole, "garrison", p.slot);
      assert.notStrictEqual(PR.presenceSpot(fleet, 0), null, p.slot);
      assert.ok(PR.detachmentOrder(fleet).length > 0, p.slot);
      assert.strictEqual(PR.anchorChainOf(fleet.state, null, PR.presenceSpot(fleet, 0)).kinds[0], "station", p.slot);
    }
  });
};
