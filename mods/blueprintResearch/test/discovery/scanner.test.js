"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { createScanRegistry } = require("../../lib/core/scanRegistry");
const { wrapScanner, WRAPPED } = require("../../lib/adapter/scannerHook");
const { createScanCounters, createDiscoveryService } = require("../../lib/service/discoveryService");
const { createNpcAccess } = require("../../lib/adapter/npcAccess");
const { sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;
const SHIP = 3000000001;
const HULL = 600;
const MOD_A = 1001;
const MOD_B = 1002;
const MOD_C = 1003;
const MOD_CLAIMED = 1004;
const CHARGE = 2001;
const NO_BLUEPRINT = 1500;
const TTL_MS = 60000;
const SHIP_LOW = 605;
const SHIP_HIGH = 610;
const SHIP_HIDDEN = 620;
const NPC_TYPE = 23000;
const NPC_HIDDEN_MODEL = 23001;
const NPC_NO_MODEL = 23002;
const MODEL = 50;
const HIDDEN_MODEL = 60;

const GRAPHICS = new Map([[SHIP_LOW, { graphicId: MODEL }], [SHIP_HIGH, { graphicId: MODEL }],
  [SHIP_HIDDEN, { graphicId: HIDDEN_MODEL, published: false }], [NPC_TYPE, { graphicId: MODEL, published: false }],
  [NPC_HIDDEN_MODEL, { graphicId: HIDDEN_MODEL }], [NPC_NO_MODEL, { graphicId: 99 }]]);

const CATEGORY = new Map([[HULL, 6], [MOD_A, 7], [MOD_B, 7], [MOD_C, 7], [MOD_CLAIMED, 7], [CHARGE, 8],
  [NO_BLUEPRINT, 7]]);

function catalogRow(productTypeId, productCategoryId) {
  return { blueprintTypeId: productTypeId + 100000, productTypeId, maxRuns: 100, bpPublished: true, copyable: true,
    productCategoryId, productName: `product ${productTypeId}`, blueprintName: `blueprint ${productTypeId}` };
}

function testCatalog(config) {
  return buildCatalog([catalogRow(HULL, 6), catalogRow(MOD_A, 7), catalogRow(MOD_B, 7), catalogRow(MOD_C, 7),
    catalogRow(MOD_CLAIMED, 7), catalogRow(CHARGE, 8), catalogRow(SHIP_LOW, 6), catalogRow(SHIP_HIGH, 6),
    catalogRow(SHIP_HIDDEN, 6)], config);
}

function npcTarget(overrides = {}) {
  return { itemID: SHIP, typeID: HULL, nativeNpc: true, ...overrides };
}

function scanArgs({ target = npcTarget(), session = { characterID: CHAR }, kind = "ship" } = {}) {
  const entities = new Map(target ? [[target.itemID, target]] : []);
  return {
    entity: { itemID: 140000001 },
    effectState: { targetID: target ? target.itemID : SHIP, scannerScanKind: kind },
    session,
    callbacks: { getEntityByID: (id) => entities.get(id) || null },
  };
}

function shipResult(rows, shipId = SHIP) {
  return { success: true, data: { scanKind: "ship", notifyType: "OnShipScanCompleted",
    payload: [shipId, 100, 200, rows], rows, revealChance: 1, delivered: true, surfaceDistanceMeters: 1000 } };
}

function cargoResult(rows, shipId = SHIP) {
  return { success: true, data: { scanKind: "cargo", notifyType: "OnCargoScanComplete", payload: [shipId, rows],
    rows, revealChance: 1, delivered: true, surfaceDistanceMeters: 1000 } };
}

function fakeNpc(loadouts, graphics = new Map()) {
  return {
    getNativeLoadoutId: (id) => (loadouts.has(id) ? loadouts.get(id) : null),
    getItemCategoryId: (typeId) => CATEGORY.get(typeId) || 0,
    getTypeGraphic: (typeId) => {
      const known = graphics.get(typeId);
      if (known && known.ok === false) return known;
      return { ok: true, graphicId: known ? known.graphicId : 0, published: !known || known.published !== false };
    },
  };
}

function setup(options = {}) {
  const config = cfg({ scanMemoryMs: TTL_MS, maxScanEntries: 100, ...(options.cfg || {}) });
  const clock = { at: 1000 };
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => clock.at });
  assert.equal(opened.ok, true, opened.detail);
  const realStore = opened.store;
  const writes = [];
  const store = {
    getProgress: (...a) => realStore.getProgress(...a),
    addPoints: (characterId, items) => {
      writes.push(items.map((item) => item.productTypeId));
      return realStore.addPoints(characterId, items);
    },
  };
  const registry = createScanRegistry({ now: () => clock.at, ttlMs: config.scanMemoryMs,
    maxEntries: config.maxScanEntries });
  const counters = { scan: createScanCounters() };
  const lines = [];
  const service = createDiscoveryService({ registry, store, catalog: testCatalog(config), cfg: config,
    npc: options.npc || fakeNpc(new Map([[SHIP, "lne_fit_abc"]])), counters, log: { log: (line) => lines.push(line) },
    isReady: () => options.ready !== false });
  return { config, clock, realStore, store, writes, registry, counters, service, lines };
}

