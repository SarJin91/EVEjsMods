"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../../config");
const { createJournal } = require("../../lib/persistence/journal");
const { startTreasury } = require("../../lib/economy/treasury");
const { createRng } = require("../../lib/util/rng");
const { REF_PRICE_MILLI } = require("../../lib/economy/data/mineralRefPrices");
const { matchTrades } = require("../../lib/economy/materials/tradeMatch");
const { planRun, runLossOf, createTradeRunBook } = require("../../lib/freeCorps/tradeRuns");
const { advanceVenture } = require("../../lib/freeCorps/ventures");
const { createTradeRunPass } = require("../../lib/freeCorps/tradeRunPass");
const { bfs } = require("../../lib/strategy/ai/bfs");
const { startFreeCorps } = require("../../lib/freeCorps");
const { createFreeCorpVentureRepository } = require("../../lib/freeCorps/ventureRepository");
const { harness: H } = require("../battle/settlement.test");
const { harness: L } = require("../economy/logistics.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const { S, FACTION_A, FACTION_B } = H;
const SELLER = FACTION_A;
const BUYER = FACTION_B;
const MINERAL = "mineral/type:34";
const STOCK = 30000;
const T0 = 1800000000000;
const TREASURY_CFG = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_TREASURY_ENABLED: "1" } }).config;
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const PARAMS = Object.freeze({ maxJumps: 15, marginPermille: 150, premiumMaxPermille: 300, cargoUnitsPerPilot: 10000,
  surplusDays: 14, prices: REF_PRICE_MILLI });

function marketOf(buyer, seller, status = "CRITICAL") {
  return { shortages: [{ factionId: buyer, itemKey: "type:34", status, stock: 0, usePerDay: 100,
    stations: [{ stationId: "st-buy", systemId: S.N0, jumps: 3, secClass: "nullsec" }] }],
  surpluses: [{ factionId: seller, itemKey: "type:34", status: "SURPLUS", stock: STOCK, usePerDay: 10,
    stations: [{ stationId: "st-sell", systemId: S.N5, jumps: 1, secClass: "nullsec", stock: STOCK }] }] };
}

function plan(seq, buyer = BUYER, seller = SELLER) {
  const m = marketOf(buyer, seller);
  return planRun({ corp: { corp_id: 1, isk: 500000 }, venture: { venture_id: `fcv:1:${seq}`, crew: 2 },
    shortages: m.shortages, surpluses: m.surpluses, routeRisk: () => ({ ok: true, riskPermille: 200, jumps: 4 }),
    params: PARAMS, rng: createRng(seq) });
}

async function scene(opened, shared, fundBuyer = true) {
  const holder = { treasury: null };
  const env = await L.boot(opened, shared, true, {}, { getTreasury: () => holder.treasury });
  const journal = createJournal({ clock: shared.clock, maxPayloadBytes: 16384, maxRows: 500 });
  const t = startTreasury({ config: TREASURY_CFG, persistence: { ok: true, store: env.store, journal },
    clock: shared.clock, getTrade: () => null });
  assert.ok(t.ok, JSON.stringify(t));
  holder.treasury = t.treasury;
  const t0 = shared.clock.now();
  L.addStation(env, "st-sell", S.N5, t0, SELLER);
  L.addStation(env, "st-buy", S.N0, t0, BUYER);
  L.putStock(env, "st-sell", [{ itemKind: "mineral", itemKey: "type:34", delta: STOCK }], "test:stock:sell", t0);
  env.tx((db) => {
    for (const f of [SELLER, BUYER]) {
      assert.ok(t.treasury.seedAllianceInTx(db, f, t0).ok);
      if (f === BUYER && !fundBuyer) {
        const bal = t.treasury.readMarketAccountInDb(db, f, t0).balanceIsk;
        if (bal > 0) {
          const d = t.treasury.settleMarketInTx(db, { factionId: f, salesIsk: 0, buysIsk: bal, at: t0 }, "test:drain");
          assert.ok(d.ok, JSON.stringify(d));
        }
        continue;
      }
      const c = t.treasury.creditIncomeInTx(db, { factionId: f, isk: 1000000, at: t0 }, `test:income:${f}`);
      assert.ok(c.ok, JSON.stringify(c));
    }
  });
  const book = createTradeRunBook({ getStations: () => env.stations, getTreasury: () => t.treasury,
    refundToSource: true });
  const balance = (f) => env.tx((db) => t.treasury.readMarketAccountInDb(db, f, shared.clock.now())).balanceIsk;
  const runOf = (ventureId) => env.tx((db) => book.getByVentureInTx(db, ventureId)).run;
  const sell = (ventureId) => {
    const r = runOf(ventureId);
    return env.tx((db) => book.sellInTx(db, r, shared.clock.now()));
  };
  const lose = (ventureId) => {
    const r = runOf(ventureId);
    return env.tx((db) => book.loseInTx(db, r, shared.clock.now()));
  };
  return { env, book, balance, runOf, sell, lose, treasury: t.treasury, now: () => shared.clock.now() };
}

