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
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { DAY_MS } = require("../../lib/lossReplacement/schema");
const { readPoolInTx, applyPoolDeltaInTx } = require("../../lib/lossReplacement/poolRepository");
const { addRowsInTx, listDaysInTx } = require("../../lib/lossReplacement/ledgerRepository");
const { createLedgerBuffer } = require("../../lib/lossReplacement/ledgerBuffer");
const { createFleetLedger } = require("../../lib/lossReplacement/fleetLedger");
const { createLossReplacementService } = require("../../lib/lossReplacement/service");
const { settingsOf, startLossReplacement } = require("../../lib/lossReplacement");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const TODAY = Math.floor(T0 / DAY_MS);
const FACTION = 500019;
const CAPSULEERS = 500018;
const HOME = 30000142;
const REGION = 10000002;
const LIMITS = Object.freeze({ maxVirtualFleets: 50, maxCompositionEntries: 32, maxShipsPerFleet: 500,
  maxFleetsPerOperation: 16, maxJsonBytes: 4096, maxListLimit: 500 });
const COMPOSITION = Object.freeze([{ hullGroup: "frigate", count: 5 }, { hullGroup: "cruiser", count: 3 }]);
const VALUES = Object.freeze({ frigate: 1000, cruiser: 5000 });
const HULL_VALUES = Object.freeze({ valueOf: (g) => (Object.prototype.hasOwnProperty.call(VALUES, g) ? VALUES[g] : null) });
const GRAPH = Object.freeze({ getSystem: (id) => (id === HOME ? { regionId: REGION } : null) });

