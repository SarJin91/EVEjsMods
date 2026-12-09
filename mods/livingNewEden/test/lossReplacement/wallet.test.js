"use strict";

const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { findCompose } = require("../config/composeKeys.test");
const { loadDriver } = require("../notices/storeHelper");
const { STATE, ARCHETYPE } = require("../../lib/population/schema");
const { EARN } = require("../../lib/population/earnings");
const { createCorpsService } = require("../../lib/population/corps/service");
const { createPopulationService } = require("../../lib/population/service");
const { CORP_STATE, FOCUS } = require("../../lib/population/corps/schema");
const { populationLossSettingsOf } = require("../../lib/population/corps/lossCover");
const { SOURCE, walletIncome, walletReship, brokeFloorOf, isBroke } = require("../../lib/population/wallet");
const { readPoolInTx } = require("../../lib/lossReplacement/poolRepository");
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
const COSTS = "1000000,3000000,9000000,0,0,0,0,0,0,0,0,0";
const ENV = (k) => `EVEJS_LNE_LOSS_REPLACEMENT_POPULATION_${k}`;
const WALLET_ENV = ["WALLET_ENABLED", "PILOT_INCOME_PERMILLE", "PILOT_MINE_INCOME_PERMILLE", "PILOT_MAX_ISK"].map(ENV);
const PRICED = "100000000,300000000,900000000,100000000,100000000,100000000,100000000,100000000,100000000,100000000,"
  + "100000000,100000000";
const PRE_WALLET_DIGEST = "bd238b0c094444cda824615d8e9d057a1673180d0167ffc47f6f033284bebdea";

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const unitEconomy = { enabled: true, orePerActivity: "0,0,0", iskPerActivity: "10000000,10000000,10000000",
  iskPerTrade: 0, corpTaxPermille: 100, upkeepIskPerMember: 10, hullIskCost: COSTS };
const unitFaction = { enabled: true, refineYieldPermille: 500, buildsPerReview: 0,
  hullMineralCost: "0,0,0,0,0,0,0,0,0,0,0,0", oreSellIsk: "0,0,0", mineralSellIsk: 0, marketTaxPermille: 0,
  rearmBelowPermille: 0, rearmDonePermille: 0, stockpileAboveIsk: 1000000000000, growRecruitPermille: 1000 };

const lossSettings = (over) => populationLossSettingsOf({ lossReplacement: { enabled: true,
  insurance: { premiumPermille: 100, payoutPermille: 1000, burnPermille: 200, poolCapIsk: 50000000000 },
  population: { insuranceEnabled: false, noFreeHulls: true, bankruptcyEnabled: false, popPremiumPermillePerDay: 1000,
    insuranceGraceMs: 0, bankruptFloorIsk: 1000, bankruptAfterReviews: 3, reequipPerPass: 16, walletEnabled: true,
    pilotIncomePermille: 1000, pilotMineIncomePermille: 1000, pilotMaxIsk: 500000000, ...over } } });

