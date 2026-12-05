"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const S = require("../../../lib/strategy/allianceFactions/schema");
const { createFactionWriter, ESCROW_GROUPS, COUNTER_NAMES } = require("../../../lib/strategy/allianceFactions/writer");
const { HULL_GROUPS } = require("../../../lib/fleets/schema");
const { createUnavailableTreasury } = require("../../../lib/economy/treasury");
const { createAbortSentinel, openStore } = require("../../../lib/persistence/store");
const { MIGRATIONS } = require("../../../lib/persistence/migrations");
const { createAlliancesService } = require("../../../lib/population/alliances/service");
const { alliancesSettingsOf, ALLIANCE_STATE, FACTION_ITEM_ROWS } = require("../../../lib/population/alliances/schema");
const { createPopulationService } = require("../../../lib/population/service");
const { GOAL } = require("../../../lib/population/corps/schema");
const faction = require("../../../lib/population/corps/faction");
const { seedDbFile } = require("../../_support/dbTemplate");
const { generateName } = require("../../../lib/freeCorps/names");
const { buildHubDistance } = require("../../../lib/highsecLife/density");
const PF = require("../../population/fixture");
const { harness: H } = require("../../battle/settlement.test");
const { S: SYS } = require("../../graph/fixtures/routeMap.fixture");
const A = require("./allianceFactions.test").helpers;

const { SLOT_A, SLOT_B, ALLY_A, ALLY_B, HOUR } = A;
const T0P = 1700000000000;
const MIN = 60000;
const ROLLBACK = createAbortSentinel("test.flow.rollback");
const FLOW = Object.freeze({ sweepPermille: 800, hullLevyPermille: 500, levyKeepPerClass: 2 });

const escrowRow = (over = {}) => ({ allianceId: ALLY_A, state: "ACTIVE", isk: 0, factionId: SLOT_A, factionGen: 1,
  escrowIsk: 0, escrowHulls: [0, 0, 0, 0, 0], escrowSeq: 1, refundGen: 0, ...over });

function writerOf(env) {
  const counts = [];
  const w = createFactionWriter({ journal: env.journal, strategy: env.strategy, config: env.cfg,
    telemetry: { count: (n, v) => counts.push([n, v]), observe() {}, gauge() {} },
    getStations: () => ({ repository: env.stations }), getTreasury: () => env.treasury });
  return { w, counts };
}

function write(env, w, rows, at, rollback = false) {
  let out = null;
  const r = env.store.transaction("test.flow.write", (db) => {
    out = w.writeInTx(db, { alliances: rows, at, rowBudget: 40 });
    if (rollback) throw ROLLBACK;
    return out;
  });
  return { tx: r, out };
}

const balanceOf = (env, slot) => A.nOf(env, "SELECT isk_balance AS n FROM world_faction_treasury WHERE faction_id = ?",
  slot);
const ruOf = (env, slot) => env.tx((db) => env.strategy.repository.getFaction(db, slot)).record.resourceUnits;
const stockOf = (env, stationId) => Object.fromEntries(env.tx((db) => env.stations.getStock(db, stationId)).items
  .map((i) => [i.itemKey, i.quantity]));
const sweepKeys = (env, allianceId) => A.nOf(env, "SELECT count(*) AS n FROM world_event_journal "
  + "WHERE idempotency_key LIKE ? AND idempotency_key NOT LIKE ?", `allyfac:sweep:${allianceId}:%`,
`allyfac:sweep:${allianceId}:%:%`);

function activate(env, shared, list) {
  for (const a of list) A.seedSystem(env, a.holdingSystemIds[0], {});
  const pop = A.fakePopulation(list);
  const svc = env.make(pop.api);
  assert.ok(svc.boot().ok);
  return { pop, svc };
}

function corpsFake(list) {
  const recs = new Map(list.map((c) => [c.corpId, { ...c }]));
  const dirty = new Set();
  return {
    dirty,
    allianceOf: (id) => (recs.has(id) ? recs.get(id).allianceId : 0),
    setAlliance(id, allianceId) {
      recs.get(id).allianceId = allianceId;
      return { ok: true };
    },
    scanOpen(cursor, limit, visit) {
      for (const r of recs.values()) visit({ ...r });
      return { next: 0, scanned: recs.size };
    },
    isDirty: (id) => dirty.has(id),
    corp: (id) => (recs.has(id) ? Object.freeze({ ...recs.get(id) }) : null),
    size: () => recs.size,
  };
}

