"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { loadDriver, withStore } = require("../notices/storeHelper");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createFleetRepository } = require("../../lib/fleets/fleetRepository");
const { HULL_GROUPS } = require("../../lib/fleets/schema");
const { DAY_MS } = require("../../lib/lossReplacement/schema");
const { readPoolInTx, applyPoolDeltaInTx } = require("../../lib/lossReplacement/poolRepository");
const { listDaysInTx } = require("../../lib/lossReplacement/ledgerRepository");
const policies = require("../../lib/lossReplacement/policyRepository");
const { createFleetLedger } = require("../../lib/lossReplacement/fleetLedger");
const { createCapsuleerInsurance, quoteBuy } = require("../../lib/lossReplacement/capsuleerInsurance");
const { createLossReplacementService } = require("../../lib/lossReplacement/service");
const { startLossReplacement } = require("../../lib/lossReplacement");
const rowBudget = require("../../lib/lossReplacement/rowBudget");
const { createCorpRepository } = require("../../lib/strategy/capsuleers/corpRepository");
const { createCapsuleerService } = require("../../lib/strategy/capsuleers/capsuleerService");
const CS = require("../../lib/strategy/capsuleers/schema");
const { harness: H } = require("../battle/settlement.test");
const { helpers: SV } = require("../strategy/capsuleers/service.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const CAPS = 500018;
const CORP_ID = 98000001;
const HOME = 30000142;
const REGION = 10000002;
const LIMITS = Object.freeze({ maxVirtualFleets: 50, maxCompositionEntries: 32, maxShipsPerFleet: 500,
  maxFleetsPerOperation: 16, maxJsonBytes: 4096, maxListLimit: 500 });
const INS = Object.freeze({ premiumPermille: 100, payoutPermille: 600, burnPermille: 200, poolCapIsk: 50000000000 });
const TEN_FRIGATES = Object.freeze([Object.freeze({ hullGroup: "frigate", typeId: null, count: 10 })]);
const COST = 1000000000;
const HULL_VALUES = Object.freeze({ valueOf: (g) => (g === "frigate" ? 1000 : null) });
const GRAPH = Object.freeze({ getSystem: (id) => (id === HOME ? { regionId: REGION } : null) });
const NO_TIMER = () => ({ cancel() {}, hasRef: () => false });

function rig(opened, opts = {}) {
  const clock = createManualClock(T0);
  const counts = {};
  const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
  const repo = createFleetRepository({ journal, clock, ids: createIdGenerator({ clock, rng: createRng(7) }),
    worldSeed: opened.worldSeed, limits: LIMITS });
  const corps = createCorpRepository();
  const maxIskBalance = opts.maxIskBalance || 50000000000;
  const insurance = createCapsuleerInsurance({ insurance: INS, corps, maxIskBalance, getGraph: () => GRAPH,
    ...(opts.survival ? { getSurvival: () => opts.survival } : {}),
    bump: (name, n) => {
      counts[name] = (counts[name] || 0) + n;
    } });
  const ledger = createFleetLedger({ hullValues: HULL_VALUES, getGraph: () => GRAPH,
    onCapsuleerLoss: insurance.onFleetLossInTx });
  assert.deepStrictEqual(repo.setLossListener(ledger.onLoss), { ok: true });
  const run = (fn) => {
    const r = opened.store.transaction("test", fn);
    assert.ok(r.ok, JSON.stringify(r));
    return r.value;
  };
  run((db) => {
    const c = corps.createCorp(db, { slot: 1, factionId: CAPS, name: "Iron Wardens", ticker: "IWC",
      baseSystemId: HOME, baseStationId: 60000100, baseStationCorpId: null, raceFactionId: 500001,
      iskBalance: opts.iskBalance === undefined ? 2000000000 : opts.iskBalance, seed: 1, at: T0 });
    assert.ok(c.ok, JSON.stringify(c));
    const a = corps.activate(db, { slot: 1, expectedVersion: 1, corporationId: CORP_ID, ceoCharacterId: 90000001,
      memberIds: [90000001], name: "Iron Wardens", ticker: "IWC", at: T0 });
    assert.ok(a.ok, JSON.stringify(a));
  });
  if (opts.poolSeed) {
    run((db) => assert.ok(applyPoolDeltaInTx(db, "capsuleers", { premiums: opts.poolSeed }, T0, null).ok));
  }
  const corp = () => run((db) => corps.getCorp(db, 1)).corp;
  const pool = () => run((db) => readPoolInTx(db, "capsuleers")).pool;
  const policy = (fleetId) => run((db) => policies.getPolicyInTx(db, fleetId)).policy;
  const ledgerRows = () => run((db) => listDaysInTx(db, { limit: 100 })).rows;
  const money = () => {
    const p = pool();
    return corp().iskBalance + (p ? p.balance + p.burned : 0);
  };
  const buy = (key, composition = TEN_FRIGATES, costIsk = COST) => run((db) => {
    const c = corps.getCorp(db, 1).corp;
    const f = repo.createFleet(db, { factionId: CAPS, corporationId: CORP_ID, currentSystemId: HOME,
      homeSystemId: HOME, fleetRole: "capsuleer", composition }, `${key}:fleet`);
    assert.ok(f.ok, JSON.stringify(f));
    const d = corps.debitForFleet(db, { slot: 1, expectedVersion: c.version, amount: costIsk, at: clock.now() });
    assert.ok(d.ok, JSON.stringify(d));
    const r = insurance.buyInTx(db, { corp: d.corp, fleetId: f.fleetId, costIsk, composition, systemId: HOME,
      at: clock.now() });
    assert.ok(r.ok, JSON.stringify(r));
    return { fleetId: f.fleetId, insurance: r.insurance };
  });
  const engage = (fleetId) => run((db) => assert.ok(repo.transition(db, { fleetId, expectedVersion: 1, from: "IDLE",
    to: "ENGAGED" }, `test:engage:${fleetId}`).ok));
  const lose = (fleetId, expectedVersion, key, count) => run((db) => repo.applyLosses(db, { fleetId, expectedVersion,
    losses: [{ hullGroup: "frigate", count }] }, key));
  return { clock, counts, repo, corps, insurance, run, corp, pool, policy, ledgerRows, money, buy, engage, lose };
}

async function serviceRun(driver, mode) {
  let out = null;
  await H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const cfg = SV.testConfig({ maxCorps: 1, maxFleetsPerCorp: 3 });
    if (mode !== "today") {
      Object.assign(cfg.lossReplacement, { enabled: true, fleetLedgerEnabled: true });
      cfg.lossReplacement.capsuleers.enabled = mode === "insured";
    }
    const env = SV.boot(reopen(), shared, cfg);
    let lr = null;
    if (mode !== "today") {
      const started = startLossReplacement({ config: cfg, persistence: env.ctx.persistence, clock: shared.clock,
        getGraph: () => shared.graph, getFleetRepository: () => env.fleets.repository,
        getCapsuleerCorps: () => createCorpRepository(), getCapsuleers: () => env.ctx.capsuleers,
        setTimer: NO_TIMER });
      assert.ok(started.ok, JSON.stringify(started));
      lr = started.lossReplacement;
      env.ctx.lossReplacement = lr;
    }
    try {
      assert.deepStrictEqual(env.started, { ok: true }, env.lines.join("\n"));
      const P = cfg.capsuleers.reviewPeriodMs;
      const r1 = Math.floor(shared.clock.now() / P) + 1;
      await env.drive(r1 * P);
      env.identities.set(1, SV.LINKED);
      await env.drive((r1 + 1) * P);
      await env.drive((r1 + 2) * P);
      const buyRow = env.q("SELECT payload FROM world_event_journal WHERE idempotency_key = ?", CS.buyKey(r1 + 2, 1));
      out = { cfg, corp: env.corp(), fleets: env.capsFleets(),
        journal: env.n("SELECT count(*) AS n FROM world_event_journal"),
        buy: buyRow.length === 1 ? JSON.parse(buyRow[0].payload) : null,
        policies: env.q("SELECT fleet_id, holder_id, ships, cover_isk, premium_isk, paid_isk, state "
          + "FROM world_insurance_policies"),
        pools: env.q("SELECT pool, balance, premiums_total, burned_total, payouts_total, unpaid_total "
          + "FROM world_insurance_pools"),
        ledger: env.q("SELECT actor, hull, premiums, payouts, replaced, spent_isk FROM world_loss_days "
          + "ORDER BY hull"),
        status: lr ? lr.getStatus() : null, capsStatus: env.ctx.capsuleers.getStatus() };
      if (mode === "insured") {
        const f = out.fleets[0];
        env.tx((db) => assert.ok(env.fleets.repository.transition(db, { fleetId: f.fleet_id, expectedVersion: 1,
          from: "IDLE", to: "ENGAGED" }, "test:engage").ok));
        const comp = JSON.parse(f.composition_json);
        const lost = env.tx((db) => env.fleets.repository.applyLosses(db, { fleetId: f.fleet_id, expectedVersion: 2,
          losses: comp.map((e) => ({ hullGroup: e.hullGroup, count: e.count })) }, "test:loss"));
        assert.ok(lost.ok && lost.destroyed, JSON.stringify(lost));
        out.afterLoss = { corp: env.corp(), policies: env.q("SELECT paid_isk, cover_isk, state, closed_at "
          + "FROM world_insurance_policies"), pools: env.q("SELECT balance, payouts_total, unpaid_total "
          + "FROM world_insurance_pools") };
        await env.drive((r1 + 3) * P);
        out.replacement = { ledger: env.q("SELECT hull, replaced, spent_isk, premiums FROM world_loss_days "
          + "WHERE replaced > 0 OR spent_isk > 0 ORDER BY hull"), counters: lr.getStatus().counters };
      }
    } finally {
      if (lr) lr.stop("test");
      env.stop();
    }
  });
  return out;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("LRP6 LRP7 LRP8 LRP9 LRP21 LRP22 capsuleer insurance on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("LRP6 capsuleer buy with the flag: premium, policy, pool and ledger in the buy tx; flag off as today", async () => {
    const today = await serviceRun(driver, "today");
    const off = await serviceRun(driver, "off");
    assert.ok(today.buy, "a fleet was bought");
    assert.deepStrictEqual({ corp: off.corp, fleets: off.fleets, journal: off.journal },
      { corp: today.corp, fleets: today.fleets, journal: today.journal });
    assert.deepStrictEqual([off.policies, off.pools, off.status.capsuleers, off.capsStatus.brokeCorps],
      [[], [], undefined, undefined]);

    const on = await serviceRun(driver, "insured");
    const cost = on.buy.costIsk;
    const premium = cost / 10;
    const ships = on.fleets.length === 1 ? JSON.parse(on.fleets[0].composition_json)
      .reduce((n, e) => n + e.count, 0) : 0;
    assert.deepStrictEqual(on.fleets.map((f) => f.fleet_id), today.fleets.map((f) => f.fleet_id));
    assert.deepStrictEqual([on.corp.isk_balance, on.corp.fleets_bought, on.corp.version],
      [today.corp.isk_balance - premium, today.corp.fleets_bought, today.corp.version + 1]);
    assert.deepStrictEqual(on.policies, [{ fleet_id: on.fleets[0].fleet_id, holder_id: SV.LINKED.corporationId,
      ships, cover_isk: cost * 6 / 10, premium_isk: premium, paid_isk: 0, state: "ACTIVE" }]);
    assert.deepStrictEqual(on.pools, [{ pool: "capsuleers", balance: premium * 8 / 10, premiums_total: premium,
      burned_total: premium * 2 / 10, payouts_total: 0, unpaid_total: 0 }]);
    assert.deepStrictEqual(on.ledger, [{ actor: "capsuleers", hull: "ALL", premiums: premium, payouts: 0,
      replaced: 0, spent_isk: 0 }]);
    assert.strictEqual(on.status.capsuleers.insurance, "on");
    assert.deepStrictEqual([on.status.counters["capsuleers.policies"], on.status.counters["capsuleers.premiums"]],
      [1, premium]);

    const paid = premium * 8 / 10;
    assert.deepStrictEqual(on.afterLoss.policies, [{ paid_isk: paid, cover_isk: cost * 6 / 10, state: "CLOSED",
      closed_at: on.afterLoss.policies[0].closed_at }]);
    assert.ok(on.afterLoss.policies[0].closed_at > 0);
    assert.deepStrictEqual(on.afterLoss.pools, [{ balance: 0, payouts_total: paid, unpaid_total: cost * 6 / 10 - paid }]);
    assert.strictEqual(on.afterLoss.corp.isk_balance, on.corp.isk_balance + paid);
    const rep = on.replacement.ledger;
    assert.ok(rep.length >= 2, JSON.stringify(rep));
    assert.ok(rep.some((r) => r.hull === "ALL" && r.spent_isk > 0), JSON.stringify(rep));
    assert.ok(rep.some((r) => r.hull !== "ALL" && r.replaced > 0), JSON.stringify(rep));
  });

  test("LRP7 loss of 2 of 10 ships pays 2 x cover per ship once per key; destroy closes the policy; money balance",
    () => {
      withStore(driver, (opened) => {
        const h = rig(opened, { poolSeed: 10000000000, iskBalance: 5000000000 });
        const before = h.money();
        const { fleetId, insurance } = h.buy("test:buy:1");
        assert.deepStrictEqual({ ...insurance }, { insured: true, premium: 100000000, burned: 20000000,
          coverIsk: 600000000, replaced: false, ships: 10 });
        h.engage(fleetId);
        const balance0 = h.corp().iskBalance;
        assert.strictEqual(h.lose(fleetId, 2, "test:loss:1", 2).ok, true);
        assert.strictEqual(h.corp().iskBalance, balance0 + 2 * 60000000);
        assert.strictEqual(h.lose(fleetId, 2, "test:loss:1", 2).duplicate, true);
        assert.strictEqual(h.corp().iskBalance, balance0 + 2 * 60000000);
        assert.strictEqual(h.policy(fleetId).paidIsk, 120000000);
        assert.strictEqual(h.lose(fleetId, 3, "test:loss:2", 3).ok, true);
        const end = h.lose(fleetId, 4, "test:loss:3", 5);
        assert.ok(end.ok && end.destroyed, JSON.stringify(end));
        const pol = h.policy(fleetId);
        assert.deepStrictEqual([pol.state, pol.paidIsk, pol.coverIsk], ["CLOSED", 600000000, 600000000]);
        assert.ok(pol.paidIsk <= pol.coverIsk);
        const p = h.pool();
        assert.deepStrictEqual([p.payouts, p.unpaid], [600000000, 0]);
        assert.strictEqual(h.money(), before - COST);
        assert.ok(h.money() <= before);
        const all = h.ledgerRows().filter((r) => r.hull === "ALL");
        assert.deepStrictEqual(all.map((r) => [r.actor, r.regionId, r.premiums, r.payouts]),
          [["capsuleers", REGION, 100000000, 600000000]]);
        assert.deepStrictEqual([h.counts["capsuleers.payouts"], h.counts["capsuleers.policiesClosed"]],
          [600000000, 1]);
        h.clock.set(T0 + 1000);
        const next = h.buy("test:buy:2");
        assert.strictEqual(next.insurance.replaced, true);
        const rows = h.ledgerRows();
        assert.strictEqual(rows.find((r) => r.hull === "frigate").replaced, 10);
        assert.strictEqual(rows.find((r) => r.hull === "ALL").spentIsk, COST);
        assert.strictEqual(h.buy("test:buy:3").insurance.replaced, false);
      });
    });

  test("LRP8 empty pool or full wallet leaves the rest unpaid; pool never below 0; money balance", () => {
    withStore(driver, (opened) => {
      const h = rig(opened);
      const before = h.money();
      const { fleetId } = h.buy("test:buy:empty");
      assert.strictEqual(h.pool().balance, 80000000);
      h.engage(fleetId);
      assert.strictEqual(h.lose(fleetId, 2, "test:loss:empty", 2).ok, true);
      const p = h.pool();
      assert.deepStrictEqual([p.balance, p.payouts, p.unpaid], [0, 80000000, 40000000]);
      assert.strictEqual(h.lose(fleetId, 3, "test:loss:empty2", 2).ok, true);
      assert.deepStrictEqual([h.pool().balance, h.pool().unpaid], [0, 160000000]);
      assert.strictEqual(h.policy(fleetId).paidIsk, 80000000);
      assert.strictEqual(h.money(), before - COST);
    });

    withStore(driver, (opened) => {
      const h = rig(opened, { poolSeed: 10000000000, maxIskBalance: 2000000000 });
      const { fleetId, insurance } = h.buy("test:buy:full");
      assert.strictEqual(insurance.insured, true);
      h.run((db) => {
        const c = h.corps.getCorp(db, 1).corp;
        assert.ok(h.corps.credit(db, { slot: 1, expectedVersion: c.version, amount: 2000000000 - c.iskBalance,
          maxBalance: 2000000000, at: T0 }).ok);
      });
      const before = h.money();
      h.engage(fleetId);
      assert.strictEqual(h.lose(fleetId, 2, "test:loss:full", 2).ok, true);
      assert.strictEqual(h.corp().iskBalance, 2000000000);
      assert.deepStrictEqual([h.pool().payouts, h.pool().unpaid, h.policy(fleetId).paidIsk], [0, 120000000, 0]);
      assert.strictEqual(h.money(), before);
    });

    withStore(driver, (opened) => {
      const h = rig(opened, { iskBalance: 1050000000 });
      const { fleetId, insurance } = h.buy("test:buy:short");
      assert.deepStrictEqual([insurance.insured, insurance.premium], [false, 0]);
      assert.strictEqual(h.policy(fleetId), null);
      assert.deepStrictEqual([h.corp().iskBalance, h.pool()], [50000000, null]);
      h.insurance.noteBuys([insurance]);
      assert.strictEqual(h.counts["capsuleers.uninsuredBuys"], 1);
    });
    assert.deepStrictEqual(quoteBuy({ costIsk: COST, balance: 1100000000, ships: 10 }, INS),
      { insured: true, premium: 100000000, coverIsk: 600000000 });
    assert.strictEqual(quoteBuy({ costIsk: COST, balance: 1099999999, ships: 10 }, INS).insured, false);
  });

  test("LRP9 brokeCorps in the status without writes; CLOSED policies pruned after retentionDays; config and rows",
    () => {
      const env = { EVEJS_DATA_ROOT: os.tmpdir() };
      const defaults = config.resolveConfig({ modDir: MOD_DIR, env });
      assert.strictEqual(defaults.config.lossReplacement.capsuleers.enabled, false);
      assert.ok(!defaults.warnings.some((w) => w.includes("(W387)")));
      const orphan = config.resolveConfig({ modDir: MOD_DIR, env: { ...env,
        EVEJS_LNE_LOSS_REPLACEMENT_CAPSULEERS_ENABLED: "1", EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1" } });
      assert.ok(orphan.warnings.some((w) => w.includes("lossReplacement.fleetLedgerEnabled") && w.includes("(W387)")),
        JSON.stringify(orphan.warnings));
      const on = config.resolveConfig({ modDir: MOD_DIR, env: { ...env, EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1",
        EVEJS_LNE_LOSS_REPLACEMENT_FLEET_LEDGER_ENABLED: "1", EVEJS_LNE_LOSS_REPLACEMENT_CAPSULEERS_ENABLED: "1" } });
      assert.ok(!on.warnings.some((w) => w.includes("(W387)")));
      const hulls = Math.min(on.config.fleets.maxCompositionEntries, HULL_GROUPS.length);
      assert.strictEqual(rowBudget.fleetLedgerRowsPerChange(on.config), hulls + rowBudget.CAPSULEER_PAYOUT_ROWS);
      assert.strictEqual(rowBudget.replenishLedgerRowsPerChange(on.config), hulls);
      assert.strictEqual(rowBudget.fleetLedgerRowsOf(1, hulls + 4, 4), 5);
      assert.strictEqual(rowBudget.fleetLedgerRowsOf(1, hulls, 0), 1);
      assert.strictEqual(rowBudget.insuranceRowsPerChange(orphan.config), 0);

      const mk = (cfg) => {
        const svc = createCapsuleerService({ store: null, journal: null, corps: null, scheduler: null,
          fleetRepository: null, clock: createManualClock(T0), config: cfg });
        svc.setCorps([{ state: "ACTIVE", corporationId: 1, iskBalance: 89999999 },
          { state: "ACTIVE", corporationId: 2, iskBalance: 90000000 },
          { state: "FOUNDING", corporationId: null, iskBalance: 0 }]);
        return svc.getStatus();
      };
      assert.strictEqual(mk(on.config).brokeCorps, 1);
      assert.strictEqual(mk(defaults.config).brokeCorps, undefined);

      withStore(driver, (opened) => {
        const h = rig(opened);
        const at = (d) => T0 - d * DAY_MS;
        h.run((db) => {
          for (const [id, closedDaysAgo] of [["old-a", 40], ["old-b", 35], ["old-c", 31], ["new", 5], ["open", null]]) {
            assert.ok(policies.createPolicyInTx(db, { fleetId: id, pool: "capsuleers", holderId: CORP_ID, ships: 1,
              coverIsk: 10, premiumIsk: 1, at: at(50) }).ok);
            if (closedDaysAgo !== null) {
              assert.ok(policies.payPolicyInTx(db, { fleetId: id, expectedVersion: 1, paidIsk: 0, close: true,
                at: at(closedDaysAgo) }).ok);
            }
          }
        });
        const svc = createLossReplacementService({ store: opened.store, settings: { maxBufferRows: 10, pruneBatch: 2,
          retentionDays: 30, maxPassMs: 1000 }, clock: createManualClock(T0), telemetry: null, nowMs: () => 0 });
        svc.setPolicyPruner(h.insurance.pruneInTx);
        assert.deepStrictEqual(svc.runPass(), { ok: true, rows: 0, pruned: 0, policiesPruned: 2 });
        assert.deepStrictEqual(svc.runPass(), { ok: true, rows: 0, pruned: 0, policiesPruned: 1 });
        const left = h.run((db) => db.prepare("SELECT fleet_id FROM world_insurance_policies ORDER BY fleet_id")
          .all()).map((r) => r.fleet_id);
        assert.deepStrictEqual(left, ["new", "open"]);
        assert.strictEqual(svc.getStatus().counters["capsuleers.policiesPruned"], 3);

        const started = startLossReplacement({ config: on.config, persistence: { ok: true, store: opened.store },
          clock: h.clock, getGraph: () => GRAPH, getFleetRepository: () => h.repo,
          getCapsuleerCorps: () => createCorpRepository(), getCapsuleers: () => ({ getStatus: () => ({ brokeCorps: 2 }) }),
          setTimer: NO_TIMER });
        assert.ok(started.ok, JSON.stringify(started));
        assert.strictEqual(started.lossReplacement.getStatus().capsuleers.insurance, "unavailable:fleet_ledger_"
          + "unavailable:LISTENER_TAKEN");
        assert.strictEqual(started.lossReplacement.getStatus().capsuleers.brokeCorps, 2);
        assert.strictEqual(started.lossReplacement.getCapsuleerInsurance(), null);
        started.lossReplacement.stop("test");
      });
    });

  test("LRP21 insurance blocked by Outlands: quoteBuy refuses with OUTLANDS; not blocked = quote and payout as today",
    () => {
      const q = { costIsk: COST, balance: 1100000000, ships: 10 };
      assert.deepStrictEqual(quoteBuy(q, INS, false), quoteBuy(q, INS));
      assert.deepStrictEqual(quoteBuy(q, INS, true), { insured: false, premium: 0, coverIsk: 0, why: "OUTLANDS" });
      withStore(driver, (opened) => {
        const h = rig(opened, { poolSeed: 10000000000, iskBalance: 5000000000,
          survival: { insuranceBlocked: () => false } });
        const { fleetId, insurance } = h.buy("test:buy:open");
        assert.deepStrictEqual([insurance.insured, insurance.premium], [true, 100000000]);
        h.engage(fleetId);
        const balance0 = h.corp().iskBalance;
        assert.strictEqual(h.lose(fleetId, 2, "test:loss:open", 2).ok, true);
        assert.strictEqual(h.corp().iskBalance, balance0 + 2 * 60000000);
        assert.strictEqual(h.counts.blockedPayouts, undefined);
      });
      withStore(driver, (opened) => {
        const h = rig(opened, { poolSeed: 10000000000, iskBalance: 5000000000,
          survival: { insuranceBlocked: () => true } });
        const poolBefore = h.pool();
        const { fleetId, insurance } = h.buy("test:buy:blocked");
        assert.deepStrictEqual([insurance.insured, insurance.premium, insurance.coverIsk], [false, 0, 0]);
        assert.strictEqual(h.policy(fleetId), null);
        assert.deepStrictEqual(h.pool(), poolBefore);
      });
    });

  test("LRP22 Outlands blocks payouts on an active policy: a partial loss keeps it open and the next buy is no "
    + "replacement; destruction closes it without payout; pool unchanged", () => {
    withStore(driver, (opened) => {
      const survival = { blocked: false, insuranceBlocked() {
        return this.blocked;
      } };
      const h = rig(opened, { poolSeed: 10000000000, iskBalance: 5000000000, survival });
      const { fleetId } = h.buy("test:buy:1");
      h.engage(fleetId);
      survival.blocked = true;
      const balance0 = h.corp().iskBalance;
      const pool0 = h.pool();
      const samePool = () => assert.deepStrictEqual([h.pool().balance, h.pool().payouts, h.pool().unpaid],
        [pool0.balance, pool0.payouts, pool0.unpaid]);
      assert.strictEqual(h.lose(fleetId, 2, "test:loss:1", 2).ok, true);
      assert.strictEqual(h.corp().iskBalance, balance0);
      samePool();
      assert.deepStrictEqual([h.policy(fleetId).state, h.policy(fleetId).paidIsk], ["ACTIVE", 0]);
      assert.strictEqual(h.counts.blockedPayouts, 1);
      const second = h.buy("test:buy:2");
      assert.deepStrictEqual([second.insurance.insured, second.insurance.replaced], [false, false]);
      assert.strictEqual(h.ledgerRows().some((r) => r.spentIsk > 0 || r.replaced > 0), false);
      const end = h.lose(fleetId, 3, "test:loss:2", 8);
      assert.ok(end.ok && end.destroyed, JSON.stringify(end));
      assert.deepStrictEqual([h.policy(fleetId).state, h.policy(fleetId).paidIsk], ["CLOSED", 0]);
      assert.strictEqual(h.counts.blockedPayouts, 2);
      samePool();
      assert.strictEqual(h.ledgerRows().filter((r) => r.payouts > 0).length, 0);
      assert.strictEqual(h.buy("test:buy:3").insurance.replaced, true);
    });
  });
};
