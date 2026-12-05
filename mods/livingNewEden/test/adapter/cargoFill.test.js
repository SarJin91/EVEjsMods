"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { fillCargoFrom, clearCargoFrom, CARGO_PATHS, CARGO_FUNCTIONS, CLEAR_FUNCTIONS } =
  require("../../lib/adapter/cargoFill");
const seams = require("../../lib/adapter/highsecTrafficScene");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const ENTITY = 5001;
const OWNER = 1000129;
const SYSTEM = 30000144;
const TRIT = 34;

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function fakeStore() {
  const cargo = new Map();
  let nextId = 900;
  const writes = [];
  const add = (row) => cargo.set(row.cargoID, { ...row });
  add({ cargoID: 801, entityID: ENTITY, ownerID: OWNER, moduleID: 77, typeID: TRIT, quantity: 500 });
  add({ cargoID: 802, entityID: ENTITY, ownerID: OWNER, moduleID: 0, typeID: 35, quantity: 40 });
  add({ cargoID: 803, entityID: ENTITY + 1, ownerID: OWNER, moduleID: 0, typeID: TRIT, quantity: 9 });
  const store = {
    getNativeEntity: (id) => (id === ENTITY ? { entityID: ENTITY, ownerID: OWNER, transient: true } : null),
    listNativeCargoForEntity: (id) => [...cargo.values()].filter((r) => r.entityID === id && r.miningDeleted !== true)
      .sort((a, b) => a.cargoID - b.cargoID).map((r) => ({ ...r })),
    allocateCargoID: (opts) => {
      nextId += 1;
      return { success: true, data: nextId, opts };
    },
    upsertNativeCargo: (row, opts) => {
      writes.push([row.cargoID, row.quantity, opts]);
      add(row);
      return { success: true };
    },
    buildNativeCargoItems: (id) => store.listNativeCargoForEntity(id).map((r) => ({ itemID: r.cargoID, typeID: r.typeID,
      quantity: r.quantity, moduleID: r.moduleID || 0 })),
    removeNativeCargo: (id) => ({ success: cargo.delete(id) }),
  };
  return { store, cargo, writes };
}

function fakeTypes(over) {
  const byId = { [TRIT]: { typeID: TRIT, groupID: 18, categoryID: 4, name: "Tritanium", volume: 0.01, basePrice: 2 },
    35: { typeID: 35, groupID: 18, categoryID: 4, name: "Pyerite", volume: 0.01, basePrice: 8 },
    ...(over || {}) };
  return { resolveItemByTypeID: (id) => byId[id] || null };
}

