"use strict";

const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { main, backupNameOf, EXIT } = require("../../tools/resetWorld");
const { seedDbFile } = require("../_support/dbTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const NOW = Date.UTC(2026, 9, 21, 12, 34, 56);
const HASH = "a".repeat(64);

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function journalKeys(driver, file) {
  const db = new driver.Database(file, { fileMustExist: true });
  try {
    db.pragma("locking_mode = EXCLUSIVE");
    return db.prepare("SELECT idempotency_key FROM world_event_journal ORDER BY 1").pluck().all();
  } finally {
    db.close();
  }
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const name = "RW4 resetWorld CLI: dry-run unchanged, lock -> 2, --apply backup quick_check ok, backup exists -> 2";
  const mapName = "RW5 resetWorld --galaxy: free corporations outside the galaxy are closed, their members are free; "
    + "without it and inside the galaxy they stay open";
  if (!driver.ok) {
    for (const n of [name, mapName]) skip(n, `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }
  test(mapName, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-rw-"));
    const file = path.join(tmp, "world.sqlite");
    const galaxy = path.join(tmp, "galaxy.json");
    const lines = [];
    let at = NOW;
    const run = (...argv) => main({ argv: ["--db", file, "--no-vacuum", ...argv], env: {}, now: () => (at += 1000), driver,
      print: (l) => lines.push(l) });
    const withDb = (fn) => {
      const db = new driver.Database(file);
      try {
        return fn(db);
      } finally {
        db.close();
      }
    };
    const corps = () => withDb((db) => db.prepare("SELECT corp_id, state, open, end_reason FROM world_free_corps "
      + "ORDER BY corp_id").raw().all());
    try {
      seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
      fs.writeFileSync(galaxy, JSON.stringify({ systems: [{ id: 30000001 }], pochven: [{ id: 30000002 }] }));
      withDb((db) => {
        const add = db.prepare("INSERT INTO world_free_corps (corp_id, archetype, state, open, name, ticker, sec_band, "
          + "home_system_id, home_station_id, race_faction_id, members_target, isk, seed, name_attempt, next_at, "
          + "founded_at, updated_at, version, ceo_character_id, ceo_source_corporation_id) "
          + "VALUES (?, 'miner', ?, 1, ?, ?, 'highsec', ?, 60000001, 500001, 3, 0, 1, 0, 1, 1, 1, 1, ?, ?)");
        add.run(1, "ACTIVE", "Inside", "IN1", 30000001, null, null);
        add.run(2, "ACTIVE", "Pochven", "IN2", 30000002, null, null);
        add.run(3, "ACTIVE", "Outside", "OUT1", 30000142, null, null);
        add.run(4, "FOUNDING", "New Outside", "OUT2", 30000142, 9001, 98000009);
        add.run(5, "ACTIVE", "Hole", "OUT3", 30000001, null, null);
        db.prepare("INSERT INTO world_free_corp_wh_homes (corp_id, j_system_id, staging_system_id, open, founded_at, "
          + "updated_at, version) VALUES (?, ?, ?, 1, 1, 1, 1)").run(5, 31000005, 30000142);
        db.prepare("INSERT INTO world_free_corp_members (character_id, origin_corp_id, corp_id, state, "
          + "vendor_corporation_id, moves, joined_at, left_at, updated_at, version) "
          + "VALUES (9002, 1, 3, 'MEMBER', 98000003, 1, 1, 1, 1, 1)").run();
      });
      const before = corps();
      assert.strictEqual(run("--apply"), EXIT.OK, lines.join("\n"));
      assert.deepStrictEqual(corps(), before);
      assert.strictEqual(run("--galaxy", path.join(tmp, "missing.json"), "--apply"), EXIT.REFUSED);
      assert.strictEqual(run("--galaxy", galaxy), EXIT.OK, lines.join("\n"));
      assert.ok(lines.some((l) => /outside the galaxy: 3$/.test(l)), lines.join("\n"));
      assert.deepStrictEqual(corps(), before);

      assert.strictEqual(run("--galaxy", galaxy, "--apply"), EXIT.OK, lines.join("\n"));
      assert.deepStrictEqual(corps(), [[1, "ACTIVE", 1, null], [2, "ACTIVE", 1, null],
        [3, "DISSOLVED", 0, "HOME_OUTSIDE_MAP"], [4, "REFUSED", 0, "HOME_OUTSIDE_MAP"],
        [5, "DISSOLVED", 0, "HOME_OUTSIDE_MAP"]]);
      withDb((db) => {
        assert.deepStrictEqual(db.prepare("SELECT character_id, state, corp_id FROM world_free_corp_members "
          + "ORDER BY character_id").raw().all(), [[9001, "FREE", null], [9002, "FREE", null]]);
        assert.strictEqual(db.prepare("SELECT open FROM world_free_corp_wh_homes").pluck().get(), 0);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
  test(name, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-rw-"));
    const file = path.join(tmp, "world.sqlite");
    const lines = [];
    const run = (...argv) => main({ argv: ["--db", file, ...argv], env: {}, now: () => NOW, driver,
      print: (l) => lines.push(l) });
    try {
      seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
      const setup = new driver.Database(file);
      for (const key of ["world:seed:v1:30000001", "lne:std:9000001:20000:k1"]) {
        setup.prepare("INSERT INTO world_event_journal (idempotency_key, kind, aggregate_type, aggregate_id, "
          + "event_type, payload, payload_hash, state, created_at, applied_at) "
          + "VALUES (?, 'APPLY', 'test', 'x', 'TEST', '{}', ?, 'APPLIED', 1, 1)").run(key, HASH);
      }
      setup.close();

      const before = sha256(file);
      assert.strictEqual(run(), EXIT.OK, lines.join("\n"));
      assert.strictEqual(sha256(file), before, "dry-run must not change the file");
      assert.ok(lines.some((l) => l.startsWith("world_event_journal") && l.includes("PARTIAL_JOURNAL")), lines.join("\n"));
      assert.ok(lines.some((l) => l.startsWith("DRY-RUN")), lines.join("\n"));
      const backup = path.join(tmp, backupNameOf(file, NOW));
      assert.strictEqual(path.basename(backup), "world.sqlite.pre-reset-20261021-123456Z");
      assert.strictEqual(fs.existsSync(backup), false);

      const holder = new driver.Database(file);
      try {
        holder.pragma("locking_mode = EXCLUSIVE");
        holder.exec("BEGIN IMMEDIATE");
        holder.exec("COMMIT");
        lines.length = 0;
        assert.strictEqual(run("--apply"), EXIT.REFUSED, lines.join("\n"));
        assert.ok(lines.some((l) => l.includes("the server is running")), lines.join("\n"));
      } finally {
        holder.close();
      }
      assert.strictEqual(fs.existsSync(backup), false, "no backup without the lock");

      lines.length = 0;
      assert.strictEqual(run("--apply"), EXIT.OK, lines.join("\n"));
      assert.ok(fs.existsSync(backup), lines.join("\n"));
      const check = new driver.Database(backup, { fileMustExist: true });
      try {
        check.pragma("locking_mode = EXCLUSIVE");
        assert.strictEqual(check.pragma("quick_check", { simple: true }), "ok");
      } finally {
        check.close();
      }
      assert.deepStrictEqual(journalKeys(driver, backup), ["lne:std:9000001:20000:k1", "world:seed:v1:30000001"]);
      assert.deepStrictEqual(journalKeys(driver, file), ["lne:std:9000001:20000:k1"]);

      lines.length = 0;
      assert.strictEqual(run("--apply"), EXIT.REFUSED, lines.join("\n"));
      assert.ok(lines.some((l) => l.includes("already exists")), lines.join("\n"));
      assert.strictEqual(run("--dry-run", "--apply"), EXIT.USAGE);
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch (_err) {
      }
    }
  });
};
