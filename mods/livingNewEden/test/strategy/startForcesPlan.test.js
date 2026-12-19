"use strict";

const assert = require("node:assert");

const { DOCTRINES_V1 } = require("../../lib/strategy/data/doctrines");
const { capitalClassesOf } = require("../../lib/strategy/data/factionHullClasses");
const { CAPITAL_HULL_GROUPS } = require("../../lib/fleets/schema");
const { HEAVY_HULL_GROUPS, planStartForces } = require("../../lib/strategy/startForces/plan");

const EMPIRE = 500001;
const SANSHA = 500019;
const OTHER = 500010;
const doctrineOf = (id) => DOCTRINES_V1.find((d) => d.doctrineId === id);

const EDGES = { 1: [2, 3], 2: [1, 4], 3: [1, 5], 4: [2, 6], 5: [3, 7], 6: [4], 7: [5] };
const VALUES = { cruiser: 1e7, battlecruiser: 5e7, battleship: 2e8, logistics: 2e7, tackle: 5e6, ewar: 1e7,
  frigate: 1e6, dreadnought: 2e9, carrier: 1.5e9, force_auxiliary: 1.5e9, supercarrier: 2e10 };

const P = Object.freeze({
  kinds: "empire,pirate", capitalKinds: "empire,pirate", capitalClasses: "dreadnought,carrier,force_auxiliary",
  invasionFleets: 2, stationGarrisons: 1, gateGarrisons: 2, patrolFleets: 2, maxJumpsFromCapital: 5,
  compositionScale: 1, capitalsPerFaction: 2, maxUpkeepIncomePermille: 250, fleetUpkeepPermillePerDay: 10,
  baseIncomeIskPerDay: 8e9, incomeIskPerStationPerDay: 5e8, costPerShipPermille: 100, incomePerStation: 10,
  maxBfsSystems: 2000, maxShipsPerFleet: 500, maxCompositionEntries: 32,
});

function inputFor(over) {
  const factionId = (over && over.factionId) || EMPIRE;
  return {
    factionId, kind: "empire", hqSystemId: 1, doctrine: doctrineOf("empire-border-defense-v2"),
    stations: [{ stationId: "60000001", systemId: 1 }, { stationId: "60000004", systemId: 4 },
      { stationId: "60000003", systemId: 6 }, { stationId: "60000002", systemId: 1 }],
    neighbors: (id) => EDGES[id] || [],
    controllerOf: (id) => (id === 3 ? OTHER : factionId),
    capitalClasses: capitalClassesOf(factionId),
    valueOf: (g) => (VALUES[g] === undefined ? null : VALUES[g]),
    worldSeed: 7,
    ...over,
  };
}

const capitalsOf = (plan) => plan.fleets.reduce((n, f) => n + f.composition
  .filter((e) => CAPITAL_HULL_GROUPS.includes(e.hullGroup)).reduce((s, e) => s + e.count, 0), 0);
const placement = (plan) => plan.fleets.map((f) => `${f.slot}@${f.systemId}`);