const corpRow = (corpId, over) => ({ corpId, name: `Faction ${corpId}`, ticker: `F${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(1), regionId: 10, profile: 0, ceoPilotId: 1, members: 6, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1, ...over });

function harness(lossCover, rows) {
  const S = F.settings({ enabled: true, standings: { enabled: true },
    corps: corpsBase({ economy: unitEconomy, smallFaction: unitFaction }) });
  const table = F.table(S, F.fakeGraph());
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const counters = {};
  const ledger = [];
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED, shipOf: () => MERLIN };
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => F.fakeGraph(),
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
    bump: (name, k = 1) => { counters[name] = (counters[name] || 0) + k; }, metric: () => {},
    lossCover, noteLedger: (row) => ledger.push(row) });
  assert.strictEqual(svc.load(rows, T0).ok, true);
  return { svc, counters, ledger };
}

function populationRun(store, opts) {
  const corps = corpsBase({ targetCorps: opts.targetCorps || 6, foundPerPass: 2, recruitsPerReview: 10,
    reviewMs: 10 * MIN, maxCorpsPerPass: 8, leavePermille: 0, flushRowsPerSlice: 100,
    economy: { enabled: true, upkeepIskPerMember: 10, orePerActivity: "0,0,0",
      iskPerActivity: opts.iskPerActivity || "200000,400000,600000", hullIskCost: opts.hullIskCost || COSTS },
    smallFaction: { enabled: true, rearmBelowPermille: 0, rearmDonePermille: 0 } });
  const clock = { t: T0, now() { return this.t; } };
  const metrics = {};
  const telemetry = { count: (name, v) => { metrics[name] = (metrics[name] || 0) + v; }, gauge: () => {},
    observe: () => {} };
  const svc = createPopulationService({ store, worldSeed: SEED, clock, telemetry,
    settings: F.settings({ enabled: true, size: opts.size || 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
      maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName, lossCover: opts.lossCover });
  return { svc, clock, metrics, size: opts.size || 200 };
}

async function drive(run, passes, killEvery = 9, killPass = 3) {
  assert.strictEqual(await run.svc.boot(), "running", JSON.stringify(run.svc.getStatus()));
  for (let i = 0; i < passes; i += 1) {
    const t = T0 + i * 5 * MIN;
    run.clock.t = t;
    for (let id = 1 + (i % killEvery); i % killPass === 0 && id <= run.size; id += killEvery) {
      const p = run.svc.pilot(id);
      if (p && p.state !== "POD") run.svc.killVirtual(id, p.systemId, p.seq, t);
    }
    assert.strictEqual(run.svc.runPass(t).ok, true);
  }
}

function sqlOne(store, sql) {
  const r = store.transaction("test.read", (tx) => tx.prepare(sql).get());
  assert.ok(r.ok, JSON.stringify(r));
  return Object.fromEntries(Object.entries(r.value).map(([k, v]) => [k, Number(v)]));
}

function snapshotOf(svc, size) {
  const ships = [];
  for (let id = 1; id <= size; id += 1) {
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

const ECON = Object.freeze({ iskPerActivity: [10000000, 20000000, 30000000], iskPerTrade: 4000000 });

module.exports = ({ test, skip }) => {
  test("LRP15 wallet config, W390 and settings; income = earnings minus the corporation tax times "
    + "pilotIncomePermille, the whole amount without a corporation, capped at pilotMaxIsk", () => {
    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const P = def.config.lossReplacement.population;
    assert.deepStrictEqual([P.walletEnabled, P.pilotIncomePermille, P.pilotMineIncomePermille, P.pilotMaxIsk],
      [false, 1000, 1000, 500000000]);
    const mineEnv = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [WALLET_ENV[2]]: "500" } });
    assert.strictEqual(mineEnv.config.lossReplacement.population.pilotMineIncomePermille, 500);
    assert.ok(!def.warnings.some((x) => /W390/.test(x)));
    const w = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [WALLET_ENV[0]]: "1" } });
    assert.ok(w.warnings.some((x) => /\(W390\)/.test(x)), w.warnings.join(" | "));
    assert.ok(w.warnings.some((x) => /walletEnabled.*\(W389\)/.test(x)), w.warnings.join(" | "));
    const both = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [WALLET_ENV[0]]: "1", [ENV("NO_FREE_HULLS")]: "1" } });
    assert.ok(!both.warnings.some((x) => /W390/.test(x)), both.warnings.join(" | "));
    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual(WALLET_ENV.filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      assert.ok(compose.includes(`${WALLET_ENV[0]}: \${${WALLET_ENV[0]}:-0}`));
    }
    assert.strictEqual(lossSettings({ noFreeHulls: false, insuranceEnabled: true }).wallet, null);
    assert.strictEqual(lossSettings({ walletEnabled: false }).wallet, null);
    assert.strictEqual(lossSettings({ pilotMaxIsk: -1 }).wallet, null);
    assert.strictEqual(lossSettings({ pilotMineIncomePermille: 1001 }).wallet, null);
    assert.deepStrictEqual(lossSettings({ pilotIncomePermille: 500, pilotMineIncomePermille: 0 }).wallet,
      { incomePermille: 500, mineIncomePermille: 0, maxIsk: 500000000 });

    const income = (over) => walletIncome({ kind: EARN.ACTIVITY, bandIdx: 1, economy: ECON, taxPermille: 100,
      incomePermille: 1000, mine: false, mineIncomePermille: 1000, isk: 0, maxIsk: 500000000, ...over });
    assert.deepStrictEqual(income({ mine: true }), income({}));
    assert.deepStrictEqual(income({ mine: true, mineIncomePermille: 0, isk: 5 }), { isk: 5, income: 0, capped: 0 });
    assert.deepStrictEqual(income({ mineIncomePermille: 0 }), { isk: 18000000, income: 18000000, capped: 0 });
    assert.deepStrictEqual(income({ mine: true, mineIncomePermille: 500 }), { isk: 9000000, income: 9000000, capped: 0 });
    assert.deepStrictEqual(income({ mine: true, mineIncomePermille: 500, incomePermille: 500 }),
      { isk: 4500000, income: 4500000, capped: 0 });
    assert.deepStrictEqual(income({ kind: EARN.TRADE, mine: true, mineIncomePermille: 0, taxPermille: 0 }),
      { isk: 4000000, income: 4000000, capped: 0 });
    assert.deepStrictEqual(income({}), { isk: 18000000, income: 18000000, capped: 0 });
    assert.deepStrictEqual(income({ taxPermille: 0 }), { isk: 20000000, income: 20000000, capped: 0 });
    assert.deepStrictEqual(income({ incomePermille: 500, isk: 7 }), { isk: 9000007, income: 9000000, capped: 0 });
    assert.deepStrictEqual(income({ isk: 495000000 }), { isk: 500000000, income: 5000000, capped: 13000000 });
    assert.deepStrictEqual(income({ isk: 500000000 }), { isk: 500000000, income: 0, capped: 18000000 });
    assert.deepStrictEqual(income({ kind: EARN.TRADE, taxPermille: 250 }), { isk: 3000000, income: 3000000, capped: 0 });
    for (const kind of [EARN.NONE, EARN.POD]) assert.deepStrictEqual(income({ kind, isk: 5 }), { isk: 5, income: 0, capped: 0 });
    assert.strictEqual(brokeFloorOf([0, 3000000, 1000000, 0]), 1000000);
    assert.deepStrictEqual([isBroke(999999, 601, 1000000), isBroke(1000000, 601, 1000000), isBroke(0, MERLIN, 1000000),
      isBroke(0, 601, 0)], [true, false, false, false]);
  });

  test("LRP16 reship order: wallet buys the same hull, then the corporation, then a cheaper hull from the wallet, "
    + "then the rookie hull; re-equip pays from the wallet first; a corpless pilot gets no free hull", () => {
    let corpCalls = 0;
    const pick = (source, typeId) => () => {
      corpCalls += 1;
      return { typeId, source, k: 0, paid: 0 };
    };
    const rule = (wallet, corpPick) => walletReship({ wallet, wantedTypeId: VEXOR, pool: POOL,
      hullIskCost: [1000000, 3000000, 9000000], corpPick });
    assert.deepStrictEqual([rule(9000000, pick("ISK", VEXOR)).source, corpCalls], [SOURCE.WALLET, 0]);
    assert.strictEqual(rule(8999999, pick("DOWNGRADE_STOCK", CATALYST)).typeId, CATALYST);
    assert.deepStrictEqual(Object.values(rule(3500000, pick("UNPAID", MERLIN))).slice(0, 3),
      [CATALYST, 3000000, SOURCE.WALLET_DOWNGRADE]);
    assert.deepStrictEqual(Object.values(rule(999999, null)).slice(0, 3), [0, 0, SOURCE.ROOKIE]);
    assert.strictEqual(rule(0, null).source, SOURCE.ROOKIE);

    const LC = lossSettings({});
    const h = harness(LC, [corpRow(1, { isk: 9000000 })]);
    assert.deepStrictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 9000000),
      { typeId: VEXOR, walletPaid: 9000000, source: SOURCE.WALLET });
    assert.strictEqual(h.svc.corp(1).isk, 9000000, "the corporation pays nothing when the wallet covers the hull");
    const same = h.ledger.pop();
    assert.deepStrictEqual([same.regionId, same.lost, same.lostIsk, same.replaced, same.spentIsk, same.rookie],
      [10, 1, 9000000, 1, 9000000, undefined]);
    assert.deepStrictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 5000000),
      { typeId: VEXOR, walletPaid: 0, source: SOURCE.CORP });
    assert.strictEqual(h.svc.corp(1).isk, 0);
    assert.deepStrictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 5000000),
      { typeId: CATALYST, walletPaid: 3000000, source: SOURCE.WALLET_DOWNGRADE });
    const down = h.ledger.pop();
    assert.deepStrictEqual([down.downgraded, down.spentIsk, down.replaced], [1, 3000000, undefined]);
    assert.deepStrictEqual(h.svc.reshipHullWallet(2, VEXOR, POOL, T0, VEXOR, 999999),
      { typeId: 601, walletPaid: 0, source: SOURCE.ROOKIE });
    assert.strictEqual(h.ledger.pop().rookie, 1);
    assert.strictEqual(h.counters["corps.econ.reshipRookie"], 1);

    assert.deepStrictEqual(h.svc.reshipHullWallet(7, CATALYST, POOL, T0, CATALYST, 3000000),
      { typeId: CATALYST, walletPaid: 3000000, source: SOURCE.WALLET });
    assert.deepStrictEqual(h.svc.reshipHullWallet(7, CATALYST, POOL, T0, CATALYST, 1500000),
      { typeId: MERLIN, walletPaid: 1000000, source: SOURCE.WALLET_DOWNGRADE });
    assert.deepStrictEqual(h.svc.reshipHullWallet(7, CATALYST, POOL, T0, CATALYST, 0),
      { typeId: 601, walletPaid: 0, source: SOURCE.ROOKIE });

    const r = harness(LC, [corpRow(1, { isk: 3000000 })]);
    assert.deepStrictEqual(r.svc.reequipHullWallet(5, CATALYST, POOL, T0, 3000000),
      { typeId: CATALYST, walletPaid: 3000000, source: SOURCE.WALLET });
    assert.strictEqual(r.svc.corp(1).isk, 3000000);
    assert.deepStrictEqual(r.svc.reequipHullWallet(5, CATALYST, POOL, T0, 0),
      { typeId: CATALYST, walletPaid: 0, source: SOURCE.CORP });
    assert.strictEqual(r.svc.corp(1).isk, 0);
    assert.strictEqual(r.svc.reequipHullWallet(5, CATALYST, POOL, T0, 0).typeId, 0);
    assert.strictEqual(r.svc.reequipHullWallet(7, CATALYST, POOL, T0, 0).typeId, 0, "no free hull without a corp");
    assert.strictEqual(r.svc.reequipHullWallet(7, CATALYST, POOL, T0, 1000000).typeId, MERLIN);
    assert.strictEqual(r.counters["corps.econ.reequipped"], 3);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("LRP15b LRP17 population wallets on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("LRP15b walletEnabled off with noFreeHulls and rookie hulls matches the digest recorded before pilot wallets; "
    + "migration 149 adds isk with CHECK", async () => {
    const m = MIGRATIONS.find((x) => x.version === 149);
    assert.ok(m && m.name === "population-pilot-wallet" && LATEST_SCHEMA_VERSION >= 149);
    await F.withStore(driver, async (store) => {
      const run = populationRun(store, { lossCover: lossSettings({ walletEnabled: false }), hullIskCost: PRICED });
      await drive(run, 12);
      const status = run.svc.getStatus();
      assert.strictEqual(status.wallets, undefined);
      const c = status.counters;
      assert.ok(c["corps.econ.hullLost"] > 0 && c["corps.econ.reshipRookie"] > 0, JSON.stringify(c));
      const nonZero = Object.fromEntries(Object.entries(c).filter(([, v]) => v !== 0));
      const digest = crypto.createHash("sha256")
        .update(JSON.stringify({ ...snapshotOf(run.svc, 200), counters: nonZero })).digest("hex");
      assert.strictEqual(digest, PRE_WALLET_DIGEST, "population run drifted from the run recorded before pilot wallets");
      run.svc.stop();
      assert.strictEqual(sqlOne(store, "SELECT coalesce(sum(isk), 0) AS s FROM world_npc_pilots").s, 0);
      const r = store.transaction("test.check", (tx) => {
        try {
          tx.prepare("UPDATE world_npc_pilots SET isk = -1 WHERE pilot_id = 1").run();
          return false;
        } catch (_err) {
          return true;
        }
      });
      assert.strictEqual(r.value, true, "isk >= 0 CHECK");
    });
  });

  test("LRP17 ISK balance on 3 pilots and 1 corporation: wallets + corporation ISK + pool change only by activity "
    + "earnings, hull purchases, burn and upkeep; status wallets match the rows and survive a restart; mining "
    + "income follows pilotMineIncomePermille", async () => {
    const incomes = {};
    for (const mine of [1000, 0]) await F.withStore(driver, async (store, reopen) => {
      const LC = lossSettings({ insuranceEnabled: true, insuranceGraceMs: 3600000, popPremiumPermillePerDay: 50,
        pilotMineIncomePermille: mine });
      const opts = { lossCover: LC, size: 3, targetCorps: 1, iskPerActivity: "2000000,4000000,6000000",
        hullIskCost: "1000000,3000000,9000000,20000000,50000000,1000000,10000000,100000000,2000000,5000000,5000000,"
          + "5000000" };
      const run = populationRun(store, opts);
      await drive(run, 288, 5, 12);
      const status = run.svc.getStatus();
      let rowSum = 0;
      let broke = 0;
      for (let id = 1; id <= 3; id += 1) {
        const p = run.svc.pilot(id);
        rowSum += p.isk;
        if (isBroke(p.isk, p.shipTypeId, 1000000)) broke += 1;
      }
      assert.strictEqual(status.wallets.sum, rowSum);
      assert.strictEqual(status.wallets.broke, broke);
      assert.strictEqual(status.wallets.avg, Math.floor(rowSum / 3));
      run.svc.stop();
      const c = run.svc.getStatus().counters;
      const M = run.metrics;
      const wallets = sqlOne(store, "SELECT coalesce(sum(isk), 0) AS s FROM world_npc_pilots").s;
      const corp = sqlOne(store, "SELECT count(*) AS n, coalesce(sum(isk), 0) AS isk FROM world_npc_corps");
      const pool = store.transaction("test.pool", (tx) => readPoolInTx(tx, "population")).value.pool
        || { balance: 0, burned: 0 };
      const income = M["lossReplacement.population.walletIncome"] || 0;
      const spent = M["lossReplacement.population.walletSpent"] || 0;
      assert.ok(corp.n === 1 && income > 0 && spent > 0, JSON.stringify({ corp, income, spent, c }));
      assert.strictEqual(wallets, rowSum);
      assert.strictEqual(wallets, income - spent);
      const corpIncome = ["rat", "explore", "trade", "sale"].reduce((s, k) => s + (c[`corps.econ.${k}`] || 0), 0);
      const corpCosts = (c["corps.econ.upkeep"] || 0) + (c["corps.econ.reshipIsk"] || 0);
      assert.strictEqual(wallets + corp.isk + pool.balance, income + corpIncome - spent - corpCosts - pool.burned);
      const again = populationRun(reopen(), opts);
      assert.strictEqual(await again.svc.boot(), "running");
      assert.strictEqual(again.svc.getStatus().wallets.sum, wallets);
      again.svc.stop();
      incomes[mine] = income;
    });
    assert.ok(incomes[0] < incomes[1000], JSON.stringify(incomes));
  });
};