function vanillaArgs(typeID, itemID = SHIP + 1) {
  return scanArgs({ target: npcTarget({ itemID, typeID }) });
}

function checkVanillaScans() {
  const loadouts = new Map([[SHIP, "lne_fit_abc"], [SHIP + 1, "npc_x"]]);
  const ctx = setup({ npc: fakeNpc(loadouts, GRAPHICS) });
  const rows = [[MOD_A, 1], [CHARGE, 40]];

  assert.deepEqual(ctx.service.onShipScan(vanillaArgs(NPC_TYPE), shipResult(rows, SHIP + 1)),
    { ok: true, recorded: true, points: 25 });
  const entry = ctx.registry.get(CHAR, SHIP + 1);
  assert.equal(entry.hullTypeId, SHIP_LOW);
  assert.deepEqual([...entry.revealed], [SHIP_LOW]);
  assert.deepEqual(ctx.writes, [[SHIP_LOW]]);
  assert.equal(ctx.realStore.getProgress(CHAR, SHIP_LOW).pointsScan, 25);
  assert.equal(ctx.realStore.getProgress(CHAR, MOD_A), null);
  assert.match(ctx.lines.find((line) => line.startsWith("scan ")), / points=25 source=hull$/);

  assert.equal(ctx.service.onShipScan(scanArgs(), shipResult(rows)).ok, true);
  assert.match(ctx.lines.filter((line) => line.startsWith("scan "))[1], / source=fit$/);
  assert.deepEqual([...ctx.registry.get(CHAR, SHIP).revealed].sort(), [HULL, MOD_A, CHARGE].sort());

  for (const npcType of [NPC_HIDDEN_MODEL, NPC_NO_MODEL, 1]) {
    assert.deepEqual(ctx.service.onShipScan(vanillaArgs(npcType, SHIP + 2), shipResult(rows, SHIP + 2)),
      { ok: false, reason: "NO_SHIP_MATCH" });
  }
  assert.equal(ctx.registry.get(CHAR, SHIP + 2), null);
  assert.equal(ctx.writes.length, 2);

  loadouts.set(SHIP + 3, "npc_y");
  assert.equal(ctx.service.onShipScan(vanillaArgs(SHIP_HIGH, SHIP + 3), shipResult(rows, SHIP + 3)).ok, true);
  assert.equal(ctx.registry.get(CHAR, SHIP + 3).hullTypeId, SHIP_HIGH);
  assert.deepEqual(ctx.writes[2], [SHIP_HIGH]);

  const off = setup({ npc: fakeNpc(loadouts, GRAPHICS), cfg: { discoveryVanillaShips: false } });
  assert.deepEqual(off.service.onShipScan(vanillaArgs(NPC_TYPE), shipResult(rows, SHIP + 1)),
    { ok: false, reason: "NOT_REAL_FIT" });
  assert.deepEqual(off.writes, []);
  assert.equal(off.registry.size(), 0);

  const drifted = new Map(GRAPHICS);
  drifted.set(NPC_TYPE, { ok: false, reason: "GRAPHIC_FIELD_MISSING" });
  const drift = setup({ npc: fakeNpc(loadouts, drifted) });
  for (let i = 0; i < 2; i += 1) {
    assert.deepEqual(drift.service.onShipScan(vanillaArgs(NPC_TYPE), shipResult(rows, SHIP + 1)),
      { ok: false, reason: "VANILLA_DRIFT" });
  }
  assert.equal(drift.lines.filter((line) => line.includes("GRAPHIC_FIELD_MISSING")).length, 1);
  assert.deepEqual(drift.writes, []);
  assert.equal(drift.service.onShipScan(scanArgs(), shipResult(rows)).ok, true);
  assert.equal(drift.registry.size(), 1);
}

