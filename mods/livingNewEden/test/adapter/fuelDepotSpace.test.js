"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");

const FD = require("../../lib/adapter/fuelDepotSpace");
const config = require("../../config");
const { lookOf } = require("../../lib/economy/fuelDepots");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createAdapter } = require("../../lib/adapter");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function bodyOf(source, name) {
  const start = source.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(start >= 0, `function ${name} not found`);
  const next = source.slice(start + 1).search(/\n(async )?function /);
  return source.slice(start, next < 0 ? source.length : start + 1 + next);
}

function constLine(source, name) {
  const m = source.match(new RegExp(`\\nconst ${name} = [^\\n]+;`));
  assert.ok(m, `const ${name} not found`);
  return m[0];
}

function exported(source, name) {
  const at = source.lastIndexOf("module.exports = {");
  assert.ok(at >= 0, "module.exports not found");
  return new RegExp(`\\n {2}${name},`).test(source.slice(at));
}

const SYSTEM = 30000142;
const DEPOT = 9001;
const STACK = 9100;
const SHIP = 9200;
const SELLER = 90000001;
const BUYER = 90000002;
const ISOTOPE = 16274;
const KEY = `${FD.KEY_PREFIX}p:${BUYER}:7F3A:deliver`;

function fakeItemStore(items) {
  const receipts = new Map();
  const calls = { transfer: 0 };
  let nextId = 9500;
  const itemStore = {
    findItemById: (id) => (items.has(id) ? { ...items.get(id) } : null),
    listContainerItems: (owner, loc, flag) => [...items.values()].filter((i) => i.locationID === loc
      && (owner === null || i.ownerID === owner) && (flag === null || flag === undefined || i.flagID === flag)),
    listSystemSpaceItems: () => [],
    getIdempotentGrantReceipt: (key) => ({ success: true, found: receipts.has(key),
      data: receipts.get(key) || null }),
    transferItemToOwnerLocationIdempotent(itemId, owner, loc, flag, qty, opts) {
      calls.transfer += 1;
      const prior = receipts.get(opts.receiptKey);
      if (prior) {
        return isDeepStrictEqual(prior.fingerprint, opts.fingerprint) ? { success: true, duplicate: true }
          : { success: false, ambiguous: true, errorMsg: "IDEMPOTENCY_RECEIPT_MISMATCH" };
      }
      const item = items.get(itemId);
      if (!item) return { success: false, errorMsg: "ITEM_NOT_FOUND" };
      if (qty > item.stacksize) return { success: false, errorMsg: "INSUFFICIENT_ITEMS" };
      item.stacksize -= qty;
      nextId += 1;
      items.set(nextId, { itemID: nextId, typeID: item.typeID, ownerID: owner, locationID: loc, flagID: flag,
        stacksize: qty, singleton: 0 });
      receipts.set(opts.receiptKey, { fingerprint: structuredClone(opts.fingerprint) });
      return { success: true, data: { quantity: qty } };
    },
    consumeInventoryItemQuantityIdempotent: () => ({ success: false, errorMsg: "UNUSED" }),
    grantItemToOwnerLocationIdempotent: () => ({ success: false, errorMsg: "UNUSED" }),
  };
  return { itemStore, calls, receipts };
}

function fakeWallet(balances) {
  const receipts = new Map();
  const calls = { adjust: 0, flush: 0 };
  const wallet = {
    getCharacterWallet: (id) => (balances.has(id) ? { balance: balances.get(id) } : null),
    async adjustCharacterBalanceAsync(charId, amount, options) {
      calls.adjust += 1;
      if (!balances.has(charId)) return { success: false, errorMsg: "CHARACTER_NOT_FOUND" };
      const prior = receipts.get(options.idempotencyKey);
      if (prior) {
        return prior.amount === amount ? { success: true, ...prior.result, duplicate: true }
          : { success: false, errorMsg: "IDEMPOTENCY_KEY_REUSED" };
      }
      const next = balances.get(charId) + amount;
      if (next < 0) return { success: false, errorMsg: "INSUFFICIENT_FUNDS" };
      balances.set(charId, next);
      const result = { data: { balance: next } };
      receipts.set(options.idempotencyKey, { amount, result });
      return { success: true, ...result };
    },
  };
  const gameStore = { flushTableSync: () => {
    calls.flush += 1;
    return { success: true };
  } };
  return { wallet, gameStore, calls };
}

