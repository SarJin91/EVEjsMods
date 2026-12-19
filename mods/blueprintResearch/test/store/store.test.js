"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openStore, SCHEMA_VERSION, MIGRATIONS } = require("../../lib/store/blueprintResearchStore");
const { sqliteDatabase, tempDir, removeDir } = require("../helpers");

const CHAR = 90000001;
const HOB = Object.freeze({ productTypeId: 2454, blueprintTypeId: 2455 });
const RIFTER = Object.freeze({ productTypeId: 587, blueprintTypeId: 691 });

module.exports = ({ test }) => {
  test("store restart and idempotency", () => {
    const Database = sqliteDatabase();
    const dir = tempDir("store");
    const filePath = path.join(dir, "nested", "blueprintResearch.sqlite");
    let clock = 1000;
    const now = () => clock;
    try {
      const first = openStore({ Database, filePath, now });
      assert.equal(first.ok, true, first.detail);
      let store = first.store;
      assert.deepEqual(store.addPoints(CHAR, [{ ...HOB, add: 7, source: "scan" }]), { ok: true, changed: 1 });
      const kill = { killKey: "boot-a:1", characterId: CHAR, npcEntityId: 5001, npcTypeId: 23, systemId: 30000142,
        seed: "s1", drop: { kind: "BPC", ...HOB }, points: [{ ...HOB, add: 3 }, { ...RIFTER, add: 3 }] };
      assert.deepEqual(store.recordKill(kill), { ok: true, duplicate: false });
      store.close();

      clock = 2000;
      const second = openStore({ Database, filePath, now });
      assert.equal(second.ok, true, second.detail);
      store = second.store;
      const hob = store.getProgress(CHAR, HOB.productTypeId);
      assert.equal(hob.points, 10);
      assert.equal(hob.pointsScan, 7);
      assert.equal(hob.pointsKill, 3);
      assert.equal(hob.bpcDropped, 1);
      assert.equal(hob.bpoDropped, 0);
      assert.equal(store.getProgress(CHAR, RIFTER.productTypeId).points, 3);
      assert.deepEqual(store.listProgress(CHAR, { limit: 5 }).map((r) => r.productTypeId), [2454, 587]);

      assert.deepEqual(store.recordKill(kill), { ok: true, duplicate: true });
      const again = store.getProgress(CHAR, HOB.productTypeId);
      assert.equal(again.points, 10);
      assert.equal(again.bpcDropped, 1);
      assert.equal(again.version, hob.version);

      assert.deepEqual(store.markClaimed(CHAR, HOB.productTypeId, { tokenId: 700000001, atMs: 2000 }),
        { ok: true, alreadyClaimed: false });
      assert.deepEqual(store.markClaimed(CHAR, HOB.productTypeId, { tokenId: 700000001, atMs: 2001 }),
        { ok: true, alreadyClaimed: true });
      assert.deepEqual(store.addPoints(CHAR, [{ ...HOB, add: 50, source: "kill" }]), { ok: true, changed: 0 });
      const closed = store.getProgress(CHAR, HOB.productTypeId);
      assert.equal(closed.points, 10);
      assert.equal(closed.claimedAtMs, 2000);
      assert.equal(closed.claimTokenId, 700000001);
      assert.deepEqual(store.listProgress(CHAR, { limit: 5 }).map((r) => r.productTypeId), [587, 2454]);
      store.close();

      const raw = new Database(filePath);
      assert.equal(raw.pragma("user_version", { simple: true }), SCHEMA_VERSION);
      assert.equal(raw.prepare("SELECT value FROM meta WHERE key = 'boot_count'").get().value, "2");
      raw.pragma("user_version = 99");
      raw.close();
      const future = openStore({ Database, filePath, now });
      assert.equal(future.ok, false);
      assert.equal(future.reason, "SCHEMA_FUTURE");
    } finally {
      removeDir(dir);
    }
  });

  test("store migrates v1 to v2", () => {
    const Database = sqliteDatabase();
    const dir = tempDir("store-v2");
    const filePath = path.join(dir, "blueprintResearch.sqlite");
    const now = () => 5000;
    try {
      const v1 = new Database(filePath);
      MIGRATIONS[1](v1, 1000);
      v1.pragma("user_version = 1");
      v1.prepare(`INSERT INTO progress (character_id, product_type_id, blueprint_type_id, points, updated_at_ms)
        VALUES (?, ?, ?, ?, ?)`).run(CHAR, HOB.productTypeId, HOB.blueprintTypeId, 42, 1000);
      v1.prepare(`INSERT INTO kills (kill_key, character_id, npc_entity_id, npc_type_id, system_id, seed, drop_kind,
        points_awarded, created_at_ms) VALUES ('k1', ?, 1, 2, 3, 's', 'NONE', 3, 1000)`).run(CHAR);
      const before = { progress: v1.prepare("SELECT * FROM progress").all(),
        kills: v1.prepare("SELECT * FROM kills").all() };
      v1.close();

      const opened = openStore({ Database, filePath, now });
      assert.equal(opened.ok, true, opened.detail);
      const store = opened.store;
      assert.equal(store.getNoPoints(CHAR, HOB.productTypeId), null);
      assert.equal(store.getProgress(CHAR, HOB.productTypeId).points, 42);
      store.close();

      const raw = new Database(filePath);
      assert.equal(raw.pragma("user_version", { simple: true }), SCHEMA_VERSION);
      assert.deepEqual(raw.prepare("SELECT * FROM progress").all(),
        before.progress.map((row) => ({ ...row, points_analysis: 0, points_usage: 0, points_flow: 0, points_lab: 0 })));
      assert.deepEqual(raw.prepare("SELECT * FROM kills").all(), before.kills);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM no_points").get().n, 0);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM no_points_events").get().n, 0);
      raw.pragma("journal_mode = DELETE");
      raw.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
      raw.close();

      const bytes = fs.readFileSync(filePath);
      const future = openStore({ Database, filePath, now });
      assert.equal(future.ok, false);
      assert.equal(future.reason, "SCHEMA_FUTURE");
      assert.deepEqual(fs.readFileSync(filePath), bytes);
      const check = new Database(filePath);
      assert.equal(check.pragma("user_version", { simple: true }), SCHEMA_VERSION + 1);
      check.close();
    } finally {
      removeDir(dir);
    }
  });

  test("store migrates v2 to v3", () => {
    const Database = sqliteDatabase();
    const dir = tempDir("store-v3");
    const filePath = path.join(dir, "blueprintResearch.sqlite");
    const now = () => 7000;
    try {
      const v2 = new Database(filePath);
      MIGRATIONS[1](v2, 1000);
      MIGRATIONS[2](v2, 1000);
      v2.pragma("user_version = 2");
      v2.prepare(`INSERT INTO progress (character_id, product_type_id, blueprint_type_id, points, updated_at_ms)
        VALUES (?, ?, ?, ?, ?)`).run(CHAR, HOB.productTypeId, HOB.blueprintTypeId, 42, 1000);
      v2.prepare(`INSERT INTO kills (kill_key, character_id, npc_entity_id, npc_type_id, system_id, seed, drop_kind,
        points_awarded, created_at_ms) VALUES ('k1', ?, 1, 2, 3, 's', 'NONE', 3, 1000)`).run(CHAR);
      v2.prepare(`INSERT INTO no_points (character_id, product_type_id, stock, bought, built, updated_at_ms)
        VALUES (?, ?, 5, 3, 2, 1000)`).run(CHAR, HOB.productTypeId);
      v2.prepare(`INSERT INTO no_points_events (event_key, character_id, product_type_id, quantity, source,
        created_at_ms) VALUES ('e1', ?, ?, 3, 'market', 1000)`).run(CHAR, HOB.productTypeId);
      const tables = ["progress", "kills", "no_points", "no_points_events"];
      const snapshot = (db) => Object.fromEntries(tables.map((table) => [table,
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
      const before = snapshot(v2);
      for (const table of tables) assert.equal(before[table].length, 1, table);
      v2.close();

      const opened = openStore({ Database, filePath, now });
      assert.equal(opened.ok, true, opened.detail);
      const store = opened.store;
      assert.equal(store.getProgress(CHAR, HOB.productTypeId).points, 42);
      assert.equal(store.getProgress(CHAR, HOB.productTypeId).pointsAnalysis, 0);
      assert.deepEqual(store.listPendingAnalysisOps(10), []);
      assert.deepEqual(store.countAnalysisOps("q"), { ok: true, count: 0 });
      store.close();

      const raw = new Database(filePath);
      try {
        assert.equal(raw.pragma("user_version", { simple: true }), SCHEMA_VERSION);
        assert.deepEqual(snapshot(raw), { ...before,
          progress: before.progress.map((row) => ({ ...row, points_analysis: 0, points_usage: 0, points_flow: 0,
            points_lab: 0 })) });
        assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM analysis_ops").get().n, 0);
      } finally {
        raw.close();
      }
    } finally {
      removeDir(dir);
    }
  });

  test("store migrates v4 to v5", () => {
    const Database = sqliteDatabase();
    const dir = tempDir("store-v5");
    const filePath = path.join(dir, "blueprintResearch.sqlite");
    const now = () => 9000;
    try {
      const v4 = new Database(filePath);
      for (let version = 1; version <= 4; version += 1) MIGRATIONS[version](v4, 1000);
      v4.pragma("user_version = 4");
      v4.prepare(`INSERT INTO progress (character_id, product_type_id, blueprint_type_id, points, points_usage,
        claimed_at_ms, claim_token_id, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(CHAR, HOB.productTypeId, HOB.blueprintTypeId, 1000, 40, 5000, 700000009, 1000);
      v4.prepare(`INSERT INTO progress (character_id, product_type_id, blueprint_type_id, points, updated_at_ms)
        VALUES (?, ?, ?, ?, ?)`).run(CHAR, RIFTER.productTypeId, RIFTER.blueprintTypeId, 77, 1000);
      v4.prepare(`INSERT INTO usage_daily (character_id, day_key, product_type_id, points)
        VALUES (?, 3, ?, 40)`).run(CHAR, HOB.productTypeId);
      const tables = ["progress", "usage_daily"];
      const snapshot = (db) => Object.fromEntries(tables.map((table) => [table,
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
      const before = snapshot(v4);
      v4.close();

      const opened = openStore({ Database, filePath, now });
      assert.equal(opened.ok, true, opened.detail);
      const store = opened.store;
      assert.equal(SCHEMA_VERSION, 6);
      assert.equal(store.getProgress(CHAR, RIFTER.productTypeId).pointsFlow, 0);
      assert.deepEqual(store.addSourcePoints(CHAR, 3, "flow", [{ ...RIFTER, add: 5 }]), { ok: true, changed: 1 });
      const day = store.getSourceDay(CHAR, 3, "flow", [RIFTER.productTypeId]);
      assert.equal(day.total, 5);
      assert.equal(day.perType.get(RIFTER.productTypeId), 5);
      assert.equal(store.getProgress(CHAR, RIFTER.productTypeId).pointsFlow, 5);
      assert.equal(store.getSourceDay(CHAR, 3, "nope", []).reason, "BAD_INPUT");
      store.close();

      const raw = new Database(filePath);
      try {
        assert.equal(raw.pragma("user_version", { simple: true }), SCHEMA_VERSION);
        const after = snapshot(raw);
        assert.deepEqual(after.usage_daily, before.usage_daily);
        assert.deepEqual(after.progress[0], { ...before.progress[0], points_flow: 0, points_lab: 0 });
        MIGRATIONS[5](raw, 9000);
        assert.deepEqual(snapshot(raw), after);
        assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM daily_points").get().n, 1);
      } finally {
        raw.close();
      }
    } finally {
      removeDir(dir);
    }
  });

  test("store migrates v5 to v6 and keeps analysis ops and points", () => {
    const Database = sqliteDatabase();
    const dir = tempDir("store-v6");
    const filePath = path.join(dir, "blueprintResearch.sqlite");
    try {
      const v5 = new Database(filePath);
      for (let version = 1; version <= 5; version += 1) MIGRATIONS[version](v5, 1000);
      v5.pragma("user_version = 5");
      v5.prepare(`INSERT INTO progress (character_id, product_type_id, blueprint_type_id, points, points_flow,
        updated_at_ms) VALUES (?, ?, ?, 30, 30, 1000)`).run(CHAR, HOB.productTypeId, HOB.blueprintTypeId);
      v5.prepare(`INSERT INTO analysis_ops (op_key, quote_id, character_id, item_id, type_id, blueprint_type_id,
        quantity, gain, no_points_used, state, custody_key, created_at_ms, updated_at_ms)
        VALUES ('old', 'q', ?, 5, ?, ?, 1, 10, 0, 'PENDING', 'c', 1000, 1000)`)
        .run(CHAR, RIFTER.productTypeId, RIFTER.blueprintTypeId);
      v5.close();

      const opened = openStore({ Database, filePath, now: () => 2000 });
      assert.equal(opened.ok, true, opened.detail);
      const store = opened.store;
      const old = store.getAnalysisOp("old");
      assert.deepEqual([old.mode, old.state, old.gain], ["analysis", "PENDING", 10]);
      const row = store.getProgress(CHAR, HOB.productTypeId);
      assert.deepEqual([row.points, row.pointsFlow, row.pointsLab], [30, 30, 0]);
      assert.equal(store.insertAnalysisOps([{ opKey: "lab", quoteId: "lq", characterId: CHAR, itemId: 6, typeId: 34,
        blueprintTypeId: HOB.blueprintTypeId, quantity: 5, gain: 7, noPointsUsed: 0, custodyKey: "lc", mode: "lab",
        targetTypeId: HOB.productTypeId, targetBlueprintTypeId: HOB.blueprintTypeId }]).ok, true);
      const done = store.finishAnalysisOp("lab", 3);
      assert.deepEqual([done.changed, done.mode, done.productTypeId, done.gain], [true, "lab", HOB.productTypeId, 7]);
      assert.deepEqual(store.finishAnalysisOp("old").mode, "analysis");
      const after = store.getProgress(CHAR, HOB.productTypeId);
      assert.deepEqual([after.points, after.pointsLab], [37, 7]);
      assert.equal(store.getSourceDay(CHAR, 3, "lab", [HOB.productTypeId]).perType.get(HOB.productTypeId), 7);
      store.close();
    } finally {
      removeDir(dir);
    }
  });
};
