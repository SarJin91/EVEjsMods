"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { constructionParamsOf } = require("../../lib/strategy/reviewService");
const { planConstruction, stoppingBuildGate } = require("../../lib/strategy/ai/construction");
const { helpers: T } = require("./construction.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERPENTIS = 500020;
const QUARTER = T.HOUR / 4;
const FILL = Object.freeze({ ...T.CONSTRUCTION, fillEnabled: true, fillMaxOwnUpwell: 12 });
const NO_GAIN = Object.freeze({ targetable: () => false, openTotal: 0, liveTotal: 10, sinceLastBuildMs: null });
const TARGETS = Array.from({ length: 17 }, (_, i) => 21 + i);

const withC = (c) => ({ ...T.PARAMS, construction: c });
const plan = (s, c) => planConstruction(s, T.supplyOf(s), withC(c));
const buildAt = (systemId) => ({ intents: [{ type: "BUILD_PLAN", slot: 0, systemId, kitId: "k" }],
  notes: ["CONSTRUCTION_NO_SITE", "CONSTRUCTION_FILL_PLAN"] });

function defaults() {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
  const c = constructionParamsOf(r.config);
  assert.ok(c, "construction params with the default config");
  return c;
}

module.exports = ({ test }) => {
  test("CF1 a faction at CONSTRUCTION_NO_SITE with an own STABLE system without a station plans it with "
    + "CONSTRUCTION_FILL_PLAN, farthest from the capture anchors first", () => {
    const s = T.snap(T.SANSHA, { sc: NO_GAIN });
    assert.deepStrictEqual(plan(s, T.CONSTRUCTION), { intents: [], notes: ["CONSTRUCTION_NO_SITE"] });
    assert.deepStrictEqual(plan(s, FILL), buildAt(3));
    const building = T.snap(T.SANSHA, { sc: NO_GAIN, open: [{ systemId: 3 }] });
    assert.deepStrictEqual(plan(building, { ...FILL, maxOpenBuildsPerFaction: 2 }), buildAt(8));
    const contested = T.snap(T.SANSHA, { sc: NO_GAIN });
    contested.systems = contested.systems.map((x) => (x.systemId === 3 || x.systemId === 8
      ? { ...x, occupationState: "CONTESTED" } : x));
    assert.deepStrictEqual(plan(contested, FILL), buildAt(2));
    assert.strictEqual(stoppingBuildGate(plan(s, FILL).notes), null);
  });

  test("CF5 the stopping gate of a review that reached fill is the fill gate", () => {
    const C = defaults();
    const s = T.snap(T.SANSHA, { sc: NO_GAIN });
    s.stations = [...s.stations, ...Array.from({ length: C.fillMaxOwnUpwell }, (_, i) => ({ systemId: 100 + i,
      stationId: `u${i}`, kind: "upwell" }))];
    const capped = plan(s, C);
    assert.deepStrictEqual(capped, { intents: [], notes: ["CONSTRUCTION_NO_SITE", "FILL_CAP"] });
    assert.strictEqual(stoppingBuildGate(capped.notes), "FILL_CAP");
    const poor = T.snap(T.SANSHA, { targets: TARGETS.slice(0, 2), sc: { openTotal: 0, liveTotal: 10,
      sinceLastBuildMs: null }, minerals: { "type:34": 5000 } });
    assert.strictEqual(stoppingBuildGate(plan(poor, FILL).notes), "CONSTRUCTION_NO_KIT");
  });

  test("CF2 fill stops at fillMaxOwnUpwell with FILL_CAP, and fillEnabled false keeps the previous result", () => {
    const s = T.snap(T.SANSHA, { sc: NO_GAIN });
    s.stations = [...s.stations, { systemId: 9, stationId: "u9", kind: "upwell" }];
    assert.deepStrictEqual(plan(s, { ...FILL, fillMaxOwnUpwell: 1 }),
      { intents: [], notes: ["CONSTRUCTION_NO_SITE", "FILL_CAP"] });
    assert.deepStrictEqual(plan(s, { ...FILL, fillMaxOwnUpwell: 2 }), buildAt(3));
    assert.deepStrictEqual(plan(s, { ...FILL, fillEnabled: false }), plan(s, T.CONSTRUCTION));
    const none = T.snap(T.SANSHA, { sc: NO_GAIN });
    none.systems = none.systems.map((x) => ({ ...x, controllerFactionId: x.systemId === 1 ? T.SANSHA : null }));
    assert.deepStrictEqual(plan(none, FILL).notes.slice(-1), ["FILL_NO_SITE"]);
  });

  test("CF3 no kit stops fill with CONSTRUCTION_NO_KIT", () => {
    const sc = { openTotal: 0, liveTotal: 10, sinceLastBuildMs: null };
    const s = T.snap(T.SANSHA, { targets: TARGETS.slice(0, 2), sc, minerals: { "type:34": 5000 } });
    assert.deepStrictEqual(plan(s, FILL), { intents: [], notes: ["CONSTRUCTION_HAS_TARGETS", "CONSTRUCTION_NO_KIT"] });
    const rich = T.snap(T.SANSHA, { targets: TARGETS.slice(0, 2), sc });
    assert.deepStrictEqual(plan(rich, FILL).notes, ["CONSTRUCTION_HAS_TARGETS", "CONSTRUCTION_FILL_PLAN"]);
  });

  test("CF4 several reviews of three factions with the default config plan builds for more than one faction", () => {
    const C = defaults();
    assert.strictEqual(C.fillEnabled, true);
    const minGapMs = C.minGapMs;
    const world = { openTotal: 0, at: 0 };
    const factions = [
      { id: T.SANSHA, sc: { targetable: () => false, sinceLastBuildMs: null }, opts: {} },
      { id: SERPENTIS, sc: { sinceLastBuildMs: T.HOUR }, opts: { targets: TARGETS } },
      { id: T.AMARR, sc: { sinceLastBuildMs: null, outposts: { mode: "ready", sites: [] } }, opts: {} },
    ].map((f) => ({ ...f, open: [], plans: [] }));
    for (let review = 0; review < 8; review += 1) {
      for (const f of factions) {
        const s = T.snap(f.id, { ...f.opts, open: f.open,
          sc: { ...f.sc, openTotal: world.openTotal, liveTotal: 100 } });
        const d = planConstruction(s, T.supplyOf(s), withC(C));
        for (const intent of d.intents.filter((x) => x.type === "BUILD_PLAN")) {
          f.open.push({ systemId: intent.systemId });
          world.openTotal += 1;
          f.sc = { ...f.sc, sinceLastBuildMs: 0 };
          f.plans.push(world.at);
        }
      }
      world.at += QUARTER;
      for (const f of factions) {
        const since = f.sc.sinceLastBuildMs;
        if (Number.isSafeInteger(since)) f.sc = { ...f.sc, sinceLastBuildMs: since + QUARTER };
      }
    }
    const planned = factions.filter((f) => f.plans.length > 0);
    assert.ok(planned.length >= 2, JSON.stringify(factions.map((f) => [f.id, f.plans])));
    for (const f of factions) {
      for (const t of f.plans) {
        assert.ok(f.plans.filter((u) => u >= t && u < t + minGapMs).length <= 1, `${f.id} ${f.plans}`);
      }
    }
  });
};
