"use strict";

const assert = require("node:assert");
const { createReloadAccess, createReloadAccessFromGame, RELOAD_COUNTER_NAMES, RELOAD_RECEIPT_PREFIX,
  RETURN_RECEIPT_PREFIX } = require("../../lib/adapter/reloadAccess");

const OWNER = 140000001;
const COPY = 990001;
const HOST = 990002;
const CARGO = 5;
const TYPE = 209;
const TWIN = Object.freeze({ fittedItems: [{ itemID: 1003, flagID: 29, typeID: 501 }] });
const WEAPON = Object.freeze({ moduleId: 1003, flagId: 29, chargeTypeId: TYPE });

function stack(itemID, locationID, extra = {}) {
  return { itemID, locationID, ownerID: OWNER, typeID: TYPE, flagID: CARGO, singleton: 0, quantity: 100, ...extra };
}

function fakeVendor(opts = {}) {
  const calls = { list: [], consume: [], grant: [], find: [], time: [], cap: [] };
  const receipts = new Map();
  const items = opts.items || [];
  const deps = {
    CARGO_HOLD: CARGO,
    listContainerItems: (...args) => {
      calls.list.push(args);
      if (opts.listThrows) throw new Error("index broke");
      return items.filter((i) => i.locationID === args[1]).map((i) => ({ ...i }));
    },
    consumeInventoryItemQuantityIdempotent: (...args) => {
      calls.consume.push(args);
      if (opts.consumeThrows) throw new Error("write broke");
      if (opts.consumeOut) return opts.consumeOut;
      const key = args[2].receiptKey;
      if (receipts.has(key)) return { success: true, duplicate: true, data: { changes: [] } };
      receipts.set(key, args);
      const item = items.find((i) => i.itemID === args[0]);
      item.quantity -= args[1];
      return { success: true, duplicate: false, data: { changes: [{ itemID: args[0] }] } };
    },
    grantItemsToOwnerLocationIdempotent: (...args) => {
      calls.grant.push(args);
      if (opts.grantThrows) throw new Error("write broke");
      return { success: true, duplicate: false, data: { changes: [{ itemID: 1 }] } };
    },
    findItemById: (id) => {
      calls.find.push(id);
      if (opts.findThrows) throw new Error("store broke");
      const item = items.find((i) => i.itemID === id);
      return item ? { ...item } : null;
    },
    getModuleChargeCapacity: (...args) => {
      calls.cap.push(args);
      if (opts.capThrows) throw new Error("no type");
      return opts.capacity === undefined ? 40 : opts.capacity;
    },
  };
  if (opts.noTime !== true) {
    deps.resolveEffectiveModuleReloadTimeMs = (...args) => {
      calls.time.push(args);
      if (opts.timeThrows) throw new Error("dogma");
      return opts.timeMs === undefined ? 9800.4 : opts.timeMs;
    };
  }
  return { deps, calls, items };
}

function accessOf(vendor, config = { combatReloadFallbackMs: 10000 }) {
  return createReloadAccess({ deps: vendor.deps, config });
}

const counter = (access, name) => access.stats().counters[name];

