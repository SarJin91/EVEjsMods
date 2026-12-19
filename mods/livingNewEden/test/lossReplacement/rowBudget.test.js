"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { harness: H } = require("../battle/settlement.test");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { HULL_GROUPS } = require("../../lib/fleets/schema");
const { createFleetRepository } = require("../../lib/fleets/fleetRepository");
const { createBattleRepository } = require("../../lib/battle/battleRepository");
const { createSettlement } = require("../../lib/battle/settlement");
const { hashInput } = require("../../lib/battle/contract");
const plan = require("../../lib/battle/settlementPlan");
const { membersOf, END_ROWS: HUNT_END_ROWS } = require("../../lib/playerHunt/huntRepository");
const { startPlayerHunt } = require("../../lib/playerHunt");
const { createExposureRepository, END_ROWS: EXPOSURE_END_ROWS } = require("../../lib/fleetExposure/exposureRepository");
const { startFleetExposure } = require("../../lib/fleetExposure");
const X = require("../../lib/fleetExposure/schema");
const { createFleetLedger } = require("../../lib/lossReplacement/fleetLedger");
const { fleetLedgerRowsPerChange } = require("../../lib/lossReplacement/rowBudget");
const { resolveConfig } = require("../_support/configCache");
const { rowBoundsOfConfig, rowBoundOverflow, reviewLedgerRowsOfConfig } = require("../../lib/strategy/reviewBound");
const REPLENISH_FLEET_ROWS = 2;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const { S, FACTION_A, FACTION_B } = H;
const CHAR = 90000001;
const LEDGER_ON = Object.freeze({ enabled: true, fleetLedgerEnabled: true });
const LEDGER_OFF = Object.freeze({ enabled: true, fleetLedgerEnabled: false });
const MINER_MIX = Object.freeze([{ hullGroup: "exhumer", count: 2 }, { hullGroup: "mining_barge", count: 2 },
  { hullGroup: "mining_frigate", count: 2 }]);
const BATTLE_MIX = Object.freeze(["frigate", "destroyer", "cruiser", "battlecruiser", "battleship", "logistics"]
  .map((hullGroup) => ({ hullGroup, count: 2 })));

