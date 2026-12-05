"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { startCorpMemory, createUnavailableCorpMemory } = require("../../lib/corpMemory");
const { settingsOf, TIER, FAVOR_TIER } = require("../../lib/corpMemory/schema");
const { planKill, planOffense, planHelp, favorTierOf } = require("../../lib/corpMemory/rules");
const { MIGRATIONS, LATEST_SCHEMA_VERSION } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { cfg, withFile, open, boot, loadDriver, T0 } = require("./service.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const CORP_A = 1000125;
const CORP_B = 1000126;
const CORP_C = 1000127;
const FACTION = 500001;
const SYS = 30000142;

const BASE = Object.freeze({ enabled: true, heatPerKill: 10, heatMax: 100, halfLifeMs: 1000, tierWary: 10,
  tierHostile: 30, tierVendetta: 60, forgetBelow: 1, maxRows: 100, maxOwnersPerCharacter: 4, pruneEveryMs: 60000,
  pruneBatch: 10, excludeKinds: "", heatPerTheft: 5, favorPerDefense: 3, favorPerJob: 15, favorMax: 100,
  favorHalfLifeMs: 1000, favorTierGrateful: 10, favorTierTrusted: 30, favorTierHonored: 60,
  favorLossOnKillPermille: 500 });

function settings(extra = {}) {
  const r = settingsOf({ corpMemory: { ...BASE, ...extra } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function openAt(driver, file, migrations) {
  seedDbFile(driver, file, { migrations, seed: 1 });
  const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
    busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations });
  assert.ok(opened.ok, JSON.stringify(opened));
  return opened;
}

function sqlRows(opened, sql) {
  const r = opened.store.transaction("test.read", (db) => db.prepare(sql).all()
    .map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

let victim = 700000;
function kill(characterId, ownerId, extra = {}) {
  victim += 1;
  return { characterId, ownerId, ownerSource: "owner", victimFactionId: 500010, victimId: victim,
    victimTypeId: 621, systemId: SYS, atMs: T0 + victim, kind: "npc", ...extra };
}

const theft = (characterId, ownerId, key, extra = {}) => ({ characterId, ownerId, ownerKind: "npc_corp",
  factionId: FACTION, kind: "theft", key, systemId: SYS, atMs: T0 + 1, ...extra });
const help = (characterId, ownerId, key, kind = "job") => ({ characterId, ownerId, kind, key, systemId: SYS,
  atMs: T0 + 2 });
const on = (extra = {}) => cfg({ theftEnabled: true, favorEnabled: true, ...extra });

module.exports = ({ test, skip }) => {
  test("CPM28 rules: theft raises heat past HOSTILE, help raises favor past TRUSTED, kill erodes favor, dedupe",
    () => {
      const s = settings();
      const now = 2000;
      const killed = planKill(null, { characterId: 7, ownerId: CORP_A, ownerKind: "npc_corp", victimFactionId: FACTION,
        victimId: 1, systemId: SYS, atMs: 100, kind: "npc" }, now, s).row;
      const warm = { ...killed, heat: 28, heatAt: now };
      const stolen = planOffense(warm, theft(7, CORP_A, "h1", { atMs: 300 }), now, s);
      assert.deepStrictEqual([stolen.tierFrom, stolen.tierTo, stolen.row.heat], [TIER.WARY, TIER.HOSTILE, 33]);
      assert.deepStrictEqual([stolen.row.thefts, stolen.row.kills, stolen.row.lastTheftKey, stolen.row.lastTheftAt,
        stolen.row.lastKind, stolen.row.version, stolen.row.favor], [1, 1, "h1", 300, "theft", 2, 0]);
      assert.deepStrictEqual(planOffense(stolen.row, theft(7, CORP_A, "h1"), now, s), { duplicate: true });
      const fresh = planOffense(null, theft(8, CORP_A, "h2", { atMs: 400 }), now, s).row;
      assert.deepStrictEqual([fresh.kills, fresh.thefts, fresh.firstAt, fresh.lastKillAt, fresh.heat, fresh.factionId],
        [0, 1, 400, 0, 5, FACTION]);

      const h1 = planHelp(null, help(7, FACTION, "j1"), now, s);
      assert.deepStrictEqual([h1.favorFrom, h1.favorTo, h1.row.favor, h1.row.heat, h1.row.ownerKind, h1.row.factionId,
        h1.row.helps, h1.row.kills], [FAVOR_TIER.NONE, FAVOR_TIER.GRATEFUL, 15, 0, "faction", FACTION, 1, 0]);
      const h2 = planHelp(h1.row, help(7, FACTION, "j2"), now, s);
      assert.deepStrictEqual([h2.favorFrom, h2.favorTo, h2.row.favor, h2.row.helps],
        [FAVOR_TIER.GRATEFUL, FAVOR_TIER.TRUSTED, 30, 2]);
      assert.deepStrictEqual(planHelp(h2.row, help(7, FACTION, "j2"), now, s), { duplicate: true });
      assert.strictEqual(planHelp(null, help(7, FACTION, "d1", "defense"), now, settings({ favorPerDefense: 0 }))
        .kindOff, true);

      const hurt = planKill({ ...h2.row, favor: 40, favorAt: now }, { characterId: 7, ownerId: FACTION,
        ownerKind: "faction", victimFactionId: FACTION, victimId: 2, systemId: SYS, atMs: 500, kind: "navy" }, now, s);
      assert.deepStrictEqual([hurt.row.favor, hurt.favorEroded, hurt.favorFrom, hurt.favorTo, hurt.row.helps],
        [20, true, FAVOR_TIER.TRUSTED, FAVOR_TIER.GRATEFUL, 2]);
      assert.strictEqual(planKill(null, { characterId: 7, ownerId: CORP_B, ownerKind: "npc_corp", victimId: 3,
        systemId: SYS, atMs: 600, kind: "npc" }, now, s).favorEroded, false);
      assert.deepStrictEqual([9, 10, 30, 60].map((f) => favorTierOf(f, s)), [FAVOR_TIER.NONE, FAVOR_TIER.GRATEFUL,
        FAVOR_TIER.TRUSTED, FAVOR_TIER.HONORED]);
    });

  test("CPM31 settings: favor thresholds out of order refuse the start, W382 and W383 warnings", () => {
    assert.strictEqual(settingsOf({ corpMemory: { ...BASE, favorTierTrusted: 5 } }).ok, false);
    assert.strictEqual(settingsOf({ corpMemory: { ...BASE, favorTierHonored: 120 } }).ok, false);
    const s = settings();
    assert.deepStrictEqual([s.theftEnabled, s.favorEnabled], [false, false]);
    const r = startCorpMemory({ config: cfg({ favorTierTrusted: 5 }), clock: { now: () => T0 },
      persistence: { ok: true, store: { transaction() {
        throw new Error("no load before settings");
      } } } });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, "INVALID_SETTINGS");
    const env = { EVEJS_DATA_ROOT: os.tmpdir() };
    const defaults = config.resolveConfig({ modDir: MOD_DIR, env });
    assert.deepStrictEqual([defaults.config.corpMemory.theftEnabled, defaults.config.corpMemory.favorEnabled],
      [false, false]);
    const bad = config.resolveConfig({ modDir: MOD_DIR, env: { ...env, EVEJS_LNE_CORP_MEMORY_ENABLED: "1",
      EVEJS_LNE_CORP_MEMORY_FAVOR_TIER_TRUSTED: "5" } });
    assert.ok((bad.warnings || []).some((w) => w.includes("(W382)")), JSON.stringify(bad.warnings));
    const orphan = config.resolveConfig({ modDir: MOD_DIR, env: { ...env, EVEJS_LNE_CORP_MEMORY_THEFT_ENABLED: "1" } });
    assert.ok((orphan.warnings || []).some((w) => w.includes("corpMemory.theftEnabled") && w.includes("(W383)")),
      JSON.stringify(orphan.warnings));
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("CPM27 CPM29 CPM30 corp memory v2 on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("CPM27 migration 146 keeps v1 rows, adds zeroed columns, accepts a help-only row, refuses an empty one",
    () => {
      withFile((file) => {
        const before = MIGRATIONS.filter((m) => m.version <= 145);
        const old = openAt(driver, file, before);
        try {
          const w = old.store.transaction("test.v1", (db) => {
            const ins = db.prepare("INSERT INTO world_corp_memory (owner_id, character_id, owner_kind, faction_id, "
              + "heat, heat_at, kills, first_kill_at, last_kill_at, last_victim_id, last_system_id, last_kind, version) "
              + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
            ins.run(CORP_A, 7, "npc_corp", 500010, 12.5, T0, 2, T0 - 50, T0 - 5, 901, SYS, "npc", 2);
            ins.run(FACTION, 8, "faction", FACTION, 40, T0 + 1, 4, T0 - 70, T0 - 1, 0, SYS, "concord", 4);
            return true;
          });
          assert.ok(w.ok, JSON.stringify(w));
        } finally {
          old.store.close("upgrade");
        }
        const up = open(driver, file);
        try {
          assert.strictEqual(up.schemaVersion, LATEST_SCHEMA_VERSION);
          const rows = sqlRows(up, "SELECT owner_id, character_id, owner_kind, faction_id, heat, heat_at, kills, "
            + "thefts, helps, first_at, last_kill_at, last_victim_id, last_theft_at, last_theft_key, favor, favor_at, "
            + "last_help_at, last_help_key, last_system_id, last_kind, version FROM world_corp_memory "
            + "ORDER BY owner_id, character_id");
          const zero = { thefts: 0, helps: 0, last_theft_at: 0, last_theft_key: "", favor: 0, favor_at: 0,
            last_help_at: 0, last_help_key: "" };
          assert.deepStrictEqual(rows, [
            { owner_id: FACTION, character_id: 8, owner_kind: "faction", faction_id: FACTION, heat: 40,
              heat_at: T0 + 1, kills: 4, first_at: T0 - 70, last_kill_at: T0 - 1, last_victim_id: 0, last_system_id: SYS,
              last_kind: "concord", version: 4, ...zero },
            { owner_id: CORP_A, character_id: 7, owner_kind: "npc_corp", faction_id: 500010, heat: 12.5, heat_at: T0,
              kills: 2, first_at: T0 - 50, last_kill_at: T0 - 5, last_victim_id: 901, last_system_id: SYS,
              last_kind: "npc", version: 2, ...zero }]);
          const ddl = sqlRows(up, "SELECT sql FROM sqlite_master WHERE name = 'world_corp_memory'")[0].sql;
          assert.ok(/STRICT/.test(ddl) && /WITHOUT ROWID/.test(ddl), ddl);
          const helpOnly = up.store.transaction("test.v2", (db) => db.prepare(
            "INSERT INTO world_corp_memory (owner_id, character_id, owner_kind, faction_id, heat, heat_at, kills, "
            + "thefts, helps, first_at, last_kill_at, last_system_id, last_kind, version) "
            + "VALUES (?, 9, 'faction', ?, 0, 0, 0, 0, 1, 0, 0, ?, 'job', 1)").run(FACTION, FACTION, SYS));
          assert.ok(helpOnly.ok, JSON.stringify(helpOnly));
          assert.strictEqual(sqlRows(up, "SELECT 1 FROM world_corp_memory WHERE character_id = 9").length, 1);
          const empty = up.store.transaction("test.v2", (db) => db.prepare(
            "INSERT INTO world_corp_memory (owner_id, character_id, owner_kind, faction_id, heat, heat_at, kills, "
            + "first_at, last_kill_at, last_system_id, last_kind, version) "
            + "VALUES (?, 10, 'faction', ?, 0, 0, 0, 0, 0, ?, 'job', 1)").run(FACTION, FACTION, SYS));
          assert.strictEqual(empty.ok, false, "kills + thefts + helps >= 1");
        } finally {
          up.store.close("test_cleanup");
        }
      });
    });

  test("CPM29 service: theft and help tier-ups after commit, duplicate without write, flags off = DISABLED", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, on({ heatPerTheft: 10 }), clock);
        const events = [];
        assert.strictEqual(cm.addListener({ onTierUp: (e) => events.push(["tier", e.kind, e.from, e.to]),
          onOffense: (e) => events.push(["offense", e.thefts, e.tier]),
          onFavorTierUp: (e) => events.push(["favor", e.kind, e.from, e.to, e.favor]) }).ok, true);
        assert.deepStrictEqual(cm.onOffense(theft(7, CORP_A, "t1")), { ok: true, outcome: "RECORDED",
          tierFrom: TIER.NONE, tierTo: TIER.WARY });
        cm.onOffense(theft(7, CORP_A, "t2"));
        assert.strictEqual(cm.onOffense(theft(7, CORP_A, "t3")).tierTo, TIER.HOSTILE);
        assert.deepStrictEqual(cm.onOffense(theft(7, CORP_A, "t3")), { ok: true, outcome: "DUPLICATE" });
        assert.strictEqual(cm.onOffense(theft(7, CORP_A, "")).outcome, "INVALID");
        assert.deepStrictEqual(cm.onHelp(help(7, FACTION, "j1")), { ok: true, outcome: "RECORDED",
          favorFrom: FAVOR_TIER.NONE, favorTo: FAVOR_TIER.GRATEFUL });
        assert.strictEqual(cm.onHelp(help(7, FACTION, "j2")).favorTo, FAVOR_TIER.TRUSTED);
        assert.deepStrictEqual(cm.onHelp(help(7, FACTION, "j2")), { ok: true, outcome: "DUPLICATE" });
        assert.deepStrictEqual(events, [["offense", 1, TIER.WARY], ["tier", "theft", TIER.NONE, TIER.WARY],
          ["offense", 2, TIER.WARY], ["offense", 3, TIER.HOSTILE], ["tier", "theft", TIER.WARY, TIER.HOSTILE],
          ["favor", "job", FAVOR_TIER.NONE, FAVOR_TIER.GRATEFUL, 15],
          ["favor", "job", FAVOR_TIER.GRATEFUL, FAVOR_TIER.TRUSTED, 30]]);
        assert.deepStrictEqual(sqlRows(opened, "SELECT owner_id, thefts, helps, heat, favor, version, last_theft_key, "
          + "last_help_key FROM world_corp_memory ORDER BY owner_id"), [
          { owner_id: FACTION, thefts: 0, helps: 2, heat: 0, favor: 30, version: 2, last_theft_key: "",
            last_help_key: "j2" },
          { owner_id: CORP_A, thefts: 3, helps: 0, heat: 30, favor: 0, version: 3, last_theft_key: "t3",
            last_help_key: "" }]);
        assert.strictEqual(cm.onNpcKill(kill(7, FACTION, { ownerSource: "faction", victimFactionId: FACTION }))
          .outcome, "RECORDED");
        assert.deepStrictEqual(cm.favorOf(7, FACTION), { favor: 15, tier: FAVOR_TIER.GRATEFUL, helps: 2,
          lastHelpAt: T0 + 2 });
        const c = cm.getStatus().counters;
        assert.deepStrictEqual([c.offensesRecorded, c.offenseDuplicate, c.helpsRecorded, c.helpDuplicate,
          c.favorTierUps, c.favorEroded, c.tierUps], [3, 1, 2, 1, 2, 1, 3]);
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const cm = boot(opened, cfg(), { now: () => T0 });
        assert.deepStrictEqual(cm.onOffense(theft(7, CORP_A, "t1")), { ok: true, outcome: "DISABLED" });
        assert.deepStrictEqual(cm.onHelp(help(7, FACTION, "j1")), { ok: true, outcome: "DISABLED" });
        assert.deepStrictEqual(sqlRows(opened, "SELECT owner_id FROM world_corp_memory"), []);
        const kindOff = boot(opened, on({ favorPerDefense: 0 }), { now: () => T0 });
        assert.deepStrictEqual(kindOff.onHelp(help(7, FACTION, "d1", "defense")), { ok: true, outcome: "DISABLED" });
        assert.strictEqual(kindOff.getStatus().counters.helpKindOff, 1);
        assert.deepStrictEqual(sqlRows(opened, "SELECT owner_id FROM world_corp_memory"), []);
        cm.stop("test");
        kindOff.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
    const stub = createUnavailableCorpMemory("STOPPED");
    assert.deepStrictEqual([stub.onOffense(), stub.onHelp(), stub.favoredOf(1), stub.regardOf(1, 2)],
      [{ ok: false, reason: "STOPPED" }, { ok: false, reason: "STOPPED" }, [],
        { grudgeTier: TIER.NONE, favorTier: FAVOR_TIER.NONE, favor: 0 }]);
    assert.deepStrictEqual(stub.favorOf(1, 2), { favor: 0, tier: FAVOR_TIER.NONE, helps: 0, lastHelpAt: null });
  });

  test("CPM30 reads: help-only rows stay out of grudge lists, regardOf per faction, favoredOf skips HOSTILE", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, on({ heatPerTheft: 10 }), clock);
        cm.onHelp(help(7, FACTION, "j1"));
        cm.onHelp(help(7, FACTION, "j2"));
        assert.deepStrictEqual(cm.grudgesOf(7, { minTier: TIER.NONE }), []);
        assert.deepStrictEqual(cm.haters(FACTION, { minTier: TIER.NONE }), []);
        assert.deepStrictEqual(cm.topGrudges(64), []);

        for (let i = 0; i < 2; i += 1) cm.onNpcKill(kill(7, CORP_A, { victimFactionId: FACTION }));
        for (let i = 0; i < 4; i += 1) cm.onNpcKill(kill(7, CORP_B, { victimFactionId: FACTION }));
        for (let i = 0; i < 7; i += 1) cm.onNpcKill(kill(7, CORP_C, { victimFactionId: 500002 }));
        assert.deepStrictEqual(cm.regardOf(7, FACTION), { grudgeTier: TIER.HOSTILE, favorTier: FAVOR_TIER.TRUSTED,
          favor: 30 });
        assert.deepStrictEqual(cm.regardOf(7, 500002), { grudgeTier: TIER.VENDETTA, favorTier: FAVOR_TIER.NONE,
          favor: 0 });
        assert.deepStrictEqual(cm.topGrudges(64).map((g) => g.ownerId), [CORP_C, CORP_B, CORP_A]);

        cm.onHelp(help(8, FACTION, "j3"));
        for (const key of ["s1", "s2", "s3"]) {
          cm.onOffense(theft(8, FACTION, key, { ownerKind: "faction" }));
        }
        cm.onHelp(help(9, FACTION, "d1", "defense"));
        assert.deepStrictEqual(cm.favoredOf(FACTION).map((f) => [f.characterId, f.tier, f.helps]),
          [[7, FAVOR_TIER.TRUSTED, 2]]);
        assert.deepStrictEqual(cm.favoredOf(FACTION, { minTier: FAVOR_TIER.HONORED }), []);
        assert.strictEqual(cm.favorOf(9, FACTION).tier, FAVOR_TIER.NONE);
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  test("CPM31 limits: eviction picks the smallest max(heat, favor), prune keeps a row warm with favor", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, on({ maxOwnersPerCharacter: 2 }), clock);
        cm.onNpcKill(kill(7, CORP_A));
        cm.onHelp(help(7, FACTION, "j1"));
        assert.strictEqual(cm.onNpcKill(kill(7, CORP_B)).outcome, "RECORDED");
        assert.deepStrictEqual(sqlRows(opened, "SELECT owner_id FROM world_corp_memory ORDER BY owner_id")
          .map((r) => r.owner_id), [FACTION, CORP_B]);
        assert.strictEqual(cm.getStatus().counters.rowsEvicted, 1);
        assert.deepStrictEqual(cm.pruneNow(), { ok: true, examined: 2, deleted: 0 });
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });
};
