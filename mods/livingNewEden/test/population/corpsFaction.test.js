"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { findCompose } = require("../config/composeKeys.test");
const { loadDriver } = require("../notices/storeHelper");
const { STATE, INTENT, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { createPopulationService } = require("../../lib/population/service");
const { CORP_STATE, FOCUS, GOAL, FACTION_DEFAULTS } = require("../../lib/population/corps/schema");
const { nextGoal, convert, pickReshipHull } = require("../../lib/population/corps/faction");
const { loadAllCorps, upsertCorpsInTx } = require("../../lib/population/corps/repository");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 7411;
const T0 = 1700000000000;
const MIN = 60000;
const MERLIN = 603;
const CATALYST = 16240;
const VEXOR = 626;
const ZERO12 = () => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const KEYS = ["ENABLED", "REFINE_YIELD_PERMILLE", "BUILDS_PER_REVIEW", "HULL_MINERAL_COST", "ORE_SELL_ISK",
  "MINERAL_SELL_ISK", "MARKET_TAX_PERMILLE", "REARM_BELOW_PERMILLE", "REARM_DONE_PERMILLE", "STOCKPILE_ABOVE_ISK",
  "GROW_RECRUIT_PERMILLE"].map((k) => `EVEJS_LNE_POPULATION_CORPS_SMALL_FACTION_${k}`);

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const unitEconomy = { enabled: true, orePerActivity: "10,20,30", iskPerActivity: "1000,2000,3000", iskPerTrade: 500,
  corpTaxPermille: 100, upkeepIskPerMember: 10, hullIskCost: "100,300,900,0,0,0,0,0,0,0,0,0" };

const unitFaction = (over) => ({ enabled: true, refineYieldPermille: 500, buildsPerReview: 2,
  hullMineralCost: "40,0,0,0,0,0,0,0,0,0,0,0", oreSellIsk: "1,2,3", mineralSellIsk: 2, marketTaxPermille: 100,
  rearmBelowPermille: 500, rearmDonePermille: 1000, stockpileAboveIsk: 10000, growRecruitPermille: 1500, ...over });

const corpRow = (corpId, over) => ({ corpId, name: `Faction ${corpId}`, ticker: `F${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(1), regionId: 10, profile: 0, ceoPilotId: 1, members: 6, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1, ...over });

function unitHarness(smallFaction, rows, alliance) {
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
    ...(alliance ? { alliance: () => alliance } : {}) });
  assert.strictEqual(svc.load(rows, T0).ok, true);
  return { svc, counters, S };
}

const n = (counters, name) => counters[name] || 0;

module.exports = ({ test, skip }) => {
  test("SF1 goal machine GROW/REARM/STOCKPILE: every transition and its threshold; config defaults, W369, W370, "
    + "compose and both .env.example", () => {
    const Fz = { rearmBelowPermille: 500, rearmDonePermille: 1000, stockpileAboveIsk: 1000, stockpileExitPermille: 500 };
    const hulls = (k) => [k, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    assert.strictEqual(nextGoal(GOAL.GROW, 0, hulls(4), 10, Fz), GOAL.REARM);
    assert.strictEqual(nextGoal(GOAL.GROW, 5000, hulls(5), 10, Fz), GOAL.GROW);
    assert.strictEqual(nextGoal(GOAL.GROW, 1000, hulls(10), 10, Fz), GOAL.GROW);
    assert.strictEqual(nextGoal(GOAL.GROW, 1001, hulls(10), 10, Fz), GOAL.STOCKPILE);
    assert.strictEqual(nextGoal(GOAL.REARM, 99999, hulls(9), 10, Fz), GOAL.REARM);
    assert.strictEqual(nextGoal(GOAL.REARM, 0, hulls(10), 10, Fz), GOAL.GROW);
    assert.strictEqual(nextGoal(GOAL.STOCKPILE, 500, hulls(0), 10, Fz), GOAL.STOCKPILE);
    assert.strictEqual(nextGoal(GOAL.STOCKPILE, 499, hulls(10), 10, Fz), GOAL.GROW);
    assert.strictEqual(nextGoal(GOAL.REARM, 0, hulls(0), 0, Fz), GOAL.REARM);

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const D = def.config.population.corps.smallFaction;
    assert.deepStrictEqual([D.enabled, D.refineYieldPermille, D.buildsPerReview, D.mineralSellIsk, D.rearmBelowPermille,
      D.rearmDonePermille], [false, 700, 2, 10, 100, 250]);
    const S = F.settings({ enabled: true, corps: corpsBase({ economy: { enabled: true } }) }).corps.smallFaction;
    assert.deepStrictEqual([S.enabled, S.hullMineralCost, S.oreSellIsk, S.stockpileAboveIsk],
      [false, FACTION_DEFAULTS.hullMineralCost, FACTION_DEFAULTS.oreSellIsk, FACTION_DEFAULTS.stockpileAboveIsk]);
    const noEcon = F.settings({ enabled: true, corps: corpsBase({ smallFaction: { enabled: true } }) }).corps;
    assert.strictEqual(noEcon.smallFaction.enabled, false);
    assert.ok(!def.warnings.some((x) => /W369|W370/.test(x)));
    const w = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[0]]: "1", [KEYS[7]]: "300", [KEYS[8]]: "200" } });
    assert.ok(w.warnings.some((x) => /\(W369\)/.test(x)), w.warnings.join(" | "));
    assert.ok(w.warnings.some((x) => /\(W370\)/.test(x)), w.warnings.join(" | "));

    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual(KEYS.filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      assert.ok(compose.includes(`${KEYS[0]}: \${${KEYS[0]}:-0}`));
      assert.deepStrictEqual(KEYS.slice(1).filter((k) => !compose.includes(`${k}: \${${k}:-}`)), []);
      const rootEnv = fs.readFileSync(path.join(path.dirname(composeFile), ".env.example"), "utf8");
      assert.deepStrictEqual(KEYS.filter((k) => !rootEnv.includes(`# ${k}=`)), []);
    }
  });

  test("SF2 review: ore refined, hulls built within buildsPerReview and minerals, surplus sold with market tax; "
    + "no creation (every unit and ISK accounted by the counters)", () => {
    const start = { isk: 1000, oreHs: 101, oreLs: 50, oreNs: 0, minerals: 30, hulls: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    const h = unitHarness(unitFaction(), [corpRow(1, start)]);
    h.svc.step(T0);
    const c = h.svc.corp(1);
    const k = h.counters;
    assert.strictEqual(c.goal, GOAL.REARM);
    assert.deepStrictEqual([n(k, "corps.econ.refineOre"), n(k, "corps.econ.refineMinerals"),
      n(k, "corps.econ.refineLoss"), n(k, "corps.econ.built"), n(k, "corps.econ.buildMinerals")], [151, 75, 76, 2, 80]);
    assert.deepStrictEqual([c.oreHs, c.oreLs, c.minerals, c.hulls[0]], [0, 0, 25, 4]);
    assert.strictEqual(n(k, "corps.econ.mineralsSold"), 0);
    const oreBefore = start.oreHs + start.oreLs + start.oreNs;
    assert.strictEqual(oreBefore, c.oreHs + c.oreLs + c.oreNs + n(k, "corps.econ.refineOre") + n(k, "corps.econ.oreSold"));
    assert.strictEqual(c.minerals, start.minerals + n(k, "corps.econ.refineMinerals") - n(k, "corps.econ.buildMinerals")
      - n(k, "corps.econ.mineralsSold"));
    assert.strictEqual(c.isk, start.isk - n(k, "corps.econ.upkeep"));

    const g = unitHarness(unitFaction({ rearmBelowPermille: 0, rearmDonePermille: 0 }),
      [corpRow(1, { ...start, isk: 0 })]);
    g.svc.step(T0);
    const gc = g.svc.corp(1);
    const gk = g.counters;
    assert.strictEqual(gc.goal, GOAL.GROW);
    assert.deepStrictEqual([n(gk, "corps.econ.built"), n(gk, "corps.econ.mineralsSold"), n(gk, "corps.econ.sale"),
      n(gk, "corps.econ.marketTax")], [0, 105, 210, 21]);
    assert.deepStrictEqual([gc.minerals, gc.isk, gc.iskEarned, gc.iskSpent], [0, 129, 210, 81]);
    assert.strictEqual(gc.isk, gc.iskEarned - gc.iskSpent);

    const p = unitHarness(unitFaction({ stockpileAboveIsk: 10, rearmBelowPermille: 0, rearmDonePermille: 0 }),
      [corpRow(1, { ...start })]);
    p.svc.step(T0);
    const pc = p.svc.corp(1);
    const pk = p.counters;
    assert.strictEqual(pc.goal, GOAL.STOCKPILE);
    const gross = 101 * 1 + 50 * 2 + 30 * 2;
    assert.deepStrictEqual([n(pk, "corps.econ.oreSold"), n(pk, "corps.econ.mineralsSold"), n(pk, "corps.econ.sale"),
      n(pk, "corps.econ.marketTax"), n(pk, "corps.econ.built")], [151, 30, gross, Math.floor(gross / 10), 0]);
    assert.deepStrictEqual([pc.oreHs, pc.oreLs, pc.minerals, pc.hulls[0]], [0, 0, 0, 2]);
    assert.strictEqual(pc.isk, 1000 + gross - Math.floor(gross / 10) - n(pk, "corps.econ.upkeep"));

    const rec = { isk: 0, iskEarned: 0, iskSpent: 0, oreHs: 0, oreLs: 0, oreNs: 0, minerals: 1000, hulls: ZERO12() };
    const counts = new Int32Array(12);
    counts[0] = 5;
    counts[1] = 9;
    const l = convert(rec, GOAL.REARM, counts, { ...h.S.corps.smallFaction, buildsPerReview: 3,
      hullMineralCost: [10, 400, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    assert.deepStrictEqual([rec.hulls[0], rec.hulls[1], rec.minerals, l.built], [1, 2, 190, 3]);
  });

  test("SF3 reship of a podded member: hull from the corporation stock, else bought with ISK, else a cheaper class "
    + "from stock or ISK, else unpaid; the review does not charge it a second time", () => {
    const pool = [MERLIN, CATALYST, VEXOR];
    const cost = [100, 300, 900, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const base = { isk: 0, hulls: ZERO12() };
    const withHull = (k, v) => {
      const hulls = ZERO12();
      hulls[k] = v;
      return hulls;
    };
    assert.deepStrictEqual(pickReshipHull({ ...base, hulls: withHull(2, 1) }, VEXOR, pool, cost),
      { typeId: VEXOR, source: "STOCK", k: 2, paid: 0 });
    assert.deepStrictEqual(pickReshipHull({ ...base, isk: 900 }, VEXOR, pool, cost),
      { typeId: VEXOR, source: "ISK", k: 2, paid: 900 });
    assert.deepStrictEqual(pickReshipHull({ isk: 400, hulls: withHull(0, 1) }, VEXOR, pool, cost),
      { typeId: MERLIN, source: "DOWNGRADE_STOCK", k: 0, paid: 0 });
    assert.deepStrictEqual(pickReshipHull({ ...base, isk: 400 }, VEXOR, pool, cost),
      { typeId: CATALYST, source: "DOWNGRADE_ISK", k: 1, paid: 300 });
    assert.deepStrictEqual(pickReshipHull({ ...base, isk: 50 }, VEXOR, pool, cost),
      { typeId: MERLIN, source: "UNPAID", k: 0, paid: 0 });
    assert.strictEqual(pickReshipHull(base, 999999, pool, cost).source, "NONE");

    const h = unitHarness(unitFaction(), [corpRow(1, { isk: 1000, hulls: withHull(2, 1) })]);
    assert.strictEqual(h.svc.reshipHull(5, VEXOR, pool), VEXOR);
    assert.strictEqual(h.svc.reshipHull(5, VEXOR, pool), VEXOR);
    assert.strictEqual(h.svc.reshipHull(5, VEXOR, pool), MERLIN);
    assert.strictEqual(h.svc.reshipHull(5, VEXOR, pool), MERLIN);
    assert.strictEqual(h.svc.reshipHull(7, VEXOR, pool), VEXOR);
    const c = h.svc.corp(1);
    assert.deepStrictEqual([c.hulls[2], c.isk, c.iskSpent], [0, 0, 1000]);
    assert.deepStrictEqual([n(h.counters, "corps.econ.reshipHull"), n(h.counters, "corps.econ.reshipIsk"),
      n(h.counters, "corps.econ.reshipDowngrade"), n(h.counters, "corps.econ.reshipUnpaid")], [1, 1000, 1, 1]);
    const ratter = { pilotId: 5, state: STATE.POD, intent: INTENT.RAT, systemId: F.sid(1), shipTypeId: VEXOR };
    h.svc.noteEvent(ratter, { intent: INTENT.RESHIP, state: STATE.DOCKED, shipTypeId: VEXOR }, false);
    const spentBefore = h.svc.corp(1).iskSpent;
    h.svc.step(T0);
    assert.strictEqual(n(h.counters, "corps.econ.reshipIsk"), 1000);
    assert.strictEqual(h.svc.corp(1).iskSpent - spentBefore, n(h.counters, "corps.econ.upkeep"));
  });

  test("SF4 flag off: corporation balance, counters and reship bit for bit with the economy alone", () => {
    const row = corpRow(1, { isk: 500, oreHs: 80, minerals: 90, hulls: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    const off = unitHarness(unitFaction({ enabled: false }), [row]);
    const ref = unitHarness(null, [row]);
    for (const h of [off, ref]) {
      h.svc.noteEvent({ pilotId: 2, state: STATE.POD, intent: INTENT.RAT, systemId: F.sid(1), shipTypeId: MERLIN },
        { intent: INTENT.RESHIP, state: STATE.DOCKED, shipTypeId: MERLIN }, false);
      assert.strictEqual(h.svc.reshipHull(2, VEXOR, [MERLIN, VEXOR]), VEXOR);
      h.svc.step(T0);
    }
    assert.deepStrictEqual(off.svc.corp(1), ref.svc.corp(1));
    assert.deepStrictEqual(off.counters, ref.counters);
    assert.deepStrictEqual(off.svc.getStatus(), ref.svc.getStatus());
    assert.strictEqual(off.svc.corp(1).hulls[0], 2);
  });

  test("SF6 mineral levy: taken before the sale in GROW without deficit and STOCKPILE, none in REARM and WAR, null "
    + "terms = no levy; a refused levy keeps the minerals with the corporation", () => {
    const Fz = { ...unitFaction({ rearmBelowPermille: 0, rearmDonePermille: 0 }), hullMineralCost: ZERO12(),
      oreSellIsk: [1, 2, 3], combatMask: null, marketTaxPermille: 100, mineralSellIsk: 2, refineYieldPermille: 500,
      buildsPerReview: 2 };
    const rec = () => ({ isk: 0, iskEarned: 0, iskSpent: 0, oreHs: 0, oreLs: 0, oreNs: 0, minerals: 1001,
      hulls: ZERO12() });
    const counts = new Int32Array(12);
    for (const goal of [GOAL.GROW, GOAL.STOCKPILE]) {
      const r = rec();
      const l = convert(r, goal, counts, Fz, { permille: 300 });
      assert.deepStrictEqual([l.mineralsLevied, l.mineralsSold, r.minerals], [300, 701, 0], `goal ${goal}`);
    }
    for (const goal of [GOAL.REARM, GOAL.WAR]) {
      const r = rec();
      assert.strictEqual(convert(r, goal, counts, Fz, { permille: 300 }).mineralsLevied, 0, `goal ${goal}`);
      assert.strictEqual(r.minerals, 1001);
    }
    const deficit = new Int32Array(12);
    deficit[0] = 4;
    const short = rec();
    const ls = convert(short, GOAL.GROW, deficit, { ...Fz, rearmDonePermille: 1000 }, { permille: 300 });
    assert.deepStrictEqual([ls.mineralsLevied, ls.mineralsSold, short.minerals], [0, 0, 1001]);
    for (const goal of [GOAL.GROW, GOAL.STOCKPILE, GOAL.REARM]) {
      const a = rec();
      const b = rec();
      assert.deepStrictEqual(convert(a, goal, counts, Fz, null), convert(b, goal, counts, Fz));
      assert.deepStrictEqual(a, b);
    }

    const start = { isk: 0, oreHs: 101, oreLs: 50, oreNs: 0, minerals: 30, hulls: ZERO12(), allianceId: 5 };
    const sent = [];
    const hook = (accept) => ({ mineralLevyTerms: () => ({ permille: 500 }),
      levyMinerals: (allianceId, corpId, qty) => { sent.push([allianceId, corpId, qty]); return accept; } });
    const ok = unitHarness(unitFaction({ rearmBelowPermille: 0, rearmDonePermille: 0 }), [corpRow(1, start)], hook(true));
    ok.svc.step(T0);
    assert.deepStrictEqual([ok.svc.corp(1).minerals, n(ok.counters, "corps.econ.mineralsLevied"),
      n(ok.counters, "corps.econ.mineralsSold")], [0, 52, 53]);
    const no = unitHarness(unitFaction({ rearmBelowPermille: 0, rearmDonePermille: 0 }), [corpRow(1, start)], hook(false));
    no.svc.step(T0);
    const c = no.svc.corp(1);
    const k = no.counters;
    assert.deepStrictEqual([c.minerals, n(k, "corps.econ.mineralsLevied"), n(k, "corps.econ.mineralsSold")], [52, 0, 53]);
    assert.strictEqual(c.minerals, start.minerals + n(k, "corps.econ.refineMinerals") - n(k, "corps.econ.buildMinerals")
      - n(k, "corps.econ.mineralsSold"));
    assert.deepStrictEqual(sent, [[5, 1, 52], [5, 1, 52]]);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("SF5 population small faction run", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("SF5 migration 141 goal columns; population run with the small faction: flush never fails, balance = "
    + "ledger, restart keeps goal and stock", async () => {
    await F.withStore(driver, async (store, reopen) => {
      assert.strictEqual(MIGRATIONS[140].name, "population-corps-goal");
      const rt = store.transaction("test.goal", (tx) => {
        const row = { ...corpRow(9), opsSystemId: 0, opsState: 0, opsSince: 0, opsProgress: 0, isk: 0, iskEarned: 0,
          iskSpent: 0, oreHs: 0, oreLs: 0, oreNs: 0, minerals: 0, hulls: ZERO12(), allianceId: 0, iskToAlliance: 0,
          goal: GOAL.STOCKPILE, goalSince: T0 };
        upsertCorpsInTx(tx, [row]);
        const back = loadAllCorps(tx)[0];
        let refused = false;
        try {
          tx.prepare("UPDATE world_npc_corps SET goal = 9 WHERE corp_id = 9").run();
        } catch (_err) {
          refused = true;
        }
        tx.prepare("DELETE FROM world_npc_corps").run();
        return { back: [back.goal, back.goalSince], refused };
      });
      assert.ok(rt.ok, JSON.stringify(rt));
      assert.deepStrictEqual(rt.value, { back: [GOAL.STOCKPILE, T0], refused: true });

      const corps = corpsBase({ targetCorps: 6, foundPerPass: 2, recruitsPerReview: 10, reviewMs: 10 * MIN,
        maxCorpsPerPass: 8, leavePermille: 50, economy: { enabled: true, upkeepIskPerMember: 2000 },
        smallFaction: { enabled: true, rearmBelowPermille: 100, rearmDonePermille: 300,
          hullMineralCost: "4000,0,0,0,0,4000,0,0,0,0,0,0" } });
      const clock = { t: T0, now() { return this.t; } };
      const make = (st) => createPopulationService({ store: st, worldSeed: SEED, clock,
        settings: F.settings({ enabled: true, size: 300, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
        listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        generateName });
      const svc = make(store);
      assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
      for (let t = T0; t <= T0 + 6 * 3600000; t += 5 * MIN) {
        clock.t = t;
        assert.strictEqual(svc.runPass(t).ok, true);
      }
      const k = svc.getStatus().counters;
      const ids = Array.from({ length: svc.corps().size() }, (_, i) => i + 1);
      svc.stop();
      const before = ids.map((id) => svc.corps().corp(id));
      assert.strictEqual(k.flushFailed || 0, 0);
      assert.ok(n(k, "corps.econ.refineOre") > 0 && n(k, "corps.econ.built") > 0, JSON.stringify(k));
      const r = store.transaction("test.read", (tx) => tx.prepare("SELECT sum(isk) AS isk, sum(isk_earned) AS e, "
        + "sum(isk_spent) AS s, min(isk) AS low, count(*) AS c FROM world_npc_corps").get());
      const db = Object.fromEntries(Object.entries(r.value).map(([key, v]) => [key, Number(v)]));
      assert.strictEqual(db.isk, db.e - db.s);
      assert.ok(db.low >= 0 && db.c === ids.length);
      const fresh = reopen();
      const again = make(fresh);
      assert.strictEqual(await again.boot(), "running");
      const pick = (c) => c && [c.corpId, c.goal, c.goalSince, c.isk, c.minerals, [...c.hulls]];
      assert.deepStrictEqual(ids.map((id) => pick(again.corps().corp(id))), before.map(pick));
      again.stop();
    });
  });
};