function tx(store, fn) {
  const r = store.transaction("test", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function harness(opened) {
  const clock = createManualClock(T0);
  const counts = {};
  const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
  const repo = createFleetRepository({ journal, clock, ids: createIdGenerator({ clock, rng: createRng(7) }),
    worldSeed: opened.worldSeed, limits: LIMITS, onCount: (name, n) => {
      counts[name] = (counts[name] || 0) + n;
    } });
  const store = opened.store;
  const run = (fn) => tx(store, fn);
  const create = (key, factionId = FACTION) => {
    const r = run((db) => repo.createFleet(db, { factionId, currentSystemId: HOME, homeSystemId: HOME,
      fleetRole: "invasion", composition: COMPOSITION }, key));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    return r.fleetId;
  };
  const engage = (fleetId) => {
    const r = run((db) => repo.transition(db, { fleetId, expectedVersion: 1, from: "IDLE", to: "ENGAGED" },
      `test:engage:${fleetId}`));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
  };
  const lose = (fleetId, key, losses) => run((db) => repo.applyLosses(db, { fleetId, expectedVersion: 2,
    losses: losses || [{ hullGroup: "frigate", count: 2 }, { hullGroup: "cruiser", count: 1 }] }, key));
  const ledger = () => run((db) => listDaysInTx(db, { limit: 100 })).rows;
  const fleet = (fleetId) => run((db) => repo.getFleet(db, fleetId)).fleet;
  return { clock, counts, repo, store, run, create, engage, lose, ledger, fleet };
}

function scenario(opened, setup) {
  const h = harness(opened);
  if (setup) setup(h);
  const a = h.create("test:create:a");
  h.engage(a);
  const first = h.lose(a, "test:loss:a");
  const again = h.lose(a, "test:loss:a");
  const strip = (r) => ({ ...r, journalId: undefined });
  return { h, results: [strip(first), strip(again)], fleet: h.fleet(a) };
}

function settings(extra = {}) {
  return { enabled: true, fleetLedgerEnabled: true, passMs: 60000, maxPassMs: 1000, retentionDays: 30,
    pruneBatch: 3, maxBufferRows: 3, insurance: { premiumPermille: 100, payoutPermille: 600, burnPermille: 200,
      poolCapIsk: 50000000000 }, ...extra };
}

module.exports = ({ test, skip }) => {
  test("LRP5a ledger buffer merges by key, maxBufferRows drops new keys; config defaults off and W386", () => {
    const b = createLedgerBuffer({ maxRows: 2 });
    const row = (hull, lost) => ({ day: TODAY, actor: "faction", regionId: REGION, hull, lost });
    assert.strictEqual(b.note(row("frigate", 1)), true);
    assert.strictEqual(b.note(row("frigate", 2)), true);
    assert.strictEqual(b.note(row("cruiser", 1)), true);
    assert.strictEqual(b.note(row("battleship", 1)), false);
    assert.deepStrictEqual([b.size(), b.dropped()], [2, 1]);
    const drained = b.drain();
    assert.strictEqual(drained.find((r) => r.hull === "frigate").lost, 3);
    assert.strictEqual(b.size(), 0);
    b.putBack(drained);
    assert.strictEqual(b.size(), 2);

    const env = { EVEJS_DATA_ROOT: os.tmpdir() };
    const defaults = config.resolveConfig({ modDir: MOD_DIR, env });
    const L = defaults.config.lossReplacement;
    assert.deepStrictEqual([L.enabled, L.fleetLedgerEnabled, L.passMs, L.maxPassMs, L.retentionDays, L.pruneBatch,
      L.maxBufferRows], [false, false, 60000, 25, 30, 500, 2000]);
    assert.deepStrictEqual(L.insurance, { premiumPermille: 100, payoutPermille: 600, burnPermille: 200,
      poolCapIsk: 50000000000 });
    assert.ok(settingsOf(defaults.config).ok);
    assert.ok(!defaults.warnings.some((w) => w.includes("(W386)")), JSON.stringify(defaults.warnings));
    const orphan = config.resolveConfig({ modDir: MOD_DIR,
      env: { ...env, EVEJS_LNE_LOSS_REPLACEMENT_FLEET_LEDGER_ENABLED: "1" } });
    assert.ok(orphan.warnings.some((w) => w.includes("lossReplacement.fleetLedgerEnabled") && w.includes("(W386)")),
      JSON.stringify(orphan.warnings));
    const off = startLossReplacement({ config: defaults.config });
    assert.deepStrictEqual(off, { ok: false, reason: "disabled_by_config" });
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("LRP2 LRP3 LRP4 LRP5 loss replacement on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("LRP2 insurance pool keeps balance = premiums - burned - payouts; POOL_SHORT, VERSION_CONFLICT; reset WIPE", () => {
    for (const t of ["world_loss_days", "world_insurance_pools", "world_insurance_policies"]) {
      assert.strictEqual(TABLE_POLICY[t], ACTION.WIPE, t);
    }
    withStore(driver, (opened) => {
      const s = opened.store;
      assert.deepStrictEqual(tx(s, (db) => readPoolInTx(db, "capsuleers")), { ok: true, pool: null });
      const d1 = tx(s, (db) => applyPoolDeltaInTx(db, "capsuleers", { premiums: 1000, burned: 200 }, T0, null));
      assert.deepStrictEqual(d1, { ok: true, balance: 800, version: 1 });
      const d2 = tx(s, (db) => applyPoolDeltaInTx(db, "capsuleers", { payouts: 300, unpaid: 50 }, T0 + 1, 1));
      assert.deepStrictEqual(d2, { ok: true, balance: 500, version: 2 });
      const d3 = tx(s, (db) => applyPoolDeltaInTx(db, "capsuleers", { premiums: 100, burned: 20 }, T0 + 2, null));
      assert.deepStrictEqual(d3, { ok: true, balance: 580, version: 3 });
      const short = tx(s, (db) => applyPoolDeltaInTx(db, "capsuleers", { payouts: 581 }, T0 + 3, null));
      assert.strictEqual(short.reason, "POOL_SHORT", JSON.stringify(short));
      const stale = tx(s, (db) => applyPoolDeltaInTx(db, "capsuleers", { premiums: 1 }, T0 + 3, 2));
      assert.strictEqual(stale.reason, "VERSION_CONFLICT", JSON.stringify(stale));
      const pool = tx(s, (db) => readPoolInTx(db, "capsuleers")).pool;
      assert.deepStrictEqual({ ...pool }, { pool: "capsuleers", balance: 580, premiums: 1100, burned: 220,
        payouts: 300, unpaid: 50, version: 3 });
      const raw = s.transaction("test.bad", (db) => db.prepare(`UPDATE world_insurance_pools SET balance = 999
        WHERE pool = 'capsuleers'`).run());
      assert.strictEqual(raw.ok, false, "CHECK keeps the balance invariant");
    });
  });

  test("LRP3 applyLosses: no listener unchanged; fleetLedger once per key; listener failure keeps the loss", () => {
    withStore(driver, (opened) => {
      const base = scenario(opened);
      withStore(driver, (opened2) => {
        const cleared = scenario(opened2, (h) => {
          assert.deepStrictEqual(h.repo.setLossListener(() => ({ ok: true })), { ok: true });
          assert.deepStrictEqual(h.repo.setLossListener(null), { ok: true });
        });
        assert.deepStrictEqual(cleared.results, base.results);
        assert.deepStrictEqual(cleared.h.counts, base.h.counts);
        assert.deepStrictEqual(cleared.fleet, base.fleet);
      });
      assert.deepStrictEqual(base.h.ledger(), []);
    });

    withStore(driver, (opened) => {
      const fl = createFleetLedger({ hullValues: HULL_VALUES, getGraph: () => GRAPH });
      const run = scenario(opened, (h) => {
        assert.deepStrictEqual(h.repo.setLossListener(fl.onLoss), { ok: true });
        assert.deepStrictEqual(h.repo.setLossListener(() => ({ ok: true })), { ok: false, reason: "LISTENER_TAKEN" });
        assert.deepStrictEqual(h.repo.setLossListener(42), { ok: false, reason: "FLEETS_INVALID_INPUT" });
      });
      assert.strictEqual(run.results[1].duplicate, true);
      const rows = run.h.ledger().map((r) => [r.day, r.actor, r.regionId, r.hull, r.lost, r.lostIsk]);
      assert.deepStrictEqual(rows, [[TODAY, "faction", REGION, "cruiser", 1, 5000],
        [TODAY, "faction", REGION, "frigate", 2, 2000]]);
      assert.strictEqual(run.h.counts["fleets.lossListenerFailed"], undefined);
    });

    for (const mode of ["throw", "refuse"]) {
      withStore(driver, (opened) => {
        const run = scenario(opened, (h) => {
          h.repo.setLossListener((db, ev) => {
            assert.ok(Object.isFrozen(ev) && Object.isFrozen(ev.losses));
            const w = addRowsInTx(db, [{ day: TODAY, actor: "faction", regionId: 0, hull: "frigate", lost: 9 }], ev.at);
            assert.ok(w.ok, JSON.stringify(w));
            if (mode === "throw") throw new Error("listener broke");
            return { ok: false, reason: "NOPE" };
          });
        });
        assert.strictEqual(run.results[0].ok, true, JSON.stringify(run.results[0]));
        assert.deepStrictEqual(run.fleet.composition.map((e) => [e.hullGroup, e.count]), [["cruiser", 2], ["frigate", 3]]);
        assert.deepStrictEqual(run.h.ledger(), [], `${mode}: listener rows rolled back`);
        assert.strictEqual(run.h.counts["fleets.lossListenerFailed"], 1, mode);
        assert.strictEqual(run.h.counts["fleets.losses"], 1, mode);
      });
    }
  });

  test("LRP4 replenish adds replaced per hull group; a capsuleer fleet books under capsuleers", () => {
    withStore(driver, (opened) => {
      const h = harness(opened);
      const fl = createFleetLedger({ hullValues: HULL_VALUES, getGraph: () => GRAPH });
      assert.deepStrictEqual(h.repo.setReplenishListener(fl.onReplenish), { ok: true });
      assert.deepStrictEqual(h.repo.setReplenishListener(fl.onReplenish), { ok: false, reason: "LISTENER_TAKEN" });
      const a = h.create("test:create:cap", CAPSULEERS);
      const add = [{ hullGroup: "frigate", count: 2 }, { hullGroup: "cruiser", count: 1 }];
      const r = h.run((db) => h.repo.replenish(db, { fleetId: a, expectedVersion: 1, systemId: HOME, add }, "test:rep"));
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      const dup = h.run((db) => h.repo.replenish(db, { fleetId: a, expectedVersion: 1, systemId: HOME, add }, "test:rep"));
      assert.strictEqual(dup.duplicate, true, JSON.stringify(dup));
      const rows = h.ledger().map((x) => [x.actor, x.regionId, x.hull, x.replaced, x.lost]);
      assert.deepStrictEqual(rows, [["capsuleers", REGION, "cruiser", 1, 0], ["capsuleers", REGION, "frigate", 2, 0]]);
    });
  });

  test("LRP5b pass writes the buffer in one tx and prunes days before today - retentionDays, at most pruneBatch", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const old = [0, 1, 2, 3, 4].map((d) => ({ day: TODAY - 40 - d, actor: "faction", regionId: 1, hull: "frigate",
        lost: 1 }));
      tx(s, (db) => addRowsInTx(db, [...old, { day: TODAY - 30, actor: "faction", regionId: 1, hull: "frigate",
        lost: 1 }], T0));
      const svc = createLossReplacementService({ store: s, settings: settings(), clock: createManualClock(T0),
        telemetry: null, nowMs: () => 0 });
      const row = (hull) => ({ day: TODAY, actor: "population", regionId: REGION, hull, lost: 1, lostIsk: 10 });
      assert.deepStrictEqual(svc.noteLedger(row("frigate")), { ok: true });
      assert.deepStrictEqual(svc.noteLedger(row("frigate")), { ok: true });
      assert.deepStrictEqual(svc.noteLedger(row("cruiser")), { ok: true });
      assert.deepStrictEqual(svc.noteLedger({ ...row("x"), lost: -1 }).ok, false);
      const p1 = svc.runPass();
      assert.deepStrictEqual(p1, { ok: true, rows: 2, pruned: 3 });
      const p2 = svc.runPass();
      assert.deepStrictEqual(p2, { ok: true, rows: 0, pruned: 2 });
      const days = tx(s, (db) => listDaysInTx(db, { limit: 50 })).rows;
      assert.deepStrictEqual(days.map((r) => [r.day - TODAY, r.actor, r.hull, r.lost, r.lostIsk]),
        [[0, "population", "cruiser", 1, 10], [0, "population", "frigate", 2, 20], [-30, "faction", "frigate", 1, 0]]);
      const st = svc.getStatus();
      assert.deepStrictEqual([st.state, st.bufferRows, st.counters.ledgerRows, st.counters.pruned], ["running", 0, 2, 5]);
    });
  });

  test("LRP5c start mounts the fleet ledger with real hull values; stop clears the listener slots", () => {
    withStore(driver, (opened) => {
      const h = harness(opened);
      const resolved = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
        EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1", EVEJS_LNE_LOSS_REPLACEMENT_FLEET_LEDGER_ENABLED: "1" } });
      assert.deepStrictEqual(resolved.errors, []);
      const timers = [];
      const started = startLossReplacement({ config: resolved.config, persistence: { ok: true, store: opened.store },
        clock: h.clock, getGraph: () => GRAPH, getFleetRepository: () => h.repo, setTimer: (fn) => {
          timers.push(fn);
          return { cancel() {}, hasRef: () => false };
        } });
      assert.strictEqual(started.ok, true, JSON.stringify(started));
      const lr = started.lossReplacement;
      assert.strictEqual(lr.getStatus().fleetLedger, true);
      const a = h.create("test:create:real");
      h.engage(a);
      assert.strictEqual(h.lose(a, "test:loss:real").ok, true);
      const rows = h.ledger();
      assert.strictEqual(rows.length, 2);
      assert.ok(rows.every((r) => r.lostIsk > 0), JSON.stringify(rows));
      lr.stop("test");
      assert.deepStrictEqual(h.repo.setLossListener(() => ({ ok: true })), { ok: true });
      assert.strictEqual(lr.applyPoolDeltaInTx(null, "capsuleers", {}, T0, null).reason, "LOSS_REPLACEMENT_OFF");
    });
  });
};