const units = (stock) => stock[MINERAL] || 0;

function offConfig(env = {}) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_FREE_CORPS_ENABLED: "1",
    EVEJS_LNE_VIRTUALCORPS_ENABLED: "1", ...env } });
  assert.deepStrictEqual(r.errors, []);
  const c = r.config;
  assert.strictEqual(c.materials.runs.enabled, false);
  return { ...c, freeCorps: { ...c.freeCorps, targetCorps: 0, ventures: { ...c.freeCorps.ventures, enabled: true } } };
}

function bootFreeCorps(s, shared, opened, getStations = () => s.env.stations, env = {}) {
  const linked = { ok: true, state: "LINKED", corporationId: 98000001, ceoCharacterId: 91000001,
    characterIds: [91000001, 91000002, 91000003, 91000004, 91000005], refusedMemberCount: 0 };
  const vc = { ensureOwnerIdentity: () => ({ ok: true, queued: true }),
    getOwnerIdentity: (_kind, id) => (id === 1 ? linked : { ok: true, state: "PENDING" }),
    countOwnerCharacters: () => ({ ok: true, ready: true, total: 0, byKind: { capsuleer: 0, civilian: 0, free: 0 } }) };
  const lines = [];
  const r = startFreeCorps({ config: offConfig(env), clock: shared.clock, logger: { log: (l) => lines.push(l) },
    telemetry: null, views: null,
    persistence: { store: opened.store, journal: createJournal({ clock: shared.clock, maxPayloadBytes: 16384,
      maxRows: 500 }), worldSeed: opened.worldSeed },
    getGraph: () => ({ ok: true, graph: shared.graph }), getVirtualCorps: () => vc, getGovernor: () => null,
    listStations: () => ({ ok: true, stations: [] }), bloodlinesOf: () => [1, 2], raceSourceFactionIds: [500001],
    excludedRegionIds: [], reservedNames: () => ({ names: new Set(), tickers: new Set() }),
    setTimer: () => ({ cancel() {}, hasRef: () => false }), nowMs: () => 0, bfs,
    getStations, getTreasury: () => s.treasury });
  assert.ok(r.ok, JSON.stringify(r));
  return { fc: r.freeCorps, lines };
}

function seedHauler(s, now, isk) {
  s.env.tx((db) => {
    db.prepare("INSERT INTO world_free_corps (corp_id, archetype, state, open, name, ticker, sec_band, "
      + "home_system_id, home_station_id, home_station_corp_id, race_faction_id, members_target, corporation_id, isk, "
      + "struggle_count, seed, name_attempt, venture_seq, next_at, founded_at, updated_at, version) VALUES (1, "
      + "'hauler', 'ACTIVE', 1, 'Corp 1', 'TC1', 'nullsec', ?, 60000001, 1000100, 500001, 5, 98000001, ?, 0, 777, 0, "
      + "1, ?, ?, ?, 1)").run(S.N0, isk, now, now - 1000, now - 1000);
    const w = createFreeCorpVentureRepository().insertInTx(db, { venture_id: "fcv:1:1", corp_id: 1, seq: 1,
      kind: "HAUL", state: "RETURNING", open: 1, home_system_id: S.N0, system_id: S.N0, target_system_id: S.N0,
      target_station_id: null, sec_band: "nullsec", jumps: 1, crew: 2, crew_lost: 0, step: 3, travel_steps: 1,
      work_steps: 2, steps_total: 4, holds: 0, yield_isk: 5000, cost_isk: 0, started_at: now - 1000,
      step_due_at: now, updated_at: now - 1000, ended_at: null, end_reason: null, version: 1 }, now - 1000);
    assert.ok(w.ok, JSON.stringify(w));
  });
}

