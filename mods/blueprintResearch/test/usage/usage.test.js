"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { openStore, MIGRATIONS, SCHEMA_VERSION } = require("../../lib/store/blueprintResearchStore");
const { KIND, cyclesSince, usageAward, dayKeyOf, DAY_MS } = require("../../lib/core/usage");
const { createUsageCounters, createUsageService } = require("../../lib/service/usageService");
const { cfg, sqliteDatabase, tempDir, removeDir } = require("../helpers");

const CHAR = 90000001;
const SHIP = 1000000101;
const GUN = Object.freeze({ productTypeId: 2873, blueprintTypeId: 2874, isShip: false });
const AMMO = Object.freeze({ productTypeId: 178, blueprintTypeId: 1178, isShip: false });
const REP = Object.freeze({ productTypeId: 523, blueprintTypeId: 1137, isShip: false });
const RIFTER = Object.freeze({ productTypeId: 587, blueprintTypeId: 691, isShip: true });
const HOB = Object.freeze({ productTypeId: 2454, blueprintTypeId: 2455 });
const QUIET = Object.freeze({ log() {} });
const DAY = 20000;

function fakeCatalog() {
  const map = new Map([GUN, AMMO, REP, RIFTER].map((entry) => [entry.productTypeId, entry]));
  return { byProduct: (id) => map.get(id) || null };
}

function memoryStore() {
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => DAY * DAY_MS });
  assert.equal(opened.ok, true, opened.detail);
  return opened.store;
}

function setup(overrides = {}, wrapStore = (store) => store) {
  const store = memoryStore();
  const clock = { ms: DAY * DAY_MS };
  const counters = createUsageCounters();
  const service = createUsageService({ store: wrapStore(store), catalog: fakeCatalog(), counters, log: QUIET,
    cfg: cfg({ usageCyclesPerPoint: 4, usageChargeCyclesPerPoint: 4, ...overrides }), now: () => clock.ms,
    isOn: () => true });
  return { store, clock, counters, service };
}

function effect(startedAtMs, durationMs) {
  return { alive: true, startedAtMs, durationMs };
}

function factOf(module, state, extra = {}) {
  return { characterId: CHAR, shipId: SHIP, shipTypeId: RIFTER.productTypeId, moduleId: 7001,
    typeId: module.productTypeId, chargeTypeId: 0, bankSize: 1, kind: KIND.OFFENSIVE, startedAtMs: state.startedAtMs, durationMs: state.durationMs,
    probe: () => state, ...extra };
}