function vendorOver(overrides) {
  const fn = () => null;
  return {
    depot: { isMobileDepotDeployableType: (v) => Number(v && typeof v === "object" ? v.typeID : v) === 33474,
      getMobileDepotStateFromItem: () => null, isMobileDepotReinforced: () => false },
    itemStore: fakeItemStore(new Map()).itemStore,
    types: { resolveItemByTypeID: () => ({ volume: 0.1 }) },
    fitting: { buildShipResourceState: () => ({}) },
    runtime: { getEntity: fn, getSceneForSession: fn },
    scope: { canEntitiesInteractLocally: () => true },
    characterState: { syncInventoryItemForSession: fn },
    sessions: { findSessionByCharacterID: fn },
    wallet: fakeWallet(new Map()).wallet,
    gameStore: { flushTableSync: () => ({ success: true }) },
    ...overrides,
  };
}

function seamOver(vendor, disabled = null) {
  return FD.createFuelDepotSpaceSeam({
    requireGame: (p) => {
      const key = Object.keys(FD.PATHS).find((k) => FD.PATHS[k] === p);
      return key && vendor[key] ? { ok: true, exports: vendor[key] } : { ok: false, reason: "file_not_found" };
    },
    disabledReason: () => disabled,
  });
}

function depotStock() {
  return new Map([
    [DEPOT, { itemID: DEPOT, typeID: 33474, ownerID: SELLER, locationID: SYSTEM, flagID: 0, singleton: 1,
      spaceState: { systemID: SYSTEM, position: { x: 0, y: 0, z: 0 } } }],
    [STACK, { itemID: STACK, typeID: ISOTOPE, ownerID: SELLER, locationID: DEPOT, flagID: 5, stacksize: 1000,
      singleton: 0 }],
  ]);
}

const MOD_DIR = path.resolve(__dirname, "..", "..");
const STATION_TYPE = 340560;

function lookConfig(env = {}) {
  return lookOf(config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: MOD_DIR, ...env } }).config.fuelDepots);
}

function hydrateFixture() {
  const calls = [];
  const depot = {
    isMobileDepotDeployableType: () => true, getMobileDepotStateFromItem: () => null, isMobileDepotReinforced: () => false,
    hydrateMobileDepotEntityFromInventoryItem(entity, item) {
      calls.push([this === depot, entity && entity.slimGraphicID, item && item.typeID]);
      if (Object.isExtensible(entity)) entity.hydrated = true;
      return entity;
    },
  };
  return { depot, calls, original: depot.hydrateMobileDepotEntityFromInventoryItem };
}

const moveSpec = (typeId) => ({ receiptKey: KEY, depotId: DEPOT, fromItemId: STACK, toOwnerId: BUYER, toShipId: SHIP,
  flagId: FD.FLAG_FUEL_BAY, units: 300, fingerprint: { saleId: `p:${BUYER}:7F3A`, typeId } });

