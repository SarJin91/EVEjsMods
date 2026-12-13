"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const Module = require("module");

const { API_SYMBOL, FINGERPRINTS, createReceiptOnlyWrite } = require("../lib/receiptOnlyWrite");
const { loadConfig } = require("../config");

const MOD_ROOT = path.join(__dirname, "..");
const ITEM_STORE = "services/inventory/itemStore.js";
const PROJECTION = "services/inventory/simulationInventoryProjection.js";
const EVENTS = "services/inventory/itemMutationEvents.js";
const LEDGER = "__evejsInventoryGrantReceipts";
const OWNER = 90000001;
const STATION = 60003760;

function itemRows(count) {
  const rows = {};
  for (let i = 0; i < count; i += 1) {
    const itemID = 1000 + i;
    rows[itemID] = { itemID, typeID: 34, groupID: 18, categoryID: 4, ownerID: OWNER + (i % 5), locationID: STATION + (i % 9),
      flagID: 4, singleton: 0, quantity: 10 + i, stacksize: 10 + i, itemName: "Tritanium", customInfo: "" };
  }
  return rows;
}

function receiptRows(count) {
  const ledger = {};
  for (let i = 0; i < count; i += 1) {
    ledger[`old-${i}`] = { receiptKey: `old-${i}`, state: "completed", resultData: { itemIDs: [1000 + i] } };
  }
  return ledger;
}

// Runs the real itemStore, projection and mutation events on an in-memory table.
function createWorld(SERVER_SRC, transform, options = {}) {
  const fileOf = (rel) => path.join(SERVER_SRC, ...rel.split("/"));
  const rows = itemRows(options.items ?? 40);
  rows[LEDGER] = receiptRows(options.receipts ?? 12);
  const tables = { items: rows, characters: {} };
  const writes = [];
  const warnings = [];
  const world = { tables, writes, warnings, refuseWrites: false };
  const store = {
    _processRole: "world",
    read: (table, at) => ({ success: at === "/", data: tables[table] }),
    write(table, at, data, writeOptions) {
      writes.push([table, at, writeOptions.knownChangedPaths || null]);
      if (world.refuseWrites) return { success: false, errorMsg: "REFUSED" };
      tables[table] = data;
      return { success: true };
    },
    isTransientPath: () => false,
    setTransientPaths: () => ({ success: true }),
    flushTableSync: () => ({ success: true }),
    flushTablesSync: () => ({ success: true }),
    getDurableTableStatus: () => ({ success: true, durable: true, dirty: false }),
  };
  const typeRecord = (typeID) => ({ typeID: Number(typeID), name: "Tritanium", groupID: 18, categoryID: 4, volume: 0.01 });
  const counters = { recordInputs: 0 };
  const stubs = {
    "gameStore.js": store,
    "gameStore/tableRepository.js": { createTableRepository: () => store },
    "gameStore/persistenceRoles.js": { roleMayMutateTable: () => true },
    "utils/logger.js": { info() {}, debug() {}, warn: (line) => warnings.push(line), error: (line) => warnings.push(line) },
    "space/worldData.js": { getSolarSystemByID: () => null, getStationByID: () => null },
    "services/inventory/itemTypeRegistry.js": { resolveItemByTypeID: typeRecord },
    "services/inventory/wreckRadius.js": { resolveRuntimeWreckRadius: () => null },
    "services/chat/shipTypeRegistry.js": { resolveShipByTypeID: () => null },
    "services/_shared/identityAllocator.js": { reserveItemIDs: () => { throw new Error("no new items"); } },
    "services/dogma/gmDogmaOverrides.js": { noteCommittedItemChanges() {} },
    "services/character/characterRecordInputs.js": {
      noteCommittedItemRows() { counters.recordInputs += 1; }, noteAllCharacterRecordInputsChanged() { counters.recordInputs += 1; },
    },
    "services/inventory/incursionFactoryCustody.js": { stageWithdrawals: () => [] },
    "services/incursion/incursionClock.js": { now: () => 1 },
  };
  const cache = new Map();
  const load = (file) => {
    const rel = path.relative(SERVER_SRC, file).replace(/\\/g, "/").replace(/\/index\.js$/, ".js");
    if (stubs[rel]) return stubs[rel];
    assert.ok(!/^(gameStore|space\/runtime\.js)/.test(rel), `must be a stand-in: ${rel}`);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {}, loaded: false };
    cache.set(file, module);
    const text = transform(file, fs.readFileSync(file, "utf8"));
    const run = vm.compileFunction(text, ["exports", "require", "module", "__filename", "__dirname", "globalThis"], { filename: file });
    const requireFrom = Module.createRequire(file);
    const localRequire = (request) => {
      const resolved = requireFrom.resolve(request);
      if (!path.isAbsolute(resolved)) return require(resolved);
      assert.ok(resolved.startsWith(SERVER_SRC), `outside the server source: ${resolved}`);
      return load(resolved);
    };
    localRequire.resolve = (request) => requireFrom.resolve(request);
    run.call(module.exports, module.exports, localRequire, module, file, path.dirname(file), options.globalObject || {});
    module.loaded = true;
    return module.exports;
  };
  world.itemStore = load(fileOf(ITEM_STORE));
  world.projection = load(fileOf(PROJECTION));
  world.counters = counters;
  world.events = [];
  load(fileOf(EVENTS)).subscribe((ids, snapshots) => world.events.push([ids, [...snapshots]]), (ids) => ids || [1001, 1002]);
  return world;
}

