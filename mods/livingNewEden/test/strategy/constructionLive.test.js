"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig, SCHEMA } = require("../../config");
const { constructionParamsOf } = require("../../lib/strategy/reviewService");
const { planConstruction, stoppingBuildGate, BUILD_GATE_NOTES, BUILD_PLAN_NOTES } =
  require("../../lib/strategy/ai/construction");
const { describeNote } = require("../../lib/strategy/activity/notes");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createManualClock } = require("../../lib/util/clock");
const { helpers: T } = require("./construction.test");
const { harness: H } = require("../battle/settlement.test");
const { harness: R } = require("./review.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const LIVE_WORLD = Object.freeze({ openTotal: 0, liveTotal: 100, sinceLastBuildMs: null });
const SIXTY = Object.freeze({ "type:34": 1800, "type:35": 600 });
const OUTPOSTS = Object.freeze({ mode: "ready", sites: [{ systemId: 4, borderNeighbours: 3, liveStations: 0,
  ownLiveStations: 0 }] });

function defaults() {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
  const c = constructionParamsOf(r.config);
  assert.ok(c, "construction params with the default config");
  return c;
}

function plan(factionId, C, minerals, liveTotal = LIVE_WORLD.liveTotal) {
  const world = { ...LIVE_WORLD, liveTotal };
  const sc = factionId === T.AMARR ? { ...world, outposts: OUTPOSTS } : world;
  const s = T.snap(factionId, { sc, minerals });
  if (factionId === T.AMARR) {
    s.stations = [1, 2, 3, 7].map((id) => ({ systemId: id, stationId: `u${id}`, kind: "upwell" }));
  }
  return planConstruction(s, T.supplyOf(s), { ...T.PARAMS, construction: C });
}

module.exports = ({ test, skip }) => {
  test("CL3 stoppingBuildGate: the last gate note, none with a plan note; every gate note is described", () => {
    assert.strictEqual(stoppingBuildGate(["X", "CONSTRUCTION_NO_SITE", "FILL_CAP", "Y"]), "FILL_CAP");
    assert.strictEqual(stoppingBuildGate(["CONSTRUCTION_NO_SITE", "CONSTRUCTION_DEV_BUSY"]), "CONSTRUCTION_DEV_BUSY");
    assert.strictEqual(stoppingBuildGate(["CONSTRUCTION_GAP", "CONSTRUCTION_DEV_PLAN"]), null);
    assert.strictEqual(stoppingBuildGate(["CONSTRUCTION_PLAN", "CONSTRUCTION_GAP"]), null);
    assert.strictEqual(stoppingBuildGate(["CONSTRUCTION_PARALLEL", "CONSTRUCTION_PLAN"]), null);
    assert.strictEqual(stoppingBuildGate(["X"]), null);
    assert.strictEqual(stoppingBuildGate([]), null);
    assert.deepStrictEqual(BUILD_GATE_NOTES.filter((n) => BUILD_PLAN_NOTES.includes(n)), []);
    assert.deepStrictEqual(BUILD_GATE_NOTES.filter((n) => !describeNote(n).known), []);
  });

  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };
  needsDriver("CL4 a review that plans no build counts its last gate once as strategy.buildGate.<NOTE> and a "
    + "planned review counts none", async () => {
    const BUILD_NOTES = new Set([...BUILD_GATE_NOTES, ...BUILD_PLAN_NOTES]);
    const NOTES = new Map([[R.AMARR, ["OUTPOST_NO_SITE", "FILL_CAP"]],
      [R.SANSHA, ["CONSTRUCTION_NO_SITE", "CONSTRUCTION_FILL_PLAN"]]]);
    const r = await H.withStore(driver, async (reopen) => {
      const clock = createManualClock(R.START_MS);
      const shared = { clock, ids: createIdGenerator({ clock, rng: createRng(29) }), graph: R.graphOf(),
        controllers: new Map(R.THEATRE.map((id) => [id, R.SANSHA])) };
      const counted = [];
      const reviews = new Map();
      const telemetry = Object.freeze({ count: (name, value) => counted.push([name, value]), observe() {},
        gauge() {} });
      const hooks = { beforeEffect: (dd) => {
        reviews.set(dd.factionId, (reviews.get(dd.factionId) || 0) + 1);
        const own = NOTES.get(dd.factionId) || [];
        return { ...dd, notes: [...dd.notes.filter((n) => !BUILD_NOTES.has(n)), ...own] };
      } };
      const env = await R.bootAll(reopen(), shared, { EVEJS_LNE_STRATEGY_MAX_REVIEWS_PER_PASS: "8" },
        { hooks, telemetry });
      await R.passesAt(env, shared, R.START_MS + R.I);
      env.strategy.stop("test");
      env.stations.stop("test");
      return { gates: counted.filter(([n]) => n.startsWith("strategy.buildGate.")), reviews };
    });
    assert.ok(r.reviews.get(R.AMARR) > 0 && r.reviews.get(R.SANSHA) > 0, JSON.stringify([...r.reviews]));
    assert.deepStrictEqual(r.gates, Array.from({ length: r.reviews.get(R.AMARR) },
      () => ["strategy.buildGate.FILL_CAP", 1]));
  });

  test("CL1 the live world of 100 stations plans builds with the default config", () => {
    const C = defaults();
    const sansha = plan(T.SANSHA, C, SIXTY);
    const amarr = plan(T.AMARR, C, SIXTY);
    assert.ok(sansha.intents.length === 1 && sansha.intents[0].type === "BUILD_PLAN", JSON.stringify(sansha));
    assert.ok(amarr.intents.length === 1 && amarr.intents[0].type === "BUILD_PLAN", JSON.stringify(amarr));
    assert.deepStrictEqual(amarr.notes, ["OUTPOST_PLAN"]);

    const capped = { ...C, maxLiveStationsTotal: 100 };
    assert.deepStrictEqual(plan(T.SANSHA, capped, SIXTY), { intents: [], notes: ["CONSTRUCTION_LIVE_CAP"] });
    assert.deepStrictEqual(plan(T.AMARR, capped, SIXTY), { intents: [], notes: ["CONSTRUCTION_LIVE_CAP"] });

    const none = { "type:34": 0, "type:35": 0 };
    assert.deepStrictEqual(plan(T.SANSHA, C, none), { intents: [], notes: ["CONSTRUCTION_NO_KIT"] });
    assert.deepStrictEqual(plan(T.AMARR, C, none), { intents: [], notes: ["CONSTRUCTION_NO_KIT"] });
  });

  test("CL2 the construction station limits default to the schema maximum, stations.maxStations is the ceiling", () => {
    const row = (key) => SCHEMA.find((r) => r.key === key);
    for (const key of ["construction.maxLiveStationsTotal", "construction.outpostMaxStations"]) {
      assert.strictEqual(row(key).default, row(key).max, key);
    }
    const C = defaults();
    assert.deepStrictEqual([C.maxLiveStationsTotal, C.outpostMaxStations, C.kitStockPermille],
      [row("stations.maxStations").default, row("construction.outpostMaxStations").max, 500]);
  });

  test("CL5 a world at stations.maxStations stops every planner with CONSTRUCTION_LIVE_CAP; the lower of both "
    + "limits binds", () => {
    const C = defaults();
    const at = (factionId, liveTotal) => plan(factionId, C, SIXTY, liveTotal);
    for (const factionId of [T.SANSHA, T.AMARR]) {
      assert.deepStrictEqual(at(factionId, 2000), { intents: [], notes: ["CONSTRUCTION_LIVE_CAP"] });
      assert.strictEqual(at(factionId, 1999).intents.length, 1);
    }
    const limitOf = (construction, stations) => constructionParamsOf(resolveConfig({ modDir: MOD_DIR,
      env: { EVEJS_DATA_ROOT: os.tmpdir(), EVEJS_LNE_CONSTRUCTION_MAX_LIVE_STATIONS_TOTAL: construction,
        EVEJS_LNE_STATIONS_MAX_STATIONS: stations } }).config).maxLiveStationsTotal;
    assert.deepStrictEqual([limitOf("300", "2000"), limitOf("5000", "4000")], [300, 4000]);
  });
};