module.exports = ({ test }) => {
  test("start-forces-plan-a empire doctrine: slot order, heavy hulls in every fleet, capitals only in the HQ garrison", () => {
    const plan = planStartForces(inputFor(), P);
    assert.ok(plan.ok, JSON.stringify(plan));
    assert.deepStrictEqual(placement(plan).slice(0, 6), ["HQ_GARRISON@1", "INVASION@1", "INVASION@6",
      "STATION_GARRISON@6", "STATION_GARRISON@4", "GATE_GARRISON@2"]);
    assert.deepStrictEqual(plan.fleets.slice(6).map((f) => f.slot), ["PATROL", "PATROL"]);
    assert.ok(plan.fleets.slice(6).every((f) => [4, 5].includes(f.systemId)));
    assert.ok(plan.skipped.some((s) => s.slot === "GATE_GARRISON" && s.reason === "NO_SYSTEM"));
    for (const f of plan.fleets) {
      assert.ok(f.composition.some((e) => HEAVY_HULL_GROUPS.includes(e.hullGroup)), f.slot);
      assert.strictEqual(f.ships, f.composition.reduce((s, e) => s + e.count, 0));
      const caps = f.composition.filter((e) => CAPITAL_HULL_GROUPS.includes(e.hullGroup));
      if (f.slot !== "HQ_GARRISON") assert.strictEqual(caps.length, 0, f.slot);
    }
    const hq = plan.fleets[0].composition.filter((e) => CAPITAL_HULL_GROUPS.includes(e.hullGroup));
    assert.deepStrictEqual(hq.map((e) => e.hullGroup), ["dreadnought", "carrier"]);
    assert.ok(hq.every((e) => Number.isSafeInteger(e.typeId) && e.count === 1));
    assert.strictEqual(plan.trimmed, 0);
  });

  test("start-forces-plan-b same seed gives the same plan, another seed only reorders tied patrols", () => {
    const one = { ...P, patrolFleets: 1 };
    assert.deepStrictEqual(planStartForces(inputFor(), one), planStartForces(inputFor(), one));
    const base = planStartForces(inputFor(), one);
    const strip = (plan) => plan.fleets.map((f) => ({ ...f, systemId: f.slot === "PATROL" ? 0 : f.systemId }));
    let differs = false;
    for (let seed = 1; seed <= 64 && !differs; seed += 1) {
      const other = planStartForces(inputFor({ worldSeed: seed }), one);
      assert.deepStrictEqual(strip(other), strip(base));
      differs = other.fleets.find((f) => f.slot === "PATROL").systemId
        !== base.fleets.find((f) => f.slot === "PATROL").systemId;
    }
    assert.ok(differs, "some seed picks the other tied patrol system");
  });

  test("start-forces-plan-c low income drops capitals first, then the last patrol slots", () => {
    const loose = { ...P, fleetUpkeepPermillePerDay: 1000, maxUpkeepIncomePermille: 1000,
      incomeIskPerStationPerDay: 0, baseIncomeIskPerDay: 1e15 };
    const full = planStartForces(inputFor(), loose);
    const total = full.fleets.reduce((s, f) => s + f.valueIsk, 0);
    const oneCap = planStartForces(inputFor(), { ...loose, baseIncomeIskPerDay: total - 1 });
    assert.strictEqual(capitalsOf(oneCap), 1);
    assert.strictEqual(oneCap.fleets.length, full.fleets.length);
    assert.strictEqual(oneCap.trimmed, 1);
    const noCaps = total - VALUES.dreadnought - VALUES.carrier;
    const tight = planStartForces(inputFor(), { ...loose, baseIncomeIskPerDay: noCaps - 1 });
    assert.strictEqual(capitalsOf(tight), 0);
    assert.deepStrictEqual(tight.fleets.map((f) => f.slot).filter((s) => s === "PATROL"), ["PATROL"]);
    assert.ok(tight.fleets.some((f) => f.slot === "HQ_GARRISON"));
    assert.deepStrictEqual(tight.skipped.filter((s) => s.reason === "UPKEEP_TRIM"),
      [{ slot: "PATROL", reason: "UPKEEP_TRIM" }]);
    assert.strictEqual(tight.trimmed, 3);
  });

  test("start-forces-plan-d supercarrier-only pirate gets no capitals; invader kind and missing HQ plan nothing", () => {
    const sansha = planStartForces(inputFor({ factionId: SANSHA, kind: "pirate",
      doctrine: doctrineOf("sansha-incursion-v1") }), P);
    assert.ok(sansha.ok && sansha.fleets.length > 0, JSON.stringify(sansha));
    assert.strictEqual(capitalsOf(sansha), 0);
    const invader = planStartForces(inputFor({ kind: "invader", doctrine: doctrineOf("triglavian-invader-v1") }), P);
    assert.deepStrictEqual([invader.ok, invader.fleets.length], [true, 0]);
    assert.deepStrictEqual(planStartForces(inputFor({ hqSystemId: null }), P),
      { ok: true, fleets: [], skipped: [{ slot: "HQ_GARRISON", reason: "NO_HQ" }], trimmed: 0 });
  });

  test("start-forces-plan-e one fleet per role and system; extra slots and oversize scale are cut", () => {
    const plan = planStartForces(inputFor(), { ...P, stationGarrisons: 2, invasionFleets: 8, gateGarrisons: 8,
      patrolFleets: 8, compositionScale: 4, maxShipsPerFleet: 20 });
    assert.ok(plan.ok, JSON.stringify(plan));
    const keys = plan.fleets.map((f) => `${f.role}:${f.systemId}`);
    assert.strictEqual(new Set(keys).size, keys.length);
    assert.ok(plan.skipped.some((s) => s.slot === "STATION_GARRISON" && s.reason === "NO_SYSTEM"));
    assert.ok(plan.fleets.every((f) => f.ships <= 20));
    assert.strictEqual(plan.fleets.find((f) => f.slot === "STATION_GARRISON").ships, 18);
  });
};
