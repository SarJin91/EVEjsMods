"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const config = require("../../config");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { openStore } = require("../../lib/persistence/store");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { recordWorldBirth, readWorldBirth, BIRTH_KEY } = require("../../lib/world/worldBirth");
const { DENY_PREFIXES } = require("../../lib/retention/schema");
const { migratedMemoryDatabase } = require("../_support/memoryTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START_MS = 1760000000000;
const SEED = 5;

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function openEnv(driver) {
  const opened = openStore({ filePath: ":memory:", openDatabase: () => migratedMemoryDatabase(driver, { seed: SEED }),
    exclusiveLock: true, busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => SEED });
  assert.ok(opened.ok, JSON.stringify(opened));
  const clock = createManualClock(START_MS);
  const journal = createJournal({ clock, maxPayloadBytes: 65536, maxRows: 500 });
  return { store: opened.store, journal, clock };
}

function insertFaction(store, factionId) {
  const r = store.transaction("test.faction", (tx) => {
    tx.prepare("INSERT INTO world_factions (faction_id, status, home_system_id, doctrine_id, resource_units, "
      + "reserve_units, front_limit, registry_version, last_review_at, created_at, updated_at, version) "
      + "VALUES (?, 'ACTIVE', NULL, 'd1', 0, 0, 1, 1, NULL, 0, 0, 1)").run(factionId);
    return { ok: true };
  });
  assert.ok(r.ok, JSON.stringify(r));
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("world-birth empty map: fresh recorded once, a later start keeps fresh after the map fills", () => {
    const env = openEnv(driver);
    try {
      const first = recordWorldBirth(env);
      assert.deepStrictEqual(first, { ok: true, fresh: true, bornAt: START_MS, recorded: true });
      insertFaction(env.store, 500001);
      env.clock.advance(60000);
      const again = recordWorldBirth(env);
      assert.deepStrictEqual(again, { ok: true, fresh: true, bornAt: START_MS, recorded: false });
      const read = env.store.transaction("test.read", (tx) => readWorldBirth(tx, env.journal));
      assert.deepStrictEqual(read.value, { ok: true, found: true, fresh: true, bornAt: START_MS });
      const entry = env.store.transaction("test.entry", (tx) => env.journal.findByKey(tx, BIRTH_KEY)).value.entry;
      assert.strictEqual(entry.eventType, "WORLD_BIRTH");
      assert.deepStrictEqual([entry.aggregateType, entry.aggregateId], ["world_seed", "birth"]);
    } finally {
      env.store.close("test");
    }
  });

  needsDriver("world-birth faction row without a record: fresh false", () => {
    const env = openEnv(driver);
    try {
      insertFaction(env.store, 500001);
      assert.deepStrictEqual(recordWorldBirth(env), { ok: true, fresh: false, bornAt: START_MS, recorded: true });
      assert.deepStrictEqual(recordWorldBirth(env), { ok: true, fresh: false, bornAt: START_MS, recorded: false });
    } finally {
      env.store.close("test");
    }
  });

  test("world-birth retention keeps the birth and starting forces records", () => {
    assert.ok(DENY_PREFIXES.includes("world:birth:"));
    assert.ok(DENY_PREFIXES.includes("startForces:"));
  });

  test("world-birth config: startForces defaults and compositionScale clamp", () => {
    const base = config.resolveConfig({ modDir: MOD_DIR, env: {} });
    const sf = base.config.startForces;
    assert.deepStrictEqual({ ...sf }, { enabled: true, kinds: "empire,pirate", maxWorldAgeMs: 604800000,
      invasionFleets: 2, stationGarrisons: 1, gateGarrisons: 2, patrolFleets: 2, maxJumpsFromCapital: 5,
      compositionScale: 1, capitalsPerFaction: 2, capitalClasses: "dreadnought,carrier,force_auxiliary",
      capitalKinds: "empire,pirate", maxFleetsTotal: 200, maxUpkeepIncomePermille: 250, worldSeedPollMs: 1000 });
    const scaled = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_START_FORCES_COMPOSITION_SCALE: "9",
      EVEJS_LNE_START_FORCES_STATION_GARRISONS: "2" } });
    assert.strictEqual(scaled.config.startForces.compositionScale, 4);
    assert.strictEqual(scaled.config.startForces.stationGarrisons, 1);
    assert.ok(scaled.warnings.some((w) => w.includes("START_FORCES_COMPOSITION_SCALE")), scaled.warnings.join("\n"));
  });
};