function ramAlliances(rows, writerOn = { active: true }) {
  const S2 = Object.freeze({ alliances: alliancesSettingsOf({ alliances: { enabled: true, minCorps: 2,
    maxAlliances: 4, reviewMs: MIN, dissolveAfterMs: 100 * MIN, leavePermille: 0, relationChangesPerReview: 0,
    upkeepIskPerCorp: 0, napPermille: 0, warPermille: 0, peacePermille: 0 } }) });
  const corps = corpsFake([{ corpId: 1, regionId: 10, homeId: 1, profile: 0, members: 30, allianceId: 11, state: 1 },
    { corpId: 2, regionId: 10, homeId: 1, profile: 0, members: 30, allianceId: 11, state: 1 },
    { corpId: 3, regionId: 10, homeId: 1, profile: 0, members: 30, allianceId: 12, state: 1 },
    { corpId: 4, regionId: 10, homeId: 1, profile: 0, members: 30, allianceId: 12, state: 1 }]);
  const svc = createAlliancesService({ S: S2, worldSeed: 7, corps, standings: { distance: () => 0 },
    getGraph: () => ({ getSystemIds: () => [1], getSystem: () => ({ regionId: 10 }), getNeighbors: () => [] }),
    bump() {}, metric() {}, nowMs: () => 0, factionFlow: FLOW, factionFlowActive: () => writerOn.active === true });
  const base = (allianceId, over) => ({ allianceId, name: `Flow Alliance ${allianceId}`, ticker: `FA${allianceId}`,
    state: ALLIANCE_STATE.ACTIVE, executorCorpId: 0, profile: 0, corps: 2, pilots: 60, seq: 0, foundedAt: T0P,
    nextAt: T0P, lowSince: 0, endedAt: 0, relChangedAt: 0, isk: 0, iskReceived: 0, iskSpent: 0, version: 1, ...over });
  assert.ok(svc.load(rows.map(([id, over]) => base(id, over)), [], T0P).ok);
  return { svc, corps };
}

function withPopStore(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-allyflow-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  return (async () => {
    try {
      seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
      const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: 1000, maxWriteMsPerPass: 5, randomSeed: () => 1,
        migrations: MIGRATIONS });
      assert.ok(opened.ok, JSON.stringify(opened));
      store = opened.store;
      return await fn(store);
    } finally {
      if (store) store.close("test_cleanup");
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch (_err) {
      }
    }
  })();
}

