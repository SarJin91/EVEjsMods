"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { planTowers } = require("../../../lib/strategy/ai/factionPos");
const { createHullLedger } = require("../../../lib/strategy/ai/hulls");
const { factionPosParamsOf } = require("../../../lib/strategy/factionPosParams");

const ENEMY = 500010;
const FRIEND = 500004;
const LIB = path.join(__dirname, "..", "..", "..", "lib");
const ESCORT = Object.freeze({ battleship: 3, battlecruiser: 2, cruiser: 2, logistics: 2, tackle: 1 });
const P = Object.freeze({ maxWorld: 40, maxPerFaction: 6, maxPerSystem: 1, buildCostIsk: 100, reserveIsk: 300,
  elitePct: 0, maxBuildsPerReview: 1, maxCandidateSystems: 8, anchorGapMeters: 10, escortEliteBattleships: 2,
  escortCapitalCostIsk: 1000, allowedBands: ["lowsec", "nullsec"], anchorKinds: ["moon", "gate", "station"],
  towerSize: "M", escortTemplate: ESCORT, escortNullCapitals: ["carrier", "dreadnought"] });

const moon = (anchorId, x) => ({ kind: "moon", anchorId, position: { x, y: 0, z: 0 }, radius: 1000 });
const gate = (anchorId, toSystemId) => ({ kind: "gate", anchorId, position: { x: 0, y: 5e6, z: 0 }, radius: 500,
  toSystemId });
const station = (anchorId, lneStationId) => ({ kind: "station", anchorId, position: { x: 0, y: 0, z: 7e6 },
  radius: 2000, lneStationId });

function system(systemId, secClass, over = {}) {
  return { systemId, secClass, occupationState: "STABLE", live: 0, cooldownUntil: null, taken: [],
    anchors: [moon(systemId * 100 + 2, 4e6), moon(systemId * 100 + 1, 3e6)],
    neighbours: [{ systemId: 90, controllerFactionId: FRIEND }], ...over };
}

function snap(over = {}) {
  return {
    seed: 7,
    faction: { status: "ACTIVE" },
    treasury: { mode: "ready", balanceIsk: 10000, accountMode: "NORMAL", ...(over.treasury || {}) },
    isHostile: (o) => o === ENEMY,
    production: { mode: "ready", stations: over.stations || [{ stationId: "st-a", hulls: { ...ESCORT, carrier: 1,
      dreadnought: 1 } }] },
    factionPos: { mode: "ready", at: 1000, world: 0, faction: 0, tower: { towerTypeId: 16213, forceFieldRadiusMeters:
      20000 }, eliteTower: { towerTypeId: 27539, forceFieldRadiusMeters: 30000 }, ownStationIds: ["st-a"],
    systems: over.systems || [system(2, "lowsec")], ...(over.factionPos || {}) },
  };
}

const ledgerOf = (s) => createHullLedger(s, { production: { mobilizeHulls: "required" } });
const plan = (s, params = P) => planTowers(s, { factionPos: params }, { ledger: ledgerOf(s), otherBuilds: 0 });
const outcome = (r) => [r.notes, r.intents.length];