function checkNpcAccessGraphic() {
  const types = new Map([[NPC_TYPE, { typeID: NPC_TYPE, graphicID: MODEL, published: false }],
    [SHIP_LOW, { typeID: SHIP_LOW, graphicID: null }], [SHIP_HIGH, { typeID: SHIP_HIGH }]]);
  const adapter = { requireGame: (relPath) => (relPath === "services/inventory/itemTypeRegistry"
    ? { ok: true, exports: { resolveItemByTypeID: (typeId) => types.get(typeId) || null } }
    : { ok: false, reason: "not_in_game_modules" }) };
  const npc = createNpcAccess(adapter);
  assert.deepEqual(npc.getTypeGraphic(NPC_TYPE), { ok: true, graphicId: MODEL, published: false });
  assert.deepEqual(npc.getTypeGraphic(SHIP_LOW), { ok: true, graphicId: 0, published: true });
  assert.deepEqual(npc.getTypeGraphic(1), { ok: true, graphicId: 0, published: false });
  assert.deepEqual(npc.getTypeGraphic(SHIP_HIGH), { ok: false, reason: "GRAPHIC_FIELD_MISSING" });
}

module.exports = ({ test }) => {
  test("scanner wrapper is transparent", () => {
    const calls = [];
    let next = null;
    const exportsObject = { executeScannerCycle(...args) {
      calls.push(args);
      return next;
    } };
    const original = exportsObject.executeScannerCycle;
    const ctx = setup();
    assert.deepEqual(wrapScanner(exportsObject, ctx.service.onShipScan, ctx.service.onScanError), { ok: true });
    assert.equal(exportsObject.executeScannerCycle[WRAPPED], true);
    assert.deepEqual(wrapScanner(exportsObject, () => {}, () => {}), { ok: false, reason: "ALREADY_WRAPPED" });
    assert.deepEqual(wrapScanner({}, () => {}), { ok: false, reason: "SYMBOL_MISSING" });

    const results = [shipResult([[MOD_A, 1]]), { success: false, stopReason: "range" }, { success: true, data: {} }];
    for (const result of results) {
      next = result;
      const args = scanArgs();
      assert.equal(exportsObject.executeScannerCycle(args, "extra"), result);
      assert.equal(calls[calls.length - 1][0], args);
      assert.equal(calls[calls.length - 1][1], "extra");
      assert.equal(calls[calls.length - 1].length, 2);
    }
    assert.equal(ctx.counters.scan.recorded, 1);
    assert.equal(ctx.writes.length, 1);
    assert.deepEqual(ctx.writes[0].slice().sort(), [HULL, MOD_A].sort());

    const failing = setup({ npc: { getNativeLoadoutId() { throw new Error("store gone"); },
      getItemCategoryId: () => 7 } });
    const throwingExports = { executeScannerCycle: () => next };
    wrapScanner(throwingExports, failing.service.onShipScan, failing.service.onScanError);
    next = shipResult([[MOD_A, 1]]);
    assert.equal(throwingExports.executeScannerCycle(scanArgs()), next);
    assert.equal(failing.counters.scan.errors, 1);
    assert.equal(failing.registry.size(), 0);

    const disabled = setup({ cfg: { discoveryEnabled: false } });
    const notReady = setup({ ready: false });
    for (const ctxOff of [disabled, notReady]) {
      const offExports = { executeScannerCycle: () => next };
      wrapScanner(offExports, ctxOff.service.onShipScan, ctxOff.service.onScanError);
      assert.equal(offExports.executeScannerCycle(scanArgs()), next);
      assert.deepEqual(ctxOff.writes, []);
      assert.equal(ctxOff.registry.size(), 0);
    }
    assert.deepEqual(disabled.counters.scan.skipped, { DISABLED: 1 });
    assert.deepEqual(notReady.counters.scan.skipped, { NOT_READY: 1 });

    const chainCalls = [];
    const base = { executeScannerCycle() {
      chainCalls.push("base");
      return next;
    } };
    const foreignOriginal = base.executeScannerCycle;
    const foreignMarker = Symbol.for("otherMod.scanner");
    base.executeScannerCycle = function otherModScanner() {
      chainCalls.push("foreign");
      return foreignOriginal.apply(this, arguments);
    };
    base.executeScannerCycle[foreignMarker] = true;
    const chained = setup();
    assert.deepEqual(wrapScanner(base, chained.service.onShipScan, chained.service.onScanError), { ok: true });
    assert.equal(base.executeScannerCycle[foreignMarker], true);
    assert.equal(base.executeScannerCycle(scanArgs()), next);
    assert.deepEqual(chainCalls, ["foreign", "base"]);
    assert.equal(chained.counters.scan.recorded, 1);
    assert.notEqual(original, exportsObject.executeScannerCycle);
  });

  test("scan registers only real-fit npc ship scans", () => {
    const loadouts = new Map([[SHIP, "lne_fit_abc"], [SHIP + 1, "npc_x"]]);
    const ctx = setup({ npc: fakeNpc(loadouts), cfg: { discoveryVanillaShips: false } });
    const rows = [[MOD_A, 1], [CHARGE, 40]];
    const refusals = [
      [scanArgs(), cargoResult(rows), "NOT_SHIP_SCAN"],
      [scanArgs({ target: npcTarget({ nativeNpc: false }) }), shipResult(rows), "NOT_REAL_FIT"],
      [scanArgs({ target: npcTarget({ itemID: SHIP + 1 }) }), shipResult(rows, SHIP + 1), "NOT_REAL_FIT"],
      [scanArgs({ target: npcTarget({ itemID: SHIP + 2 }) }), shipResult(rows, SHIP + 2), "NOT_REAL_FIT"],
      [scanArgs({ session: null }), shipResult(rows), "NO_CHARACTER"],
      [scanArgs({ target: null }), shipResult(rows), "NO_TARGET"],
    ];
    for (const [args, result, reason] of refusals) {
      assert.deepEqual(ctx.service.onShipScan(args, result), { ok: false, reason });
    }
    assert.equal(ctx.registry.size(), 0);
    assert.deepEqual(ctx.writes, []);

    const ok = ctx.service.onShipScan(scanArgs(), shipResult(rows));
    assert.equal(ok.ok, true);
    const entry = ctx.registry.get(CHAR, SHIP);
    assert.equal(entry.hullTypeId, HULL);
    assert.deepEqual([...entry.revealed].sort(), [HULL, MOD_A, CHARGE].sort());

    const noCharges = setup({ cfg: { scanIncludeCharges: false } });
    assert.equal(noCharges.service.onShipScan(scanArgs(), shipResult(rows)).ok, true);
    assert.deepEqual([...noCharges.registry.get(CHAR, SHIP).revealed].sort(), [HULL, MOD_A].sort());
  });

  test("vanilla npc scan reveals only the player ship with the same model", checkVanillaScans);
  test("npc access reads the type graphic", checkNpcAccessGraphic);

  test("scan reveals accumulate and pay once", () => {
    const ctx = setup({ cfg: { scanPoints: 1 } });
    ctx.realStore.addPoints(CHAR, [{ productTypeId: MOD_CLAIMED, blueprintTypeId: MOD_CLAIMED + 100000, add: 5,
      source: "scan" }]);
    assert.equal(ctx.realStore.markClaimed(CHAR, MOD_CLAIMED, { tokenId: 1, atMs: 1000 }).ok, true);

    const first = ctx.service.onShipScan(scanArgs(), shipResult([[MOD_A, 1], [MOD_B, 2], [NO_BLUEPRINT, 1]]));
    assert.deepEqual(first, { ok: true, recorded: true, points: 3 });
    assert.deepEqual(ctx.writes[0].slice().sort(), [HULL, MOD_A, MOD_B].sort());
    const second = ctx.service.onShipScan(scanArgs(), shipResult([[MOD_B, 2], [MOD_C, 1], [MOD_CLAIMED, 1]]));
    assert.deepEqual(second, { ok: true, recorded: true, points: 1 });
    assert.deepEqual(ctx.writes[1], [MOD_C]);
    const third = ctx.service.onShipScan(scanArgs(), shipResult([[MOD_A, 1], [MOD_C, 1]]));
    assert.deepEqual(third, { ok: true, recorded: true, points: 0 });
    assert.equal(ctx.writes.length, 2);

    const entry = ctx.registry.get(CHAR, SHIP);
    assert.deepEqual([...entry.revealed].sort(),
      [HULL, MOD_A, MOD_B, MOD_C, MOD_CLAIMED, NO_BLUEPRINT].sort());
    for (const typeId of [HULL, MOD_A, MOD_B, MOD_C]) {
      const row = ctx.realStore.getProgress(CHAR, typeId);
      assert.equal(row.points, 1, `type ${typeId}`);
      assert.equal(row.pointsScan, 1, `type ${typeId}`);
    }
    assert.equal(ctx.realStore.getProgress(CHAR, MOD_CLAIMED).points, 5);
    assert.equal(ctx.counters.scan.points, 4);

    ctx.clock.at += TTL_MS;
    assert.equal(ctx.registry.get(CHAR, SHIP), null);
    assert.equal(ctx.registry.size(), 0);

    const bounded = createScanRegistry({ now: () => 0, ttlMs: TTL_MS, maxEntries: 2 });
    bounded.record(CHAR, 1, { hullTypeId: HULL, typeIds: [] });
    bounded.record(CHAR, 2, { hullTypeId: HULL, typeIds: [] });
    bounded.record(CHAR, 3, { hullTypeId: HULL, typeIds: [] });
    assert.equal(bounded.size(), 2);
    assert.equal(bounded.get(CHAR, 1), null);
    assert.notEqual(bounded.get(CHAR, 2), null);
    assert.notEqual(bounded.get(CHAR, 3), null);
    assert.equal(bounded.remove(CHAR, 3), true);
    assert.equal(bounded.size(), 1);
  });
};