function fakeWriter() {
  const st = { inputs: [], committed: [], credited: 0 };
  return { st, w: {
    status: () => ({ active: true }),
    writeInTx(_tx, input) {
      st.inputs.push(input);
      const settled = input.alliances.filter((r) => r.escrowIsk > 0 || r.escrowHulls.some((n) => n > 0))
        .map((r) => ({ allianceId: r.allianceId, seq: r.escrowSeq, isk: r.escrowIsk, hulls: r.escrowHulls,
          outcome: "CREDITED" }));
      return { ok: true, settled, refundsDone: [], deferred: [], rows: 0, stats: {} };
    },
    committed(result) {
      st.committed.push(result);
      for (const e of result.settled) st.credited += e.isk;
    },
  } };
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("FL1 sweep writer: escrow to RU, treasury and HQ once; the same seq again and a rolled back "
    + "transaction credit once; counters after commit", () => H.withStore(driver, async (reopen) => {
    assert.deepStrictEqual(ESCROW_GROUPS, HULL_GROUPS.slice(0, 5));
    const shared = H.sharedOf();
    const env = A.bootEnv(reopen(), shared);
    const T0 = shared.clock.now();
    const { svc } = activate(env, shared, [A.alliance(ALLY_A, 50, SYS.N5)]);
    assert.ok(svc.check(T0).activated);
    const { w, counts } = writerOf(env);
    assert.strictEqual(w.status().active, true);
    const ru0 = ruOf(env, SLOT_A);
    const row = escrowRow({ escrowIsk: 3.75e9, escrowHulls: [2, 0, 1, 0, 0] });
    const first = write(env, w, [row], T0 + 1);
    assert.ok(first.tx.ok, JSON.stringify(first.tx));
    assert.deepStrictEqual(first.out.settled, [{ allianceId: ALLY_A, seq: 1, isk: 3.75e9, hulls: [2, 0, 1, 0, 0],
      minerals: 0, outcome: "CREDITED" }]);
    w.committed(first.out);
    assert.strictEqual(balanceOf(env, SLOT_A), 3e9);
    assert.strictEqual(ruOf(env, SLOT_A) - ru0, 375);
    assert.strictEqual(A.bindingOf(env, SLOT_A).swept_isk, 3e9);
    const hq = S.hqStationId(SLOT_A, SYS.N5, 1);
    assert.deepStrictEqual(stockOf(env, hq), { "group:frigate": 2, "group:cruiser": 1 });

    const again = write(env, w, [row], T0 + 2);
    assert.ok(again.tx.ok);
    assert.deepStrictEqual(again.out.settled, first.out.settled);
    assert.strictEqual(balanceOf(env, SLOT_A), 3e9);
    assert.strictEqual(sweepKeys(env, ALLY_A), 1);

    const next = escrowRow({ escrowIsk: 1e9, escrowSeq: 2 });
    const rolled = write(env, w, [next], T0 + 3, true);
    assert.strictEqual(rolled.tx.reason, "TX_ABORTED");
    assert.strictEqual(balanceOf(env, SLOT_A), 3e9);
    const retry = write(env, w, [next], T0 + 4);
    assert.ok(retry.tx.ok);
    w.committed(retry.out);
    assert.strictEqual(balanceOf(env, SLOT_A), 3e9 + 8e8);
    assert.strictEqual(A.bindingOf(env, SLOT_A).swept_isk, 3e9 + 8e8);
    assert.strictEqual(sweepKeys(env, ALLY_A), 2);
    const c = w.status().counters;
    assert.deepStrictEqual([c.sweepIsk, c.sweepRu, c.levyHulls, c.forfeitHulls], [4.75e9, 475, 3, 0]);
    for (const n of COUNTER_NAMES) {
      const sum = counts.filter(([k]) => k === `strategy.allianceFactions.${n}`).reduce((s, [, v]) => s + v, 0);
      assert.strictEqual(sum, c[n], n);
    }
    env.occupation.stop("test");
  }));

  needsDriver("FL2 escrow without a matching binding: retired slot and wrong gen return ISK to the alliance, a "
    + "dissolved alliance forfeits; hulls are lost with counters; nothing reaches the treasury", () => H.withStore(
    driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = A.bootEnv(reopen(), shared);
      const T0 = shared.clock.now();
      const { svc } = activate(env, shared, [A.alliance(ALLY_A, 50, SYS.N5)]);
      assert.ok(svc.check(T0).activated);
      const { w } = writerOf(env);
      const hulls = [1, 1, 0, 0, 0];
      const rows = [escrowRow({ escrowIsk: 100, escrowHulls: hulls, factionGen: 2 }),
        escrowRow({ allianceId: ALLY_B, escrowIsk: 200, escrowHulls: hulls, state: "DISSOLVED" })];
      const r = write(env, w, rows, T0 + 1);
      assert.ok(r.tx.ok, JSON.stringify(r.tx));
      assert.deepStrictEqual(r.out.settled.map((e) => e.outcome), ["RETURNED", "FORFEIT"]);
      w.committed(r.out);
      env.tx((db) => db.prepare(`UPDATE ${S.BINDINGS_TABLE} SET state = ? WHERE faction_id = ?`)
        .run(S.STATE.RETIRED, SLOT_A));
      const late = write(env, w, [escrowRow({ escrowIsk: 50, escrowSeq: 2 })], T0 + 2);
      assert.deepStrictEqual(late.out.settled.map((e) => e.outcome), ["RETURNED"]);
      w.committed(late.out);
      const c = w.status().counters;
      assert.deepStrictEqual([c.returnedEscrowIsk, c.forfeitEscrowIsk, c.forfeitEscrowHulls, c.sweepIsk],
        [150, 200, 4, 0]);
      assert.strictEqual(balanceOf(env, SLOT_A), 0);
      assert.strictEqual(createUnavailableTreasury("TREASURY_DISABLED").forfeitAllInTx().reason, "TREASURY_OFF");
      assert.strictEqual(createUnavailableTreasury("TREASURY_UNAVAILABLE", "stopped").forfeitAllInTx().reason,
        "TREASURY_UNAVAILABLE");
      env.occupation.stop("test");
    }));

  needsDriver("FL3 population: sweep only for an open binding, levy defers the alliance row while the corporation "
    + "is dirty, settled escrow is subtracted and moves the seq, refund credits once; levy keeps the rearm floor "
    + "for 3 reviews; the flush hands escrow to the writer and the rows stay balanced", () => withPopStore(driver,
    async (store) => {
      const { svc, corps } = ramAlliances([[11, { isk: 1000 }], [12, { isk: 1000 }]]);
      assert.ok(svc.setFaction(11, SLOT_A, 1, true).ok);
      assert.ok(svc.setFaction(12, SLOT_B, 1, false).ok);
      assert.strictEqual(svc.levyTerms(12), null);
      assert.deepStrictEqual(svc.levyTerms(11), { permille: 500, keep: 2 });
      svc.step(T0P);
      assert.deepStrictEqual([svc.view(11).isk, svc.view(12).isk], [200, 1000]);
      corps.dirty.add(1);
      assert.strictEqual(svc.levy(11, 1, [3, 0, 1, 0, 0]), true);
      const held = svc.takeDirty(10, (id) => corps.isDirty(id), 2);
      assert.deepStrictEqual(held.alliances.map((r) => r.allianceId), [12]);
      corps.dirty.clear();
      const out = svc.takeDirty(10, (id) => corps.isDirty(id), 2).alliances;
      assert.deepStrictEqual(out.map((r) => [r.allianceId, r.escrowIsk, r.escrowHulls, r.escrowSeq]),
        [[11, 800, "3,0,1,0,0", 1]]);
      assert.strictEqual(svc.escrowSettled([{ allianceId: 11, isk: 800, hulls: [3, 0, 0, 0, 0],
        outcome: "CREDITED" }]), 1);
      const left = svc.takeDirty(10, () => false, 2).alliances[0];
      assert.deepStrictEqual([left.escrowIsk, left.escrowHulls, left.escrowSeq, left.iskSpent], [0, "0,0,1,0,0", 2,
        800]);
      assert.deepStrictEqual(svc.offerRefund(11, 1, 500), { ok: true, credited: true });
      assert.deepStrictEqual(svc.offerRefund(11, 1, 500), { ok: true, credited: false });
      const refunded = svc.takeDirty(10, () => false, 2).alliances[0];
      assert.deepStrictEqual([refunded.isk, refunded.refundGen], [700, 1]);

      const F = { rearmBelowPermille: 100, rearmDonePermille: 250, stockpileAboveIsk: 1e15, stockpileExitPermille: 500 };
      const hulls = new Array(12).fill(0);
      Object.assign(hulls, [10, 4, 3]);
      let goal = GOAL.GROW;
      const takes = [];
      for (let i = 0; i < 3; i += 1) {
        goal = faction.nextGoal(goal, 0, hulls, 40, F, false);
        assert.strictEqual(goal, GOAL.GROW, `review ${i}`);
        const take = faction.levyOf(hulls, 40, goal, { permille: 500, keep: 2 }, F, 5);
        takes.push(take);
        if (take) for (let k = 0; k < 5; k += 1) hulls[k] -= take[k];
      }
      assert.deepStrictEqual(takes, [[4, 1, 0, 0, 0], [2, 0, 0, 0, 0], null]);
      assert.strictEqual(faction.nextGoal(goal, 0, hulls, 40, F, false), GOAL.GROW);
      assert.strictEqual(faction.levyOf(hulls, 40, GOAL.REARM, { permille: 500, keep: 0 }, F, 5), null);

      const clock = { t: T0P, now() { return this.t; } };
      const settings = PF.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
        maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true },
        corps: { enabled: true, targetCorps: 8, foundPerPass: 2, foundingIntervalMs: 1000, maxCorpsPerPass: 8,
          reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 0, membersMin: 1,
          membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000,
          joinMaxDistance: 60, dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100,
          maxNameAttempts: 8, economy: { enabled: true, upkeepIskPerMember: 200 } },
        alliances: { enabled: true, maxAlliances: 3, minCorps: 2, founderMinMembers: 1, foundingIntervalMs: MIN,
          reviewMs: 10 * MIN, joinMaxDistance: 200, leaveMinDistance: 200, nearRegionHops: 3,
          retentionMs: 31536000000, taxPermille: 300, upkeepIskPerCorp: 0 } });
      const pop = createPopulationService({ store, worldSeed: 4711, clock, settings,
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: PF.fakeGraph() }) }),
        listStations: PF.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        generateName, allianceFactions: { enabled: true, sweepsPerFlush: 2, ...FLOW } });
      assert.strictEqual(await pop.boot(), "running");
      const fw = fakeWriter();
      assert.deepStrictEqual(pop.setFactionWriter(fw.w), { ok: true, attached: true });
      let t = T0P;
      const run = (hours) => {
        for (const end = t + hours * HOUR; t <= end; t += 5 * MIN) {
          clock.t = t;
          assert.strictEqual(pop.runPass(t).ok, true);
        }
      };
      run(2);
      const stats = pop.allianceFactionStats();
      const ally = stats.alliances.find((a) => a.state === "ACTIVE");
      assert.ok(ally, JSON.stringify(stats));
      assert.ok(pop.bindFaction(ally.allianceId, SLOT_A, 1, true).ok);
      run(2);
      pop.stop();
      assert.ok(fw.st.credited > 0, JSON.stringify(fw.st.committed.length));
      assert.ok(fw.st.inputs.every((i) => i.rowBudget === 2 * FACTION_ITEM_ROWS));
      const rows = store.transaction("test.read", (db) => db.prepare("SELECT alliance_id, isk, escrow_isk, "
        + "isk_spent, isk_received, escrow_seq FROM world_npc_alliances").all()).value;
      for (const r of rows) {
        assert.strictEqual(Number(r.isk) + Number(r.escrow_isk) + Number(r.isk_spent), Number(r.isk_received),
          JSON.stringify(r));
      }
      const bound = rows.find((r) => Number(r.alliance_id) === ally.allianceId);
      assert.ok(Number(bound.escrow_seq) >= 1 && Number(bound.isk_spent) >= fw.st.credited, JSON.stringify(bound));
    }));

  needsDriver("FL4 refund: swept 3e9 and territory income 2e9 -> refund 3e9 PENDING and forfeit 2e9; a restart "
    + "offers the refund again, the writer confirms DONE once and the slot retires; an alliance dissolved at "
    + "PENDING lapses to DONE with forfeit; ISK balances", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = A.bootEnv(reopen(), shared);
    const T0 = shared.clock.now();
    const { pop, svc } = activate(env, shared, [A.alliance(ALLY_A, 50, SYS.N5), A.alliance(ALLY_B, 40, SYS.N6)]);
    assert.ok(svc.check(T0).activated);
    assert.deepStrictEqual(svc.check(T0 + HOUR).activated, { slot: SLOT_B, gen: 1, allianceId: ALLY_B });
    const { w } = writerOf(env);
    const swept = write(env, w, [escrowRow({ escrowIsk: 3.75e9 }), escrowRow({ allianceId: ALLY_B, factionId: SLOT_B,
      escrowIsk: 1e9 })], T0 + HOUR + 1);
    assert.ok(swept.tx.ok, JSON.stringify(swept.tx));
    assert.ok(env.tx((db) => env.treasury.creditIncomeInTx(db, { factionId: SLOT_A, isk: 2e9, at: T0 + HOUR },
      "test:income")).ok);
    assert.strictEqual(balanceOf(env, SLOT_A), 5e9);

    for (const a of pop.st.alliances) a.pilots = 1;
    const t1 = T0 + 2 * HOUR;
    assert.ok(svc.check(t1).ok);
    assert.ok(svc.check(t1 + HOUR).ok);
    assert.strictEqual(A.bindingOf(env, SLOT_A).state, S.STATE.DEACTIVATING);
    assert.ok(svc.check(t1 + HOUR + 10).ok);
    const pending = A.bindingOf(env, SLOT_A);
    assert.deepStrictEqual([pending.state, pending.refund_isk, pending.refund_state], [S.STATE.DEACTIVATING, 3e9,
      S.REFUND.PENDING], svc.getStatus().lastRefusal || "");
    assert.strictEqual(balanceOf(env, SLOT_A), 0);
    assert.strictEqual(A.counted(env, "forfeitIsk") >= 2e9, true);
    assert.deepStrictEqual(pop.st.refunds.filter(([id]) => id === ALLY_A), [[ALLY_A, 1, 3e9]]);

    const restarted = env.make(pop.api);
    assert.ok(restarted.boot().ok);
    assert.ok(restarted.check(t1 + HOUR + 20).ok);
    assert.deepStrictEqual(pop.st.refunds.filter(([id]) => id === ALLY_A), [[ALLY_A, 1, 3e9], [ALLY_A, 1, 3e9]]);
    const confirm = escrowRow({ isk: 3e9, refundGen: 1 });
    const done = write(env, w, [confirm], t1 + HOUR + 21);
    assert.deepStrictEqual(done.out.refundsDone, [SLOT_A]);
    w.committed(done.out);
    const twice = write(env, w, [confirm], t1 + HOUR + 22);
    assert.deepStrictEqual(twice.out.refundsDone, []);
    assert.strictEqual(w.status().counters.refundIsk, 3e9);
    assert.ok(restarted.check(t1 + HOUR + 30).ok);
    assert.strictEqual(A.bindingOf(env, SLOT_A).state, S.STATE.RETIRED, restarted.getStatus().lastRefusal || "");

    const pb = A.bindingOf(env, SLOT_B);
    assert.deepStrictEqual([pb.refund_state, pb.refund_isk], [S.REFUND.PENDING, 8e8]);
    pop.st.alliances.find((a) => a.allianceId === ALLY_B).state = "DISSOLVED";
    const before = A.counted(env, "forfeitIsk");
    assert.ok(restarted.check(t1 + HOUR + 40).ok);
    const lapsed = A.bindingOf(env, SLOT_B);
    assert.deepStrictEqual([lapsed.state, lapsed.refund_state], [S.STATE.RETIRED, S.REFUND.DONE]);
    assert.strictEqual(A.counted(env, "forfeitIsk") - before, 8e8);
    assert.strictEqual(A.nOf(env, "SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key = ?",
      S.KEY.refund(SLOT_B, 1)), 1);

    const sources = 3.75e9 + 1e9 + 2e9;
    const sinks = 375 * env.cfg.strategy.allianceFactions.iskPerResourceUnit
      + 100 * env.cfg.strategy.allianceFactions.iskPerResourceUnit + 3e9 + A.counted(env, "forfeitIsk");
    assert.strictEqual(sinks, sources);
    env.occupation.stop("test");
  }));

  needsDriver("FL6 mineral levy: migration 145 column, alliance escrow takes minerals and settles them; the writer "
    + "puts the escrow into the HQ as the 7 mineral basket once; a payload without minerals reads as 0", () =>
    H.withStore(driver, async (reopen) => {
      const m = MIGRATIONS.find((x) => x.version === 145);
      assert.strictEqual(m && m.name, "alliance-escrow-minerals");
      const writerOn = { active: true };
      const S2 = Object.freeze({ alliances: alliancesSettingsOf({ alliances: { enabled: true, minCorps: 2,
        maxAlliances: 4, reviewMs: MIN, dissolveAfterMs: 100 * MIN, leavePermille: 0, relationChangesPerReview: 0,
        upkeepIskPerCorp: 0, napPermille: 0, warPermille: 0, peacePermille: 0 } }) });
      const bumps = {};
      const ram = createAlliancesService({ S: S2, worldSeed: 7, corps: corpsFake([{ corpId: 1, regionId: 10, homeId: 1,
        profile: 0, members: 30, allianceId: 11, state: 1 }, { corpId: 2, regionId: 10, homeId: 1, profile: 0,
        members: 30, allianceId: 11, state: 1 }]), standings: { distance: () => 0 },
      getGraph: () => ({ getSystemIds: () => [1], getSystem: () => ({ regionId: 10 }), getNeighbors: () => [] }),
      bump: (name, v = 1) => { bumps[name] = (bumps[name] || 0) + v; }, metric() {}, nowMs: () => 0,
      factionFlow: { ...FLOW, mineralLevyPermille: 300 }, factionFlowActive: () => writerOn.active });
      assert.ok(ram.load([{ allianceId: 11, name: "Ore Alliance", ticker: "ORE", state: ALLIANCE_STATE.ACTIVE,
        executorCorpId: 0, profile: 0, corps: 2, pilots: 60, seq: 0, foundedAt: T0P, nextAt: T0P, lowSince: 0,
        endedAt: 0, relChangedAt: 0, isk: 0, iskReceived: 0, iskSpent: 0, version: 1 }], [], T0P).ok);
      assert.strictEqual(ram.mineralLevyTerms(11), null);
      assert.ok(ram.setFaction(11, SLOT_A, 1, true).ok);
      assert.deepStrictEqual(ram.mineralLevyTerms(11), { permille: 300 });
      assert.strictEqual(ram.levyMinerals(11, 1, 0), false);
      assert.strictEqual(ram.levyMinerals(11, 1, 1000), true);
      const row = ram.takeDirty(10, () => false, 2).alliances[0];
      assert.deepStrictEqual([row.escrowMinerals, row.escrowSeq], [1000, 1]);
      assert.strictEqual(ram.escrowSettled([{ allianceId: 11, isk: 0, hulls: [0, 0, 0, 0, 0], minerals: 400,
        outcome: "CREDITED" }]), 1);
      const left = ram.takeDirty(10, () => false, 2).alliances[0];
      assert.deepStrictEqual([left.escrowMinerals, left.escrowSeq], [600, 2]);
      ram.escrowSettled([{ allianceId: 11, isk: 0, hulls: [0, 0, 0, 0, 0], minerals: 600, outcome: "RETURNED" }]);
      assert.deepStrictEqual([ram.view(11).escrowMinerals, bumps["alliances.econ.mineralsReturnedLost"]], [0, 600]);

      const shared = H.sharedOf();
      const env = A.bootEnv(reopen(), shared);
      const T0 = shared.clock.now();
      const { svc } = activate(env, shared, [A.alliance(ALLY_A, 50, SYS.N5)]);
      assert.ok(svc.check(T0).activated);
      const { w } = writerOf(env);
      const hq = S.hqStationId(SLOT_A, SYS.N5, 1);
      const ore = escrowRow({ escrowHulls: [1, 0, 0, 0, 0], escrowMinerals: 999983 });
      const first = write(env, w, [ore], T0 + 1);
      assert.ok(first.tx.ok, JSON.stringify(first.tx));
      w.committed(first.out);
      assert.strictEqual(first.out.settled[0].minerals, 999983);
      const stock = stockOf(env, hq);
      const mineralKeys = Object.keys(stock).filter((k) => k.startsWith("type:")).sort();
      assert.deepStrictEqual(mineralKeys, ["type:34", "type:35", "type:36", "type:37", "type:38", "type:39", "type:40"]);
      assert.strictEqual(mineralKeys.reduce((s, k) => s + stock[k], 0), 999983);
      assert.strictEqual(stock["group:frigate"], 1);
      const again = write(env, w, [ore], T0 + 2);
      assert.ok(again.tx.ok);
      assert.deepStrictEqual([again.out.settled, again.out.rows, stockOf(env, hq)], [first.out.settled, 0, stock]);
      assert.deepStrictEqual([w.status().counters.deliveredMinerals, w.status().counters.lostMinerals], [999983, 0]);

      const oldKey = S.KEY.sweep(ALLY_A, 5);
      assert.ok(env.tx((db) => env.journal.applyOnce(db, { key: oldKey, aggregate: { type: "alliance_escrow",
        id: ALLY_A }, eventType: "ALLIANCE_ESCROW_SETTLED", payload: { allianceId: ALLY_A, seq: 5, isk: 10,
        hulls: [0, 0, 0, 0, 0], outcome: "CREDITED" } }, () => ({ ok: true }))).ok);
      const old = write(env, w, [escrowRow({ escrowIsk: 10, escrowSeq: 5, escrowMinerals: 7 })], T0 + 3);
      assert.ok(old.tx.ok, JSON.stringify(old.tx));
      assert.deepStrictEqual(old.out.settled, [{ allianceId: ALLY_A, seq: 5, isk: 10, hulls: [0, 0, 0, 0, 0],
        minerals: 0, outcome: "CREDITED" }]);
      env.occupation.stop("test");
    }));

  needsDriver("FL5 re-binding clears the refund marker: the same gen and an older higher gen both credit the new "
    + "refund once, the writer confirms DONE and the slot retires; sweep and levy wait for an active writer",
  () => H.withStore(driver, async (reopen) => {
    const writerOn = { active: false };
    const { svc: ram } = ramAlliances([[11, { isk: 1000 }], [12, { isk: 1000, factionId: SLOT_B, factionGen: 3,
      refundGen: 3 }]], writerOn);
    const rowOf = (id) => ram.factionRows().find((r) => r.allianceId === id);
    assert.ok(ram.setFaction(11, SLOT_A, 1, true).ok);
    assert.strictEqual(ram.levyTerms(11), null);
    assert.strictEqual(ram.levy(11, 1, [3, 0, 0, 0, 0]), false);
    ram.step(T0P);
    assert.strictEqual(ram.view(11).isk, 1000);
    writerOn.active = true;
    assert.deepStrictEqual(ram.levyTerms(11), { permille: 500, keep: 2 });
    ram.step(T0P + MIN);
    assert.strictEqual(ram.view(11).isk, 200);

    assert.deepStrictEqual(ram.offerRefund(11, 1, 500), { ok: true, credited: true });
    assert.deepStrictEqual(ram.setFaction(11, 0, 0), { ok: true, changed: true, opened: true });
    assert.deepStrictEqual(ram.setFaction(11, SLOT_B, 1, false), { ok: true, changed: true, opened: false });
    assert.deepStrictEqual(ram.setFaction(11, SLOT_B, 1, true), { ok: true, changed: false, opened: true });
    assert.strictEqual(rowOf(11).refundGen, 0);
    assert.deepStrictEqual(ram.offerRefund(11, 1, 300), { ok: true, credited: true });
    assert.deepStrictEqual(ram.offerRefund(11, 1, 300), { ok: true, credited: false });
    assert.strictEqual(ram.view(11).isk, 1000);

    assert.strictEqual(rowOf(12).refundGen, 3);
    assert.ok(ram.setFaction(12, SLOT_A, 1, false).changed);
    assert.strictEqual(rowOf(12).refundGen, 0);
    assert.deepStrictEqual(ram.offerRefund(12, 1, 8e8), { ok: true, credited: true });
    const r12 = rowOf(12);
    assert.deepStrictEqual([r12.isk, r12.factionGen, r12.refundGen], [1000 + 8e8, 1, 1]);

    const shared = H.sharedOf();
    const env = A.bootEnv(reopen(), shared);
    const T0 = shared.clock.now();
    const { pop, svc } = activate(env, shared, [A.alliance(ALLY_A, 50, SYS.N5)]);
    assert.ok(svc.check(T0).activated);
    const { w } = writerOf(env);
    assert.ok(write(env, w, [escrowRow({ escrowIsk: 1e9 })], T0 + 1).tx.ok);
    for (const a of pop.st.alliances) a.pilots = 1;
    const t1 = T0 + 2 * HOUR;
    assert.ok(svc.check(t1).ok);
    assert.ok(svc.check(t1 + HOUR).ok);
    assert.ok(svc.check(t1 + HOUR + 10).ok);
    const pending = A.bindingOf(env, SLOT_A);
    assert.deepStrictEqual([pending.refund_state, pending.refund_isk, pending.gen], [S.REFUND.PENDING, 8e8, 1],
      svc.getStatus().lastRefusal || "");
    const stale = write(env, w, [escrowRow({ isk: 1000, refundGen: 3 })], t1 + HOUR + 11);
    assert.deepStrictEqual(stale.out.refundsDone, []);
    const done = write(env, w, [escrowRow({ isk: r12.isk, factionGen: r12.factionGen, refundGen: r12.refundGen })],
      t1 + HOUR + 12);
    assert.deepStrictEqual(done.out.refundsDone, [SLOT_A]);
    w.committed(done.out);
    assert.ok(svc.check(t1 + HOUR + 20).ok);
    const end = A.bindingOf(env, SLOT_A);
    assert.deepStrictEqual([end.refund_state, end.state], [S.REFUND.DONE, S.STATE.RETIRED],
      svc.getStatus().lastRefusal || "");
    env.occupation.stop("test");
  }));
};