function withLimitedStore(driver, maxRowsPerTransaction, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-lrb-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  try {
    seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    store = opened.store;
    return fn(opened);
  } finally {
    if (store) store.close("test_cleanup");
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

function mountLedger(repository, graph) {
  const ledger = createFleetLedger({ hullValues: { valueOf: () => 1000 }, getGraph: () => graph });
  const r = repository.setLossListener(ledger.onLoss);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
}

const ledgerLost = (env) => env.tx((db) => db.prepare("SELECT coalesce(sum(lost), 0) AS n, count(*) AS c "
  + "FROM world_loss_days").get());
const fleetOf = (env, id) => env.tx((db) => env.fleets.repository.getFleet(db, id)).fleet;

function heldMiner(env, repo, tag, at) {
  const created = env.fleets.createFleet({ factionId: FACTION_A, currentSystemId: S.N0, homeSystemId: S.N0,
    fleetRole: "mining", composition: MINER_MIX }, `${tag}:create`);
  assert.ok(created.ok, JSON.stringify(created));
  const fleetId = created.fleetId;
  const op = env.fleets.createOperation({ operationType: "mining", factionId: FACTION_A, originSystemId: S.N0,
    targetSystemId: S.N0, objective: "mine", dueAt: null, fleets: [{ fleetId, expectedVersion: 1 }] }, `${tag}:op`);
  assert.ok(op.ok, JSON.stringify(op));
  let f = fleetOf(env, fleetId);
  const st = env.tx((db) => env.fleets.repository.transition(db, { fleetId, expectedVersion: f.version,
    from: f.state, to: "STAGED", patch: {} }, `${tag}:stage`));
  assert.ok(st.ok, JSON.stringify(st));
  f = fleetOf(env, fleetId);
  const members = membersOf(fleetId, f.composition)
    .map((m) => ({ memberKey: m.memberKey, hullGroup: m.hullGroup, typeId: m.typeId }));
  const destroyed = MINER_MIX.map((g) => members.find((m) => m.hullGroup === g.hullGroup).memberKey);
  const claim = env.tx((db) => repo.claimInTx(db, { exposureId: X.exposureIdOf(fleetId, f.version), fleetId,
    expectedVersion: f.version, kind: "MINER", systemId: f.currentSystemId, operationId: op.operationId, at,
    characterId: CHAR, members, destroyed, crossing: null }));
  assert.ok(claim.ok, JSON.stringify(claim));
  return fleetId;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("LRB1 loss ledger rows per fleet change: 0 unless lossReplacement.enabled and fleetLedgerEnabled; "
    + "capped by fleets.maxCompositionEntries and the hull group count; flag off leaves the settlement bound", () => {
    const defaults = resolveConfig({ modDir: MOD_DIR, env: {} }).config;
    const fleets = { maxCompositionEntries: 32 };
    assert.deepStrictEqual([
      fleetLedgerRowsPerChange(defaults),
      fleetLedgerRowsPerChange({ fleets, lossReplacement: LEDGER_OFF }),
      fleetLedgerRowsPerChange({ fleets, lossReplacement: { enabled: false, fleetLedgerEnabled: true } }),
      fleetLedgerRowsPerChange({ fleets, lossReplacement: LEDGER_ON }),
      fleetLedgerRowsPerChange({ fleets: { maxCompositionEntries: 5 }, lossReplacement: LEDGER_ON }),
    ], [0, 0, 0, HULL_GROUPS.length, 5]);
    const input = { sideA: { fleets: [{ composition: BATTLE_MIX }] },
      sideB: { fleets: [{ composition: BATTLE_MIX.slice(0, 2) }, { composition: BATTLE_MIX.slice(0, 1) }] } };
    const base = plan.ROWS_PER_BATTLE + 3 * plan.ROWS_PER_FLEET + 6 + 2 + 1;
    assert.deepStrictEqual([plan.settlementRowBound(input), plan.settlementRowBound(input, 0),
      plan.settlementRowBound(input, HULL_GROUPS.length), plan.settlementRowBound(input, 4)],
    [base, base, base + 6 + 2 + 1, base + 4 + 2 + 1]);
    assert.throws(() => plan.ledgerRowsLimitOf({ ledgerRowsPerFleet: -1 }, "x"), /ledgerRowsPerFleet/);
    assert.strictEqual(plan.ledgerRowsLimitOf({}, "x"), 0);
  });

  needsDriver("LRB2 fleetExposure boot recovery with the loss ledger listener: the old page of "
    + "floor(max / END_ROWS) ends overflows the transaction (TX_ROW_LIMIT, exposures stay HELD); with "
    + "fleetLedgerEnabled the page counts the ledger rows, every exposure ends and each loss is in the ledger",
  () => withLimitedStore(driver, 60, (opened) => {
    const shared = H.sharedOf();
    const env = H.boot(opened, shared);
    const repo = createExposureRepository({ journal: env.journal, fleetRepository: env.fleets.repository,
      getTravel: () => env.fleets.travel });
    const t0 = shared.clock.now();
    const oldPage = Math.floor(60 / EXPOSURE_END_ROWS);
    const ids = [];
    for (let i = 0; i < oldPage; i += 1) ids.push(heldMiner(env, repo, `lrb2:${i}`, t0 + i));
    mountLedger(env.fleets.repository, shared.graph);
    shared.clock.set(t0 + 5000);
    const start = (lossReplacement) => {
      const r = startFleetExposure({ config: { ...H.CONFIG, fleetExposure: { enabled: false }, lossReplacement },
        persistence: { ok: true, store: env.store, journal: env.journal }, clock: shared.clock,
        getFleets: () => env.fleets, telemetry: null });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      const st = r.fleetExposure.getStatus();
      r.fleetExposure.stop();
      return st;
    };

    const off = start(LEDGER_OFF);
    assert.strictEqual(off.pageLimit, oldPage);
    assert.deepStrictEqual([off.recovered, String(off.lastError).startsWith("TX_ROW_LIMIT")], [0, true],
      JSON.stringify(off));
    assert.deepStrictEqual(ids.map((id) => fleetOf(env, id).state), ids.map(() => "MATERIALIZED"));
    assert.deepStrictEqual(ledgerLost(env), { n: 0, c: 0 });

    const on = start(LEDGER_ON);
    assert.strictEqual(on.pageLimit, Math.floor(60 / (EXPOSURE_END_ROWS + HULL_GROUPS.length)));
    assert.deepStrictEqual([on.recovered, on.recoverFailed, on.lastError], [oldPage, 0, null], JSON.stringify(on));
    assert.deepStrictEqual(ids.map((id) => [fleetOf(env, id).state, fleetOf(env, id).shipCount]),
      ids.map(() => ["STAGED", 3]));
    assert.deepStrictEqual(ledgerLost(env), { n: oldPage * MINER_MIX.length, c: MINER_MIX.length });
  }));

  needsDriver("LRB3 battle settlement at the row budget with the loss ledger listener: the limit sized without "
    + "ledger rows ends in TX_ROW_LIMIT; with ledgerRowsPerFleet the bound fits the store limit and the battle "
    + "settles with one ledger row per lost hull group; one row below the bound is refused at creation and at "
    + "settlement", () => {
    const fleetsPerSide = 2;
    const bound = (ledger) => plan.ROWS_PER_BATTLE + 2 * fleetsPerSide * (plan.ROWS_PER_FLEET + BATTLE_MIX.length
      + Math.min(BATTLE_MIX.length, ledger));
    const run = (maxRows, ledgerRowsPerFleet, opts = {}) => withLimitedStore(driver, maxRows, (opened) => {
      const shared = H.sharedOf();
      const env = H.boot(opened, shared);
      const repoLedger = opts.repoLedger === undefined ? ledgerRowsPerFleet : opts.repoLedger;
      const limits = { maxFleetsPerSide: 8, maxCompositionEntries: 32, maxShipsPerFleet: 500, maxResolutionMs: 50,
        maxInputBytes: 65536, maxResultBytes: 65536, maxListLimit: 500,
        maxSettlementRows: opts.createLimit || maxRows, ledgerRowsPerFleet: repoLedger };
      env.battles = createBattleRepository({ journal: env.journal, fleetRepository: env.fleets.repository,
        clock: shared.clock, ids: shared.ids, worldSeed: opened.worldSeed, limits });
      const settlement = createSettlement({ journal: env.journal, battleRepository: env.battles,
        fleetRepository: env.fleets.repository, travel: env.fleets.travel, getGraph: () => shared.graph,
        limits: { maxResultBytes: 65536, maxSettlementRows: opts.settleLimit || maxRows, retreatSearchMaxJumps: 5,
          retreatSearchMaxSystems: 200, retreatMaxCandidates: 3, ledgerRowsPerFleet } });
      const a = [0, 1].map((i) => H.newFleet(env, `lrb3:a${i}`, FACTION_A, BATTLE_MIX));
      const b = [0, 1].map((i) => H.newFleet(env, `lrb3:b${i}`, FACTION_B, BATTLE_MIX));
      if (opts.createOnly) {
        const side = (factionId, ids) => ({ factionId,
          fleets: ids.map((fleetId) => ({ fleetId, expectedVersion: fleetOf(env, fleetId).version })) });
        const spec = { systemId: S.N5, environment: "nullsec", objective: "destroy", resolverVersion: "internal-v1",
          maxResolutionMs: 20, garrison: null, sideA: side(FACTION_A, a), sideB: side(FACTION_B, b) };
        const made = env.store.transaction("test", (db) => env.battles.createBattle(db, spec, "lrb3:create-only"));
        return made.ok ? made.value : made;
      }
      const battle = H.battleOfFleets(env, "lrb3", a, b);
      const spec = Object.fromEntries([...a, ...b].map((id) => [id, () => ({ d: 1, e: 0 })]));
      const result = H.resultFor(battle.input, "A_WIN", spec);
      mountLedger(env.fleets.repository, shared.graph);
      const r = env.store.transaction("test", (db) => settlement.settle(db, { battleId: battle.battleId,
        inputHash: hashInput(battle.input), result, at: shared.clock.now() }, 1));
      return { r, ledger: ledgerLost(env), state: H.battleOf(env, battle.battleId).state };
    });

    const tight = run(bound(0), 0);
    assert.deepStrictEqual([tight.r.ok, tight.r.reason, tight.ledger.c], [false, "TX_ROW_LIMIT", 0],
      JSON.stringify(tight.r));
    const fits = run(bound(HULL_GROUPS.length), HULL_GROUPS.length);
    assert.strictEqual(fits.r.ok, true, JSON.stringify(fits.r));
    assert.deepStrictEqual([fits.r.value.ok, fits.r.value.outcome, fits.state], [true, "COMPLETED", "COMPLETED"],
      JSON.stringify(fits.r.value));
    assert.deepStrictEqual(fits.ledger, { n: 2 * fleetsPerSide * BATTLE_MIX.length, c: BATTLE_MIX.length });

    const under = bound(HULL_GROUPS.length) - 1;
    const created = (ledger) => run(500, ledger, { createOnly: true, createLimit: under });
    assert.deepStrictEqual([created(0).ok, created(HULL_GROUPS.length).reason],
      [true, "BATTLE_TOO_LARGE_TO_SETTLE"]);
    const late = run(500, HULL_GROUPS.length, { repoLedger: 0, settleLimit: under });
    assert.deepStrictEqual([late.r.ok, late.r.value.ok, late.r.value.reason, late.ledger.c],
      [true, false, "SETTLEMENT_TOO_LARGE", 0], JSON.stringify(late.r));
  });

  needsDriver("LRB4 playerHunt recovery pageLimit adds the ledger rows per hunt only with "
    + "lossReplacement.enabled and fleetLedgerEnabled", () => withLimitedStore(driver, 500, (opened) => {
    const clock = createManualClock(H.START_MS);
    const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
    const fleets = createFleetRepository({ journal, clock, ids: createIdGenerator({ clock, rng: createRng(7) }),
      worldSeed: opened.worldSeed, limits: { maxVirtualFleets: 50, maxCompositionEntries: 32, maxShipsPerFleet: 500,
        maxFleetsPerOperation: 16, maxJsonBytes: 4096, maxListLimit: 500 } });
    const pageOf = (lossReplacement) => {
      const config = JSON.parse(JSON.stringify(resolveConfig({ modDir: MOD_DIR,
        env: { EVEJS_LNE_PLAYER_HUNT_ENABLED: "0" } }).config));
      config.modules = { ...config.modules, fleets: { ...config.modules.fleets, enabled: true } };
      config.lossReplacement = { ...config.lossReplacement, ...lossReplacement };
      const r = startPlayerHunt({ config, persistence: { ok: true, store: opened.store, journal,
        worldSeed: opened.worldSeed }, clock, getFleets: () => ({ repository: fleets }) });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      const page = r.playerHunt.getStatus().pageLimit;
      r.playerHunt.stop();
      return [page, config.playerHunt.fleetScanMax, config.fleets.maxCompositionEntries];
    };
    const [off, scanMax, entries] = pageOf(LEDGER_OFF);
    assert.strictEqual(off, Math.min(scanMax, Math.floor(500 / HUNT_END_ROWS)));
    assert.strictEqual(pageOf({ enabled: false, fleetLedgerEnabled: true })[0], off);
    const on = pageOf(LEDGER_ON)[0];
    assert.strictEqual(on, Math.min(scanMax, Math.floor(500 / (HUNT_END_ROWS
      + Math.min(entries, HULL_GROUPS.length)))));
    assert.ok(on < off, `${on} ${off}`);
  }));

  test("LRB5 strategy review row bound: flag off leaves every bound and the overflow verdict unchanged; flag on "
    + "adds rowsPerChange x (maxReplenishPerReview + maxMergesPerReview) to the review bound only, each part only "
    + "while its step is on; W392 when the review bound passes the limit", () => {
    const base = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    const cfgOf = (lossReplacement, patch = {}) => {
      const c = JSON.parse(JSON.stringify(base.config));
      c.lossReplacement = { ...c.lossReplacement, ...lossReplacement };
      for (const [k, v] of Object.entries(patch)) c[k] = { ...c[k], ...v };
      return c;
    };
    const c0 = base.config;
    const b0 = rowBoundsOfConfig(c0);
    const limit = c0.persistence.maxRowsPerTransaction;
    for (const off of [LEDGER_OFF, { enabled: false, fleetLedgerEnabled: true }, { enabled: true }]) {
      const b = rowBoundsOfConfig(cfgOf(off));
      assert.deepStrictEqual(b, b0, JSON.stringify(off));
      assert.strictEqual(rowBoundOverflow(b, limit), rowBoundOverflow(b0, limit));
    }
    const cap = fleetLedgerRowsPerChange(cfgOf(LEDGER_ON));
    const rep = c0.logistics.maxReplenishPerReview;
    const mer = c0.strategy.maxMergesPerReview;
    assert.ok(cap > 0 && rep > 0 && mer > 0 && c0.logistics.replenishEnabled && c0.strategy.mergeEnabled);
    const on = rowBoundsOfConfig(cfgOf(LEDGER_ON));
    assert.deepStrictEqual(on, { ...b0, review: b0.review + cap * (rep + mer) });
    const deltaOf = (patch) => rowBoundsOfConfig(cfgOf(LEDGER_ON, patch)).review
      - rowBoundsOfConfig(cfgOf(LEDGER_OFF, patch)).review;
    assert.deepStrictEqual([deltaOf({ logistics: { replenishEnabled: false } }), deltaOf({ logistics: { enabled: false } }),
      deltaOf({ strategy: { mergeEnabled: false } }), deltaOf({ modules: { strategy: { enabled: false } } }),
      reviewLedgerRowsOfConfig(cfgOf(LEDGER_OFF)), reviewLedgerRowsOfConfig(cfgOf(LEDGER_ON))],
    [cap * mer, cap * mer, cap * rep, 0, 0, cap * (rep + mer)]);

    const w387 = (env) => (resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } }).warnings
      || []).filter((w) => w.includes("(W392)"));
    const ledgerEnv = { EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1", EVEJS_LNE_LOSS_REPLACEMENT_FLEET_LEDGER_ENABLED: "1" };
    assert.deepStrictEqual(w387({}), []);
    assert.deepStrictEqual(w387({ ...ledgerEnv, EVEJS_LNE_PERSISTENCE_MAX_ROWS_PER_TRANSACTION: String(on.review) }), []);
    const over = w387({ ...ledgerEnv, EVEJS_LNE_PERSISTENCE_MAX_ROWS_PER_TRANSACTION: String(on.review - 1) });
    assert.strictEqual(over.length, 1);
    assert.ok(over[0].includes(`adds ${cap * (rep + mer)} loss ledger rows`) && over[0].includes(`${on.review} rows`),
      over[0]);
  });

  needsDriver("LRB6 the REPLENISH and MERGE replenish calls of one review with the loss ledger listener: the "
    + "limit without the ledger part ends in TX_ROW_LIMIT; with the review ledger part every call commits and "
    + "each added hull group is in the ledger", () => {
    const conf = JSON.parse(JSON.stringify(resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } })
      .config));
    conf.lossReplacement = { ...conf.lossReplacement, ...LEDGER_ON };
    conf.fleets = { ...conf.fleets, maxCompositionEntries: H.CONFIG.fleets.maxCompositionEntries };
    const changes = conf.logistics.maxReplenishPerReview + conf.strategy.maxMergesPerReview;
    const extra = reviewLedgerRowsOfConfig(conf);
    assert.strictEqual(extra, changes * HULL_GROUPS.length);
    const add = HULL_GROUPS.map((hullGroup) => ({ hullGroup, count: 1 }));
    const run = (maxRows) => withLimitedStore(driver, maxRows, (opened) => {
      const shared = H.sharedOf();
      const journal = createJournal({ clock: shared.clock, maxPayloadBytes: 16384, maxRows: 500 });
      const repo = createFleetRepository({ journal, clock: shared.clock, ids: shared.ids, worldSeed: opened.worldSeed,
        limits: { maxVirtualFleets: 50, maxCompositionEntries: 32, maxShipsPerFleet: 500, maxFleetsPerOperation: 16,
          maxJsonBytes: 4096, maxListLimit: 500 } });
      const tx = (fn) => {
        const r = opened.store.transaction("test", fn);
        assert.ok(r.ok, JSON.stringify(r));
        return r.value;
      };
      const ids = [];
      for (let i = 0; i < changes; i += 1) {
        const made = tx((db) => repo.createFleet(db, { factionId: FACTION_A, currentSystemId: S.N0,
          homeSystemId: S.N0, fleetRole: "invasion", composition: BATTLE_MIX.slice(0, 1) }, `lrb6:create:${i}`));
        assert.ok(made.ok, JSON.stringify(made));
        ids.push(made.fleetId);
      }
      const ledger = createFleetLedger({ hullValues: { valueOf: () => 1000 }, getGraph: () => shared.graph });
      assert.strictEqual(repo.setReplenishListener(ledger.onReplenish).ok, true);
      const r = opened.store.transaction("test", (db) => {
        const start = db.prepare("SELECT total_changes() AS n").get().n;
        for (const fleetId of ids) {
          const f = repo.getFleet(db, fleetId).fleet;
          const out = repo.replenish(db, { fleetId, expectedVersion: f.version, systemId: f.currentSystemId, add },
            `lrb6:rep:${fleetId}`);
          assert.strictEqual(out.ok, true, JSON.stringify(out));
        }
        return db.prepare("SELECT total_changes() AS n").get().n - start;
      });
      return { r, ledger: tx((db) => db.prepare("SELECT coalesce(sum(replaced), 0) AS n, count(*) AS c "
        + "FROM world_loss_days").get()) };
    });
    const stepRows = changes * REPLENISH_FLEET_ROWS;
    const tight = run(stepRows);
    assert.deepStrictEqual([tight.r.ok, tight.r.reason, tight.ledger.c], [false, "TX_ROW_LIMIT", 0],
      JSON.stringify(tight.r));
    const fits = run(stepRows + extra);
    assert.deepStrictEqual([fits.r.ok, fits.r.value], [true, stepRows + extra], JSON.stringify(fits.r));
    assert.deepStrictEqual(fits.ledger, { n: changes * HULL_GROUPS.length, c: HULL_GROUPS.length });
  });
};
