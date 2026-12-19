"use strict";

const assert = require("node:assert");
const { planLogistics } = require("../../../lib/strategy/ai/logistics");
const { createHullLedger } = require("../../../lib/strategy/ai/hulls");
const RECIPES = require("../../../lib/economy/data/hullRecipes");
const { HULL_GROUPS } = require("../../../lib/fleets/schema");

const AMARR = 500003;
const FACTORY_SYSTEM = 30001721;
const HOME = 30001868;
const AT = 1760000000000;
const TRIT = "type:34";

const recipes = Object.fromEntries(Object.entries(RECIPES.GROUPS).map(([g, r]) => [g, { minerals: r.minerals }]));

const PROD = Object.freeze({ maxJobsPerReview: 8, maxRunsPerJob: 4, maxActiveJobsPerFaction: 8, targetStockFleets: 1,
  mobilizeHulls: "required", miningNeedsHulls: false, mobilizationStations: 1, hullGroups: [...HULL_GROUPS] });

const LOG = Object.freeze({
  enabled: true, maxFleetsPerFaction: 1, maxOpenConvoysPerFaction: 4, maxDispatchesPerReview: 8,
  maxHullConvoysPerReview: 8, maxMobilizationsPerReview: 0, carrierCapacityM3: 60000, maxCargoItems: 12,
  minLoadVolume: 50000, factoryRunsTarget: 2, maxConvoyJumps: 20, needsHulls: false, replenishEnabled: false,
  retireEnabled: false, convoysEnabled: true, mineralSurplusThreshold: 1000, maxMineralConvoysPerReview: 4,
  mineralConvoyMinLoad: 100,
  volumes: { mineral: 1, hulls: { cruiser: 50000, industrial: 60000 }, unitsPerM3: 100, carrierGroups: ["industrial"] } });

const st = (stationId, systemId, minerals, activeJobs = [], lines = 2) => ({
  stationId, systemId, kind: "npc", lines, activeJobs, minerals, hulls: {}, deficit: {} });

const lf = (fleetId) => ({ fleetId, state: "IDLE", fleetRole: "logistics", systemId: HOME + 1,
  composition: [{ hullGroup: "industrial", count: 2 }], refitPending: false, version: 1 });

function snapOf(ship, opts = {}) {
  const fleetIds = opts.fleetIds || ["lf1"];
  return {
    v: 1, factionId: AMARR, round: 7, at: AT, seed: 12345,
    faction: { status: "ACTIVE", homeSystemId: HOME, doctrineId: "d", resourceUnits: 20000, reserveUnits: 300,
      frontLimit: 1, version: 3 },
    doctrine: { doctrineId: "d", canOccupy: false, operationTypes: [], reachJumps: 10,
      templates: { invasion: [{ hullGroup: "cruiser", count: 5 }], logistics: [{ hullGroup: "industrial", count: 2 }] } },
    stationsMode: "ready",
    stations: [{ systemId: FACTORY_SYSTEM, stationId: "st0" }],
    systems: [], neighbors: () => [], regionOf: () => null, isHostile: () => false,
    fleets: fleetIds.map(lf),
    production: { mode: "ready", recipesVersion: 1, recipes, inProduction: {}, activeJobsTotal: 0, truncated: false,
      stations: opts.stations || [st("stM", FACTORY_SYSTEM, {}, [{ hullGroup: "cruiser", runs: 1 }]),
        st("stA", HOME, { [TRIT]: 100 }), st("stB", HOME + 1, { [TRIT]: opts.sourceTrit || 1000000 }, [], 0)] },
    logistics: { mode: "ready", open: [], busyFleetIds: [], carriers: Object.fromEntries(fleetIds.map((id) => [id, 2])),
      truncated: false },
    materialTrade: { mode: "ready", bucket: 1, ship, cancel: [], settle: [], agree: null, reason: null },
    ...(opts.routeOk ? { routeOk: opts.routeOk } : {}),
  };
}

const tradeShip = (urgent) => ({ tradeId: "t1", version: 1, itemKey: TRIT, quantity: 30000, urgent,
  source: { stationId: "stB", systemId: HOME + 1 }, dest: { stationId: "stX", systemId: HOME + 2 } });

