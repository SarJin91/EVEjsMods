"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { findCompose } = require("../config/composeKeys.test");
const { STATE, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { CORP_STATE, FOCUS, GOAL } = require("../../lib/population/corps/schema");
const { nextGoal, convert } = require("../../lib/population/corps/faction");
const { createAlliancesService } = require("../../lib/population/alliances/service");
const { alliancesSettingsOf, ALLIANCE_STATE, RELATION } = require("../../lib/population/alliances/schema");
const { allianceGoalOf } = require("../../lib/population/alliances/rules");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 7419;
const T0 = 1700000000000;
const MIN = 60000;
const MERLIN = 603;
const ALLY = 5;
const KEYS = ["COMBAT_CLASSES", "WAR_STOCK_PERMILLE", "WAR_UPKEEP_PERMILLE", "STOCKPILE_EXIT_PERMILLE"]
  .map((k) => `EVEJS_LNE_POPULATION_CORPS_SMALL_FACTION_${k}`);
const zero12 = () => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const unitEconomy = { enabled: true, orePerActivity: "10,20,30", iskPerActivity: "1000,2000,3000", iskPerTrade: 500,
  corpTaxPermille: 100, upkeepIskPerMember: 10, hullIskCost: "100,300,900,0,0,0,0,0,0,0,0,0" };

const unitFaction = (over) => ({ enabled: true, refineYieldPermille: 500, buildsPerReview: 2,
  hullMineralCost: "40,0,0,0,0,0,0,0,30,0,0,0", oreSellIsk: "1,2,3", mineralSellIsk: 2, marketTaxPermille: 100,
  rearmBelowPermille: 500, rearmDonePermille: 1000, stockpileAboveIsk: 1000000, growRecruitPermille: 1500, ...over });

const corpRow = (corpId, over) => ({ corpId, name: `War Corp ${corpId}`, ticker: `W${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(1), regionId: 10, profile: 0, ceoPilotId: 1, members: 6, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1, allianceId: ALLY, ...over });

const sfOf = (over) => F.settings({ enabled: true, standings: { enabled: true },
  corps: corpsBase({ economy: unitEconomy, smallFaction: unitFaction(over) }) }).corps.smallFaction;

function corpHarness(smallFaction, rows, hook) {
  const S = F.settings({ enabled: true, standings: { enabled: true },
    corps: corpsBase({ economy: unitEconomy, ...(smallFaction ? { smallFaction } : {}) }) });
  const graph = F.fakeGraph();
  const table = F.table(S, graph);
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const counters = {};
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED, shipOf: () => MERLIN };
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
    bump: (name, k = 1) => { counters[name] = (counters[name] || 0) + k; },
    ...(hook ? { alliance: () => hook } : {}) });
  assert.strictEqual(svc.load(rows, T0).ok, true);
  return { svc, counters, S };
}

const n = (counters, name) => counters[name] || 0;
const upkeepOf = (k) => n(k, "corps.econ.upkeep") + n(k, "corps.econ.upkeepUnpaid");

function warHook() {
  const war = { on: true };
  return { war, hook: Object.freeze({ taxPermille: 0, credit: () => false,
    atWar: (id) => id === ALLY && war.on }) };
}

function fakeCorps(list) {
  const recs = new Map(list.map((c) => [c.corpId, { state: 1, ...c }]));
  return {
    allianceOf: (id) => (recs.has(id) ? recs.get(id).allianceId : 0),
    setAlliance(id, allianceId) {
      recs.get(id).allianceId = allianceId;
      return { ok: true };
    },
    scanOpen(cursor, limit, visit) {
      for (const r of recs.values()) visit({ ...r });
      return { next: 0, scanned: recs.size };
    },
    isDirty: () => false,
    corp: (id) => (recs.has(id) ? Object.freeze({ ...recs.get(id) }) : null),
    size: () => recs.size,
  };
}

const allianceRow = (allianceId) => ({ allianceId, name: `War Alliance ${allianceId}`, ticker: `WA${allianceId}`,
  state: ALLIANCE_STATE.ACTIVE, executorCorpId: 0, profile: 0, corps: 0, pilots: 0, seq: 0, foundedAt: T0,
  nextAt: T0 + MIN, lowSince: 0, endedAt: 0, relChangedAt: 0, isk: 0, iskReceived: 0, iskSpent: 0, version: 1 });

function allianceHarness(goalsOn) {
  const S = Object.freeze({ alliances: alliancesSettingsOf({ alliances: { enabled: true, maxAlliances: 4,
    founderMinMembers: 1000, minCorps: 1, nearRegionHops: 0, napPermille: 0, warPermille: 0 } }) });
  const corps = fakeCorps([
    { corpId: 1, members: 30, goal: GOAL.WAR, allianceId: 7, profile: 0, regionId: 10, homeId: 1 },
    { corpId: 2, members: 10, goal: GOAL.GROW, allianceId: 7, profile: 0, regionId: 10, homeId: 2 },
    { corpId: 3, members: 5, goal: GOAL.REARM, allianceId: 8, profile: 0, regionId: 10, homeId: 3 }]);
  const svc = createAlliancesService({ S, worldSeed: SEED, corps, standings: { distance: () => 0 },
    getGraph: () => null, bump: () => {}, metric: () => {}, nowMs: () => 0, ...(goalsOn ? { goalsOn: true } : {}) });
  const rel = { a: 7, b: 8, state: RELATION.WAR, since: T0, version: 1 };
  assert.strictEqual(svc.load([allianceRow(7), allianceRow(8)], [rel], T0).ok, true);
  return svc;
}

module.exports = ({ test }) => {
  test("CW1 goal machine with war: WAR from every goal, peace re-enters from GROW, stockpileExitPermille "
    + "threshold", () => {
    const Fz = { rearmBelowPermille: 500, rearmDonePermille: 1000, stockpileAboveIsk: 1000, stockpileExitPermille: 500 };
    const hulls = (k) => [k, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const g of [GOAL.GROW, GOAL.REARM, GOAL.STOCKPILE, GOAL.WAR]) {
      assert.strictEqual(nextGoal(g, 0, hulls(10), 10, Fz, true), GOAL.WAR);
    }
    for (const [isk, k] of [[0, 4], [5000, 5], [1001, 10], [0, 0]]) {
      assert.strictEqual(nextGoal(GOAL.WAR, isk, hulls(k), 10, Fz, false), nextGoal(GOAL.GROW, isk, hulls(k), 10, Fz));
    }
    assert.strictEqual(nextGoal(GOAL.WAR, 0, hulls(4), 10, Fz, false), GOAL.REARM);
    assert.strictEqual(nextGoal(GOAL.WAR, 1001, hulls(10), 10, Fz, false), GOAL.STOCKPILE);
    assert.strictEqual(nextGoal(GOAL.WAR, 0, hulls(0), 0, Fz, false), GOAL.GROW);
    assert.strictEqual(nextGoal(GOAL.STOCKPILE, 500, hulls(0), 10, Fz), GOAL.STOCKPILE);
    assert.strictEqual(nextGoal(GOAL.STOCKPILE, 499, hulls(10), 10, Fz), GOAL.GROW);
    const quarter = { ...Fz, stockpileExitPermille: 250 };
    assert.strictEqual(nextGoal(GOAL.STOCKPILE, 499, hulls(10), 10, quarter), GOAL.STOCKPILE);
    assert.strictEqual(nextGoal(GOAL.STOCKPILE, 250, hulls(10), 10, quarter), GOAL.STOCKPILE);
    assert.strictEqual(nextGoal(GOAL.STOCKPILE, 249, hulls(10), 10, quarter), GOAL.GROW);
  });

  test("CW2 convert: REARM and WAR build combat classes first, WAR up to warStockPermille without a sale and "
    + "without creation; combatClasses empty keeps the plain largest-deficit order", () => {
    const counts = new Int32Array(12);
    counts[0] = 2;
    counts[8] = 9;
    const recOf = () => ({ isk: 0, iskEarned: 0, iskSpent: 0, oreHs: 0, oreLs: 0, oreNs: 0, minerals: 1000,
      hulls: zero12() });
    const rearm = recOf();
    convert(rearm, GOAL.REARM, counts, { ...sfOf(), buildsPerReview: 3 });
    assert.deepStrictEqual([rearm.hulls[0], rearm.hulls[8], rearm.minerals], [2, 1, 1000 - 80 - 30]);
    const plain = recOf();
    const lp = convert(plain, GOAL.REARM, counts, { ...sfOf({ combatClasses: "" }), buildsPerReview: 3 });
    assert.deepStrictEqual([plain.hulls[0], plain.hulls[8], plain.minerals, lp.built], [0, 3, 910, 3]);

    const S = sfOf({ rearmDonePermille: 500, warStockPermille: 1000, buildsPerReview: 8 });
    const war = new Int32Array(12);
    war[0] = 4;
    war[8] = 4;
    const rec = { ...recOf(), oreHs: 100, minerals: 5000, isk: 77 };
    const l = convert(rec, GOAL.WAR, war, S);
    assert.deepStrictEqual([rec.hulls[0], rec.hulls[8], l.built], [4, 2, 6]);
    assert.deepStrictEqual([l.mineralsSold, l.oreSold, l.saleIsk, rec.isk], [0, 0, 0, 77]);
    assert.strictEqual(rec.minerals, 5000 + l.mineralsRefined - l.mineralsBuilt);
    assert.strictEqual(l.mineralsBuilt, 4 * 40 + 2 * 30);
    assert.strictEqual(l.oreRefined, l.mineralsRefined + l.refineLoss);
  });

  test("CW3 review in war: WAR goal, toWAR counter, upkeep x warUpkeepPermille; peace re-enters the machine; "
    + "alliance goal is the member-weighted majority with atWar from relations", () => {
    const { war, hook } = warHook();
    const h = corpHarness(unitFaction(), [corpRow(1, { isk: 100000, minerals: 500, hulls: [6, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0] })], hook);
    h.svc.step(T0);
    assert.strictEqual(h.svc.corp(1).goal, GOAL.WAR);
    assert.strictEqual(n(h.counters, "corps.goal.toWAR"), 1);
    assert.strictEqual(upkeepOf(h.counters), Math.floor((10 * 6 * 1500) / 1000));
    war.on = false;
    const before = h.svc.corp(1);
    const want = nextGoal(GOAL.GROW, before.isk, before.hulls, 6, h.S.corps.smallFaction);
    h.svc.step(T0 + MIN);
    assert.strictEqual(h.svc.corp(1).goal, want);
    assert.notStrictEqual(want, GOAL.WAR);
    assert.strictEqual(upkeepOf(h.counters), 90 + 60);

    assert.strictEqual(allianceGoalOf([{ members: 30, goal: GOAL.WAR }, { members: 10, goal: GOAL.GROW }]), GOAL.WAR);
    assert.strictEqual(allianceGoalOf([{ members: 10, goal: GOAL.REARM }, { members: 10, goal: GOAL.GROW }]),
      GOAL.GROW);
    assert.strictEqual(allianceGoalOf([]), 0);
    const a = allianceHarness(true);
    assert.deepStrictEqual([a.atWar(7), a.atWar(8), a.atWar(99)], [true, true, false]);
    const st = a.getStatus();
    assert.deepStrictEqual(st.top.map((t) => [t.allianceId, t.goal]), [[7, "WAR"], [8, "REARM"]]);
    assert.deepStrictEqual(st.goals, { GROW: 0, REARM: 1, STOCKPILE: 0, WAR: 1 });
    assert.strictEqual(a.view(7).goal, GOAL.WAR);
    const off = allianceHarness(false).getStatus();
    assert.ok(!("goals" in off) && off.top.every((t) => !("goal" in t)));
  });

  test("CW4 flags off: no WAR without smallFaction or without the alliance hook; config defaults, W371, compose "
    + "and both .env.example", () => {
    const row = corpRow(1, { isk: 5000, oreHs: 80, minerals: 90, hulls: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    const off = corpHarness(unitFaction({ enabled: false }), [row], warHook().hook);
    const ref = corpHarness(null, [row], null);
    const peace = corpHarness(unitFaction(), [row], Object.freeze({ taxPermille: 0, credit: () => false,
      atWar: () => false }));
    const noAlly = corpHarness(unitFaction(), [row], null);
    for (const x of [off, ref, peace, noAlly]) {
      x.svc.step(T0);
      x.svc.step(T0 + MIN);
    }
    assert.deepStrictEqual(off.svc.corp(1), ref.svc.corp(1));
    assert.deepStrictEqual(off.counters, ref.counters);
    assert.deepStrictEqual(noAlly.svc.corp(1), peace.svc.corp(1));
    assert.deepStrictEqual(noAlly.counters, peace.counters);
    assert.notStrictEqual(noAlly.svc.corp(1).goal, GOAL.WAR);

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const D = def.config.population.corps.smallFaction;
    assert.deepStrictEqual([D.combatClasses, D.warStockPermille, D.warUpkeepPermille, D.stockpileExitPermille],
      ["FRIGATE,DESTROYER,CRUISER,BATTLECRUISER,BATTLESHIP", 500, 1500, 500]);
    const S = sfOf();
    assert.deepStrictEqual(S.combatMask, [true, true, true, true, true, false, false, false, false, false, false, false]);
    assert.ok(!def.warnings.some((x) => /W371/.test(x)));
    const w = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[1]]: "100" } });
    assert.ok(w.warnings.some((x) => /\(W371\)/.test(x)), w.warnings.join(" | "));
    assert.strictEqual(sfOf({ warStockPermille: 100 }).warStockPermille, 1000);
    const bad = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[0]]: "FRIGATE,TITAN" } });
    assert.ok([...(bad.errors || []), ...bad.warnings].some((x) => x.includes(KEYS[0])), bad.warnings.join(" | "));
    assert.strictEqual(bad.config.population.corps.smallFaction.combatClasses, D.combatClasses);

    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual(KEYS.filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      assert.deepStrictEqual(KEYS.filter((k) => !compose.includes(`${k}: \${${k}:-}`)), []);
      const rootEnv = fs.readFileSync(path.join(path.dirname(composeFile), ".env.example"), "utf8");
      assert.deepStrictEqual(KEYS.filter((k) => !rootEnv.includes(`# ${k}=`)), []);
    }
  });
};
