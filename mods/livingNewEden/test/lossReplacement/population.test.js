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
const { CORP_STATE, FOCUS } = require("../../lib/population/corps/schema");
const { loadAllCorps, upsertCorpsInTx } = require("../../lib/population/corps/repository");
const { populationLossSettingsOf, premiumDue, END_REASON } = require("../../lib/population/corps/lossCover");
const { HULL_CLASS_NAMES, hullClassOf, isRookieHull, isLiveHull, rookieOf } =
  require("../../lib/population/data/hullPools");
const { readPoolInTx, applyPoolDeltaInTx } = require("../../lib/lossReplacement/poolRepository");
const { ALL_HULLS, MAX_ISK } = require("../../lib/lossReplacement/schema");
const rules = require("../../lib/population/rules");
const { MIGRATIONS, LATEST_SCHEMA_VERSION } = require("../../lib/persistence/migrations");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("../population/fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 7411;
const T0 = 1700000000000;
const MIN = 60000;
const MERLIN = 603;
const CATALYST = 16240;
const VEXOR = 626;
const POOL = [MERLIN, CATALYST, VEXOR];
const FLAG_ENV = ["INSURANCE_ENABLED", "NO_FREE_HULLS", "BANKRUPTCY_ENABLED"]
  .map((k) => `EVEJS_LNE_LOSS_REPLACEMENT_POPULATION_${k}`);
const INT_ENV = ["PREMIUM_PERMILLE_PER_DAY", "INSURANCE_GRACE_MS", "BANKRUPT_FLOOR_ISK", "BANKRUPT_AFTER_REVIEWS",
  "REEQUIP_PER_PASS"].map((k) => `EVEJS_LNE_LOSS_REPLACEMENT_POPULATION_${k}`);

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const unitEconomy = { enabled: true, orePerActivity: "0,0,0", iskPerActivity: "10000000,10000000,10000000",
  iskPerTrade: 0, corpTaxPermille: 100, upkeepIskPerMember: 10,
  hullIskCost: "1000000,3000000,9000000,0,0,0,0,0,0,0,0,0" };
const unitFaction = { enabled: true, refineYieldPermille: 500, buildsPerReview: 0, hullMineralCost: "0,0,0,0,0,0,0,0,0,0,0,0",
  oreSellIsk: "0,0,0", mineralSellIsk: 0, marketTaxPermille: 0, rearmBelowPermille: 0, rearmDonePermille: 0,
  stockpileAboveIsk: 1000000000000, growRecruitPermille: 1000 };

const lossConfig = (over, insurance) => ({ lossReplacement: { enabled: true,
  insurance: { premiumPermille: 100, payoutPermille: 1000, burnPermille: 200, poolCapIsk: 50000000000, ...insurance },
  population: { insuranceEnabled: false, noFreeHulls: false, bankruptcyEnabled: false, popPremiumPermillePerDay: 1000,
    insuranceGraceMs: 0, bankruptFloorIsk: 1000, bankruptAfterReviews: 3, reequipPerPass: 16, ...over } } });
const lossSettings = (over, insurance) => populationLossSettingsOf(lossConfig(over, insurance));

const corpRow = (corpId, over) => ({ corpId, name: `Faction ${corpId}`, ticker: `F${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(1), regionId: 10, profile: 0, ceoPilotId: 1, members: 6, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1, ...over });

function harness(lossCover, rows, opts = {}) {
  const S = F.settings({ enabled: true, standings: { enabled: true },
    corps: corpsBase({ economy: unitEconomy, smallFaction: { ...unitFaction, enabled: opts.faction !== false } }) });
  const base = F.fakeGraph();
  const graph = { ...base, getSystem: (id) => {
    const s = base.getSystem(id);
    return s && opts.factionId ? { ...s, factionId: opts.factionId } : s;
  } };
  const table = F.table(S, base);
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const counters = {};
  const metrics = {};
  const ledger = [];
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED, shipOf: () => MERLIN };
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
    bump: (name, k = 1) => { counters[name] = (counters[name] || 0) + k; },
    metric: (kind, name, v) => {
      if (kind === "count") metrics[name] = (metrics[name] || 0) + v;
    },
    ...(lossCover ? { lossCover, noteLedger: (row) => ledger.push(row) } : {}) });
  assert.strictEqual(svc.load(rows, T0).ok, true);
  return { svc, counters, metrics, ledger, S };
}

const n = (counters, name) => counters[name] || 0;
const earn = (h, times) => {
  for (let i = 0; i < times; i += 1) {
    h.svc.noteEvent({ pilotId: 2, state: STATE.ACTIVE, intent: INTENT.RAT, systemId: F.sid(1), shipTypeId: MERLIN },
      { state: STATE.ACTIVE, intent: INTENT.RAT }, false);
  }
};

function populationRun(store, opts) {
  const corps = corpsBase({ targetCorps: 6, foundPerPass: 2, recruitsPerReview: 10, reviewMs: 10 * MIN,
    maxCorpsPerPass: 8, leavePermille: 0, flushRowsPerSlice: opts.corpsFlushRows || 100,
    economy: { enabled: true, upkeepIskPerMember: 10, iskPerActivity: opts.iskPerActivity || "200000,400000,600000",
      hullIskCost: opts.hullIskCost || "1000000,3000000,9000000,0,0,0,0,0,0,0,0,0" },
    smallFaction: { enabled: opts.faction !== false, rearmBelowPermille: 0, rearmDonePermille: 0 } });
  const clock = { t: T0, now() { return this.t; } };
  const svc = createPopulationService({ store, worldSeed: SEED, clock,
    settings: F.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
      maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName, ...(opts.lossCover !== undefined ? { lossCover: opts.lossCover } : {}),
    ...(opts.getLossReplacement ? { getLossReplacement: opts.getLossReplacement } : {}) });
  return { svc, clock };
}

async function drive(run, passes, onPass) {
  assert.strictEqual(await run.svc.boot(), "running", JSON.stringify(run.svc.getStatus()));
  for (let i = 0; i < passes; i += 1) {
    const t = T0 + i * 5 * MIN;
    run.clock.t = t;
    for (let id = 1 + (i % 9); i % 3 === 0 && id <= 200; id += 9) {
      const p = run.svc.pilot(id);
      if (p && p.state !== "POD") run.svc.killVirtual(id, p.systemId, p.seq, t);
    }
    assert.strictEqual(run.svc.runPass(t).ok, true);
    if (onPass) onPass(i);
  }
}

function sqlOne(store, sql) {
  const r = store.transaction("test.read", (tx) => tx.prepare(sql).get());
  assert.ok(r.ok, JSON.stringify(r));
  return Object.fromEntries(Object.entries(r.value).map(([k, v]) => [k, Number(v)]));
}

function poolOf(store) {
  const r = store.transaction("test.pool", (tx) => readPoolInTx(tx, "population"));
  assert.ok(r.ok && r.value.ok, JSON.stringify(r));
  return r.value.pool || { balance: 0, premiums: 0, burned: 0, payouts: 0, unpaid: 0 };
}

function snapshotOf(svc) {
  const ships = [];
  for (let id = 1; id <= 200; id += 1) {
    const p = svc.pilot(id);
    ships.push(p ? `${p.shipTypeId}:${p.state}:${p.seq}` : "-");
  }
  const c = svc.corps();
  const corps = [];
  for (let id = 1; id <= c.size(); id += 1) {
    const r = c.corp(id);
    corps.push(r ? [r.corpId, r.isk, r.iskSpent, r.state, [...r.hulls]] : null);
  }
  return { ships, corps };
}

module.exports = ({ test, skip }) => {
  test("LRP10 flags off: population run bit for bit with the loss cover object, without it and without the small "
    + "faction path; config defaults, W388, W389, .env.example and compose", async () => {
    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const P = def.config.lossReplacement.population;
    assert.deepStrictEqual([P.insuranceEnabled, P.noFreeHulls, P.bankruptcyEnabled, P.popPremiumPermillePerDay,
      P.insuranceGraceMs, P.bankruptFloorIsk, P.bankruptAfterReviews, P.reequipPerPass],
    [false, false, false, 3, 3600000, 1000000, 24, 16]);
    assert.strictEqual(populationLossSettingsOf(def.config), null);
    assert.ok(!def.warnings.some((x) => /W388|W389/.test(x)));
    const w = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [FLAG_ENV[1]]: "1" } });
    assert.ok(w.warnings.some((x) => /\(W388\)/.test(x)), w.warnings.join(" | "));
    assert.ok(w.warnings.some((x) => /\(W389\)/.test(x)), w.warnings.join(" | "));
    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual([...FLAG_ENV, ...INT_ENV].filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      assert.deepStrictEqual(FLAG_ENV.filter((k) => !compose.includes(`${k}: \${${k}:-0}`)), []);
    }
    assert.strictEqual(isLiveHull(rookieOf(0)), false);
    assert.deepStrictEqual([rookieOf(500001), rookieOf(500002), rookieOf(500003), rookieOf(500004), rookieOf(500010)],
      [601, 588, 596, 606, 601]);

    const off = { ...lossSettings({ insuranceEnabled: true }), insuranceEnabled: false };
    const unit = [harness(null, [corpRow(1, { isk: 500 })]), harness(off, [corpRow(1, { isk: 500 })])];
    for (const h of unit) {
      assert.strictEqual(h.svc.reshipHull(2, VEXOR, POOL, T0, VEXOR), MERLIN);
      h.svc.step(T0);
    }
    assert.deepStrictEqual(unit[0].svc.corp(1), unit[1].svc.corp(1));
    assert.deepStrictEqual(unit[0].counters, unit[1].counters);

    const driver = loadDriver();
    if (!driver.ok) return;
    const all = lossSettings({ insuranceEnabled: true, noFreeHulls: true, bankruptcyEnabled: true });
    const variants = [{}, { lossCover: off }, { faction: false }, { faction: false, lossCover: all }];
    const out = [];
    for (const v of variants) {
      await F.withStore(driver, async (store) => {
        const run = populationRun(store, v);
        await drive(run, 24);
        out.push({ snap: snapshotOf(run.svc), counters: run.svc.getStatus().counters });
        run.svc.stop();
      });
    }
    assert.ok(out[0].snap.corps.length > 0 && (out[0].counters["corps.econ.reshipDowngrade"] || 0) > 0,
      JSON.stringify(out[0].counters));
    assert.deepStrictEqual(out[1], out[0]);
    assert.deepStrictEqual(out[3], out[2]);
  });

  test("LRP11 review charges the premium and sets ins_until; the payout before the purchase buys the lost hull "
    + "instead of the free cheapest one", () => {
    const LC = lossSettings({ insuranceEnabled: true, insuranceGraceMs: 5000 });
    const h = harness(LC, [corpRow(1, { isk: 10000 })]);
    const ref = harness(null, [corpRow(1, { isk: 10000 })]);
    h.svc.setPoolCommitted(50000000);
    h.svc.step(T0);
    ref.svc.step(T0);
    const counts = new Int32Array(12);
    counts[hullClassOf(MERLIN) - 1] = 6;
    const premium = premiumDue(counts, h.S.corps.economy.hullIskCost, 1000, MIN);
    assert.ok(premium > 0);
    const c = h.svc.corp(1);
    assert.deepStrictEqual([c.insUntil, c.insPremiums, c.isk], [T0 + MIN + 5000, premium, ref.svc.corp(1).isk - premium]);
    assert.deepStrictEqual(h.ledger.filter((r) => r.hull === ALL_HULLS).map((r) => [r.actor, r.regionId, r.premiums]),
      [["population", 10, premium]]);

    assert.strictEqual(ref.svc.reshipHull(5, CATALYST, POOL, T0 + 1, CATALYST), MERLIN);
    assert.strictEqual(h.svc.reshipHull(5, CATALYST, POOL, T0 + 1, CATALYST), CATALYST);
    const after = h.svc.corp(1);
    assert.deepStrictEqual([after.insPayouts, after.isk], [3000000, c.isk]);
    const row = h.ledger.find((r) => r.lost === 1);
    assert.deepStrictEqual([row.hull, row.lostIsk, row.payouts, row.replaced, row.spentIsk],
      [HULL_CLASS_NAMES[hullClassOf(CATALYST) - 1], 3000000, 3000000, 1, 3000000]);
    assert.deepStrictEqual([h.metrics["lossReplacement.population.premiums"],
      h.metrics["lossReplacement.population.payouts"]], [premium, 3000000]);
    const delta = h.svc.poolDeltaOf(h.svc.takeDirty(10));
    assert.deepStrictEqual([delta.premiums, delta.payouts, delta.unpaid], [premium, 3000000, 0]);

    const late = harness(LC, [corpRow(1, { isk: 0 })]);
    late.svc.setPoolCommitted(50000000);
    assert.strictEqual(late.svc.reshipHull(5, CATALYST, POOL, T0, CATALYST), MERLIN);
    assert.strictEqual(late.svc.corp(1).insPayouts || 0, 0);
    const dry = harness(LC, [corpRow(1, { isk: 10000 })]);
    dry.svc.step(T0);
    dry.svc.reshipHull(5, CATALYST, POOL, T0 + 1, CATALYST);
    assert.deepStrictEqual([dry.svc.corp(1).insPayouts || 0, dry.metrics["lossReplacement.population.payoutUnpaid"]],
      [0, 3000000]);
  });

  test("LRP23 Outlands blocks the population pool: no premium while blocked, an active cover pays 0 and counts "
    + "lossReplacement.blockedPayouts", () => {
    const outlands = { blocked: false };
    const LC = populationLossSettingsOf(lossConfig({ insuranceEnabled: true, insuranceGraceMs: 5000 }),
      () => ({ insuranceBlocked: () => outlands.blocked }));
    const h = harness(LC, [corpRow(1, { isk: 10000 })]);
    h.svc.setPoolCommitted(50000000);
    h.svc.step(T0);
    assert.ok(h.svc.corp(1).insUntil > T0);
    outlands.blocked = true;
    const isk = h.svc.corp(1).isk;
    h.svc.reshipHull(5, CATALYST, POOL, T0 + 1, CATALYST);
    assert.deepStrictEqual([h.svc.corp(1).insPayouts || 0, h.metrics["lossReplacement.population.payouts"] || 0,
      h.metrics["lossReplacement.blockedPayouts"]], [0, 0, 1]);
    assert.ok(h.svc.corp(1).isk <= isk);
    assert.strictEqual(h.svc.poolDeltaOf(h.svc.takeDirty(10)).payouts, 0);
    const shut = harness(LC, [corpRow(1, { isk: 10000 })]);
    shut.svc.step(T0);
    assert.deepStrictEqual([shut.svc.corp(1).insUntil || 0, shut.metrics["lossReplacement.population.premiums"] || 0],
      [0, 0]);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("LRP12 LRP13 LRP14 population loss cover on SQLite", `no SQLite driver: ${driver.detail}`);
  } else {
    test("LRP12 partial corp flush and a failed flush: pool balance never below zero, pool totals equal the corp "
      + "columns after every pass, the failed delta stays in memory; migration 148 columns", async () => {
      await F.withStore(driver, async (store, reopen) => {
        const m = MIGRATIONS.find((x) => x.version === 148);
        assert.ok(m && m.name === "population-corps-loss-cover" && LATEST_SCHEMA_VERSION >= 148);
        const rt = store.transaction("test.cols", (tx) => {
          tx.prepare("INSERT INTO world_npc_corps (corp_id, name, ticker, focus, state, home_id, region_id, profile, "
            + "ceo_pilot_id, members, seq, founded_at, next_at, low_since, ended_at, version) "
            + "VALUES (77, 'Old', 'OLD', 1, 1, 1, 1, 0, 1, 1, 0, 0, 0, 0, 0, 1)").run();
          const old = loadAllCorps(tx).find((r) => r.corpId === 77);
          upsertCorpsInTx(tx, [{ ...old, insUntil: T0, insPremiums: 5, insPayouts: 3, brokeReviews: 2,
            endReason: END_REASON.BANKRUPT }]);
          const back = loadAllCorps(tx).find((r) => r.corpId === 77);
          let refused = false;
          try {
            tx.prepare("UPDATE world_npc_corps SET end_reason = 9 WHERE corp_id = 77").run();
          } catch (_err) {
            refused = true;
          }
          tx.prepare("DELETE FROM world_npc_corps").run();
          return { old: [old.insUntil, old.insPremiums, old.insPayouts, old.brokeReviews, old.endReason],
            back: [back.insUntil, back.insPremiums, back.insPayouts, back.brokeReviews, back.endReason], refused };
        });
        assert.ok(rt.ok, JSON.stringify(rt));
        assert.deepStrictEqual(rt.value, { old: [0, 0, 0, 0, 0], back: [T0, 5, 3, 2, 1], refused: true });

        let failNext = false;
        let failed = 0;
        const flaky = Object.freeze({ ...store, transaction: (name, fn) => {
          if (name === "population.flush" && failNext) {
            failNext = false;
            failed += 1;
            return { ok: false, reason: "TEST_FAIL" };
          }
          return store.transaction(name, fn);
        } });
        const LC = lossSettings({ insuranceEnabled: true, insuranceGraceMs: 3600000, popPremiumPermillePerDay: 50 },
          { payoutPermille: 600 });
        const run = populationRun(flaky, { lossCover: LC, corpsFlushRows: 1 });
        const check = () => {
          const pool = poolOf(store);
          const sum = sqlOne(store, "SELECT coalesce(sum(ins_premiums), 0) AS p, coalesce(sum(ins_payouts), 0) AS q, "
            + "coalesce(sum(isk), 0) AS isk, coalesce(sum(isk_earned), 0) AS e, coalesce(sum(isk_spent), 0) AS s "
            + "FROM world_npc_corps");
          assert.ok(pool.balance >= 0);
          assert.strictEqual(pool.balance, pool.premiums - pool.burned - pool.payouts);
          assert.deepStrictEqual([sum.p, sum.q], [pool.premiums, pool.payouts]);
          assert.strictEqual(sum.isk, sum.e - sum.s);
        };
        await drive(run, 72, (i) => {
          check();
          if (i === 30) failNext = true;
        });
        const status = run.svc.corps().getStatus().lossCover;
        run.svc.stop();
        check();
        const pool = poolOf(store);
        assert.strictEqual(failed, 1);
        assert.ok(pool.premiums > 0 && pool.payouts > 0, JSON.stringify({ pool, status }));
        assert.strictEqual(run.svc.getStatus().counters.flushFailed, 1);
        const again = populationRun(reopen(), { lossCover: LC });
        assert.strictEqual(await again.svc.boot(), "running");
        assert.strictEqual(again.svc.corps().getStatus().lossCover.pool.committed, pool.balance);
        again.svc.stop();
      });
    });

    test("LRP13 noFreeHulls: an unpaid successor is the home faction rookie hull, re-equipped while docked once "
      + "the corporation earned; population run keeps rookies out of LIVE and never hands a free hull", async () => {
      const LC = lossSettings({ noFreeHulls: true });
      const h = harness(LC, [corpRow(1, { isk: 0 })], { factionId: 500003 });
      assert.strictEqual(h.svc.reshipHull(5, CATALYST, POOL, T0, CATALYST), 596);
      assert.strictEqual(h.svc.reequipHull(5, CATALYST, POOL, T0), 0);
      assert.strictEqual(h.ledger[0].rookie, 1);
      earn(h, 2);
      h.svc.step(T0);
      const isk = h.svc.corp(1).isk;
      assert.ok(isk >= 1000000 && isk < 3000000, String(isk));
      assert.strictEqual(h.svc.reequipHull(5, CATALYST, POOL, T0 + 1), MERLIN);
      assert.strictEqual(h.svc.corp(1).isk, isk - 1000000);
      assert.deepStrictEqual([n(h.counters, "corps.econ.reshipRookie"), n(h.counters, "corps.econ.reequipped"),
        h.metrics["lossReplacement.population.rookie"], h.metrics["lossReplacement.population.reequipped"]],
      [1, 1, 1, 1]);
      const fallback = harness(LC, [corpRow(1, { isk: 0 })]);
      assert.strictEqual(fallback.svc.reshipHull(5, CATALYST, POOL, T0, CATALYST), 601);

      await F.withStore(driver, async (store) => {
        const run = populationRun(store, { lossCover: LC, iskPerActivity: "1,1,1",
          hullIskCost: "900000000000,900000000000,900000000000,900000000000,900000000000,900000000000,"
            + "900000000000,900000000000,900000000000,900000000000,900000000000,900000000000" });
        const rookies = new Set();
        await drive(run, 24, () => {
          for (let id = 1; id <= 200; id += 1) {
            const p = run.svc.pilot(id);
            if (p && isRookieHull(p.shipTypeId)) rookies.add(id);
            else if (p && rookies.has(id) && p.state !== "POD") assert.fail(`pilot ${id} left the rookie hull free`);
          }
        });
        const st = run.svc.corps().getStatus().lossCover;
        assert.ok(rookies.size > 0 && st.rookie > 0, JSON.stringify(st));
        assert.strictEqual(st.reequipped, 0);
        run.svc.stop();
      });
    });

    test("LRP13b noFreeHulls: a RESHIP rolled by a rookie in space at a station system keeps the rookie hull when "
      + "the corporation cannot pay", async () => {
      const LC = lossSettings({ noFreeHulls: true });
      const original = rules.rollIntent;
      let forced = 0;
      rules.rollIntent = (p, table, S, rng, findRoute, nowMs, opts) => {
        const sys = table.sys(p.systemId);
        if (p.state === STATE.ACTIVE && isRookieHull(p.shipTypeId) && sys !== null && sys.stations > 0) {
          forced += 1;
          return { ok: true, next: { shipTypeId: MERLIN, intent: INTENT.RESHIP, state: STATE.DOCKED, destId: 0,
            dueAt: nowMs + S.dwellMinMs } };
        }
        return original(p, table, S, rng, findRoute, nowMs, opts);
      };
      try {
        await F.withStore(driver, async (store) => {
          const run = populationRun(store, { lossCover: LC, iskPerActivity: "1,1,1",
            hullIskCost: "900000000000,900000000000,900000000000,900000000000,900000000000,900000000000,"
              + "900000000000,900000000000,900000000000,900000000000,900000000000,900000000000" });
          const rookies = new Set();
          let seen = 0;
          let left = 0;
          const watch = () => {
            for (let id = 1; id <= 200; id += 1) {
              const p = run.svc.pilot(id);
              if (p && isRookieHull(p.shipTypeId)) {
                if (!rookies.has(id)) seen += 1;
                rookies.add(id);
              } else if (p && rookies.has(id)) {
                rookies.delete(id);
                if (p.state !== "POD") left += 1;
              }
            }
          };
          await drive(run, 12, watch);
          for (let i = 1; i <= 48; i += 1) {
            run.clock.t = T0 + 12 * 5 * MIN + i * 15 * MIN;
            assert.strictEqual(run.svc.runPass(run.clock.t).ok, true);
            watch();
          }
          const counters = run.svc.getStatus().counters;
          run.svc.stop();
          assert.ok(forced > 0 && seen > 0, JSON.stringify({ forced, seen }));
          assert.strictEqual(left, n(counters, "corps.econ.reequipped"), JSON.stringify({ forced, seen, left }));
        });
      } finally {
        rules.rollIntent = original;
      }
    });

    test("LRP13c a pool overflow refusal detaches the corp insurance pool instead of stalling the population flush; "
      + "pending payouts and premiums are reverted so no ISK is created, also after a restart", async () => {
      await F.withStore(driver, async (store, reopen) => {
        const seeded = store.transaction("test.pool.seed", (tx) => applyPoolDeltaInTx(tx, "population",
          { premiums: MAX_ISK, payouts: MAX_ISK - 50000000000 }, T0, null));
        assert.ok(seeded.ok && seeded.value.ok, JSON.stringify(seeded));
        const pool0 = poolOf(store);
        const LC = lossSettings({ insuranceEnabled: true, insuranceGraceMs: 3600000, popPremiumPermillePerDay: 50 },
          { payoutPermille: 600 });
        const conserved = (db, cover, paid) => {
          const sum = sqlOne(db, "SELECT count(*) AS c, coalesce(sum(ins_premiums), 0) AS p, "
            + "coalesce(sum(ins_payouts), 0) AS q, coalesce(sum(isk), 0) AS isk, coalesce(sum(isk_earned), 0) AS e, "
            + "coalesce(sum(isk_spent), 0) AS s FROM world_npc_corps");
          const pool = poolOf(db);
          assert.ok(sum.c > 0, JSON.stringify(sum));
          assert.ok(cover[paid] > 0 && cover.poolDetached === true, JSON.stringify(cover));
          assert.deepStrictEqual(pool, pool0);
          assert.deepStrictEqual([sum.p, sum.q], [0, 0], JSON.stringify(sum));
          assert.strictEqual(sum.isk, sum.e - sum.s, JSON.stringify(sum));
        };
        let held = 0;
        let holdUntil = T0 + 12 * 5 * MIN;
        let clock = null;
        const holding = (db) => Object.freeze({ ...db, transaction: (name, fn) => {
          if (name === "population.flush" && clock !== null && clock.t < holdUntil) {
            held += 1;
            return { ok: false, reason: "TEST_HOLD" };
          }
          return db.transaction(name, fn);
        } });
        const run = populationRun(holding(store), { lossCover: LC, getLossReplacement: () => null });
        clock = run.clock;
        await drive(run, 24);
        const status = run.svc.getStatus();
        const cover = run.svc.corps().getStatus().lossCover;
        run.svc.stop();
        assert.deepStrictEqual([n(status.counters, "corps.econ.poolRefused"), n(status.counters, "corps.econ.poolDetached"),
          cover.poolDetached], [1, 1, true]);
        assert.strictEqual(n(status.counters, "flushFailed"), held + 1);
        assert.ok(n(status.counters, "corps.econ.ledgerDropped") > 0, JSON.stringify(status.counters));
        conserved(store, cover, "payouts");

        const db = reopen();
        held = 0;
        holdUntil = T0 + 36 * 5 * MIN;
        const again = populationRun(holding(db), { lossCover: LC, getLossReplacement: () => null });
        clock = again.clock;
        clock.t = T0 + 24 * 5 * MIN;
        assert.strictEqual(await again.svc.boot(), "running");
        for (let i = 24; i < 48; i += 1) {
          again.clock.t = T0 + i * 5 * MIN;
          for (let id = 1 + (i % 9); i % 3 === 0 && id <= 200; id += 9) {
            const p = again.svc.pilot(id);
            if (p && p.state !== "POD") again.svc.killVirtual(id, p.systemId, p.seq, again.clock.t);
          }
          assert.strictEqual(again.svc.runPass(again.clock.t).ok, true);
        }
        const cover2 = again.svc.corps().getStatus().lossCover;
        again.svc.stop();
        conserved(db, cover2, "premiums");
      });
    });

    test("LRP14 bankruptcy after N broke reviews: DISSOLVED, end_reason BANKRUPT, ledger row; the counter resets "
      + "once the balance recovers", () => {
      const LC = lossSettings({ bankruptcyEnabled: true, bankruptAfterReviews: 3, bankruptFloorIsk: 1000 });
      const h = harness(LC, [corpRow(1, { isk: 0 })]);
      h.svc.step(T0);
      h.svc.step(T0 + MIN);
      assert.deepStrictEqual([h.svc.corp(1).state, h.svc.corp(1).brokeReviews], [CORP_STATE.ACTIVE, 2]);
      h.svc.step(T0 + 2 * MIN);
      const c = h.svc.corp(1);
      assert.deepStrictEqual([c.state, c.endReason, n(h.counters, "corps.dissolvedBankrupt")],
        [CORP_STATE.DISSOLVED, END_REASON.BANKRUPT, 1]);
      assert.deepStrictEqual(h.ledger.filter((r) => r.bankrupt === 1).map((r) => [r.hull, r.regionId]),
        [[ALL_HULLS, 10]]);

      const r = harness(LC, [corpRow(1, { isk: 0 })]);
      r.svc.step(T0);
      r.svc.step(T0 + MIN);
      earn(r, 1);
      r.svc.step(T0 + 2 * MIN);
      assert.deepStrictEqual([r.svc.corp(1).state, r.svc.corp(1).brokeReviews], [CORP_STATE.ACTIVE, 0]);
      const off = harness(null, [corpRow(1, { isk: 0 })]);
      for (let i = 0; i < 4; i += 1) off.svc.step(T0 + i * MIN);
      assert.strictEqual(off.svc.corp(1).state, CORP_STATE.ACTIVE);
    });
  }
};
