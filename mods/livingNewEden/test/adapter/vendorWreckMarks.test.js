"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { createVendorTagStore } = require("../../lib/persistence/vendorTags");
const { getOwnWrecksFrom, removeWreckFrom } = require("../../lib/adapter/nativeWrecks");
const { createTaggedWreckStore } = require("../../lib/adapter/vendorTagViews");
const { seedDbFile } = require("../_support/dbTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1_700_000_000_000;
const SYSTEM = 30000142;
const ANOMALY = "salv:abc";

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  assert.ok(found.ok, found.reason);
  return resolveSqliteDriver(found.srcDir);
}

function vendorWrecks(opts = {}) {
  const records = new Map();
  return {
    records,
    TABLE: Object.freeze({ WRECKS: "npcWrecks", WRECK_ITEMS: "npcWreckItems" }),
    allocateWreckID: () => ({ success: true, data: 1 }),
    allocateWreckItemID: () => ({ success: true, data: 1 }),
    upsertNativeWreck: (r) => {
      if (opts.failUpsert) return { success: false, errorMsg: "WRITE_X" };
      records.set(r.wreckID, { ...r });
      return { success: true };
    },
    upsertNativeWreckItem: () => ({ success: true }),
    getNativeWreck: (id) => (records.has(id) ? { ...records.get(id) } : null),
    listNativeWrecks: () => [...records.values()].map((r) => ({ ...r })),
    listNativeWreckItemsForWreck: () => [],
    removeNativeWreckCascade: (id) => ({ success: records.delete(id) }),
  };
}

function modsWith(store) {
  const noop = () => null;
  return {
    store,
    wreckService: { spawnNativeWreck: noop, destroyNativeWreck: noop },
    wreckUtils: { resolveEntityWreckType: noop, resolveShipWreckType: noop },
    npcData: { getNpcLootTable: noop },
    npcLoot: { rollNpcLootEntries: noop },
    itemStore: { getItemMetadata: noop, ITEM_FLAGS: Object.freeze({ HANGAR: 4 }) },
    typeRegistry: { resolveItemByTypeID: noop, resolveItemByName: noop },
    runtime: { isSolarSystemSceneLoaded: () => false },
    dungeonRuntime: { findInstanceBySiteKey: noop },
  };
}

function ownRecord(id, createdAtMs, extra = {}) {
  return { wreckID: id, systemID: SYSTEM, createdAtMs, lneAnomalyId: ANOMALY, lneSlot: 0, ...extra };
}

module.exports = ({ test }) => {
  test("VWM1 wreck tag binds to the record marks; a reused wreckID is foreign and its tag is dropped", () => {
    const driver = loadDriver();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-vwm-"));
    const file = path.join(tmp, "world.sqlite");
    seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    const db = opened.store;
    try {
      const tags = createVendorTagStore(db, { legacyRead: false, pruneMax: 10, pruneGraceMs: 60000, now: () => T0 });
      const vendor = vendorWrecks();
      const view = createTaggedWreckStore(vendor, tags).view;
      const mods = modsWith(view);

      assert.strictEqual(view.upsertNativeWreck(ownRecord(7, 1000)).success, true);
      const tag = tags.getWreckTag(7).tag;
      assert.deepStrictEqual([tag.systemId, tag.createdAtMs], [SYSTEM, 1000]);
      assert.deepStrictEqual(getOwnWrecksFrom(mods, ANOMALY, [7]), { ok: true, wrecks: [{ slot: 0, wreckId: 7 }] });

      vendor.records.set(7, { wreckID: 7, systemID: SYSTEM, createdAtMs: 2000 });
      assert.deepStrictEqual(getOwnWrecksFrom(mods, ANOMALY, [7]), { ok: true, wrecks: [] });
      assert.strictEqual(tags.getWreckTag(7).tag, null);
      assert.strictEqual(tags.putWreckTag({ wreckId: 7, anomalyId: ANOMALY, slot: 0, at: T0, systemId: SYSTEM,
        createdAtMs: 1000 }).outcome, "WRITTEN");
      assert.strictEqual(removeWreckFrom(mods, ANOMALY, 7, SYSTEM).reason, "FOREIGN");
      assert.strictEqual(vendor.records.has(7), true);
      assert.strictEqual(tags.getWreckTag(7).tag, null);

      assert.strictEqual(tags.putWreckTag({ wreckId: 8, anomalyId: ANOMALY, slot: 1, at: T0 }).outcome, "WRITTEN");
      vendor.records.set(8, { wreckID: 8, systemID: SYSTEM, createdAtMs: 3000 });
      vendor.records.set(9, { wreckID: 9, systemID: SYSTEM + 1, createdAtMs: 3000 });
      assert.strictEqual(tags.putWreckTag({ wreckId: 9, anomalyId: ANOMALY, slot: 2, at: T0, systemId: SYSTEM,
        createdAtMs: 3000 }).outcome, "WRITTEN");
      const listed = view.listNativeWrecks().filter((r) => r.lneAnomalyId === ANOMALY).map((r) => r.wreckID);
      assert.deepStrictEqual(listed, [8]);
      assert.deepStrictEqual(tags.listWreckTags().tags.map((t) => t.wreckId), [8]);

      vendor.records.delete(8);
      const replaced = view.upsertNativeWreck(ownRecord(8, 4000, { lneSlot: 3 }));
      assert.strictEqual(replaced.success, true);
      assert.deepStrictEqual([tags.getWreckTag(8).tag.slot, tags.getWreckTag(8).tag.createdAtMs], [3, 4000]);
      const clash = view.upsertNativeWreck(ownRecord(8, 5000, { lneAnomalyId: "salv:other" }));
      assert.deepStrictEqual([clash.success, clash.errorMsg], [false, "VENDOR_TAG_TAG_CONFLICT"]);
      assert.strictEqual(vendor.records.get(8).createdAtMs, 4000);

      const failing = createTaggedWreckStore(vendorWrecks({ failUpsert: true }), tags).view;
      assert.strictEqual(failing.upsertNativeWreck(ownRecord(10, 6000)).success, false);
      assert.strictEqual(tags.getWreckTag(10).tag, null);
    } finally {
      db.close("test");
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
};