function register({ test, src, loader, SERVER_SRC }) {
  const fileOf = (rel) => path.join(SERVER_SRC, ...rel.split("/"));
  const readVendor = (file) => fs.readFileSync(file, "utf8");
  const vendorWorld = (options) => createWorld(SERVER_SRC, (file, text) => text, options);
  function fixedWorld(options) {
    const lines = [];
    const guard = createReceiptOnlyWrite({ log: (line) => lines.push(line), readSource: readVendor });
    const world = createWorld(SERVER_SRC, guard.transform, { ...options, globalObject: { [API_SYMBOL]: guard } });
    assert.deepStrictEqual([guard.stateText(), lines], ["on", []]);
    return Object.assign(world, { guard, lines });
  }

  const STEPS = Object.freeze({
    "wreck receipt sweep": (w) => w.itemStore.pruneIdempotentGrantReceipts((receipt) => /-[0-3]$/.test(receipt.receiptKey)),
    "retired receipts": (w) => w.itemStore.retireIdempotentGrantReceipts(["old-5", "old-6", "absent"]),
    "grant finds the item": (w) => w.itemStore.grantItemToOwnerLocationIdempotent(OWNER, STATION, 4, 34, 1,
      { receiptKey: "only-missing", onlyIfMissing: true, grantedAtMs: 5 }),
    "settled hazard death": (w) => w.itemStore.completeSiteHazardDeathIdempotent(
      { receiptKey: "hazard", fingerprint: { shipID: 1 }, grantedAtMs: 5, completedAtMs: 5 }),
    "item changed": (w) => w.itemStore.updateInventoryItem(1003, (item) => ({ ...item, locationID: STATION + 1, quantity: 77, stacksize: 77 })),
    "refused sweep": (w) => {
      w.refuseWrites = true;
      const result = w.itemStore.retireIdempotentGrantReceipts(["old-7"]);
      w.refuseWrites = false;
      return result;
    },
    "item removed": (w) => w.itemStore.removeInventoryItem(1004),
    "sweep after item changes": (w) => w.itemStore.retireIdempotentGrantReceipts(["old-8"]),
    "undeclared write": (w) => w.itemStore._writeItemsForTest({ ...w.tables.items }, {}),
    "item and receipt paths": (w) => w.itemStore._writeItemsForTest({ ...w.tables.items },
      { knownChangedPaths: ["/1005", `/${LEDGER}/old-9`] }),
  });
  const RECEIPT_STEPS = new Set(["wreck receipt sweep", "retired receipts", "grant finds the item", "settled hazard death",
    "sweep after item changes"]);

  const stateOf = (w) => ({
    index: w.itemStore._itemIndexSnapshotForTest(),
    version: w.itemStore.getItemMutationVersion(),
    projectionVersion: w.projection.getProjectionVersion(),
    projection: Array.from({ length: 9 }, (_, n) => w.projection.listContainerItems(null, STATION + n)),
    table: w.tables.items,
    writes: w.writes,
    events: w.events,
    recordInputs: w.counters.recordInputs,
    warnings: w.warnings,
  });
  const plain = (value) => JSON.parse(JSON.stringify(value, (key, v) => (v instanceof Map ? [...v] : v)));
  const stable = (result) => plain(result ?? null);

  test("receipt-write-same: items, index, scene copy, saved paths and events equal EveJS after every step", async () => {
    const vendor = vendorWorld();
    const fixed = fixedWorld();
    assert.deepStrictEqual(plain(stateOf(fixed)), plain(stateOf(vendor)), "start");
    for (const [name, step] of Object.entries(STEPS)) {
      const before = [vendor, fixed].map((w) => w.itemStore._itemIndexStatsForTest().fullRebuildCount);
      const results = [vendor, fixed].map(step);
      await Promise.resolve();
      assert.deepStrictEqual(stable(results[1]), stable(results[0]), name);
      assert.deepStrictEqual(plain(stateOf(fixed)), plain(stateOf(vendor)), name);
      const rebuilds = [vendor, fixed].map((w, i) => w.itemStore._itemIndexStatsForTest().fullRebuildCount - before[i]);
      if (RECEIPT_STEPS.has(name)) {
        assert.strictEqual(results[0].success, true, name);
        assert.deepStrictEqual(rebuilds, [1, 0], `${name}: the vendor rebuilds the index, the fix does not`);
      } else {
        assert.strictEqual(rebuilds[1], rebuilds[0], name);
      }
    }
    assert.ok(fixed.itemStore.findItemById(1003).locationID === STATION + 1 && fixed.itemStore.findItemById(1004) === null);
    assert.deepStrictEqual(fixed.guard.drainStatsLines(), ["stats receiptOnlyWrite state=on writes=5 indexKept=5"]);
    assert.deepStrictEqual(fixed.guard.drainStatsLines(), []);
  });

  test("receipt-write-cold: before the first read of the index and the scene copy the answers are the same", () => {
    const worlds = [vendorWorld(), fixedWorld()];
    for (const w of worlds) w.itemStore.retireIdempotentGrantReceipts(["old-1"]);
    assert.deepStrictEqual(plain(stateOf(worlds[1])), plain(stateOf(worlds[0])));
    worlds[1].guard.disable("error", "test");
    const rebuilds = worlds[1].itemStore._itemIndexStatsForTest().fullRebuildCount;
    worlds[1].itemStore.retireIdempotentGrantReceipts(["old-2"]);
    worlds[1].itemStore._itemIndexSnapshotForTest();
    assert.strictEqual(worlds[1].itemStore._itemIndexStatsForTest().fullRebuildCount, rebuilds + 1, "disabled = vendor");
  });

  test("receipt-write-drift: changed vendor code loads unchanged with one warning", () => {
    const item = readVendor(fileOf(ITEM_STORE));
    const cases = [
      [item.replace("    itemMutationVersion += 1;\r\n    // Inv", "    itemMutationVersion += 2;\r\n    // Inv")
        .replace("    itemMutationVersion += 1;\n    // Inv", "    itemMutationVersion += 2;\n    // Inv"), readVendor, "writeItems"],
      [item, (file) => readVendor(file).replace("incomingVersion !== projectionVersion + 1", "incomingVersion > projectionVersion + 1"),
        "publishItemMutation"],
    ];
    for (const [text, readSource, name] of cases) {
      const lines = [];
      const guard = createReceiptOnlyWrite({ log: (line) => lines.push(line), readSource });
      assert.strictEqual(guard.transform(fileOf(ITEM_STORE), text), text);
      assert.deepStrictEqual(lines, [`WARN receiptOnlyWrite disabled: drift (${name})`]);
      assert.strictEqual(guard.receiptOnly([`/${LEDGER}/a`], LEDGER), false);
    }
    const lines = [];
    const broken = createReceiptOnlyWrite({ log: (line) => lines.push(line), readSource: () => { throw new Error("EACCES"); } });
    assert.strictEqual(broken.transform("/app/mods/x/itemStore.js", item), item);
    assert.deepStrictEqual(lines, []);
    assert.strictEqual(broken.transform(fileOf(ITEM_STORE), item), item);
    assert.deepStrictEqual(lines, ["WARN receiptOnlyWrite disabled: error (EACCES)"]);
  });

  test("receipt-write-hook: switch, late load, missed file, documented everywhere", () => {
    const makeClass = (compiled) => {
      class FakeModule {}
      FakeModule.prototype._compile = (content) => { compiled.push(content); };
      return FakeModule;
    };
    const compiled = [];
    const moduleClass = makeClass(compiled);
    const base = moduleClass.prototype._compile;
    const globalObject = {};
    const lines = [];
    const install = (config, cache = {}) => loader.installReceiptOnlyWriteHook(config,
      { log: (line) => lines.push(line), cache, globalObject, moduleClass });
    assert.strictEqual(install({ receiptOnlyWrite: false }), null);
    assert.strictEqual(loader.receiptOnlyWriteStateText(null), "off");
    const ON = { receiptOnlyWrite: true };
    assert.strictEqual(install(ON, { [fileOf(ITEM_STORE)]: {} }).stateText(), "disabled:late_load");
    assert.strictEqual(moduleClass.prototype._compile, base);
    const guard = install(ON);
    const state = { gameSeen: true, receiptOnlyWrite: guard };
    assert.strictEqual(loader.checkReceiptOnlyWriteDrift(state, {}), false);
    const text = src(ITEM_STORE);
    new moduleClass()._compile(text, fileOf(ITEM_STORE));
    new moduleClass()._compile("other", fileOf(PROJECTION));
    assert.ok(compiled[0] !== text && compiled[0].includes("hotPathPerfReceiptOnly ? {} : indexDelta"));
    assert.strictEqual(compiled[0].split("\n").length, text.split("\n").length, "line numbers stay");
    assert.strictEqual(compiled[1], "other");
    assert.strictEqual(loader.receiptOnlyWriteStateText(guard), "on");
    assert.strictEqual(loader.checkReceiptOnlyWriteDrift(state, { [fileOf(ITEM_STORE)]: {} }), false);
    const missed = { gameSeen: true, receiptOnlyWrite: install(ON) };
    assert.strictEqual(loader.checkReceiptOnlyWriteDrift(missed, { [fileOf(ITEM_STORE)]: {} }), true);
    assert.strictEqual(missed.receiptOnlyWrite.stateText(), "disabled:drift");

    const settingsPath = path.join(os.tmpdir(), "hotPathPerf-missing-settings.json");
    assert.strictEqual(loadConfig({ env: {}, settingsPath }).receiptOnlyWrite, true);
    assert.strictEqual(loadConfig({ env: { HOTPATH_RECEIPT_ONLY_WRITE: "0" }, settingsPath }).receiptOnlyWrite, false);
    const read = (name) => fs.readFileSync(path.join(MOD_ROOT, name), "utf8");
    for (const name of ["README.md", ".env.example"]) assert.ok(read(name).includes("HOTPATH_RECEIPT_ONLY_WRITE"), name);
    for (const name of Object.values(FINGERPRINTS).flatMap((group) => Object.keys(group))) {
      assert.ok(read("README.md").includes(`\`${name}\``), name);
    }
    const field = JSON.parse(read("evejs-launcher.mod.json")).settings.fields.find((f) => f.id === "receiptOnlyWrite");
    assert.deepStrictEqual([field.default, field.key], [true, ["receiptOnlyWrite"]]);
  });
}

module.exports = { createWorld, register };