module.exports = ({ test, skip }) => {
  if (!fs.existsSync(path.join(SERVER_SRC, "services", "ship", "mobileDepotRuntime.js"))) {
    skip("FDS1 fuel depot vendor facts", "server/src not found");
  } else {
    test("FDS1 fuel depot vendor facts: 2500 m cargo range, a stranger is refused as not the owner, a destroyed "
      + "depot takes its contents to void, item and wallet receipts replay as duplicates", () => {
      const depot = readSource("services/ship/mobileDepotRuntime.js");
      assert.match(depot, /\nconst MOBILE_DEPOT_CARGO_ACCESS_RANGE_METERS = 2_500;/);
      for (const name of ["MOBILE_DEPOT_CARGO_ACCESS_RANGE_METERS", ...FD.REQUIRED.depot,
        "validateMobileDepotCargoAccess"]) assert.ok(exported(depot, name), `mobileDepotRuntime exports ${name}`);
      assert.ok(bodyOf(depot, "getShipCargoCapacity").includes("resourceState && resourceState.cargoCapacity"),
        "vanilla takes the cargo hold capacity from the resource state");

      const parts = ["toInt", "toReal", "isMobileDepotDeployableType", "parseCustomInfo", "normalizeMobileDepotState",
        "getStateFromCustomInfo", "getMobileDepotStateFromItem", "getSessionContext", "isMobileDepotReinforcedState",
        "validateMobileDepotSpaceAccess", "validateMobileDepotCargoAccess"].map((n) => bodyOf(depot, n));
      const consts = ["CATEGORY_DEPLOYABLE", "GROUP_MOBILE_DEPOT", "DEPLOY_DISTANCE_METERS", "CUSTOM_INFO_KEY",
        "MOBILE_DEPOT_CARGO_ACCESS_RANGE_METERS"].map((n) => constLine(depot, n));
      const validate = new Function("findItemById", "resolveAbyssalDeployableItemRestriction", "getNowMs",
        `${consts.join("")}\n${parts.join("\n")}\nreturn validateMobileDepotCargoAccess;`)(
        () => null, () => null, () => 1);
      const item = { ...depotStock().get(DEPOT), categoryID: 22, groupID: 1246,
        customInfo: JSON.stringify({ evejsMobileDepot: { ownerID: SELLER, deployerCharacterID: SELLER, depotID: DEPOT,
          active: true } }) };
      const stranger = { characterID: BUYER, _space: { shipID: SHIP, systemID: SYSTEM } };
      const r = validate(stranger, item);
      assert.deepStrictEqual([r.success, r.errorMsg], [false, "MOBILE_DEPOT_NOT_OWNER"]);

      const scene = readSource("space/runtime/scene/dynamicEntities.js");
      const at = scene.indexOf("destroyInventoryBackedDynamicEntity(entityID, options = {}) {");
      assert.ok(at >= 0, "destroyInventoryBackedDynamicEntity not found");
      const destroy = scene.slice(at, scene.indexOf("mobileDepotRuntime.clearMobileDepot(inventoryItem, \"destroyed\")",
        at));
      assert.ok(destroy.length > 0 && destroy.includes("to: itemCustody.custodyRef.void(),")
        && destroy.includes("removeContents: options.removeContents !== false,"), "a destroyed depot goes to void");
      const combat = readSource("space/runtime/combatDestruction.js");
      const calls = combat.split("scene.destroyInventoryBackedDynamicEntity(entity.itemID, {").slice(1)
        .map((s) => s.slice(0, s.indexOf("});")));
      assert.ok(calls.length >= 2 && calls.every((c) => !c.includes("removeContents")),
        "combat destruction keeps the default: contents are removed");
      const store = readSource("services/inventory/itemStore.js");
      assert.ok(store.includes("const removeContents = options.removeContents !== false;"));

      const transfer = bodyOf(store, "transferItemToOwnerLocationIdempotent");
      assert.ok(transfer.includes("\"transfer-item-to-owner-location\"")
        && transfer.includes("executeIdempotentInventoryMutation("));
      const mutation = bodyOf(store, "executeIdempotentInventoryMutation");
      const replayAt = mutation.indexOf("isDeepStrictEqual(existingReceipt.fingerprint, fingerprint)");
      assert.ok(replayAt > 0 && mutation.indexOf("duplicate: true", replayAt) > replayAt
        && mutation.indexOf("executor(receipt)") > mutation.indexOf("duplicate: true", replayAt)
        && mutation.includes("IDEMPOTENCY_RECEIPT_MISMATCH"), "a replayed key returns duplicate before any move");

      const wallet = readSource("services/account/walletState.js");
      assert.match(wallet, /\n {2}MARKET_TRANSACTION: 2,/);
      assert.ok(readSource("services/account/accountingEntryTypes.json")
        .includes("{\"entryTypeID\":2,\"entryTypeNameID\":59794,\"entryTypeName\":\"Market Transaction\""));
      const apply = bodyOf(wallet, "applyAdjustCharacterBalance");
      const receiptAt = apply.indexOf("findWalletOperationReceipt(");
      assert.ok(receiptAt > 0 && apply.indexOf("duplicate: true") > receiptAt
        && apply.indexOf("getCharacterWallet(charId)") > apply.indexOf("duplicate: true"),
      "a wallet key replays before the balance is read");
      assert.ok(apply.includes("options.requireExactCredit === true") && apply.includes("WALLET_LIMIT"));
      assert.match(bodyOf(wallet, "applySetCharacterBalance"),
        /if \(requestedBalance < 0\) \{\s*return \{\s*success: false,\s*errorMsg: "INSUFFICIENT_FUNDS",/);
      assert.match(readSource("services/fitting/liveFittingState.js"), /resourceState\.cargoCapacity = round6\(/);
    });
  }

  test("FDS2 moveUnits moves 300 of 1000 to the buyer fuel bay once; the same key again is a duplicate", () => {
    const items = depotStock();
    const fake = fakeItemStore(items);
    const seam = seamOver(vendorOver({ itemStore: fake.itemStore }));
    const first = seam.moveUnits(moveSpec(ISOTOPE));
    const second = seam.moveUnits(moveSpec(ISOTOPE));
    const moved = [...items.values()].filter((i) => i.locationID === SHIP);
    assert.deepStrictEqual([first, second], [{ ok: true, duplicate: false, changed: [] },
      { ok: true, duplicate: true, changed: [] }]);
    assert.deepStrictEqual([items.get(STACK).stacksize, moved.map((i) => [i.ownerID, i.flagID, i.stacksize])],
      [700, [[BUYER, FD.FLAG_FUEL_BAY, 300]]]);
  });

  test("FDS3 moveUnits refuses a stack of another type than the fingerprint and moves nothing", () => {
    const items = depotStock();
    const fake = fakeItemStore(items);
    const seam = seamOver(vendorOver({ itemStore: fake.itemStore }));
    const r = seam.moveUnits(moveSpec(ISOTOPE + 1));
    assert.deepStrictEqual([r.ok, r.reason, r.permanent, fake.calls.transfer, items.get(STACK).stacksize],
      [false, "WRONG_ITEM", true, 0, 1000]);
    const badFlag = seam.moveUnits({ ...moveSpec(ISOTOPE), flagId: 4 });
    assert.deepStrictEqual([badFlag.reason, badFlag.permanent, fake.calls.transfer], ["INVALID_INPUT", true, 0]);
  });

  test("FDS4 adjustWallet: short funds are a permanent refusal, the same key twice charges once", async () => {
    const balances = new Map([[BUYER, 300]]);
    const fake = fakeWallet(balances);
    const seam = seamOver(vendorOver({ wallet: fake.wallet, gameStore: fake.gameStore }));
    const spec = (key, amountIsk) => ({ key, characterId: BUYER, amountIsk, counterpartyId: SELLER, systemId: SYSTEM,
      description: "Fuel depot purchase" });
    const short = await seam.adjustWallet(spec(`${FD.KEY_PREFIX}s1:charge`, -500));
    assert.deepStrictEqual([short.ok, short.reason, short.permanent, balances.get(BUYER)],
      [false, "INSUFFICIENT_FUNDS", true, 300]);
    balances.set(BUYER, 1000);
    const a = await seam.adjustWallet(spec(`${FD.KEY_PREFIX}s2:charge`, -400));
    const b = await seam.adjustWallet(spec(`${FD.KEY_PREFIX}s2:charge`, -400));
    assert.deepStrictEqual([a, b, balances.get(BUYER), fake.calls.flush],
      [{ ok: true, duplicate: false }, { ok: true, duplicate: true }, 600, 2]);
    const noPrefix = await seam.adjustWallet(spec("s3:charge", -1));
    assert.deepStrictEqual([noPrefix.reason, noPrefix.permanent, fake.calls.adjust], ["WALLET_KEY_INVALID", true, 3]);
  });

  test("FDS5 a missing module or symbol is FUEL_DEPOT_SEAM_UNAVAILABLE with its name, never a throw", async () => {
    const noDepot = seamOver(vendorOver({ depot: null }));
    const r = noDepot.readDepot(DEPOT);
    assert.deepStrictEqual([r.ok, r.reason, r.detail], [false, "FUEL_DEPOT_SEAM_UNAVAILABLE",
      "services/ship/mobileDepotRuntime: file_not_found"]);
    const store = { ...fakeItemStore(new Map()).itemStore };
    delete store.transferItemToOwnerLocationIdempotent;
    const drift = seamOver(vendorOver({ itemStore: store })).moveUnits(moveSpec(ISOTOPE));
    assert.deepStrictEqual([drift.reason, drift.detail, drift.permanent], ["FUEL_DEPOT_SEAM_UNAVAILABLE",
      "services/inventory/itemStore.transferItemToOwnerLocationIdempotent", false]);
    const off = await seamOver(vendorOver({}), "drift:services/account/walletState.getCharacterWallet")
      .adjustWallet({});
    assert.deepStrictEqual([off.reason, off.detail], ["FUEL_DEPOT_SEAM_UNAVAILABLE",
      "drift:services/account/walletState.getCharacterWallet"]);

    const adapter = createAdapter({ moduleApi: { _cache: {} } });
    for (const name of FD.SEAM_METHODS) {
      assert.strictEqual(typeof adapter.fuelDepotSpace[name], "function", name);
    }
    const unbooted = adapter.fuelDepotSpace.readDepot(DEPOT);
    assert.deepStrictEqual([unbooted.ok, unbooted.reason], [false, "FUEL_DEPOT_SEAM_UNAVAILABLE"]);
    const table = new Map(GAME_MODULES.map((e) => [e.path, e]));
    for (const key of Object.keys(FD.PATHS)) {
      if (key === "gameStore") continue;
      for (const name of FD.REQUIRED[key]) {
        const entry = table.get(FD.PATHS[key]);
        assert.ok(entry && entry.symbols.some((s) => s.name === name && s.consumers.includes(FD.CONSUMER)
          && !s.wrap && !s.firstLoad), `${FD.PATHS[key]}.${name} listed for ${FD.CONSUMER}`);
      }
    }
  });

  test("FDS6 station look wrap: 340560 gets slimGraphicID 2007 and isGlobal after the original, its result is "
    + "returned; 33474 unchanged; graphicId 0 sets isGlobal only; unbound passes through", () => {
    const fx = hydrateFixture();
    const seam = seamOver(vendorOver({ depot: fx.depot }));
    const look = lookConfig();
    assert.deepStrictEqual(look, { typeIds: [STATION_TYPE], graphicId: 2007, global: true });
    assert.deepStrictEqual(seam.bindLook(look), { ok: true, bound: true });
    assert.notStrictEqual(fx.depot.hydrateMobileDepotEntityFromInventoryItem, fx.original);
    const hydrate = (typeID) => {
      const entity = { typeID };
      const r = fx.depot.hydrateMobileDepotEntityFromInventoryItem(entity, { typeID, groupID: 1246, categoryID: 22 });
      assert.strictEqual(r, entity, "the result of the original");
      return entity;
    };
    assert.deepStrictEqual(hydrate(STATION_TYPE), { typeID: STATION_TYPE, hydrated: true, slimGraphicID: 2007,
      isGlobal: true });
    assert.deepStrictEqual(fx.calls, [[true, undefined, STATION_TYPE]], "the original first, with its this");
    assert.deepStrictEqual(hydrate(33474), { typeID: 33474, hydrated: true });
    assert.deepStrictEqual(seam.bindLook(lookConfig({ EVEJS_LNE_FUEL_DEPOTS_LOOK_GRAPHIC_ID: "0" })),
      { ok: true, bound: true });
    assert.deepStrictEqual(hydrate(STATION_TYPE), { typeID: STATION_TYPE, hydrated: true, isGlobal: true });
    const wrapped = fx.depot.hydrateMobileDepotEntityFromInventoryItem;
    assert.deepStrictEqual(seamOver(vendorOver({ depot: fx.depot })).bindLook(look), { ok: true, bound: true });
    assert.strictEqual(fx.depot.hydrateMobileDepotEntityFromInventoryItem, wrapped, "a second seam reuses the wrap");
    assert.deepStrictEqual(seam.bindLook(null), { ok: true, bound: false });
    assert.deepStrictEqual(hydrate(STATION_TYPE), { typeID: STATION_TYPE, hydrated: true }, "unbound");
    assert.strictEqual(seam.bindLook({ ...look, graphicId: -1 }).reason, "INVALID_INPUT");
    assert.strictEqual(lookConfig({ EVEJS_LNE_FUEL_DEPOTS_LOOK_GRAPHIC_ID: "0", EVEJS_LNE_FUEL_DEPOTS_LOOK_GLOBAL: "0" }),
      null, "nothing to change = no wrap");
  });

  test("FDS7 a frozen or sealed station entity is skipped and counted, never a throw", () => {
    const fx = hydrateFixture();
    const seam = seamOver(vendorOver({ depot: fx.depot }));
    assert.deepStrictEqual(seam.lookStats(), { installed: false, bound: false, applied: 0, skipped: 0 });
    assert.ok(seam.bindLook(lookConfig()).ok);
    const item = { typeID: STATION_TYPE };
    assert.doesNotThrow(() => fx.depot.hydrateMobileDepotEntityFromInventoryItem(Object.freeze({ typeID: STATION_TYPE }),
      item));
    assert.doesNotThrow(() => fx.depot.hydrateMobileDepotEntityFromInventoryItem(Object.seal({ typeID: STATION_TYPE,
      slimGraphicID: 0 }), item));
    fx.depot.hydrateMobileDepotEntityFromInventoryItem({ typeID: STATION_TYPE }, item);
    assert.deepStrictEqual(seam.lookStats(), { installed: true, bound: true, applied: 1, skipped: 2 });
  });

  test("FDS9 a station built before the look was bound gets it on the refresh pass through the scene's own "
    + "presentation refresh, up to the limit; a station that already has it is left alone", () => {
    const fx = hydrateFixture();
    const events = [];
    const scene = (systemID, entities) => ({
      systemID,
      dynamicEntities: new Map(entities.map((e) => [e.itemID, e])),
      refreshInventoryBackedEntityPresentation(itemID) {
        const entity = this.dynamicEntities.get(itemID);
        events.push(["remember", itemID, entity.isGlobal === true]);
        fx.depot.hydrateMobileDepotEntityFromInventoryItem(entity, { typeID: entity.typeID });
        events.push(["global", itemID, entity.isGlobal === true]);
        events.push(["slim", itemID]);
        return { success: true };
      },
    });
    const early = [{ itemID: 11, typeID: STATION_TYPE }, { itemID: 12, typeID: 33474 },
      { itemID: 13, typeID: STATION_TYPE }];
    const other = [{ itemID: 21, typeID: STATION_TYPE }];
    const scenes = new Map([["s1", scene(30000142, early)], ["s2", scene(30000145, other)]]);
    const seam = seamOver(vendorOver({ depot: fx.depot, runtime: { getEntity() {}, getSceneForSession() {}, scenes } }));
    assert.ok(seam.bindLook(lookConfig()).ok);
    assert.deepStrictEqual(seam.refreshLoadedLook(2), { ok: true, scenes: 2, refreshed: 2, failed: 0, truncated: true });
    assert.deepStrictEqual([early[0].slimGraphicID, early[0].isGlobal, early[1].isGlobal], [2007, true, undefined]);
    assert.deepStrictEqual(events.slice(0, 3), [["remember", 11, false], ["global", 11, true], ["slim", 11]]);
    events.length = 0;
    assert.deepStrictEqual(seam.refreshLoadedLook(10), { ok: true, scenes: 2, refreshed: 1, failed: 0, truncated: false });
    assert.deepStrictEqual(events.map((e) => e[1]), [21, 21, 21], "only the station still without the look");
    assert.deepStrictEqual([other[0].slimGraphicID, other[0].isGlobal], [2007, true]);
    seam.bindLook(null);
    assert.deepStrictEqual(seam.refreshLoadedLook(10), { ok: true, scenes: 0, refreshed: 0, failed: 0,
      truncated: false }, "unbound look refreshes nothing");
  });

  test("FDS10 listOwnedDepots: own depots in space only, read through the owner index with flag 0, cut at maxItems; "
    + "a missing listOwnedItems is UNAVAILABLE", () => {
    const space = (itemID, typeID, ownerID, systemID) => ({ itemID, typeID, ownerID, locationID: systemID, flagID: 0,
      singleton: 1, spaceState: { systemID } });
    const items = new Map([
      [11, space(11, 33474, SELLER, SYSTEM)],
      [12, space(12, 33474, SELLER, 30000144)],
      [13, space(13, 999, SELLER, SYSTEM)],
      [14, { ...space(14, 33474, SELLER, SYSTEM), spaceState: null }],
      [15, space(15, 33474, SELLER, SYSTEM)],
    ]);
    const asked = [];
    const store = { ...fakeItemStore(items).itemStore,
      listOwnedItems: (owner, opts) => {
        asked.push([owner, opts.flagID]);
        return [...items.values()].filter((i) => i.ownerID === owner && i.flagID === opts.flagID);
      } };
    const depot = { isMobileDepotDeployableType: (v) => Number(v && typeof v === "object" ? v.typeID : v) === 33474,
      getMobileDepotStateFromItem: (item) => ({ ownerID: item.itemID === 15 ? BUYER : SELLER, active: item.itemID !== 12,
        expiresAtMs: 0 }),
      isMobileDepotReinforced: () => false };
    const seam = seamOver(vendorOver({ itemStore: store, depot }));
    const r = seam.listOwnedDepots(SELLER, { maxItems: 10 });
    assert.deepStrictEqual([r.ok, r.truncated, r.depots.map((d) => [d.itemId, d.systemId, d.active])],
      [true, false, [[11, SYSTEM, true], [12, 30000144, false]]]);
    assert.deepStrictEqual(asked, [[SELLER, 0]]);
    const cut = seam.listOwnedDepots(SELLER, { maxItems: 1 });
    assert.deepStrictEqual([cut.depots.length, cut.truncated], [1, true]);
    const exact = seam.listOwnedDepots(SELLER, { maxItems: 2 });
    assert.deepStrictEqual([exact.depots.length, exact.truncated], [2, false], "rows that are not own depots do not "
      + "count as cut");
    assert.strictEqual(seam.listOwnedDepots(SELLER, {}).reason, "INVALID_INPUT");
    const bare = { ...store };
    delete bare.listOwnedItems;
    const off = seamOver(vendorOver({ itemStore: bare, depot })).listOwnedDepots(SELLER, { maxItems: 10 });
    assert.deepStrictEqual([off.reason, off.detail], ["FUEL_DEPOT_SEAM_UNAVAILABLE",
      "services/inventory/itemStore.listOwnedItems"]);
    if (fs.existsSync(path.join(SERVER_SRC, "services", "inventory", "itemStore.js"))) {
      const vendor = readSource("services/inventory/itemStore.js");
      const body = bodyOf(vendor, "listOwnedItems");
      assert.ok(exported(vendor, "listOwnedItems") && body.includes("ensureItemIndexes().byOwner")
        && body.includes("(flagID === null || entry.flagID === flagID)"), "vendor listOwnedItems filters the owner "
        + "index by flag");
    }
  });

  if (!fs.existsSync(path.join(SERVER_SRC, "services", "ship", "mobileDepotRuntime.js"))) {
    skip("FDS8 fuel station look vendor facts", "server/src not found");
  } else {
    test("FDS8 fuel station look vendor facts: slim graphicID from slimGraphicID, a ball with isGlobal true is "
      + "global, hydrate is called through the module object, a station item is a depot by group and category", () => {
      assert.match(readSource("space/destiny/index.js"), /const slimGraphicID = toInt32\(\s*entity && entity\.slimGraphicID,/);
      const visibility = readSource("space/runtime/scene/visibility.js");
      const global = visibility.slice(visibility.indexOf("isGlobalBall(entity) {"));
      assert.ok(global.slice(0, global.indexOf("\n  },")).includes("return entity.isGlobal === true;"), "isGlobalBall");
      const depot = readSource("services/ship/mobileDepotRuntime.js");
      assert.ok(exported(depot, FD.LOOK_EXPORT), "mobileDepotRuntime exports the hydrate");
      const ise = readSource("space/runtime/inventorySpaceEntity.js");
      assert.strictEqual(ise.split(`mobileDepotRuntime.${FD.LOOK_EXPORT}(entity, `).length - 1, 2, "two calls by property");
      assert.ok(!/entity\.(slimGraphicID|isGlobal)\s*=/.test(ise), "a refresh writes neither field");
      const destructured = new RegExp(`\\{[^{}]*\\b${FD.LOOK_EXPORT}\\b[^{}]*\\}\\s*=\\s*(require\\(|[\\w$.]+)`);
      const offenders = [];
      const stack = [SERVER_SRC];
      while (stack.length > 0) {
        const at = stack.pop();
        for (const e of fs.readdirSync(at, { withFileTypes: true })) {
          const p = path.join(at, e.name);
          if (e.isDirectory()) stack.push(p);
          else if (e.name.endsWith(".js") && destructured.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
        }
      }
      assert.deepStrictEqual(offenders, [], "hydrate destructured");
      const presentation = readSource("space/runtime/scene/presentation.js");
      const refresh = presentation.slice(presentation.indexOf("refreshInventoryBackedEntityPresentation(entityID"));
      const steps = ["this.rememberBallGlobalStatus(entity);", "refreshInventoryBackedEntityPresentationFields(entity);",
        "this.refreshBallGlobalStatus(entity.itemID);", "this.broadcastSlimItemChanges([entity]);"]
        .map((s) => refresh.slice(0, refresh.indexOf("\n  },")).indexOf(s));
      assert.ok(steps.every((at, i) => at >= 0 && (i === 0 || at > steps[i - 1])), "scene refresh order");
      assert.match(readSource("space/runtime.js"), /class SceneRegistry extends Map \{/);
      const consts = ["CATEGORY_DEPLOYABLE", "GROUP_MOBILE_DEPOT"].map((n) => constLine(depot, n));
      const isDepot = new Function("toInt", `${consts.join("")}\n${bodyOf(depot, "isMobileDepotDeployableType")}\n`
        + "return isMobileDepotDeployableType;")((v, d) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d));
      assert.deepStrictEqual([isDepot({ typeID: STATION_TYPE, groupID: 1246, categoryID: 22 }), isDepot(STATION_TYPE)],
        [true, false], "the item record carries the group; a bare typeID is vanilla only");
      const sym = GAME_MODULES.find((e) => e.path === FD.PATHS.depot).symbols.find((s) => s.name === FD.LOOK_EXPORT);
      assert.deepStrictEqual([sym.consumers, sym.wrap, sym.firstLoad === true], [[FD.CONSUMER], true, false]);
    });
  }
};