function review(ship, opts) {
  const s = snapOf(ship, opts);
  const P = { production: PROD, logistics: LOG };
  const supply = { frontTargets: [], affordable: { resourceUnits: 10000, reserveUnits: 1000 } };
  const plan = planLogistics(s, supply, P, { intents: [] }, createHullLedger(s, { production: PROD }), null);
  const convoys = plan.intents.filter((i) => i.type === "CONVOY_DISPATCH");
  return { purposes: convoys.map((c) => `${c.purpose}:${c.fleetId}`), notes: plan.notes, convoys };
}

const takenFrom = (convoys, stationId) => convoys.filter((c) => c.sourceStationId === stationId)
  .reduce((n, c) => n + c.items.filter((it) => it.itemKey === TRIT).reduce((m, it) => m + it.quantity, 0), 0);

module.exports = ({ test }) => {
  tests(test);
};
module.exports.harness = { review, tradeShip };

function tests(test) {
  test("TFP1 one idle fleet, a factory convoy and a trade shipment: a fresh trade waits behind the factory convoy, an "
    + "urgent one takes the fleet first, and with no trade left the factory convoy gets the fleet again", () => {
    const fresh = review([tradeShip(false)]);
    assert.deepStrictEqual(fresh.purposes, ["MINERALS_TO_FACTORY:lf1"], JSON.stringify(fresh));
    assert.ok(fresh.notes.includes("MATERIAL_TRADE_NO_FLEET"), JSON.stringify(fresh.notes));
    const urgent = review([tradeShip(true)]);
    assert.deepStrictEqual(urgent.purposes, ["TRADE:lf1"], JSON.stringify(urgent));
    assert.ok(urgent.notes.includes("MATERIAL_TRADE_SHIPPED"), JSON.stringify(urgent.notes));
    const after = review([]);
    assert.deepStrictEqual(after.purposes, ["MINERALS_TO_FACTORY:lf1"], JSON.stringify(after));
  });

  test("TFP2 factories cut off from the source station: the factory convoys are skipped with a note and the one "
    + "idle fleet takes the next reachable plan, a fresh trade shipment", () => {
    const cut = new Set([FACTORY_SYSTEM, HOME]);
    const r = review([tradeShip(false)], { routeOk: (from, to) => !cut.has(to) });
    assert.deepStrictEqual(r.purposes, ["TRADE:lf1"], JSON.stringify(r));
    const unreachable = r.notes.filter((n) => n.startsWith("LOGISTICS_DEST_UNREACHABLE"));
    assert.strictEqual(unreachable.length, 1, JSON.stringify(r.notes));
    assert.ok([...cut].some((id) => unreachable[0] === `LOGISTICS_DEST_UNREACHABLE:${id}`), JSON.stringify(r.notes));
    const open = review([tradeShip(false)], { routeOk: () => true });
    assert.deepStrictEqual(open.purposes, ["MINERALS_TO_FACTORY:lf1"], JSON.stringify(open));
    assert.ok(!open.notes.some((n) => n.startsWith("LOGISTICS_DEST_UNREACHABLE")), JSON.stringify(open.notes));
  });

  test("TFP3 two idle fleets, an urgent trade and a factory convoy from the same station: the factory convoy only "
    + "takes what the trade leaves, so the two never ask for more than the station holds", () => {
    const stock = 32000;
    const r = review([tradeShip(true)], { fleetIds: ["lf1", "lf2"], sourceTrit: stock });
    assert.strictEqual(r.purposes[0], "TRADE:lf1", JSON.stringify(r));
    assert.ok(takenFrom(r.convoys, "stB") <= stock, JSON.stringify(r.convoys));
  });

  test("TFP4 no mobilization station: the early path ships a trade, an urgent one ahead of the rest, and skips an "
    + "unreachable buyer with a note", () => {
    const stations = [st("stB", HOME + 1, { [TRIT]: 1000000 }, [], 0)];
    const fresh = review([tradeShip(false)], { stations });
    assert.deepStrictEqual(fresh.purposes, ["TRADE:lf1"], JSON.stringify(fresh));
    const cut = review([tradeShip(true)], { stations, routeOk: (from, to) => to !== HOME + 2 });
    assert.deepStrictEqual(cut.purposes, [], JSON.stringify(cut));
    assert.ok(cut.notes.includes(`LOGISTICS_DEST_UNREACHABLE:${HOME + 2}`), JSON.stringify(cut.notes));
  });
}
