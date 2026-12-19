"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

const ITEM_STORE = "services/inventory/itemStore.js";

// Runs the real EveJS itemStore over an in-memory items table with stand-ins for storage and world data.
function createItemStoreWorld(SERVER_SRC, rows) {
  const tables = { items: rows, characters: {} };
  const store = {
    _processRole: "world",
    read: (table, at) => ({ success: at === "/", data: tables[table] }),
    write(table, at, data) {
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
  const stubs = {
    "gameStore.js": store,
    "gameStore/tableRepository.js": { createTableRepository: () => store },
    "gameStore/persistenceRoles.js": { roleMayMutateTable: () => true },
    "utils/logger.js": { info() {}, debug() {}, warn() {}, error() {} },
    "space/worldData.js": { getSolarSystemByID: () => null, getStationByID: () => null },
    "services/inventory/itemTypeRegistry.js": { resolveItemByTypeID: typeRecord },
    "services/inventory/wreckRadius.js": { resolveRuntimeWreckRadius: () => null },
    "services/chat/shipTypeRegistry.js": { resolveShipByTypeID: () => null },
    "services/_shared/identityAllocator.js": { reserveItemIDs: () => { throw new Error("no new items"); } },
    "services/dogma/gmDogmaOverrides.js": { noteCommittedItemChanges() {} },
    "services/character/characterRecordInputs.js": { noteCommittedItemRows() {}, noteAllCharacterRecordInputsChanged() {} },
    "services/inventory/incursionFactoryCustody.js": { stageWithdrawals: () => [] },
    "services/incursion/incursionClock.js": { now: () => 1 },
  };
  const cache = new Map();
  const load = (file) => {
    const rel = path.relative(SERVER_SRC, file).replace(/\\/g, "/").replace(/\/index\.js$/, ".js");
    if (stubs[rel]) return stubs[rel];
    assert.ok(!/^(gameStore|space\/runtime\.js)/.test(rel), `must be a stand-in: ${rel}`);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const run = vm.compileFunction(fs.readFileSync(file, "utf8"),
      ["exports", "require", "module", "__filename", "__dirname", "globalThis"], { filename: file });
    const requireFrom = Module.createRequire(file);
    const localRequire = (request) => {
      const resolved = requireFrom.resolve(request);
      if (!path.isAbsolute(resolved)) return require(resolved);
      assert.ok(resolved.startsWith(SERVER_SRC), `outside the server source: ${resolved}`);
      return load(resolved);
    };
    localRequire.resolve = (request) => requireFrom.resolve(request);
    run.call(module.exports, module.exports, localRequire, module, file, path.dirname(file), {});
    return module.exports;
  };
  return { tables, itemStore: load(path.join(SERVER_SRC, ...ITEM_STORE.split("/"))) };
}

module.exports = { ITEM_STORE, createItemStoreWorld };