function haulRow(state, step) {
  return { venture_id: "fcv:1:7", corp_id: 1, seq: 7, kind: "HAUL", state, open: 1, home_system_id: 30000001,
    system_id: 30000002, target_system_id: 30000002, target_station_id: null, sec_band: "lowsec", jumps: 2, crew: 4,
    crew_lost: 0, step, travel_steps: 1, work_steps: 3, steps_total: 5, holds: 0, yield_isk: 0, cost_isk: 0,
    started_at: T0, step_due_at: T0, updated_at: T0, ended_at: null, end_reason: null, version: 1 };
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("trade run bought then delivered: goods conserved, both treasuries settled once",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const s = await scene(reopen(), shared);
      const m = marketOf(BUYER, SELLER);
      const glue = createTradeRunPass({ book: s.book, getStations: () => s.env.stations, bfs,
        getMaterials: () => ({ listShortages: () => ({ ok: true, rows: m.shortages }),
          listSurpluses: () => ({ ok: true, rows: m.surpluses }) }),
        getHubs: () => ({ routeRisk: () => ({ ok: true, riskPermille: 100, jumps: 4 }) }),
        ventures: { jumpsPerStep: 2 },
        settings: { ...PARAMS, startEnabled: true, maxOpen: 4, maxStartsPerPass: 1, lossRiskScalePermille: 1000,
          maxStations: 4, maxBfsSystems: 5000, memoMax: 8 } });
      const corp = { corp_id: 1, archetype: "hauler", home_system_id: S.N0, seed: 99 };
      const venture = { venture_id: "fcv:1:1", seq: 1, kind: "HAUL", crew: 2, home_system_id: S.N0, work_steps: 2,
        sec_band: "nullsec", state: "TRAVEL" };
      const [sell0, buy0] = [s.balance(SELLER), s.balance(BUYER)];
      const tallies = [];
      const logs = [];
      const started = s.env.tx((db) => glue.begin(db, { now: s.now(), graph: shared.graph,
        tally: (n) => tallies.push(n), logs }).start(corp, { isk: 500000 }, venture));
      assert.ok(started && started.row.target_system_id === S.N0, JSON.stringify({ started, tallies }));
      const run = s.runOf("fcv:1:1");
      assert.ok(run.quantity > 0 && run.sellIskQuote > run.buyIsk && run.buyIsk === started.buyIsk,
        JSON.stringify(run));
      assert.deepStrictEqual(logs, [`trade run ${run.runId} type:34 x${run.quantity} ${SELLER}->${BUYER} BOUGHT`]);
      const again = s.env.tx((db) => s.book.buyInTx(db, { ...plan(1).run, quantity: run.quantity }, s.now()));
      assert.deepStrictEqual([again.ok, again.duplicate], [true, true]);
      assert.strictEqual(units(L.stockOf(s.env, "st-sell")), STOCK - run.quantity);
      assert.strictEqual(s.balance(SELLER), sell0 + run.buyIsk, "seller paid once");
      const d = s.env.tx((db) => glue.begin(db, { now: s.now(), graph: shared.graph, tally: () => {}, logs })
        .close(venture, "DONE"));
      assert.deepStrictEqual(d, { state: "DELIVERED", earnedIsk: run.sellIskQuote, lostIsk: 0, buyIsk: run.buyIsk });
      const d2 = s.sell(run.ventureId);
      assert.deepStrictEqual([d2.ok, d2.duplicate], [true, true]);
      assert.deepStrictEqual([units(L.stockOf(s.env, "st-sell")), units(L.stockOf(s.env, "st-buy"))],
        [STOCK - run.quantity, run.quantity]);
      assert.deepStrictEqual([s.balance(SELLER), s.balance(BUYER)], [sell0 + run.buyIsk, buy0 - run.sellIskQuote]);
      assert.strictEqual(s.runOf(run.ventureId).state, "DELIVERED");
      s.env.logistics.stop("test");
    }));

  needsDriver("trade run lost: goods vanish, the corp loses the cost, the buyer does not pay",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const s = await scene(reopen(), shared);
      const run = plan(2).run;
      const buy0 = s.balance(BUYER);
      assert.ok(s.env.tx((db) => s.book.buyInTx(db, run, s.now())).ok);
      const l = s.lose(run.ventureId);
      assert.deepStrictEqual([l.ok, l.state, l.lostIsk], [true, "LOST", run.buyIsk], JSON.stringify(l));
      const l2 = s.sell(run.ventureId);
      assert.deepStrictEqual([l2.ok, l2.duplicate], [true, true], "a lost run never delivers");
      assert.deepStrictEqual([units(L.stockOf(s.env, "st-sell")), units(L.stockOf(s.env, "st-buy"))],
        [STOCK - run.quantity, 0]);
      assert.strictEqual(s.balance(BUYER), buy0);
      assert.strictEqual(runLossOf(run, { ok: true, riskPermille: 1000 }, 1000), true);
      assert.strictEqual(runLossOf(run, { ok: true, riskPermille: 0 }, 1000), false);
      assert.strictEqual(runLossOf(run, { ok: false, reason: "HUBS_OFF" }, 1000), null);
      s.env.logistics.stop("test");
    }));

  test("empire surplus to a pirate shortage: faction trade refuses the hostile pair, a free corp run takes it", () => {
    const EMPIRE = 500001;
    const PIRATE = 500010;
    const m = marketOf(PIRATE, EMPIRE);
    const match = (hostile) => matchTrades({ buyerId: PIRATE, shortages: m.shortages, destStationId: "st-buy",
      budgetIsk: 1e9, sellers: [{ factionId: EMPIRE, itemKey: "type:34", status: "SURPLUS", stock: STOCK,
        usePerDay: 10, stationId: "st-sell", stationStock: STOCK, jumps: 1, hostile }],
      open: { buyerCount: 0, sellerCounts: {}, pairs: [] },
      params: { surplusDays: 14, windowDays: 7, minLotUnits: 1, lotCapUnits: 100000, maxOpenPerFaction: 2,
        maxJumps: 15, premiumMaxPermille: 300 }, prices: REF_PRICE_MILLI });
    const refused = match(true);
    assert.deepStrictEqual([refused.ok, refused.match, refused.reason], [true, null, "NO_SELLER"],
      JSON.stringify(refused));
    assert.ok(match(false).match, "the same pair matches when not hostile");
    const p = plan(3, PIRATE, EMPIRE);
    assert.ok(p.ok, JSON.stringify(p));
    assert.deepStrictEqual([p.run.buyFactionId, p.run.sellFactionId, p.run.buyStationId, p.run.sellStationId],
      [EMPIRE, PIRATE, "st-sell", "st-buy"]);
  });

  needsDriver("buyer without balance at delivery: run refunded, goods back at the seller station, no ISK paid",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const s = await scene(reopen(), shared, false);
      const run = plan(4).run;
      assert.ok(s.balance(BUYER) < run.sellIskQuote, "buyer cannot pay");
      assert.ok(s.env.tx((db) => s.book.buyInTx(db, run, s.now())).ok);
      const sell1 = s.balance(SELLER);
      const r = s.sell(run.ventureId);
      assert.deepStrictEqual([r.ok, r.state, r.refundStationId, r.lostIsk], [true, "REFUNDED", "st-sell", run.buyIsk],
        JSON.stringify(r));
      assert.deepStrictEqual([units(L.stockOf(s.env, "st-sell")), units(L.stockOf(s.env, "st-buy"))], [STOCK, 0]);
      assert.strictEqual(s.balance(SELLER), sell1, "the seller keeps the sale");
      assert.strictEqual(s.runOf(run.ventureId).state, "REFUNDED");
      s.env.logistics.stop("test");
    }));

  test("runs off: HAUL ventures step exactly as before, the loss hook alone decides when present", () => {
    assert.strictEqual(DEFAULTS.materials.runs.enabled, false);
    const P = { ...DEFAULTS.freeCorps, ventures: { ...DEFAULTS.freeCorps.ventures, enabled: true } };
    const corp = { corp_id: 1, seed: 4242, isk: 1000000, recover_crew: 0, recover_until: null };
    const env = { now: T0, isObserved: () => false };
    for (const [state, step] of [["TRAVEL", 0], ["WORKING", 1], ["WORKING", 2], ["RETURNING", 4]]) {
      const plain = advanceVenture(corp, haulRow(state, step), env, P);
      const hooked = advanceVenture(corp, haulRow(state, step), { ...env, tradeRunLoss: () => null }, P);
      assert.deepStrictEqual(hooked, plain, `${state}:${step}`);
    }
    const lost = advanceVenture(corp, haulRow("WORKING", 1), { ...env, tradeRunLoss: () => true }, P);
    assert.strictEqual(lost.closed, "LOST");
    const kept = advanceVenture(corp, haulRow("WORKING", 1), { ...env, tradeRunLoss: () => false }, P);
    assert.notStrictEqual(kept.closed, "LOST");
  });

  needsDriver("runs off: an open run still closes when its venture ends, the margin replaces the haul income",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const opened = reopen();
      const s = await scene(opened, shared);
      const run = plan(1).run;
      assert.ok(s.env.tx((db) => s.book.buyInTx(db, run, s.now())).ok);
      const isk0 = 400000;
      seedHauler(s, s.now(), isk0);
      const fcs = bootFreeCorps(s, shared, opened);
      const r = fcs.fc.runPassNow();
      assert.deepStrictEqual(r, { ok: true, ran: true }, JSON.stringify(fcs.fc.getStatus().lastError));
      assert.strictEqual(s.runOf(run.ventureId).state, "DELIVERED", fcs.lines.join("\n"));
      assert.strictEqual(units(L.stockOf(s.env, "st-buy")), run.quantity);
      const corp = s.env.tx((db) => db.prepare("SELECT isk, isk_earned FROM world_free_corps WHERE corp_id = 1").get());
      assert.deepStrictEqual([Number(corp.isk), Number(corp.isk_earned)],
        [isk0 + run.sellIskQuote, run.sellIskQuote - run.buyIsk]);
      assert.strictEqual(fcs.fc.getStatus().counters.tradeRunDelivered, 1);
      assert.ok(fcs.lines.includes(`freeCorps: trade run ${run.runId} type:34 x${run.quantity} ${SELLER}->${BUYER} `
        + "DELIVERED"), fcs.lines.join("\n"));
      fcs.fc.stop();
      s.env.logistics.stop("test");
    }));

  needsDriver("stations pending at the last step: the run stays open, a later pass with stations ready delivers it",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const opened = reopen();
      const s = await scene(opened, shared);
      const run = plan(1).run;
      assert.ok(s.env.tx((db) => s.book.buyInTx(db, run, s.now())).ok);
      const isk0 = 400000;
      seedHauler(s, s.now(), isk0);
      let ready = false;
      const fcs = bootFreeCorps(s, shared, opened,
        () => (ready ? s.env.stations : { ...s.env.stations, getMode: () => "pending" }));
      const corpOf = () => s.env.tx((db) => db.prepare("SELECT isk, isk_earned FROM world_free_corps "
        + "WHERE corp_id = 1").get());
      assert.deepStrictEqual(fcs.fc.runPassNow(), { ok: true, ran: true },
        JSON.stringify(fcs.fc.getStatus().lastError));
      const venture = s.env.tx((db) => db.prepare("SELECT state, open FROM world_free_corp_ventures "
        + "WHERE venture_id = 'fcv:1:1'").get());
      assert.deepStrictEqual([venture.state, Number(venture.open)], ["DONE", 0]);
      assert.strictEqual(s.runOf(run.ventureId).state, "BOUGHT", fcs.lines.join("\n"));
      assert.strictEqual(units(L.stockOf(s.env, "st-buy")), 0);
      assert.deepStrictEqual([Number(corpOf().isk), Number(corpOf().isk_earned)], [isk0, 0], "no income without goods");
      assert.strictEqual(fcs.fc.getStatus().counters.tradeRunDeferred, 1);
      ready = true;
      assert.deepStrictEqual(fcs.fc.runPassNow(), { ok: true, ran: true },
        JSON.stringify(fcs.fc.getStatus().lastError));
      assert.strictEqual(s.runOf(run.ventureId).state, "DELIVERED", fcs.lines.join("\n"));
      assert.deepStrictEqual([units(L.stockOf(s.env, "st-sell")), units(L.stockOf(s.env, "st-buy"))],
        [STOCK - run.quantity, run.quantity]);
      assert.deepStrictEqual([Number(corpOf().isk), Number(corpOf().isk_earned)],
        [isk0 + run.sellIskQuote, run.sellIskQuote - run.buyIsk]);
      assert.deepStrictEqual([fcs.fc.getStatus().counters.tradeRunSwept, fcs.fc.getStatus().counters.tradeRunDelivered],
        [1, 1]);
      assert.deepStrictEqual(fcs.fc.runPassNow(), { ok: true, ran: true });
      assert.strictEqual(fcs.fc.getStatus().counters.tradeRunSwept, 1, "a delivered run is not swept again");
      fcs.fc.stop();
      s.env.logistics.stop("test");
    }));

  needsDriver("open run whose corp no longer exists: the sweep returns the goods to the seller station",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const opened = reopen();
      const s = await scene(opened, shared);
      const run = plan(1).run;
      assert.ok(s.env.tx((db) => s.book.buyInTx(db, run, s.now())).ok);
      const fcs = bootFreeCorps(s, shared, opened);
      assert.deepStrictEqual(fcs.fc.runPassNow(), { ok: true, ran: true },
        JSON.stringify(fcs.fc.getStatus().lastError));
      assert.deepStrictEqual([s.runOf(run.ventureId).state, s.runOf(run.ventureId).endReason],
        ["REFUNDED", "CORP_GONE"], fcs.lines.join("\n"));
      assert.deepStrictEqual([units(L.stockOf(s.env, "st-sell")), units(L.stockOf(s.env, "st-buy"))], [STOCK, 0]);
      const c = fcs.fc.getStatus().counters;
      assert.deepStrictEqual([c.tradeRunSweptNoCorp, c.tradeRunCloseFailed], [1, 0]);
      fcs.fc.stop();
      s.env.logistics.stop("test");
    }));

  needsDriver("run hauler killed in space: the corp takes a full venture loss once, later signals are duplicates",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const opened = reopen();
      const s = await scene(opened, shared);
      const run = plan(1).run;
      assert.ok(s.env.tx((db) => s.book.buyInTx(db, run, s.now())).ok);
      const fcs = bootFreeCorps(s, shared, opened, undefined, { EVEJS_LNE_MATERIALS_RUNS_LIVE_ENABLED: "1" });
      const at = s.now();
      const early = fcs.fc.loseTradeRunLive({ runId: run.runId, ventureId: run.ventureId, at });
      assert.deepStrictEqual(early, { ok: false, reason: "VENTURE_CLOSED" });
      assert.strictEqual(s.runOf(run.ventureId).state, "BOUGHT", "a refused kill changes nothing");
      const isk0 = 400000;
      seedHauler(s, s.now(), isk0);
      const k = fcs.fc.loseTradeRunLive({ runId: run.runId, ventureId: run.ventureId, at });
      assert.deepStrictEqual(k, { ok: true, duplicate: false, state: "LOST", runId: run.runId });
      assert.deepStrictEqual([s.runOf(run.ventureId).state, s.runOf(run.ventureId).endReason], ["LOST", "KILLED"]);
      const ventureOf = () => s.env.tx((db) => db.prepare("SELECT state, open, end_reason, crew_lost, cost_isk "
        + "FROM world_free_corp_ventures WHERE venture_id = ?").get(run.ventureId));
      const corpOf = () => s.env.tx((db) => db.prepare("SELECT isk, isk_lost, ventures_lost, recover_crew "
        + "FROM world_free_corps WHERE corp_id = 1").get());
      assert.strictEqual(Number(ventureOf().open), 1, "the venture books the loss at its own step");
      assert.deepStrictEqual(fcs.fc.runPassNow(), { ok: true, ran: true },
        JSON.stringify(fcs.fc.getStatus().lastError));
      const v = ventureOf();
      assert.deepStrictEqual([v.state, Number(v.open), v.end_reason], ["LOST", 0, "RUN_KILLED"], fcs.lines.join("\n"));
      const shipIsk = Number(v.crew_lost) * DEFAULTS.freeCorps.ventures.shipLossIskPerPilot;
      assert.ok(Number(v.crew_lost) >= 1 && shipIsk > 0, JSON.stringify(v));
      const paid = Math.min(isk0, shipIsk);
      const c = corpOf();
      assert.deepStrictEqual([Number(c.isk), Number(c.isk_lost), Number(c.ventures_lost), Number(c.recover_crew)],
        [isk0 - paid, paid + run.buyIsk, 1, Number(v.crew_lost)]);
      const again = fcs.fc.loseTradeRunLive({ runId: run.runId, ventureId: run.ventureId, at: at + 1 });
      assert.deepStrictEqual([again.ok, again.duplicate], [true, true]);
      const roll = s.lose(run.ventureId);
      assert.deepStrictEqual([roll.ok, roll.duplicate], [true, true], "the loss roll settles nothing more");
      assert.deepStrictEqual(fcs.fc.runPassNow(), { ok: true, ran: true });
      assert.deepStrictEqual(corpOf(), c, "the loss is booked once");
      assert.strictEqual(fcs.fc.getStatus().counters.tradeRunLiveLost, 1);
      assert.deepStrictEqual(units(L.stockOf(s.env, "st-buy")), 0, "a lost run never delivers");
      fcs.fc.stop();
      s.env.logistics.stop("test");
    }));

  needsDriver("closed trade runs past retention are pruned oldest first, open runs never",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const s = await scene(reopen(), shared);
      const repo = s.book.repository;
      const t = s.now();
      const runs = [1, 2, 3, 4].map((n) => plan(n).run);
      s.env.tx((db) => {
        for (const r of runs) assert.ok(repo.insertInTx(db, r, t - 10000).ok);
        const close = (r, at) => assert.ok(repo.transitionInTx(db, { run: { ...r, state: "BOUGHT", version: 1 },
          to: "DELIVERED", at, endReason: "DELIVERED" }).ok);
        close(runs[0], t - 5000);
        close(runs[1], t - 6000);
        close(runs[2], t - 100);
      });
      const left = () => s.env.tx((db) => db.prepare("SELECT run_id FROM world_free_trade_runs ORDER BY run_id").all()
        .map((r) => r.run_id));
      const prune = (limit) => s.env.tx((db) => repo.pruneClosedInTx(db, { before: t - 1000, limit })).deleted;
      assert.strictEqual(prune(1), 1);
      assert.deepStrictEqual(left(), [runs[0], runs[2], runs[3]].map((r) => r.runId), "oldest closed run first");
      assert.strictEqual(prune(10), 1);
      assert.deepStrictEqual(left(), [runs[2], runs[3]].map((r) => r.runId));
      assert.strictEqual(prune(10), 0);
      const planText = s.env.tx((db) => db.prepare("EXPLAIN QUERY PLAN SELECT run_id FROM world_free_trade_runs "
        + "WHERE state <> 'BOUGHT' AND ended_at < ? ORDER BY ended_at, run_id LIMIT ?").all(t, 10))
        .map((r) => r.detail).join(" | ");
      assert.ok(planText.includes("world_free_trade_runs_ended"), planText);
      s.env.logistics.stop("test");
    }));
};