module.exports = ({ test }) => {
  test("cargo-fill-writes-only-the-difference", () => {
    const f = fakeStore();
    const live = { itemID: ENTITY };
    const s = { store: f.store, types: fakeTypes(), sceneEntity: (id) => (id === ENTITY ? live : null) };
    const first = fillCargoFrom(s, ENTITY, { typeId: TRIT, maxM3: 30, maxIsk: 4000 });
    assert.deepStrictEqual(first, { ok: true, typeId: TRIT, units: 2000, addedUnits: 2000, addedIsk: 4000,
      scanned: true });
    const own = [...f.cargo.values()].filter((r) => r.entityID === ENTITY && r.typeID === TRIT && r.moduleID === 0);
    assert.strictEqual(own.length, 1);
    const id = own[0].cargoID;
    assert.deepStrictEqual([own[0].quantity, own[0].ownerID, own[0].transient, own[0].itemName], [2000, OWNER, true,
      "Tritanium"]);
    assert.deepStrictEqual(f.writes[0][2], { transient: true });
    assert.ok(live.nativeCargoItems.some((i) => i.itemID === id && i.quantity === 2000));
    assert.strictEqual(f.cargo.get(801).quantity, 500, "module charge row untouched");

    assert.deepStrictEqual(fillCargoFrom(s, ENTITY, { typeId: TRIT, maxM3: 30, maxIsk: 4000 }),
      { ok: true, typeId: TRIT, units: 2000, addedUnits: 0, addedIsk: 0, scanned: false });
    const bigger = fillCargoFrom(s, ENTITY, { typeId: TRIT, maxM3: 30 });
    assert.deepStrictEqual([bigger.units, bigger.addedUnits, bigger.addedIsk], [3000, 1000, 2000]);
    assert.strictEqual(f.cargo.get(id).quantity, 3000, "the same row grows");
    assert.strictEqual(f.writes.length, 2);
    const smaller = fillCargoFrom(s, ENTITY, { typeId: TRIT, maxM3: 1 });
    assert.deepStrictEqual([smaller.ok, smaller.addedUnits], [true, 0]);
    assert.strictEqual(f.cargo.get(id).quantity, 3000, "never shrinks");

    const pye = fillCargoFrom(s, ENTITY, { typeId: 35, maxM3: 1 });
    assert.deepStrictEqual([pye.units, pye.addedUnits], [100, 60]);
    assert.strictEqual(f.cargo.get(802).quantity, 100);

    const odd = { store: f.store, types: fakeTypes({ 36: { typeID: 36, volume: null, basePrice: 30 },
      37: { typeID: 37, volume: 0.01, basePrice: null } }), sceneEntity: () => null };
    assert.strictEqual(fillCargoFrom(odd, ENTITY, { typeId: 36, maxM3: 10 }).reason, "NO_VOLUME");
    assert.strictEqual(fillCargoFrom(odd, ENTITY, { typeId: 37, maxM3: 10, maxIsk: 100 }).reason, "NO_PRICE");
    const free = fillCargoFrom(odd, ENTITY, { typeId: 37, maxM3: 1 });
    assert.deepStrictEqual([free.ok, free.addedUnits, free.addedIsk, free.scanned], [true, 100, 0, false],
      "no scene entity is not a refusal");
    assert.strictEqual(fillCargoFrom(odd, ENTITY, { typeId: 99, maxM3: 1 }).reason, "UNKNOWN_TYPE");
    assert.strictEqual(fillCargoFrom(odd, ENTITY + 7, { typeId: TRIT, maxM3: 1 }).reason, "NO_STORE_RECORD");
    const bads = [{ typeId: TRIT, maxM3: 0 }, { typeId: 0, maxM3: 1 }, { typeId: TRIT, maxM3: 1, maxIsk: 0 }, null];
    for (const bad of bads) {
      assert.strictEqual(fillCargoFrom(odd, ENTITY, bad).reason, "INVALID_INPUT", JSON.stringify(bad));
    }
    const broken = { ...f.store, upsertNativeCargo: () => ({ success: false, errorMsg: "DB" }) };
    assert.deepStrictEqual(fillCargoFrom({ store: broken, types: fakeTypes({ 36: { typeID: 36, volume: 1,
      basePrice: 1 } }) }, ENTITY, { typeId: 36, maxM3: 1 }), { ok: false, reason: "WRITE_FAILED", detail: "DB" });
    const throwing = { ...f.store, listNativeCargoForEntity: () => {
      throw new Error("read");
    } };
    assert.deepStrictEqual(fillCargoFrom({ store: throwing, types: fakeTypes() }, ENTITY, { typeId: TRIT, maxM3: 1 }),
      { ok: false, reason: "WRITE_FAILED", detail: "read" });
  });

  test("cargo-fill-scene-method-and-seams", () => {
    const f = fakeStore();
    const live = { itemID: ENTITY };
    const runtime = { scenes: new Map([[SYSTEM, { getEntityByID: (id) => (id === ENTITY ? live : null) }]]),
      isSolarSystemSceneLoaded: (id) => id === SYSTEM };
    const game = { [CARGO_PATHS.store]: f.store, [CARGO_PATHS.types]: fakeTypes(), "space/runtime": runtime };
    const requireGame = (rel) => (game[rel] ? { ok: true, exports: game[rel] } : { ok: false });
    const seam = seams.createHighsecTrafficScene({ requireGame, getNpcSpawn: () => null, getHuntScene: () => null });
    assert.deepStrictEqual(seams.CARGO_METHODS, ["fillCargo"]);
    const r = seam.fillCargo(SYSTEM, ENTITY, { typeId: TRIT, maxM3: 1 });
    assert.deepStrictEqual([r.ok, r.addedUnits, r.scanned], [true, 100, true]);
    assert.ok(Array.isArray(live.nativeCargoItems));
    assert.deepStrictEqual(seam.fillCargo(SYSTEM + 1, ENTITY, { typeId: TRIT, maxM3: 1 }),
      { ok: false, reason: "SCENE_NOT_LOADED" });
    assert.deepStrictEqual(seam.fillCargo(0, ENTITY, { typeId: TRIT, maxM3: 1 }),
      { ok: false, reason: "INVALID_INPUT" });
    const blind = seams.createHighsecTrafficScene({ requireGame: (rel) => (rel === CARGO_PATHS.types
      ? { ok: false } : requireGame(rel)), getNpcSpawn: () => null, getHuntScene: () => null });
    assert.deepStrictEqual(blind.fillCargo(SYSTEM, ENTITY, { typeId: TRIT, maxM3: 1 }),
      { ok: false, reason: "SEAM_UNAVAILABLE" });

    for (const [key, names] of Object.entries(CARGO_FUNCTIONS)) {
      const entry = GAME_MODULES.find((m) => m.path === CARGO_PATHS[key]);
      assert.ok(entry, CARGO_PATHS[key]);
      for (const name of names) {
        const s = entry.symbols.find((x) => x.name === name);
        assert.ok(s && s.kind === "export" && s.consumers.includes("highsecTraffic.cargo") && !s.wrap, name);
      }
    }
  });

  test("cargo-fill-vendor-facts", () => {
    const store = readSource("space/npc/nativeNpcStore.js");
    const tail = store.slice(store.lastIndexOf("module.exports"));
    for (const name of CARGO_FUNCTIONS.store) {
      assert.ok(store.includes(`\nfunction ${name}(`), name);
      assert.ok(new RegExp(`\\n\\s+${name},`).test(tail), `export ${name}`);
    }
    assert.ok(/function listNativeCargoForEntity\(entityID\)[\s\S]{0,400}row\.miningDeleted !== true/.test(store));
    const wreck = readSource("space/npc/nativeNpcWreckService.js");
    assert.ok(/function prepareNativeNpcWreckItems[\s\S]{0,300}nativeNpcStore\.buildNativeCargoItems\(entityID\)/
      .test(wreck), "wreck takes every cargo row");
    const scan = readSource("space/runtime/moduleRuntimeCallbacks.js");
    assert.ok(/function listScannableEntityInventoryItems[\s\S]{0,1500}entity\.nativeCargoItems/.test(scan),
      "cargo scanner reads the entity snapshot");
    const types = readSource("services/inventory/itemTypeRegistry.js");
    assert.ok(types.includes("volume: Number.isFinite(Number(entry.volume)) ? Number(entry.volume) : null"));
    assert.ok(types.includes("basePrice: Number.isFinite(Number(entry.basePrice)) ? Number(entry.basePrice) : null"));
  });

  test("cargo-clear-removes-only-free-rows-of-one-type", () => {
    const f = fakeStore();
    f.cargo.set(811, { cargoID: 811, entityID: ENTITY, ownerID: OWNER, moduleID: 0, typeID: TRIT, quantity: 100 });
    f.cargo.set(812, { cargoID: 812, entityID: ENTITY, ownerID: OWNER, moduleID: 0, typeID: TRIT, quantity: 50 });
    const live = { itemID: ENTITY };
    const s = { store: f.store, sceneEntity: (id) => (id === ENTITY ? live : null) };
    assert.deepStrictEqual(clearCargoFrom(s, ENTITY, TRIT), { ok: true, removedUnits: 150, rows: 2, scanned: true });
    assert.deepStrictEqual([...f.cargo.keys()].sort(), [801, 802, 803]);
    assert.ok(!live.nativeCargoItems.some((i) => i.typeID === TRIT && i.moduleID === 0));
    assert.ok(live.nativeCargoItems.some((i) => i.itemID === 801), "module charge row stays in the snapshot");
    assert.deepStrictEqual(clearCargoFrom(s, ENTITY, TRIT), { ok: true, removedUnits: 0, rows: 0, scanned: false });

    f.cargo.set(813, { cargoID: 813, entityID: ENTITY, ownerID: OWNER, moduleID: 0, typeID: TRIT, quantity: 7 });
    const broken = { ...f.store, removeNativeCargo: () => ({ success: false, errorMsg: "DB" }) };
    assert.deepStrictEqual(clearCargoFrom({ store: broken }, ENTITY, TRIT),
      { ok: false, reason: "WRITE_FAILED", detail: "DB" });
    assert.ok(f.cargo.has(813));
    const throwing = { ...f.store, listNativeCargoForEntity: () => {
      throw new Error("read");
    } };
    assert.deepStrictEqual(clearCargoFrom({ store: throwing }, ENTITY, TRIT),
      { ok: false, reason: "WRITE_FAILED", detail: "read" });
    const { removeNativeCargo: _gone, ...blind } = f.store;
    assert.deepStrictEqual(clearCargoFrom({ store: blind }, ENTITY, TRIT), { ok: false, reason: "SEAM_UNAVAILABLE" });
    for (const [id, typeId] of [[0, TRIT], [ENTITY, 0], [ENTITY, null]]) {
      assert.deepStrictEqual(clearCargoFrom(s, id, typeId), { ok: false, reason: "INVALID_INPUT" });
    }
  });

  test("cargo-clear-vendor-facts", () => {
    const store = readSource("space/npc/nativeNpcStore.js");
    const tail = store.slice(store.lastIndexOf("module.exports"));
    for (const name of CLEAR_FUNCTIONS.store) {
      assert.ok(store.includes(`\nfunction ${name}(`), name);
      assert.ok(new RegExp(`\\n\\s+${name},`).test(tail), `export ${name}`);
    }
    const at = store.indexOf("\nfunction removeNativeCargo(cargoID, options = {}) {");
    assert.ok(at > 0);
    assert.ok(store.slice(at, at + 600).includes('return removeCollectionRow(TABLE.CARGO, "cargo", cargoID);'),
      "a row without a mining revision is removed as a plain collection row");
  });

  test("cargo-clear-scene-method-and-seams", () => {
    const f = fakeStore();
    f.cargo.set(811, { cargoID: 811, entityID: ENTITY, ownerID: OWNER, moduleID: 0, typeID: TRIT, quantity: 100 });
    const live = { itemID: ENTITY };
    const runtime = { scenes: new Map([[SYSTEM, { getEntityByID: (id) => (id === ENTITY ? live : null) }]]),
      isSolarSystemSceneLoaded: (id) => id === SYSTEM };
    const game = { [CARGO_PATHS.store]: f.store, [CARGO_PATHS.types]: fakeTypes(), "space/runtime": runtime };
    const requireGame = (rel) => (game[rel] ? { ok: true, exports: game[rel] } : { ok: false });
    const seam = seams.createHighsecTrafficScene({ requireGame, getNpcSpawn: () => null, getHuntScene: () => null });
    assert.deepStrictEqual(seams.WRECK_ORE_METHODS, ["clearCargo"]);
    assert.deepStrictEqual(seam.clearCargo(SYSTEM + 1, ENTITY, TRIT), { ok: false, reason: "SCENE_NOT_LOADED" });
    assert.ok(f.cargo.has(811));
    assert.deepStrictEqual(seam.clearCargo(SYSTEM, ENTITY, TRIT), { ok: true, removedUnits: 100, rows: 1,
      scanned: true });
    assert.ok(!f.cargo.has(811) && f.cargo.has(801) && f.cargo.has(802));
    assert.deepStrictEqual(seam.clearCargo(0, ENTITY, TRIT), { ok: false, reason: "INVALID_INPUT" });
    const { removeNativeCargo: _gone, ...noRemove } = f.store;
    const blind = seams.createHighsecTrafficScene({ requireGame: (rel) => (rel === CARGO_PATHS.store
      ? { ok: true, exports: noRemove } : requireGame(rel)), getNpcSpawn: () => null, getHuntScene: () => null });
    assert.deepStrictEqual(blind.clearCargo(SYSTEM, ENTITY, TRIT), { ok: false, reason: "SEAM_UNAVAILABLE" });

    const entry = GAME_MODULES.find((m) => m.path === CARGO_PATHS.store);
    const s = entry.symbols.find((x) => x.name === "removeNativeCargo");
    assert.ok(s && s.kind === "export" && !s.wrap);
    assert.deepStrictEqual(s.consumers, ["highsecTraffic.wreckOre"]);
    for (const name of CLEAR_FUNCTIONS.store) {
      const row = entry.symbols.find((x) => x.name === name);
      assert.ok(row && row.consumers.includes("highsecTraffic.wreckOre"), name);
    }
  });
};
