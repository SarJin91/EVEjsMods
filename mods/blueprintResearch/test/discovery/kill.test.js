"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { createScanRegistry } = require("../../lib/core/scanRegistry");
const { rollDrop } = require("../../lib/core/drop");
const { createRng } = require("../../lib/core/rng");
const { wrapLoot } = require("../../lib/adapter/lootHook");
const { wrapDestroy } = require("../../lib/adapter/wreckHook");
const { BLUEPRINT_DROPS_API, createBlueprintItems } = require("../../lib/adapter/blueprintItems");
const { createDiscoveryService } = require("../../lib/service/discoveryService");
const { SERVER_SRC, sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;
const OTHER_CHAR = 90000002;
const SHIP = 3000000001;
const SYSTEM = 30000142;
const HULL = 600;
const MOD_A = 1001;
const MOD_B = 1002;
const MOD_CLAIMED = 1004;
const NO_BLUEPRINT = 1500;
const NPC_TYPE = 23000;
const BOOT = "boot-1";
const VENDOR_ITEM = Object.freeze({ typeID: 34, name: "Tritanium", quantity: 5, singleton: false });

function catalogRow(productTypeId, productCategoryId) {
  return { blueprintTypeId: productTypeId + 100000, productTypeId, maxRuns: 100, bpPublished: true, copyable: true,
    productCategoryId, productName: `product ${productTypeId}`, blueprintName: `blueprint ${productTypeId}` };
}

function fakeAdapter() {
  const rewardState = require(path.join(SERVER_SRC, "services", "inventory", "blueprintRewardState.js"));
  const modules = {
    "services/inventory/itemTypeRegistry": { resolveItemByTypeID: (typeID) => ({ typeID, name: `type ${typeID}`,
      categoryID: 9 }) },
    "services/inventory/blueprintRewardState": rewardState,
  };
  return { requireGame: (relPath) => (modules[relPath] ? { ok: true, exports: modules[relPath] }
    : { ok: false, reason: "not_in_game_modules" }) };
}

function vendorModules(state) {
  const npcLoot = {
    rollNpcLootEntries(lootTable, options) {
      state.lootCalls.push(options);
      return [{ ...VENDOR_ITEM }];
    },
  };
  const wreckService = {
    destroyNativeNpcEntityWithWreck(systemID, shipEntity, options = {}) {
      if (state.throwInDestroy) throw new Error("vendor failure");
      const rolled = npcLoot.rollNpcLootEntries({ lootTableID: "t" }, { random: () => 0.5,
        source: { npcTypeID: shipEntity.typeID } });
      state.lastLoot = rolled;
      for (let i = 1; i < state.extraRolls + 1; i += 1) {
        state.extraLoot.push(npcLoot.rollNpcLootEntries({ lootTableID: "t" }, { random: () => 0.5, source: {} }));
      }
      if (state.result) return state.result;
      const ownerID = options.ownerCharacterID || options.characterID || options.killerCharacterID
        || shipEntity.ownerID;
      state.lastResult = { success: true, data: { wreck: { wreckID: 9000001, ownerID }, shipID: shipEntity.itemID,
        wreckItems: rolled } };
      return state.lastResult;
    },
  };
  return { npcLoot, wreckService };
}

function foreignWrapper(npcLoot, typeID) {
  const previous = npcLoot.rollNpcLootEntries;
  npcLoot.rollNpcLootEntries = function foreignLoot() {
    const entries = previous.apply(this, arguments);
    entries.push({ typeID, name: `foreign ${typeID}`, quantity: 1, singleton: false });
    return entries;
  };
}

function setup(options = {}) {
  const config = cfg({ dropChance: 1, bpoShare: 0, scanMemoryMs: 60000, maxScanEntries: 100,
    ...(options.cfg || {}) });
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
  assert.equal(opened.ok, true, opened.detail);
  const realStore = opened.store;
  const writes = [];
  const store = {
    getProgress: (...a) => realStore.getProgress(...a),
    addPoints: (...a) => {
      writes.push("addPoints");
      return realStore.addPoints(...a);
    },
    recordKill: (...a) => {
      writes.push("recordKill");
      if (options.failRecord) return { ok: false, reason: "STORE_WRITE_FAILED" };
      return realStore.recordKill(...a);
    },
  };
  const registry = createScanRegistry({ now: () => 1000, ttlMs: config.scanMemoryMs,
    maxEntries: config.maxScanEntries });
  const catalog = buildCatalog([catalogRow(HULL, 6), catalogRow(MOD_A, 7), catalogRow(MOD_B, 7),
    catalogRow(MOD_CLAIMED, 7)], config);
  const globalObj = { [BLUEPRINT_DROPS_API]: { isSalvageCopyFixActive: () => options.salvageFix !== false } };
  const counters = {};
  const service = createDiscoveryService({ registry, store, catalog, cfg: config, npc: options.npc || {}, counters,
    log: { log() {} }, isReady: () => options.ready !== false, items: createBlueprintItems(fakeAdapter(), globalObj),
    bootId: BOOT });
  const state = { lootCalls: [], extraRolls: 0, extraLoot: [], result: null, throwInDestroy: false };
  const vendor = vendorModules(state);
  for (const typeID of options.foreignBefore || []) foreignWrapper(vendor.npcLoot, typeID);
  assert.deepEqual(wrapLoot(vendor.npcLoot, (entries) => service.onLootRoll(entries)), { ok: true });
  for (const typeID of options.foreignAfter || []) foreignWrapper(vendor.npcLoot, typeID);
  assert.deepEqual(wrapDestroy(vendor.wreckService, { before: service.beginKill, end: service.endKill,
    after: service.finishKill }), { ok: true });
  return { config, realStore, writes, registry, counters, service, state, vendor };
}

function scan(ctx, typeIds, characterId = CHAR) {
  ctx.registry.record(characterId, SHIP, { hullTypeId: HULL, typeIds });
}

function destroy(ctx, options = { ownerCharacterID: CHAR }) {
  return ctx.vendor.wreckService.destroyNativeNpcEntityWithWreck(SYSTEM,
    { itemID: SHIP, typeID: HULL, kind: "ship", nativeNpc: true, ownerID: 500010 }, options);
}

function blueprintResearchEntries(entries) {
  return entries.filter((entry) => entry.typeID > 100000);
}

function killRows(realStore) {
  return realStore.listProgress(CHAR, { limit: 20 }).filter((row) => row.pointsKill > 0);
}

module.exports = ({ test }) => {
  test("drop counters follow the stored kill record", () => {
    const stored = setup({ cfg: { bpoShare: 0 } });
    scan(stored, [MOD_A]);
    destroy(stored);
    assert.deepEqual([stored.counters.drop.BPC, stored.counters.drop.unrecorded], [1, 0]);
    const dropped = blueprintResearchEntries(stored.state.lastLoot)[0];
    const row = stored.realStore.listProgress(CHAR, { limit: 20 })
      .find((r) => r.blueprintTypeId === dropped.typeID);
    assert.equal(row.bpcDropped, 1);

    const failed = setup({ cfg: { bpoShare: 0 }, failRecord: true });
    scan(failed, [MOD_A]);
    destroy(failed);
    assert.equal(blueprintResearchEntries(failed.state.lastLoot).length, 1);
    assert.deepEqual([failed.counters.drop.BPC, failed.counters.drop.unrecorded], [0, 1]);
  });

  test("kill without scan leaves vendor loot untouched", () => {
    const cases = [setup(), setup({ cfg: { discoveryEnabled: false } }), setup({ ready: false })];
    cases[1].registry.record(CHAR, SHIP, { hullTypeId: HULL, typeIds: [MOD_A] });
    cases[2].registry.record(CHAR, SHIP, { hullTypeId: HULL, typeIds: [MOD_A] });
    for (const ctx of cases) {
      const result = destroy(ctx);
      assert.equal(result, ctx.state.lastResult);
      assert.equal(result.data.wreckItems, ctx.state.lastLoot);
      assert.equal(ctx.state.lastLoot.length, 1);
      assert.deepEqual(ctx.writes, []);
      assert.deepEqual(killRows(ctx.realStore), []);
    }
    assert.equal(cases[0].counters.kill.contexts, 0);
  });

  test("scanned kill drops at most one blueprint", () => {
    const bpc = setup({ cfg: { bpoShare: 0 } });
    scan(bpc, [MOD_A]);
    bpc.state.extraRolls = 1;
    destroy(bpc);
    const dropped = blueprintResearchEntries(bpc.state.lastLoot);
    assert.equal(dropped.length, 1);
    assert.equal(bpc.state.lastLoot.length, 2);
    assert.equal(dropped[0].singleton, 2);
    assert.equal(dropped[0].quantity, 1);
    assert.equal(dropped[0].blueprintState.original, false);
    const expectedRuns = dropped[0].typeID === HULL + 100000 ? 1 : 10;
    assert.equal(dropped[0].blueprintState.runsRemaining, expectedRuns);
    assert.equal(dropped[0].itemType.typeID, dropped[0].typeID);
    assert.deepEqual(bpc.state.extraLoot.map((entries) => blueprintResearchEntries(entries).length), [0]);

    const ship = setup({ cfg: { bpoShare: 0 } });
    scan(ship, []);
    destroy(ship);
    const shipCopy = blueprintResearchEntries(ship.state.lastLoot);
    assert.equal(shipCopy[0].typeID, HULL + 100000);
    assert.equal(shipCopy[0].blueprintState.runsRemaining, 1);

    const bpo = setup({ cfg: { bpoShare: 1 } });
    scan(bpo, [MOD_A]);
    destroy(bpo);
    const original = blueprintResearchEntries(bpo.state.lastLoot);
    assert.equal(original.length, 1);
    assert.equal(original[0].singleton, true);
    assert.equal(original[0].blueprintState, undefined);

    for (const order of [{ foreignBefore: [77, 78] }, { foreignAfter: [77, 78] },
      { foreignBefore: [77], foreignAfter: [78] }]) {
      const chained = setup(order);
      scan(chained, [MOD_A, MOD_B]);
      chained.state.extraRolls = 2;
      destroy(chained);
      const types = chained.state.lastLoot.map((entry) => entry.typeID);
      assert.ok(types.includes(34) && types.includes(77) && types.includes(78), JSON.stringify(order));
      assert.equal(blueprintResearchEntries(chained.state.lastLoot).length, 1);
      for (const extra of chained.state.extraLoot) assert.equal(blueprintResearchEntries(extra).length, 0);
    }
  });

  test("drop limits and determinism", () => {
    const base = cfg({ dropChance: 1, bpoShare: 0 });
    const entryA = Object.freeze({ productTypeId: MOD_A, blueprintTypeId: MOD_A + 100000, maxRuns: 100,
      isShip: false });
    const entryB = Object.freeze({ productTypeId: MOD_B, blueprintTypeId: MOD_B + 100000, maxRuns: 100,
      isShip: false });
    const full = { bpcDropped: 5, bpoDropped: 0, claimedAtMs: null };
    assert.deepEqual(rollDrop({ candidates: [{ entry: entryA, row: full }], cfg: base, rng: createRng("s"),
      salvageFix: true }), { kind: "NONE", reason: "LIMIT" });
    const left = rollDrop({ candidates: [{ entry: entryA, row: full }, { entry: entryB, row: null }], cfg: base,
      rng: createRng("s"), salvageFix: true });
    assert.equal(left.kind, "BPC");
    assert.equal(left.entry, entryB);
    assert.equal(left.runs, 10);
    assert.deepEqual(rollDrop({ candidates: [{ entry: entryA, row: null }], cfg: base, rng: createRng("s"),
      salvageFix: false }), { kind: "NONE", reason: "NO_SALVAGE_FIX" });
    assert.deepEqual(rollDrop({ candidates: [], cfg: base, rng: createRng("s"), salvageFix: true }),
      { kind: "NONE", reason: "NO_CANDIDATES" });
    assert.equal(rollDrop({ candidates: [{ entry: entryA, row: null }], cfg: cfg({ dropChance: 0 }),
      rng: createRng("s"), salvageFix: true }).reason, "NO_ROLL");

    const mixed = cfg({ dropChance: 1, bpoShare: 0.5 });
    const both = [{ entry: entryB, row: null }, { entry: entryA, row: null }];
    for (const seed of ["a", "b", "c", "d"]) {
      const first = rollDrop({ candidates: both, cfg: mixed, rng: createRng(seed), salvageFix: true });
      const second = rollDrop({ candidates: [...both].reverse(), cfg: mixed, rng: createRng(seed), salvageFix: true });
      assert.deepEqual(first, second);
    }

    const claimedCtx = setup({ cfg: { bpoShare: 0 } });
    claimedCtx.realStore.addPoints(CHAR, [{ productTypeId: MOD_CLAIMED, blueprintTypeId: MOD_CLAIMED + 100000,
      add: 5, source: "scan" }]);
    assert.equal(claimedCtx.realStore.markClaimed(CHAR, MOD_CLAIMED, { tokenId: 1, atMs: 1000 }).ok, true);
    claimedCtx.registry.record(CHAR, SHIP, { hullTypeId: 0, typeIds: [MOD_CLAIMED] });
    destroy(claimedCtx);
    assert.equal(blueprintResearchEntries(claimedCtx.state.lastLoot).length, 0);
    assert.deepEqual(claimedCtx.counters.drop.none, { NO_CANDIDATES: 1 });
    assert.equal(claimedCtx.realStore.getProgress(CHAR, MOD_CLAIMED).points, 5);
    assert.equal(claimedCtx.realStore.getProgress(CHAR, MOD_CLAIMED).pointsKill, 0);

    const noFix = setup({ cfg: { bpoShare: 0 }, salvageFix: false });
    scan(noFix, [MOD_A]);
    destroy(noFix);
    assert.equal(blueprintResearchEntries(noFix.state.lastLoot).length, 0);
    assert.deepEqual(noFix.counters.drop.none, { NO_SALVAGE_FIX: 1 });

    const outcomes = [];
    for (let i = 0; i < 2; i += 1) {
      const again = setup({ cfg: { dropChance: 0.5, bpoShare: 0.5 } });
      scan(again, [MOD_A, MOD_B]);
      destroy(again);
      outcomes.push(JSON.stringify(blueprintResearchEntries(again.state.lastLoot)));
    }
    assert.equal(outcomes[0], outcomes[1]);

    const rare = cfg({ dropChance: 0.02, bpoShare: 0 });
    const rng = createRng("rate");
    let hits = 0;
    for (let i = 0; i < 10000; i += 1) {
      if (rollDrop({ candidates: [{ entry: entryA, row: null }], cfg: rare, rng, salvageFix: true }).kind !== "NONE") {
        hits += 1;
      }
    }
    assert.ok(hits >= 150 && hits <= 250, `hits ${hits}`);
  });

  test("vanilla npc kill pays and drops only the matching ship", () => {
    const npc = { getNativeLoadoutId: () => "npc_x", getItemCategoryId: () => 7,
      getTypeGraphic: (typeId) => ({ ok: true, graphicId: typeId === HULL || typeId === NPC_TYPE ? 77 : 0,
        published: true }) };
    const ctx = setup({ npc, cfg: { bpoShare: 0, scanPoints: 1, killPoints: 3 } });
    const scanned = ctx.service.onShipScan({ session: { characterID: CHAR }, effectState: { targetID: SHIP },
      callbacks: { getEntityByID: () => ({ itemID: SHIP, typeID: NPC_TYPE, nativeNpc: true }) } },
    { success: true, data: { scanKind: "ship", payload: [SHIP, 1, 1, []], rows: [[MOD_A, 1], [MOD_B, 1]] } });
    assert.deepEqual(scanned, { ok: true, recorded: true, points: 1 });
    ctx.vendor.wreckService.destroyNativeNpcEntityWithWreck(SYSTEM,
      { itemID: SHIP, typeID: NPC_TYPE, kind: "ship", nativeNpc: true, ownerID: 500010 }, { ownerCharacterID: CHAR });
    const dropped = blueprintResearchEntries(ctx.state.lastLoot);
    assert.equal(dropped.length, 1);
    assert.equal(dropped[0].typeID, HULL + 100000);
    assert.equal(dropped[0].blueprintState.runsRemaining, 1);
    const row = ctx.realStore.getProgress(CHAR, HULL);
    assert.equal(row.pointsScan, 1);
    assert.equal(row.pointsKill, 3);
    assert.equal(row.bpcDropped, 1);
    for (const typeId of [MOD_A, MOD_B]) assert.equal(ctx.realStore.getProgress(CHAR, typeId), null);
    assert.equal(ctx.counters.kill.settled, 1);
  });

  test("kill settles once after vendor success", () => {
    const ctx = setup({ cfg: { bpoShare: 0, killPoints: 3 } });
    scan(ctx, [MOD_A, NO_BLUEPRINT]);
    destroy(ctx);
    const dropped = blueprintResearchEntries(ctx.state.lastLoot)[0];
    for (const typeId of [HULL, MOD_A]) {
      const row = ctx.realStore.getProgress(CHAR, typeId);
      assert.equal(row.pointsKill, 3, `type ${typeId}`);
      const expectedBpc = dropped.typeID === typeId + 100000 ? 1 : 0;
      assert.equal(row.bpcDropped, expectedBpc, `type ${typeId}`);
    }
    assert.equal(ctx.realStore.getProgress(CHAR, NO_BLUEPRINT), null);
    assert.equal(ctx.registry.get(CHAR, SHIP), null);
    assert.equal(ctx.counters.kill.settled, 1);
    assert.equal(ctx.realStore.recordKill({ killKey: `kill:${BOOT}:${SHIP}`, characterId: CHAR, points: [] })
      .duplicate, true);

    const failed = setup();
    scan(failed, [MOD_A]);
    failed.state.result = { success: false, errorMsg: "WRECK_TYPE_NOT_FOUND" };
    destroy(failed);
    const duplicate = setup();
    scan(duplicate, [MOD_A]);
    duplicate.state.result = { success: true, duplicate: true, data: { wreck: { wreckID: 1, ownerID: CHAR } } };
    destroy(duplicate);
    const thrown = setup();
    scan(thrown, [MOD_A]);
    thrown.state.throwInDestroy = true;
    assert.throws(() => destroy(thrown), /vendor failure/);
    const mismatch = setup();
    scan(mismatch, [MOD_A]);
    mismatch.state.result = { success: true, data: { wreck: { wreckID: 1, ownerID: OTHER_CHAR } } };
    destroy(mismatch);
    for (const quiet of [failed, duplicate, thrown, mismatch]) {
      assert.deepEqual(quiet.writes, []);
      assert.deepEqual(killRows(quiet.realStore), []);
      assert.notEqual(quiet.registry.get(CHAR, SHIP), null);
    }
    assert.equal(mismatch.counters.kill.ownerMismatch, 1);

    thrown.state.throwInDestroy = false;
    destroy(thrown);
    assert.equal(thrown.counters.kill.settled, 1);
    assert.equal(blueprintResearchEntries(thrown.state.lastLoot).length, 1);

    const later = setup();
    scan(later, [MOD_A]);
    destroy(later);
    destroy(later);
    assert.equal(later.counters.kill.settled, 1);
    assert.equal(later.counters.kill.contexts, 1);
  });
};