module.exports = ({ test }) => {
  test("RA1 findCharges: copy cargo then host cargo, inside a location by itemID; another owner, a singleton and an "
    + "empty stack are skipped; a vendor throw -> ERROR and a counter; bad input -> INVALID", () => {
    const v = fakeVendor({ items: [
      stack(7003, COPY), stack(7001, COPY, { quantity: undefined, stacksize: 30 }), stack(7002, COPY, { ownerID: 9 }),
      stack(7004, COPY, { singleton: 1 }), stack(7005, COPY, { quantity: 0 }),
      stack(6001, HOST, { quantity: 5 }),
    ] });
    const access = accessOf(v);
    const out = access.findCharges({ ownerCharacterId: OWNER, typeId: TYPE,
      locations: [{ kind: "copy", locationId: COPY }, { kind: "host", locationId: HOST }] });
    assert.deepStrictEqual(out, { ok: true, stacks: [{ itemId: 7001, kind: "copy", quantity: 30 },
      { itemId: 7003, kind: "copy", quantity: 100 }, { itemId: 6001, kind: "host", quantity: 5 }] });
    assert.deepStrictEqual(v.calls.list, [[OWNER, COPY, CARGO, [TYPE]], [OWNER, HOST, CARGO, [TYPE]]]);
    for (const bad of [{ ownerCharacterId: 0, typeId: TYPE, locations: [{ kind: "copy", locationId: COPY }] },
      { ownerCharacterId: OWNER, typeId: TYPE, locations: [] },
      { ownerCharacterId: OWNER, typeId: TYPE, locations: [{ kind: "bay", locationId: COPY }] }, null]) {
      assert.deepStrictEqual(access.findCharges(bad), { ok: false, reason: "INVALID" });
    }
    const broken = accessOf(fakeVendor({ listThrows: true }));
    assert.deepStrictEqual(broken.findCharges({ ownerCharacterId: OWNER, typeId: TYPE,
      locations: [{ kind: "copy", locationId: COPY }] }), { ok: false, reason: "ERROR" });
    assert.strictEqual(counter(broken, "combat.reload.scan.error"), 1);
    assert.strictEqual(counter(access, "combat.reload.scan"), 5);
  });

  test("RA2 takeCharges: receiptKey and fingerprint go to the vendor 1:1; the same key again -> duplicate, taken "
    + "once; ambiguous passed through; a key without the reload prefix -> INVALID, vendor not called", () => {
    const v = fakeVendor({ items: [stack(7001, COPY)] });
    const access = accessOf(v);
    const key = `${RELOAD_RECEIPT_PREFIX}${COPY}:10:29:1:7001`;
    const fingerprint = { shipItemId: COPY, stackItemId: 7001, typeId: TYPE, quantity: 40 };
    assert.deepStrictEqual(access.takeCharges(7001, 40, { receiptKey: key, fingerprint }),
      { ok: true, duplicate: false, changes: [{ itemID: 7001 }] });
    assert.deepStrictEqual(access.takeCharges(7001, 40, { receiptKey: key, fingerprint }),
      { ok: true, duplicate: true, changes: [] });
    assert.deepStrictEqual(v.calls.consume[0], [7001, 40, { receiptKey: key, fingerprint }]);
    assert.strictEqual(v.items[0].quantity, 60, "taken once");
    assert.deepStrictEqual(access.takeCharges(7001, 40, { receiptKey: "wing-ammo:1:2:3", fingerprint }),
      { ok: false, reason: "INVALID", ambiguous: false });
    assert.strictEqual(v.calls.consume.length, 2);
    const amb = accessOf(fakeVendor({ consumeOut: { success: false, ambiguous: true,
      errorMsg: "IDEMPOTENT_INVENTORY_WRITE_OUTCOME_AMBIGUOUS" } }));
    assert.deepStrictEqual(amb.takeCharges(7001, 40, { receiptKey: key, fingerprint }),
      { ok: false, reason: "IDEMPOTENT_INVENTORY_WRITE_OUTCOME_AMBIGUOUS", ambiguous: true });
  });

  test("RA3 reloadTimeMs and magazineSize: the vendor value; no symbol, a throw or 0 -> fallback and counters", () => {
    const v = fakeVendor();
    const access = accessOf(v);
    assert.strictEqual(access.reloadTimeMs(TWIN, WEAPON), 9800);
    assert.deepStrictEqual(v.calls.time, [[TWIN.fittedItems[0], TWIN]]);
    assert.strictEqual(access.magazineSize(TWIN, WEAPON), 40);
    assert.deepStrictEqual(v.calls.cap, [[501, TYPE]]);
    for (const opts of [{ noTime: true }, { timeThrows: true }, { timeMs: 0 }]) {
      const a = accessOf(fakeVendor(opts));
      assert.strictEqual(a.reloadTimeMs(TWIN, WEAPON), 10000, JSON.stringify(opts));
      assert.strictEqual(counter(a, "combat.reload.time.fallback"), 1);
    }
    for (const opts of [{ capThrows: true }, { capacity: 0 }, { capacity: 2.5 }]) {
      const a = accessOf(fakeVendor(opts));
      assert.strictEqual(a.magazineSize(TWIN, WEAPON), 0, JSON.stringify(opts));
      assert.strictEqual(counter(a, "combat.reload.capacity.fallback"), 1);
    }
    for (const name of Object.keys(access.stats().counters)) assert.ok(RELOAD_COUNTER_NAMES.includes(name), name);
  });

  test("RA4 returnTarget + returnCharges: the real stack in the ship -> its location and flag; gone -> the ship's "
    + "CARGO_HOLD and a counter, also when it moved off the ship; the grant gets [{ itemType, quantity }] and the "
    + "receiptKey; a vendor throw -> ERROR, writes report ambiguous", () => {
    const v = fakeVendor({ items: [stack(5011, COPY, { flagID: 29, typeID: 210 })] });
    const access = accessOf(v);
    const where = { ownerCharacterId: OWNER, shipItemId: COPY, fallbackTypeId: TYPE };
    const inSlot = access.returnTarget(5011, where);
    assert.deepStrictEqual(inSlot, { ok: true, locationId: COPY, flagId: 29, typeId: 210 });
    assert.strictEqual(counter(access, "combat.ammo.return.cargo"), 0);
    const gone = access.returnTarget(5099, where);
    assert.deepStrictEqual(gone, { ok: true, locationId: COPY, flagId: CARGO, typeId: TYPE });
    assert.strictEqual(counter(access, "combat.ammo.return.cargo"), 1);
    assert.deepStrictEqual(access.returnTarget(5099, { ...where, fallbackTypeId: 0 }), { ok: false, reason: "INVALID" });
    const key = `${RETURN_RECEIPT_PREFIX}${COPY}:10:5011`;
    assert.deepStrictEqual(access.returnCharges(inSlot, 12, { ownerCharacterId: OWNER, receiptKey: key }),
      { ok: true, duplicate: false, changes: [{ itemID: 1 }] });
    assert.deepStrictEqual(v.calls.grant, [[OWNER, COPY, 29, [{ itemType: 210, quantity: 12 }], { receiptKey: key }]]);
    assert.deepStrictEqual(access.returnCharges(inSlot, 12, { ownerCharacterId: OWNER, receiptKey: "wing-ammo:1:2:3" }),
      { ok: false, reason: "INVALID", ambiguous: false });
    assert.strictEqual(v.calls.grant.length, 1);
    const moved = accessOf(fakeVendor({ items: [stack(5011, HOST, { flagID: CARGO, typeID: 210 })] }));
    assert.deepStrictEqual(moved.returnTarget(5011, where), { ok: true, locationId: COPY, flagId: CARGO, typeId: TYPE },
      "the real stack moved off the ship -> the ship's CARGO_HOLD");
    assert.strictEqual(counter(moved, "combat.ammo.return.cargo"), 1);
    const broken = accessOf(fakeVendor({ findThrows: true, grantThrows: true, consumeThrows: true }));
    assert.deepStrictEqual(broken.returnTarget(5011, where), { ok: false, reason: "ERROR" });
    assert.deepStrictEqual(broken.returnTarget(5011, { ...where, cargoOnly: true }),
      { ok: true, locationId: COPY, flagId: CARGO, typeId: TYPE }, "cargoOnly skips the item lookup");
    assert.deepStrictEqual(broken.returnCharges(inSlot, 12, { ownerCharacterId: OWNER, receiptKey: key }),
      { ok: false, reason: "ERROR", ambiguous: true });
    assert.deepStrictEqual(broken.takeCharges(5011, 12, { receiptKey: `${RELOAD_RECEIPT_PREFIX}${COPY}:10:29:1:5011`,
      fingerprint: {} }), { ok: false, reason: "ERROR", ambiguous: true });

    const off = createReloadAccessFromGame({ isConsumerAvailable: (c) => c !== "combatReload",
      requireGame: () => assert.fail("no require") }, {});
    assert.deepStrictEqual(off, { ok: false, reason: "probe_combatReload_unavailable" });
    const modules = {
      "services/inventory/itemStore": { ITEM_FLAGS: { CARGO_HOLD: CARGO }, ...v.deps },
      "services/fitting/liveFittingState": { getModuleChargeCapacity: v.deps.getModuleChargeCapacity },
    };
    const live = createReloadAccessFromGame({ isConsumerAvailable: () => true,
      requireGame: (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "nope" }) },
    { config: { combatReloadFallbackMs: 7000 } });
    assert.strictEqual(live.ok, true);
    assert.strictEqual(live.access.reloadTimeMs(TWIN, WEAPON), 7000, "moduleAttributes not loaded -> fallback");
    assert.deepStrictEqual(live.access.returnTarget(5099, where), { ok: true, locationId: COPY, flagId: CARGO,
      typeId: TYPE });
  });
};
