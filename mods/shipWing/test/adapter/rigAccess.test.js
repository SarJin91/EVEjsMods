"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { RIG_FLAGS, RIG_CONSUMER, ITEM_STORE_MODULE, createRigAccess, createRigAccessFromGame }
  = require("../../lib/adapter/rigAccess");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const HOST = 1000000400;
const WING_T1 = 900101;
const WING_T2 = 900102;
const SMB_RIG = 341650;

function item(itemID, flagID, typeID) {
  return { itemID, ownerID: 90000001, locationID: HOST, flagID, typeID, singleton: 1 };
}

function fakeStore(items) {
  const calls = [];
  return {
    calls,
    listContainerItems(ownerId, locationId, ...rest) {
      calls.push([ownerId, locationId, ...rest]);
      return locationId === HOST ? items : [];
    },
  };
}

const FITTED = [
  item(1, 99, WING_T2),
  item(2, 92, WING_T1),
  item(3, 27, 2048),
  item(4, 5, WING_T1),
  item(5, 93, SMB_RIG),
  item(6, 125, 45586),
  null,
  item(7, 94, 0),
];

module.exports = ({ test }) => {
  test("RA1 rig access: only rig slot flags 92-99 of the host ship, in slot order, from one container read", () => {
    const store = fakeStore(FITTED);
    const access = createRigAccess({ deps: { listContainerItems: store.listContainerItems } });
    assert.deepStrictEqual(access.fittedRigTypeIds(HOST), [WING_T1, SMB_RIG, WING_T2]);
    assert.deepStrictEqual(store.calls, [[null, HOST]]);
    assert.deepStrictEqual(access.fittedRigTypeIds(HOST + 1), []);
  });

  test("RA2 rig access: no item store, a throwing store, a bad host or a non-array result give []", () => {
    assert.deepStrictEqual(createRigAccess({ deps: {} }).fittedRigTypeIds(HOST), []);
    assert.deepStrictEqual(createRigAccess(undefined).fittedRigTypeIds(HOST), []);
    const throwing = createRigAccess({ deps: { listContainerItems: () => { throw new Error("boom"); } } });
    assert.deepStrictEqual(throwing.fittedRigTypeIds(HOST), []);
    const odd = createRigAccess({ deps: { listContainerItems: () => null } });
    assert.deepStrictEqual(odd.fittedRigTypeIds(HOST), []);
    const store = fakeStore(FITTED);
    const access = createRigAccess({ deps: { listContainerItems: store.listContainerItems } });
    assert.deepStrictEqual([access.fittedRigTypeIds(0), access.fittedRigTypeIds("x")], [[], []]);
    assert.strictEqual(store.calls.length, 0);
  });

  test("RA6 rig access: readFittedRigs names the cause of a failed read; a bad host is not a failure", () => {
    const throwing = createRigAccess({ deps: { listContainerItems: () => { throw new Error("boom"); } } });
    assert.deepStrictEqual(throwing.readFittedRigs(HOST), { ok: false, reason: "list_failed:boom", typeIds: [] });
    const odd = createRigAccess({ deps: { listContainerItems: () => null } });
    assert.deepStrictEqual(odd.readFittedRigs(HOST), { ok: false, reason: "not_array", typeIds: [] });
    assert.deepStrictEqual(createRigAccess({ deps: {} }).readFittedRigs(HOST),
      { ok: false, reason: "no_listContainerItems", typeIds: [] });
    const store = fakeStore(FITTED);
    const access = createRigAccess({ deps: { listContainerItems: store.listContainerItems } });
    assert.deepStrictEqual(access.readFittedRigs(0), { ok: true, reason: null, typeIds: [] });
    assert.deepStrictEqual(access.readFittedRigs(HOST), { ok: true, reason: null, typeIds: [WING_T1, SMB_RIG, WING_T2] });
  });

  test("RA3 rig access from game: reads itemStore through the module object; an unavailable seam gives an "
    + "empty access with a reason", () => {
    const store = fakeStore(FITTED);
    const game = {
      isConsumerAvailable: (name) => name === RIG_CONSUMER,
      requireGame: (rel) => (rel === ITEM_STORE_MODULE ? { ok: true, exports: store } : { ok: false, reason: "x" }),
    };
    const made = createRigAccessFromGame(game);
    assert.strictEqual(made.ok, true);
    store.listContainerItems = () => [item(9, 95, WING_T2)];
    assert.deepStrictEqual(made.access.fittedRigTypeIds(HOST), [WING_T2]);

    const probeOff = createRigAccessFromGame({ ...game, isConsumerAvailable: () => false });
    assert.deepStrictEqual([probeOff.ok, probeOff.reason], [false, `probe_${RIG_CONSUMER}_unavailable`]);
    assert.deepStrictEqual(probeOff.access.fittedRigTypeIds(HOST), []);
    const missing = createRigAccessFromGame({ ...game, requireGame: () => ({ ok: false, reason: "not_booted" }) });
    assert.deepStrictEqual([missing.ok, missing.reason], [false, `require_failed:${ITEM_STORE_MODULE}:not_booted`]);
    const drift = createRigAccessFromGame({ ...game, requireGame: () => ({ ok: true, exports: {} }) });
    assert.deepStrictEqual([drift.ok, drift.reason], [false, "no_listContainerItems"]);
    const thrown = createRigAccessFromGame({ ...game, requireGame: () => { throw new Error("boom"); } });
    assert.deepStrictEqual([thrown.ok, thrown.access.fittedRigTypeIds(HOST)], [false, []]);
    assert.strictEqual(createRigAccessFromGame(null).reason, "no_adapter");
    const noProbe = createRigAccessFromGame({ requireGame: game.requireGame });
    assert.deepStrictEqual([noProbe.ok, noProbe.reason], [false, `probe_${RIG_CONSUMER}_unavailable`]);
  });

  test("RA5 rig access with typeIds: the item store gets them as the 4th argument", () => {
    const store = fakeStore(FITTED);
    const game = {
      isConsumerAvailable: (name) => name === RIG_CONSUMER,
      requireGame: () => ({ ok: true, exports: store }),
    };
    const made = createRigAccessFromGame(game, { typeIds: [WING_T2, WING_T1, WING_T1, 0] });
    assert.strictEqual(made.ok, true);
    assert.deepStrictEqual(made.access.fittedRigTypeIds(HOST), [WING_T1, SMB_RIG, WING_T2]);
    assert.deepStrictEqual(store.calls, [[null, HOST, null, [WING_T2, WING_T1]]]);
  });

  test("RA4 vendor fact: SLOT_FAMILY_FLAGS.rig is 92-99 and listContainerItems takes (owner, location, flag)",
    () => {
      const fitting = fs.readFileSync(path.join(SERVER_SRC, "services", "fitting", "liveFittingState.js"), "utf8");
      const rig = /\n\s*rig:\s*Object\.freeze\(\[([^\]]*)\]\)/.exec(fitting);
      assert.ok(rig, "liveFittingState: SLOT_FAMILY_FLAGS.rig not found");
      assert.deepStrictEqual(rig[1].split(",").map((s) => Number(s.trim())), [...RIG_FLAGS]);
      const store = fs.readFileSync(path.join(SERVER_SRC, "services", "inventory", "itemStore.js"), "utf8");
      assert.ok(/function listContainerItems\(ownerId, locationId, flagId = null/.test(store),
        "itemStore: listContainerItems signature changed");
      assert.ok(/ownerId === null \|\| ownerId === undefined\s*\? null/.test(store),
        "itemStore: listContainerItems no longer accepts a null owner");
    });
};
