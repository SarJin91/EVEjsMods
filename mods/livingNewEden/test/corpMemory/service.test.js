"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { startCorpMemory, createUnavailableCorpMemory } = require("../../lib/corpMemory");
const { CORP_MEMORY_METHODS, TIER } = require("../../lib/corpMemory/schema");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { loadDriver } = require("../notices/storeHelper");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const HALF = 3600000;
const CORP_A = 1000125;
const CORP_B = 1000126;
const CORP_C = 1000127;

function cfg(extra = {}) {
  return { enabled: true, modules: { world: { enabled: true } }, corpMemory: { enabled: true, heatPerKill: 10,
    heatMax: 100, halfLifeMs: HALF, tierWary: 10, tierHostile: 30, tierVendetta: 60, forgetBelow: 1, maxRows: 100,
    maxOwnersPerCharacter: 8, pruneEveryMs: 60000, pruneBatch: 50, excludeKinds: "", heatPerTheft: 5,
    favorPerDefense: 3, favorPerJob: 15, favorMax: 100, favorHalfLifeMs: HALF, favorTierGrateful: 10,
    favorTierTrusted: 30, favorTierHonored: 60, favorLossOnKillPermille: 500, ...extra } };
}

function withFile(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-corpmem-"));
  try {
    return fn(path.join(tmp, "world.sqlite"));
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

function open(driver, file, maxRowsPerTransaction = 500) {
  seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
  const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
    busyTimeoutMs: 0, maxRowsPerTransaction, maxWriteMsPerPass: 5, randomSeed: () => 1,
    migrations: MIGRATIONS });
  assert.ok(opened.ok, JSON.stringify(opened));
  return opened;
}

function boot(opened, conf, clock, extra = {}) {
  const timers = [];
  const r = startCorpMemory({ config: conf, clock, persistence: opened, logger: { log() {} },
    classifyOwner: (_id, source) => (source === "faction" ? "faction" : "npc_corp"),
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return { cancel() {}, hasRef: () => false };
    }, ...extra });
  assert.ok(r.ok, JSON.stringify(r));
  return r.corpMemory;
}

