"use strict";

const assert = require("node:assert");

const { buildBreakdown } = require("../../lib/localPilots/breakdown");
const seamModule = require("../../lib/adapter/localPilots");
const LP = require("./localPilots.test").harness;

const SYS = 30000145;
const OTHER = 30000144;
const CIVS = Object.freeze([92000001, 92000002]);
const RESIDENTS = Object.freeze([93000001, 93000002, 93000003]);

function sceneWithLanes() {
  const w = LP.world();
  for (const id of [...CIVS, ...RESIDENTS]) w.records.set(id, { corporationID: 98700001, allianceID: 0 });
  const metrics = [];
  const telemetry = {};
  for (const kind of ["count", "gauge", "observe"]) telemetry[kind] = (name, value) => metrics.push([kind, name, value]);
  const hs = { getStatus: () => ({ state: "running" }),
    civilianTargets: (systems) => ({ ok: true, targets: new Map(systems.map((id) => [id, CIVS.length])), bucket: 1 }),
    civilianChurn: () => new Set(), civilianOrder: (ids) => ids.slice(), noteCivilians: () => {},
    noteResidents: () => {} };
  const fc = { getStatus: () => ({ state: "running" }),
    residentsFor: () => ({ ok: true, bySystem: new Map([[SYS, RESIDENTS.slice()]]), bucket: 0, cut: 0,
      cached: false }) };
  return LP.boot({ world: w, telemetry, settings: { maxPilotsPerSystem: 10 }, presenceState: { observed: [SYS] },
    fleets: new Map([[SYS, [LP.fleet(LP.FACTION, null, 1)]]]), highsecLife: hs,
    virtualCorps: { listCivilianCandidates: () => ({ ok: true, version: 1, characterIds: CIVS.slice() }) },
    freeCorps: fc, freeCorpsConfig: { enabled: true, local: { enabled: true } } });
}

module.exports = ({ test }) => {
  test("local-breakdown fake lanes: 2 crews, 3 population (docked, owned, active), 1 resident -> total 6; "
    + "crewsWithoutShip null without a visibility source", () => {
    const states = new Map([[11, { state: "DOCKED", owned: false }], [12, { state: "ACTIVE", owned: true }],
      [13, { state: "ACTIVE", owned: false }]]);
    const r = buildBreakdown({ systems: [SYS, OTHER],
      crews: new Map([[SYS, [1, 2]]]),
      population: new Map([[SYS, [11, 12, 13]]]),
      localStateOf: (id) => states.get(id) || null,
      residents: new Map([[SYS, [31]]]),
      listed: new Map([[SYS, [1, 2, 101, 102, 103, 31]]]) });
    assert.deepStrictEqual(r.bySystem[SYS], { crews: 2, crewsWithoutShip: null, populationDocked: 1,
      populationOwned: 1, civilians: 0, residents: 1, outlaws: 0, total: 6 });
    assert.deepStrictEqual(r.bySystem[OTHER], { crews: 0, crewsWithoutShip: null, populationDocked: 0,
      populationOwned: 0, civilians: 0, residents: 0, outlaws: 0, total: 0 });
    assert.deepStrictEqual(r.totals, { populationDocked: 1, populationOwned: 1, crewsWithoutShip: null });
    const noLane = buildBreakdown({ systems: [SYS], crews: new Map([[SYS, [1]]]), listed: new Map([[SYS, [1]]]) });
    assert.strictEqual(noLane.bySystem[SYS].populationDocked, null, "no population lane -> null, not 0");
  });

  test("local-breakdown pass: lastPass.bySystem splits the Local of an observed system into its lanes", () => {
    try {
      const env = sceneWithLanes();
      assert.deepStrictEqual(env.lp.runPassNow(), { ok: true });
      assert.deepStrictEqual(env.lp.getStatus().lastPass.bySystem[SYS], { crews: 1, crewsWithoutShip: null,
        populationDocked: null, populationOwned: null, civilians: 2, residents: 3, outlaws: 0, total: 6 });
      env.lp.stop("test");
    } finally {
      seamModule._resetForTest();
    }
  });
};
