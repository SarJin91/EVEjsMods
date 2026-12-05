"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { loadDriver, withStore } = require("../notices/storeHelper");
const { createManualClock } = require("../../lib/util/clock");
const { DAY_MS } = require("../../lib/lossReplacement/schema");
const { applyPoolDeltaInTx } = require("../../lib/lossReplacement/poolRepository");
const { addRowsInTx } = require("../../lib/lossReplacement/ledgerRepository");
const { startLossReplacement } = require("../../lib/lossReplacement");
const { buildLossView, LABEL_KEYS, VIEW_ID } = require("../../lib/lossReplacement/view");
const { STATE, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { CORP_STATE, FOCUS } = require("../../lib/population/corps/schema");
const { populationLossSettingsOf, END_REASON } = require("../../lib/population/corps/lossCover");
const { NEWS_EVENT } = require("../../lib/population/newsFeed");
const { KIND, newsSettingsOf } = require("../../lib/news/schema");
const { factsOfPopulationEvents } = require("../../lib/news/collect/populationCorpsFacts");
const F = require("../population/fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const TODAY = Math.floor(T0 / DAY_MS);
const MIN = 60000;
const MERLIN = 603;
const REGION_A = 10000002;
const REGION_B = 10000043;

function tx(store, fn) {
  const r = store.transaction("test", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

const row = (day, actor, over) => ({ day, actor, lost: 0, lostIsk: 0, replaced: 0, downgraded: 0, fromStock: 0,
  rookie: 0, unpaid: 0, spentIsk: 0, premiums: 0, payouts: 0, bankrupt: 0, ...over });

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

const lossSettings = (over) => populationLossSettingsOf({ lossReplacement: { enabled: true,
  insurance: { premiumPermille: 100, payoutPermille: 1000, burnPermille: 200, poolCapIsk: 50000000000 },
  population: { insuranceEnabled: false, noFreeHulls: false, bankruptcyEnabled: true, popPremiumPermillePerDay: 1000,
    insuranceGraceMs: 0, bankruptFloorIsk: 1000, bankruptAfterReviews: 2, reequipPerPass: 16, ...over } } });

function corpsHarness(lossCover) {
  const S = F.settings({ enabled: true, standings: { enabled: true }, corps: corpsBase({ economy: unitEconomy,
    smallFaction: unitFaction }) });
  const graph = F.fakeGraph();
  const table = F.table(S, graph);
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const events = [];
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED, shipOf: () => MERLIN };
  const svc = createCorpsService({ S, worldSeed: 7411, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
    bump: () => {}, metric: () => {}, onEvent: (e) => events.push(e), lossCover, noteLedger: () => {} });
  const rows = [{ corpId: 1, name: "Broke Corp", ticker: "BRK", focus: FOCUS.PVE, state: CORP_STATE.ACTIVE,
    homeId: F.sid(1), regionId: 10, profile: 0, ceoPilotId: 1, members: 6, seq: 0, foundedAt: T0 - MIN, nextAt: T0,
    lowSince: 0, endedAt: 0, version: 1, isk: 0 }];
  assert.strictEqual(svc.load(rows, T0).ok, true);
  for (let i = 0; i < 3; i += 1) svc.step(T0 + i * MIN);
  return { svc, events };
}

module.exports = ({ test, skip }) => {
  test("LRP18 view builder: day sums per actor, faucet and sink, empty days filled, truncation, module off", () => {
    const labels = Object.fromEntries(LABEL_KEYS.map((k) => [k, `L:${k}`]));
    const snapshot = { ok: true, today: TODAY,
      days: [row(TODAY, "faction", { lost: 3, lostIsk: 900, replaced: 2, spentIsk: 400 }),
        row(TODAY, "capsuleers", { lost: 1, lostIsk: 100, premiums: 50, payouts: 70 }),
        row(TODAY - 2, "population", { lost: 2, rookie: 2, bankrupt: 1, payouts: 30 })],
      daysTruncated: false,
      regions: [{ regionId: REGION_A, lost: 4, lostIsk: 1000, replaced: 2, downgraded: 0, rookie: 0, unpaid: 0,
        spentIsk: 400 }, { regionId: 0, lost: 2, lostIsk: 0, replaced: 0, downgraded: 0, rookie: 2, unpaid: 0,
        spentIsk: 0 }],
      pools: { capsuleers: { balance: 20, premiums: 50, payouts: 70, burned: 10, unpaid: 0 }, population: null },
      bankrupt: { population: { count: 1, recent: [{ corpId: 1, name: "Broke Corp", regionId: 10, endedAt: T0 }] },
        freeCorps: null } };
    const v = buildLossView(snapshot, { state: "on", labels, pageRows: 50, brokeCorps: 2, walletIncome: 5,
      regionName: (id) => (id === REGION_A ? "The Forge" : null) });
    assert.strictEqual(v.available, true);
    assert.deepStrictEqual(v.days.map((d) => [d.day, d.empty]), [[TODAY, false], [TODAY - 1, true],
      [TODAY - 2, false]]);
    const today = v.days[0];
    assert.deepStrictEqual([today.total.lost, today.total.lostIsk, today.total.replaced, today.faucet, today.sink,
      today.net], [4, 1000, 2, 70, 450, -380]);
    assert.deepStrictEqual(today.actors.map((a) => [a.actor, a.lost]), [["faction", 3], ["capsuleers", 1],
      ["population", 0]]);
    assert.deepStrictEqual(v.days[1].total.lost, 0);
    assert.deepStrictEqual(v.balance, { faucet: 100, sink: 450, net: -350, walletIncome: 5 });
    assert.deepStrictEqual(v.regions.map((r) => [r.regionId, r.name]), [[REGION_A, "The Forge"], [0, null]]);
    assert.deepStrictEqual(v.pools.map((p) => [p.pool, p.exists, p.balance]), [["capsuleers", true, 20],
      ["population", false, 0]]);
    assert.deepStrictEqual([v.bankruptcies.population.count, v.bankruptcies.freeCorps,
      v.bankruptcies.capsuleers.brokeCorps], [1, null, 2]);
    assert.strictEqual(v.labels.title, "L:title");

    const cut = buildLossView({ ...snapshot, daysTruncated: true }, { state: "on", labels, pageRows: 50 });
    assert.deepStrictEqual(cut.days.map((d) => [d.day, d.empty]), [[TODAY, false], [TODAY - 1, true]]);
    const capped = buildLossView(snapshot, { state: "on", labels, pageRows: 2 });
    assert.strictEqual(capped.days.length, 2);

    const off = buildLossView(null, { state: "off", labels });
    assert.deepStrictEqual([off.available, off.state, off.reason], [false, "off", "LOSS_REPLACEMENT_OFF"]);
    const failed = buildLossView({ ok: false, reason: "X" }, { state: "on", labels });
    assert.deepStrictEqual([failed.available, failed.state, failed.reason], [false, "error", "X"]);
  });

  test("LRP20 bankruptcy news: POP_CORP_BANKRUPT once per corp with the flag, none without; W391; fact kind", () => {
    const on = corpsHarness(lossSettings({ bankruptNewsEnabled: true }));
    assert.strictEqual(on.svc.corp(1).endReason, END_REASON.BANKRUPT);
    const news = on.events.filter((e) => e.kind === NEWS_EVENT.CORP_BANKRUPT);
    assert.deepStrictEqual(news.map((e) => [e.key, e.a]), [["pcb:1", "Broke Corp"]]);
    const off = corpsHarness(lossSettings({ bankruptNewsEnabled: false }));
    assert.strictEqual(off.svc.corp(1).endReason, END_REASON.BANKRUPT);
    assert.strictEqual(off.events.filter((e) => e.kind === NEWS_EVENT.CORP_BANKRUPT).length, 0);

    assert.strictEqual(NEWS_EVENT.CORP_BANKRUPT, KIND.POP_CORP_BANKRUPT);
    const facts = factsOfPopulationEvents(news, { kinds: [KIND.POP_CORP_BANKRUPT] });
    assert.deepStrictEqual(facts.facts.map((f) => [f.factKey, f.kind, f.systemId, f.data.factionA]),
      [["pc:pcb:1", "POP_CORP_BANKRUPT", null, "Broke Corp"]]);

    const env = { EVEJS_DATA_ROOT: os.tmpdir(), EVEJS_LNE_LOSS_REPLACEMENT_POPULATION_BANKRUPT_NEWS_ENABLED: "1" };
    const lone = config.resolveConfig({ modDir: MOD_DIR, env });
    assert.ok(lone.warnings.some((w) => w.includes("(W391)") && w.includes("news.enabled")), lone.warnings.join(" | "));
    const wired = config.resolveConfig({ modDir: MOD_DIR, env: { ...env, EVEJS_LNE_NEWS_ENABLED: "1",
      EVEJS_LNE_NEWS_POPULATION_CORPS_ENABLED: "1" } });
    assert.ok(!wired.warnings.some((w) => w.includes("(W391)")), wired.warnings.join(" | "));
    const kindsOf = (over) => {
      const c = wired.config;
      const pop = c.population;
      const cfg = { ...c, population: { ...pop, corps: { ...pop.corps, enabled: true } },
        lossReplacement: { ...c.lossReplacement, enabled: true,
          population: { ...c.lossReplacement.population, bankruptcyEnabled: true, ...over } } };
      return newsSettingsOf(cfg).settings.kinds.filter((k) => k === KIND.POP_CORP_BANKRUPT);
    };
    assert.deepStrictEqual(kindsOf({}), [KIND.POP_CORP_BANKRUPT]);
    assert.deepStrictEqual(kindsOf({ bankruptNewsEnabled: false }), []);
    assert.deepStrictEqual(kindsOf({ bankruptcyEnabled: false }), []);
    const defaults = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    const L = defaults.config.lossReplacement;
    assert.deepStrictEqual([L.population.bankruptNewsEnabled, L.view.pageRows, L.view.topRegions, L.demand.maxRows],
      [false, 50, 10, 2000]);
    assert.ok(!defaults.warnings.some((w) => w.includes("(W391)")));
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("LRP19 replacement demand and view on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("LRP19 replacementDemand filters by region and window; the view reads ledger, pools and bankruptcies", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const s = opened.store;
      tx(s, (db) => addRowsInTx(db, [
        { day: TODAY, actor: "faction", regionId: REGION_A, hull: "frigate", lost: 3, lostIsk: 300, replaced: 2,
          spentIsk: 200 },
        { day: TODAY, actor: "capsuleers", regionId: REGION_B, hull: "cruiser", lost: 1, lostIsk: 500, payouts: 100 },
        { day: TODAY - 1, actor: "faction", regionId: REGION_A, hull: "frigate", lost: 1, lostIsk: 100 },
        { day: TODAY - 20, actor: "faction", regionId: REGION_A, hull: "frigate", lost: 7, lostIsk: 700 }], T0));
      tx(s, (db) => applyPoolDeltaInTx(db, "capsuleers", { premiums: 1000, burned: 200 }, T0, null));
      const resolved = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
        EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1" } });
      assert.deepStrictEqual(resolved.errors, []);
      let def = null;
      const views = { registerView: (id, d) => {
        assert.strictEqual(id, VIEW_ID);
        def = d;
        return { ok: true, unregister() {} };
      } };
      const bankrupt = (_tx, limit) => ({ population: { count: 2, recent: [{ corpId: 9, name: "Gone", regionId: 1,
        endedAt: T0 }].slice(0, limit) }, freeCorps: { count: 0, recent: [] } });
      const started = startLossReplacement({ config: resolved.config, persistence: { ok: true, store: s }, clock,
        getGraph: () => ({ getRegionName: (id) => (id === REGION_A ? "The Forge" : null) }), views,
        readBankruptcies: bankrupt, setTimer: () => ({ cancel() {}, hasRef: () => false }) });
      assert.strictEqual(started.ok, true, JSON.stringify(started));
      const lr = started.lossReplacement;

      const week = lr.replacementDemand({ sinceDays: 7 });
      assert.strictEqual(week.ok, true, JSON.stringify(week));
      assert.deepStrictEqual(week.rows.map((r) => [r.actor, r.regionId, r.hull, r.lost, r.replaced]),
        [["capsuleers", REGION_B, "cruiser", 1, 0], ["faction", REGION_A, "frigate", 4, 2]]);
      const forge = lr.replacementDemand({ sinceDays: 7, regionId: REGION_A });
      assert.deepStrictEqual(forge.rows.map((r) => [r.actor, r.lost]), [["faction", 4]]);
      assert.strictEqual(lr.replacementDemand({ sinceDays: 30, regionId: REGION_A }).rows[0].lost, 11);
      assert.strictEqual(lr.replacementDemand({ sinceDays: 0 }).reason, "LOSS_REPLACEMENT_INVALID_INPUT");
      assert.strictEqual(lr.replacementDemand({ sinceDays: 7, regionId: -1 }).reason, "LOSS_REPLACEMENT_INVALID_INPUT");

      assert.ok(def && def.listed === true, "view registered");
      const v = def.getData();
      assert.strictEqual(v.available, true, JSON.stringify(v));
      assert.deepStrictEqual([v.days[0].day, v.days[0].total.lost, v.days[1].total.lost], [TODAY, 4, 1]);
      assert.deepStrictEqual(v.regions.map((r) => [r.regionId, r.name, r.lost]),
        [[REGION_A, "The Forge", 11], [REGION_B, null, 1]]);
      assert.deepStrictEqual(v.pools.find((p) => p.pool === "capsuleers").balance, 800);
      assert.deepStrictEqual([v.bankruptcies.population.count, v.bankruptcies.population.recent[0].name], [2, "Gone"]);
      const faction = tx(s, (db) => lr.factionTotalsInTx(db));
      assert.deepStrictEqual([faction.ok, faction.totals.lost, faction.totals.replaced], [true, 11, 2]);

      lr.stop("test");
      assert.strictEqual(lr.replacementDemand({ sinceDays: 7 }).reason, "LOSS_REPLACEMENT_OFF");
      assert.deepStrictEqual([def.getData().available, def.getData().state], [false, "off"]);
    });
  });
};