module.exports = ({ test }) => {
  test("FPP1 escort: missing subcap hulls -> NO_ESCORT; nullsec without capitals and without ISK for them -> "
    + "NO_ESCORT_CAPITAL; capitals in stock or bought from the treasury -> TOWER_BUILD", () => {
    const short = snap({ stations: [{ stationId: "st-a", hulls: { ...ESCORT, logistics: 1 } }] });
    const nul = (stations, balanceIsk) => snap({ stations, treasury: { balanceIsk },
      systems: [system(3, "nullsec")] });
    const noCaps = [{ stationId: "st-a", hulls: { ...ESCORT } }];
    const withCaps = [{ stationId: "st-a", hulls: { ...ESCORT, carrier: 1, dreadnought: 1 } }];
    assert.deepStrictEqual([outcome(plan(short)), outcome(plan(nul(noCaps, 2399))), outcome(plan(nul(noCaps, 2400))),
      outcome(plan(nul(withCaps, 400)))],
    [[["NO_ESCORT"], 0], [["NO_ESCORT_CAPITAL"], 0], [["FPOS_PLAN"], 1], [["FPOS_PLAN"], 1]]);
    const elite = { ...P, elitePct: 100 };
    const eliteShort = plan(nul(withCaps, 10000), elite);
    const eliteOk = plan(nul([{ stationId: "st-a", hulls: { ...withCaps[0].hulls, battleship: 5 } }], 10000), elite)
      .intents[0];
    assert.deepStrictEqual([outcome(eliteShort), eliteOk.elite, eliteOk.towerTypeId, eliteOk.position.x],
      [[["NO_ESCORT"], 0], true, 27539, 3e6 + 1000 + 30000 + 10]);
  });

  test("FPP2 no intent in highsec, in a contested system, under a cooldown or for a faction without a tower type; "
    + "flag off is silent", () => {
    const cases = [
      plan(snap({ systems: [system(4, "highsec")] })),
      plan(snap({ systems: [system(5, "lowsec", { occupationState: "CONTESTED" })] })),
      plan(snap({ systems: [system(6, "lowsec", { cooldownUntil: 1001 })] })),
      plan(snap({ factionPos: { tower: null, eliteTower: null } })),
      planTowers(snap(), { factionPos: null }, {}),
      plan(snap({ systems: [system(6, "lowsec", { cooldownUntil: 1000 })] })),
    ];
    assert.deepStrictEqual(cases.map(outcome), [[["FPOS_NO_SITE"], 0], [["FPOS_NO_SITE"], 0], [["FPOS_NO_SITE"], 0],
      [["FPOS_NO_TYPE"], 0], [[], 0], [["FPOS_PLAN"], 1]]);
  });

  test("FPP3 world, faction and system limits, the reserve, austerity and a station or sentry build in the same "
    + "review stop planning", () => {
    const cases = [
      plan(snap({ factionPos: { world: 40 } })),
      plan(snap({ factionPos: { faction: 6 } })),
      plan(snap({ systems: [system(2, "lowsec", { live: 1 })] })),
      plan(snap({ treasury: { balanceIsk: 399 } })),
      plan(snap({ treasury: { accountMode: "AUSTERITY" } })),
      planTowers(snap(), { factionPos: P }, { ledger: ledgerOf(snap()), otherBuilds: 1 }),
      plan(snap({ treasury: { balanceIsk: 400 } })),
    ];
    assert.deepStrictEqual(cases.map(outcome), [[["FPOS_GLOBAL_CAP"], 0], [["FPOS_CAP"], 0], [["FPOS_NO_SITE"], 0],
      [["FPOS_BROKE"], 0], [["FPOS_BROKE"], 0], [["FPOS_YIELD"], 0], [["FPOS_PLAN"], 1]]);
  });

  test("FPP4 anchor order moon -> gate to a hostile neighbour -> own station, taken anchors skipped, the tower stands "
    + "outside the anchor radius plus the force field radius plus the gap", () => {
    const one = plan(snap()).intents[0];
    assert.deepStrictEqual(one, { type: "TOWER_BUILD", slot: 0, systemId: 2, anchorKind: "moon",
      anchorRef: { anchorId: 201 }, towerTypeId: 16213, size: "M", elite: false,
      position: { x: 3e6 + 1000 + 20000 + 10, y: 0, z: 0 } });
    const noMoon = { anchors: [gate(11, 90), gate(12, 91), station(13, "st-other"), station(14, "st-a")],
      neighbours: [{ systemId: 90, controllerFactionId: FRIEND }, { systemId: 91, controllerFactionId: ENEMY }] };
    const g = plan(snap({ systems: [system(2, "lowsec", noMoon)] })).intents[0];
    assert.deepStrictEqual([g.anchorKind, g.anchorRef, g.position], ["gate", { anchorId: 12 },
      { x: 0, y: 5e6 + 500 + 20000 + 10, z: 0 }]);
    const taken = plan(snap({ systems: [system(2, "lowsec", { ...noMoon,
      taken: [{ anchorKind: "gate", anchorId: 12 }] })] })).intents[0];
    assert.deepStrictEqual([taken.anchorKind, taken.anchorRef], ["station", { anchorId: 14 }]);
    const withStation = { anchors: [moon(201, 3e6), station(14, "st-a")] };
    const stationsFirst = plan(snap({ systems: [system(2, "lowsec", withStation)] }),
      { ...P, anchorKinds: ["station", "moon"] }).intents[0];
    assert.deepStrictEqual([stationsFirst.anchorKind, stationsFirst.anchorRef], ["station", { anchorId: 14 }]);
  });

  test("FPP5 control towers stay out of capture reach and station income: only the tower modules read the tower "
    + "table or the factionPos snapshot", () => {
    const hits = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".js") && /factionPos|world_faction_tower/.test(fs.readFileSync(p, "utf8"))) {
          hits.push(path.relative(LIB, p).replace(/\\/g, "/"));
        }
      }
    };
    walk(LIB);
    assert.deepStrictEqual(hits.filter((h) => !h.startsWith("factionPos/")).sort(), ["adapter/gameModules.js",
      "adapter/index.js", "guardPosts/service.js", "persistence/migrations.js", "persistence/worldReset.js", "runtime/services.js",
      "scheduler/eventTypes.js", "strategy/ai/factionPos.js", "strategy/ai/index.js", "strategy/factionPosParams.js",
      "strategy/reviewBound.js", "strategy/reviewService.js", "telemetry/registry.js", "telemetry/snapshot.js"]);
    const index = fs.readFileSync(path.join(LIB, "strategy", "ai", "index.js"), "utf8");
    assert.deepStrictEqual(index.match(/factionPos/g), ["factionPos"], "the planner index only requires planTowers");
    const review = fs.readFileSync(path.join(LIB, "strategy", "reviewService.js"), "utf8");
    assert.ok(!/captureAnchors[^\n]*factionPos|factionPos[^\n]*captureAnchors/.test(review));
    assert.strictEqual(factionPosParamsOf({ modules: { strategy: { enabled: true } },
      factionPos: { enabled: false } }), null);
  });

  test("FPP6 anchors not read from the game -> FPOS_ANCHORS_UNREAD, not FPOS_NO_SITE; a skipped full system "
    + "still means no site", () => {
    const unread = snap({ systems: [system(2, "lowsec", { anchors: [], anchorsRead: "VENDOR_MISSING" })] });
    const full = snap({ systems: [system(2, "lowsec", { anchors: [], live: 1, anchorsRead: "skipped" }),
      system(3, "lowsec", { anchors: [], anchorsRead: "ok" })] });
    assert.deepStrictEqual([outcome(plan(unread)), outcome(plan(full))],
      [[["FPOS_ANCHORS_UNREAD"], 0], [["FPOS_NO_SITE"], 0]]);
  });
};