function dbRows(opened) {
  const r = opened.store.transaction("test.read", (db) => db.prepare(
    "SELECT owner_id, character_id, kills, heat, version FROM world_corp_memory ORDER BY owner_id, character_id")
    .all().map((x) => ({ ownerId: Number(x.owner_id), characterId: Number(x.character_id), kills: Number(x.kills),
      heat: Number(x.heat), version: Number(x.version) })));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

let victim = 800000;
function kill(characterId, ownerId, extra = {}) {
  victim += 1;
  return { characterId, ownerId, ownerSource: "owner", victimFactionId: 500010, victimId: victim,
    victimTypeId: 621, systemId: 30000142, atMs: T0 + victim, kind: "npc", ...extra };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("CPM2-CPM5 corp memory on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("CPM2 service: kill row and reads, duplicate, one tier-up, facade methods", () => {
    const resolved = config.resolveConfig({ modDir: MOD_DIR,
      env: { EVEJS_DATA_ROOT: os.tmpdir(), EVEJS_LNE_CORP_MEMORY_ENABLED: "1" } });
    assert.deepStrictEqual((resolved.warnings || []).filter((w) => w.includes("corpMemory")
      && !w.includes("(W350)")), []);
    assert.strictEqual(resolved.config.corpMemory.enabled, true);
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, cfg(), clock);
        assert.deepStrictEqual(Object.keys(cm), [...CORP_MEMORY_METHODS]);
        assert.deepStrictEqual(Object.keys(createUnavailableCorpMemory("CORP_MEMORY_DISABLED")),
          [...CORP_MEMORY_METHODS]);
        const k1 = kill(7, CORP_A);
        assert.deepStrictEqual(cm.onNpcKill(k1), { ok: true, outcome: "RECORDED", tierFrom: TIER.NONE,
          tierTo: TIER.WARY });
        assert.deepStrictEqual(cm.heatOf(7, CORP_A), { heat: 10, tier: TIER.WARY, kills: 1, lastKillAt: k1.atMs,
          lastSystemId: 30000142, ownerKind: "npc_corp", factionId: 500010 });
        assert.strictEqual(cm.heatOf(7, CORP_B).tier, TIER.NONE, "no row = NONE");
        assert.deepStrictEqual(cm.grudgesOf(7).map((g) => [g.ownerId, g.tier]), [[CORP_A, TIER.WARY]]);
        assert.deepStrictEqual(cm.haters(CORP_A).map((h) => [h.characterId, h.kills]), [[7, 1]]);
        assert.deepStrictEqual(cm.onNpcKill(k1), { ok: true, outcome: "DUPLICATE" });
        assert.deepStrictEqual(dbRows(opened), [{ ownerId: CORP_A, characterId: 7, kills: 1, heat: 10, version: 1 }]);

        const ups = [];
        const seen = [];
        assert.strictEqual(cm.addListener({ onTierUp: (e) => ups.push(e), onKill: (e) => seen.push(e.kind) }).ok,
          true);
        assert.strictEqual(cm.onNpcKill(kill(7, CORP_A)).outcome, "RECORDED");
        assert.strictEqual(cm.onNpcKill(kill(7, CORP_A, { kind: "navy" })).outcome, "RECORDED");
        assert.strictEqual(cm.onNpcKill(kill(7, CORP_A)).outcome, "RECORDED");
        assert.deepStrictEqual(ups.map((e) => [e.from, e.to, e.heat]), [[TIER.WARY, TIER.HOSTILE, 30]]);
        assert.deepStrictEqual(seen, ["npc", "navy", "npc"]);
        assert.strictEqual(cm.getStatus().counters.tierUps, 2);
        assert.strictEqual(cm.onNpcKill({ characterId: 7 }).outcome, "INVALID");
        cm.stop("test");
        assert.deepStrictEqual(cm.onNpcKill(kill(7, CORP_A)), { ok: false, reason: "STOPPED" });
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  test("CPM3 restart: a second service on the same file decays the heat by the clock, RAM = DB", () => {
    withFile((file) => {
      const clock = { t: T0, now() { return this.t; } };
      let opened = open(driver, file);
      try {
        const cm = boot(opened, cfg(), clock);
        cm.onNpcKill(kill(7, CORP_A));
        cm.onNpcKill(kill(8, CORP_B));
        cm.stop("restart");
      } finally {
        opened.store.close("restart");
      }
      clock.t = T0 + HALF;
      opened = open(driver, file);
      try {
        const cm = boot(opened, cfg(), clock);
        assert.strictEqual(cm.heatOf(7, CORP_A).heat, 5);
        assert.strictEqual(cm.heatOf(7, CORP_A).kills, 1);
        assert.strictEqual(cm.getStatus().rows, dbRows(opened).length);
        assert.deepStrictEqual(cm.haters(CORP_B, { minTier: TIER.NONE }).map((h) => h.characterId), [8]);
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  test("CPM5 limits: owners per character evicts the coldest in the same tx, ROW_CAP, prune", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, cfg({ maxOwnersPerCharacter: 2, maxRows: 3 }), clock);
        cm.onNpcKill(kill(7, CORP_A));
        cm.onNpcKill(kill(7, CORP_B));
        cm.onNpcKill(kill(7, CORP_B));
        assert.strictEqual(cm.onNpcKill(kill(7, CORP_C)).outcome, "RECORDED");
        assert.deepStrictEqual(dbRows(opened).map((r) => [r.ownerId, r.characterId]), [[CORP_B, 7], [CORP_C, 7]]);
        assert.strictEqual(cm.heatOf(7, CORP_A).kills, 0, "the coldest row left RAM too");
        assert.strictEqual(cm.getStatus().counters.rowsEvicted, 1);

        assert.strictEqual(cm.onNpcKill(kill(8, CORP_A)).outcome, "RECORDED");
        assert.deepStrictEqual(cm.onNpcKill(kill(9, CORP_A)), { ok: true, outcome: "ROW_CAP" });
        assert.strictEqual(cm.onNpcKill(kill(8, CORP_A)).outcome, "RECORDED", "an update passes at the cap");
        assert.strictEqual(dbRows(opened).length, 3);

        clock.t = T0 + 4 * HALF;
        const pruned = cm.pruneNow();
        assert.deepStrictEqual(pruned, { ok: true, examined: 3, deleted: 1 }, "C (10 -> 0.625) goes");
        assert.deepStrictEqual(dbRows(opened).map((r) => [r.ownerId, r.characterId]), [[CORP_A, 8], [CORP_B, 7]]);
        assert.strictEqual(cm.getStatus().rows, 2);
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  test("CPM6 prune: batch capped by the transaction row limit, reaches rows left out of RAM", () => {
    withFile((file) => {
      const opened = open(driver, file, 10);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, cfg({ pruneBatch: 20 }), clock);
        for (let c = 1; c <= 15; c += 1) assert.strictEqual(cm.onNpcKill(kill(c, CORP_A)).outcome, "RECORDED");
        clock.t = T0 + 4 * HALF;
        assert.deepStrictEqual(cm.pruneNow(), { ok: true, examined: 10, deleted: 10 });
        assert.strictEqual(cm.getStatus().counters.pruneFailed, 0);
        assert.deepStrictEqual(cm.pruneNow(), { ok: true, examined: 5, deleted: 5 });
        assert.deepStrictEqual(dbRows(opened), []);
        assert.strictEqual(cm.getStatus().rows, 0);
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
    withFile((file) => {
      const clock = { t: T0, now() { return this.t; } };
      let opened = open(driver, file);
      try {
        const cm = boot(opened, cfg(), clock);
        for (let c = 1; c <= 5; c += 1) cm.onNpcKill(kill(c, CORP_B));
        cm.stop("restart");
      } finally {
        opened.store.close("restart");
      }
      opened = open(driver, file);
      try {
        const cm = boot(opened, cfg({ maxRows: 3 }), clock);
        assert.strictEqual(cm.getStatus().counters.loadTruncated, 1);
        assert.strictEqual(cm.getStatus().rows, 3);
        clock.t = T0 + 4 * HALF;
        assert.deepStrictEqual(cm.pruneNow(), { ok: true, examined: 5, deleted: 5 });
        assert.deepStrictEqual(dbRows(opened), []);
        assert.strictEqual(cm.getStatus().rows, 0);
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  test("CRR3 registry flag off: rows and events equal the run without registry readers, readers never called", () => {
    const sequence = [
      { characterId: 7, ownerId: 98000555, ownerSource: "owner", victimFactionId: null, victimId: 900001,
        victimTypeId: 621, systemId: 30000142, atMs: T0 + 1, kind: "npc" },
      { characterId: 7, ownerId: 1000129, ownerSource: "owner", victimFactionId: 500014, victimId: 900002,
        victimTypeId: 648, systemId: 30000142, atMs: T0 + 2, kind: "traffic" },
      { characterId: 7, ownerId: 500001, ownerSource: "faction", victimFactionId: 500001, victimId: 900003,
        victimTypeId: 621, systemId: 30000142, atMs: T0 + 3, kind: "concord" },
    ];
    const calls = { presentedOf: 0, chainOfCorp: 0, legacyKind: 0 };
    const readers = {
      presentedOf: () => {
        calls.presentedOf += 1;
        return { ok: true, found: true, orgId: 77, corporationId: 98000123, origin: "civilian", factionId: 500004 };
      },
      chainOfCorp: () => {
        calls.chainOfCorp += 1;
        return { ok: true, found: true, corp: { orgId: 41, origin: "free", evejsId: 98000555 } };
      },
      legacyKind: () => {
        calls.legacyKind += 1;
        return "lne_corp";
      },
    };
    const run = (conf, extra) => withFile((file) => {
      const opened = open(driver, file);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, conf, clock, extra);
        const events = [];
        cm.addListener({ onKill: (e) => events.push(e), onTierUp: (e) => events.push(e) });
        const outcomes = sequence.map((k) => cm.onNpcKill(k).outcome);
        const rows = fullRows(opened);
        cm.stop("test");
        return { outcomes, rows, events };
      } finally {
        opened.store.close("test_cleanup");
      }
    });
    const baseline = run(cfg(), {});
    const off = run(cfg({ registryEnabled: false }), { readers });
    assert.deepStrictEqual(baseline.outcomes, ["RECORDED", "RECORDED", "RECORDED"]);
    assert.deepStrictEqual(off, baseline);
    assert.ok(off.events.every((e) => !Object.prototype.hasOwnProperty.call(e, "org")));
    assert.deepStrictEqual(off.rows.map((r) => [r.ownerId, r.ownerKind]), [[500001, "faction"],
      [1000129, "npc_corp"], [98000555, "npc_corp"]]);
    assert.deepStrictEqual(calls, { presentedOf: 0, chainOfCorp: 0, legacyKind: 0 });
  });
};

function fullRows(opened) {
  const r = opened.store.transaction("test.read", (db) => db.prepare(
    "SELECT owner_id, character_id, owner_kind, faction_id, kills, heat, last_victim_id, last_kind, version "
    + "FROM world_corp_memory ORDER BY owner_id, character_id").all().map((x) => ({ ownerId: Number(x.owner_id),
    characterId: Number(x.character_id), ownerKind: String(x.owner_kind), factionId: Number(x.faction_id),
    kills: Number(x.kills), heat: Number(x.heat), lastVictimId: Number(x.last_victim_id),
    lastKind: String(x.last_kind), version: Number(x.version) })));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

module.exports.harness = { cfg, withFile, open, boot, fullRows, loadDriver, T0 };