module.exports = ({ test }) => {
  test("usage award respects type day, character day, max percent and claimed", () => {
    const c = cfg();
    const award = (row, extra = {}) => usageAward({ row, entry: GUN, cfg: c, want: 10, dayType: 0, dayCharacter: 0,
      ...extra });
    assert.deepEqual(award(null), { add: 10, capped: null });
    assert.deepEqual(award(null, { dayType: 45 }), { add: 5, capped: "TYPE_DAY" });
    assert.deepEqual(award(null, { dayCharacter: 297 }), { add: 3, capped: "CHARACTER_DAY" });
    assert.deepEqual(award({ points: 600, pointsUsage: 498, claimedAtMs: null }), { add: 2, capped: "MAX_PERCENT" });
    assert.deepEqual(award({ points: 995, pointsUsage: 0, claimedAtMs: null }), { add: 5, capped: "READY" });
    assert.deepEqual(award({ points: 1000, pointsUsage: 0, claimedAtMs: null }), { add: 0, capped: "READY" });
    assert.deepEqual(award({ points: 10, pointsUsage: 0, claimedAtMs: 5 }), { add: 0, capped: "CLAIMED" });
    assert.deepEqual(award(null, { dayType: 60 }), { add: 0, capped: "TYPE_DAY" });
    assert.equal(cyclesSince(1000, 1000, 2000, 500), 0);
    assert.equal(cyclesSince(1000, 900, 2000, 500), 0);
    assert.equal(cyclesSince(1000, 7000, 2000, 500), 3);
    assert.equal(cyclesSince(1000, 3000, 100, 500), 4);
    assert.equal(cyclesSince(1000, 1100, 2000, 500), 1);
    assert.equal(dayKeyOf(3 * DAY_MS + 5), 3);
  });

  test("store v4 migrates v3 data and writes usage points with daily rows", () => {
    const Database = sqliteDatabase();
    const dir = tempDir("store-v4");
    const filePath = path.join(dir, "blueprintResearch.sqlite");
    try {
      const v3 = new Database(filePath);
      for (const version of [1, 2, 3]) MIGRATIONS[version](v3, 1000);
      v3.pragma("user_version = 3");
      v3.prepare(`INSERT INTO progress (character_id, product_type_id, blueprint_type_id, points, points_analysis,
        updated_at_ms) VALUES (?, ?, ?, 42, 10, 1000)`).run(CHAR, HOB.productTypeId, HOB.blueprintTypeId);
      v3.prepare(`INSERT INTO no_points (character_id, product_type_id, stock, bought, built, updated_at_ms)
        VALUES (?, ?, 5, 3, 2, 1000)`).run(CHAR, HOB.productTypeId);
      v3.prepare(`INSERT INTO analysis_ops (op_key, quote_id, character_id, item_id, type_id, blueprint_type_id,
        quantity, gain, no_points_used, state, custody_key, created_at_ms, updated_at_ms)
        VALUES ('op1', 'q1', ?, 5, ?, ?, 1, 10, 0, 'DONE', 'c1', 1000, 1000)`)
        .run(CHAR, HOB.productTypeId, HOB.blueprintTypeId);
      const tables = ["progress", "no_points", "analysis_ops"];
      const snapshot = (db) => Object.fromEntries(tables.map((table) => [table,
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
      const before = snapshot(v3);
      v3.close();

      const opened = openStore({ Database, filePath, now: () => 2000 });
      assert.equal(opened.ok, true, opened.detail);
      const store = opened.store;
      assert.equal(store.getProgress(CHAR, HOB.productTypeId).pointsUsage, 0);
      assert.deepEqual(store.addUsagePoints(CHAR, DAY, [{ ...HOB, add: 4 }]), { ok: true, changed: 1 });
      const row = store.getProgress(CHAR, HOB.productTypeId);
      assert.equal(row.points, 46);
      assert.equal(row.pointsUsage, 4);
      assert.equal(row.pointsAnalysis, 10);
      assert.deepEqual(store.addPoints(CHAR, [{ ...RIFTER, add: 1, source: "scan" }]), { ok: true, changed: 1 });
      assert.equal(store.markClaimed(CHAR, RIFTER.productTypeId, { tokenId: 1, atMs: 2000 }).ok, true);
      assert.deepEqual(store.addUsagePoints(CHAR, DAY, [{ ...RIFTER, add: 3 }]), { ok: true, changed: 0 });
      assert.equal(store.getProgress(CHAR, RIFTER.productTypeId).points, 1);
      const day = store.getUsageDay(CHAR, DAY, [HOB.productTypeId, RIFTER.productTypeId]);
      assert.equal(day.ok, true);
      assert.equal(day.total, 4);
      assert.deepEqual([...day.byType], [[HOB.productTypeId, 4]]);
      assert.deepEqual(store.addUsagePoints(CHAR, DAY - 9, [{ ...HOB, add: 1 }]), { ok: true, changed: 1 });
      assert.deepEqual(store.pruneUsageDaily(DAY - 5, 10), { ok: true, removed: 1 });
      assert.equal(store.getUsageDay(CHAR, DAY, [HOB.productTypeId]).total, 4);
      assert.equal(store.addUsagePoints(CHAR, -1, [{ ...HOB, add: 1 }]).reason, "BAD_INPUT");
      store.close();

      const raw = new Database(filePath);
      try {
        assert.equal(raw.pragma("user_version", { simple: true }), SCHEMA_VERSION);
        assert.equal(SCHEMA_VERSION, 6);
        const after = snapshot(raw);
        assert.deepEqual(after.no_points, before.no_points);
        assert.deepEqual(after.analysis_ops, before.analysis_ops.map((op) => ({ ...op, mode: "analysis",
          target_type_id: null, target_blueprint_type_id: null })));
        assert.equal(after.progress[0].points_analysis, before.progress[0].points_analysis);
      } finally {
        raw.close();
      }
    } finally {
      removeDir(dir);
    }
  });

  test("offensive bank counts module and charge cycles once", () => {
    const env = setup();
    try {
      const gun = effect(env.clock.ms, 2000);
      const fact = factOf(GUN, gun, { chargeTypeId: AMMO.productTypeId, bankSize: 2 });
      assert.deepEqual(env.service.onActivation(fact), { ok: true, tracked: true });
      gun.startedAtMs += 3 * 2000;
      const sampled = env.service.sample(env.clock.ms + 6000);
      assert.equal(sampled.cycles, 3);
      assert.equal(sampled.tracked, 1);
      const first = env.service.flush(env.clock.ms + 6000);
      assert.deepEqual(first, { ok: true, rows: 2, characters: 1, points: 4, capped: 0, errors: 0 });
      assert.equal(env.store.getProgress(CHAR, GUN.productTypeId).pointsUsage, 2);
      assert.equal(env.store.getProgress(CHAR, AMMO.productTypeId).pointsUsage, 2);
      assert.deepEqual(env.service.flush(env.clock.ms + 6000),
        { ok: true, rows: 0, characters: 0, points: 0, capped: 0, errors: 0 });
      assert.equal(env.service.sample(env.clock.ms + 6000).cycles, 0);
      gun.alive = false;
      const dead = env.service.sample(env.clock.ms + 8000);
      assert.equal(dead.removed, 1);
      assert.equal(dead.tracked, 0);
      assert.equal(env.counters.cycles, 4);
    } finally {
      env.store.close();
    }
  });

  test("local cycles and hull time only inside the combat window", () => {
    const env = setup({ usageCyclesPerPoint: 1, usageHullMsPerPoint: 1000 });
    try {
      const start = env.clock.ms;
      const rep = effect(start, 5000);
      assert.equal(env.service.onActivation(factOf(REP, rep, { moduleId: 7002, kind: KIND.LOCAL })).ok, true);
      assert.equal(env.counters.localNoCombat, 1);
      rep.startedAtMs += 2 * 5000;
      const idle = env.service.sample(start + 10000);
      assert.equal(idle.cycles, 0);
      assert.equal(idle.hullMs, 0);
      assert.equal(env.counters.localNoCombat, 2);

      env.clock.ms = start + 11000;
      const gun = effect(env.clock.ms, 2000);
      assert.equal(env.service.onActivation(factOf(GUN, gun)).ok, true);
      rep.startedAtMs += 5000;
      gun.startedAtMs += 4 * 2000;
      const fight = env.service.sample(start + 19000);
      assert.equal(fight.cycles, 5);
      assert.equal(fight.hullMs, 8000);

      gun.alive = false;
      rep.startedAtMs += 9 * 5000;
      const after = env.service.sample(start + 60000);
      assert.equal(after.cycles, 0);
      assert.equal(after.hullMs, 0);
      assert.equal(after.tracked, 1);

      assert.equal(env.service.flush(start + 70000).ok, true);
      assert.equal(env.store.getProgress(CHAR, REP.productTypeId).pointsUsage, 1);
      assert.equal(env.store.getProgress(CHAR, GUN.productTypeId).pointsUsage, 5);
      assert.equal(env.store.getProgress(CHAR, RIFTER.productTypeId).pointsUsage, 8);
    } finally {
      env.store.close();
    }
  });

  test("character daily cap spans products of one flush and resets next day", () => {
    const env = setup({ usageDailyPointsPerCharacter: 3 });
    try {
      const start = env.clock.ms;
      const gun = effect(start, 2000);
      env.service.onActivation(factOf(GUN, gun, { chargeTypeId: AMMO.productTypeId, bankSize: 2 }));
      const fire = (cycles, atMs) => {
        gun.startedAtMs += cycles * 2000;
        env.service.sample(atMs);
      };
      fire(3, start + 6000);
      const first = env.service.flush(start + 6000);
      assert.equal(first.points, 3);
      assert.equal(first.capped, 1);
      assert.equal(env.store.getUsageDay(CHAR, DAY, [GUN.productTypeId, AMMO.productTypeId]).total, 3);
      fire(4, start + 14000);
      const second = env.service.flush(start + 14000);
      assert.equal(second.points, 0);
      assert.equal(second.capped, 4);
      fire(4, start + 22000);
      const nextDay = env.service.flush(start + DAY_MS);
      assert.equal(nextDay.points, 3);
      assert.equal(env.store.getUsageDay(CHAR, DAY + 1, [GUN.productTypeId, AMMO.productTypeId]).total, 3);
    } finally {
      env.store.close();
    }
  });

  test("fractional leftovers expire after the idle time", () => {
    const env = setup({ usagePendingIdleMs: 60000 });
    try {
      const gun = effect(env.clock.ms, 2000);
      env.service.onActivation(factOf(GUN, gun));
      env.service.flush(env.clock.ms + 60000);
      assert.equal(env.counters.pendingExpired, 0);
      env.service.flush(env.clock.ms + 60001);
      assert.equal(env.counters.pendingExpired, 1);
    } finally {
      env.store.close();
    }
  });

  test("leftovers behind the flush row limit still expire", () => {
    const run = (maxRows) => {
      const env = setup({ usagePendingIdleMs: 60000, usageFlushMaxRows: maxRows });
      try {
        const start = env.clock.ms;
        const gun = effect(start, 2000);
        env.service.onActivation(factOf(GUN, gun, { chargeTypeId: AMMO.productTypeId, bankSize: 2 }));
        env.service.onActivation(factOf(REP, effect(start, 2000), { moduleId: 7002, kind: KIND.UTILITY }));
        gun.startedAtMs += 3 * 2000;
        env.service.sample(start + 6000);
        const first = env.service.flush(start + 60001);
        return { rows: first.rows, expired: env.counters.pendingExpired,
          next: env.service.flush(start + 60001).rows };
      } finally {
        env.store.close();
      }
    };
    const unlimited = run(100);
    const limited = run(1);
    assert.equal(unlimited.rows, 2);
    assert.ok(unlimited.expired >= 1);
    assert.deepEqual(limited, { rows: 1, expired: unlimited.expired, next: 1 });
  });

  test("full pending table logs once and frees after expiry", () => {
    const store = memoryStore();
    const lines = [];
    const clock = { ms: DAY * DAY_MS };
    const counters = createUsageCounters();
    const service = createUsageService({ store, catalog: fakeCatalog(), counters, log: { log: (line) => lines.push(line) },
      cfg: cfg({ usageMaxPending: 1, usagePendingIdleMs: 60000 }), now: () => clock.ms, isOn: () => true });
    try {
      assert.equal(service.onActivation(factOf(GUN, effect(clock.ms, 2000))).ok, true);
      for (const moduleId of [7002, 7003, 7004]) {
        service.onActivation(factOf(REP, effect(clock.ms, 2000), { moduleId, kind: KIND.UTILITY }));
      }
      assert.equal(counters.pendingDropped, 3);
      assert.equal(lines.filter((line) => line.includes("pending entries reached")).length, 1);
      clock.ms += 60001;
      service.flush(clock.ms);
      assert.equal(counters.pendingExpired, 1);
      service.onActivation(factOf(REP, effect(clock.ms, 2000), { moduleId: 7005, kind: KIND.UTILITY }));
      assert.equal(counters.pendingDropped, 3);
      assert.equal(lines.length, 1);
    } finally {
      store.close();
    }
  });

  test("failed store write keeps units for the next flush", () => {
    let failures = 1;
    const env = setup({}, (store) => ({ ...store, addUsagePoints: (...args) => {
      if (failures > 0) {
        failures -= 1;
        return { ok: false, reason: "STORE_WRITE_FAILED" };
      }
      return store.addUsagePoints(...args);
    } }));
    try {
      const gun = effect(env.clock.ms, 2000);
      env.service.onActivation(factOf(GUN, gun));
      gun.startedAtMs += 7 * 2000;
      env.service.sample(env.clock.ms + 14000);
      assert.deepEqual(env.service.flush(env.clock.ms + 14000),
        { ok: true, rows: 1, characters: 0, points: 0, capped: 0, errors: 1 });
      assert.equal(env.store.getProgress(CHAR, GUN.productTypeId), null);
      assert.deepEqual(env.service.flush(env.clock.ms + 14000),
        { ok: true, rows: 1, characters: 1, points: 2, capped: 0, errors: 0 });
      assert.deepEqual(env.service.flush(env.clock.ms + 14000),
        { ok: true, rows: 0, characters: 0, points: 0, capped: 0, errors: 0 });
      assert.equal(env.store.getProgress(CHAR, GUN.productTypeId).pointsUsage, 2);
      assert.equal(env.counters.flushErrors, 1);
    } finally {
      env.store.close();
    }
  });
};
