"use strict";

const assert = require("node:assert");

const { createVirtualIdentitiesAdapter } = require("../../lib/adapter/virtualIdentities");

const clone = (v) => JSON.parse(JSON.stringify(v));

function fakeVendor(records) {
  const calls = { peek: 0, write: [], get: 0, update: 0 };
  const modules = {
    "services/character/characterState": {
      peekCharacterRecord: (id) => {
        calls.peek += 1;
        return records[String(id)] ? clone(records[String(id)]) : null;
      },
      writeCharacterRecord: (id, record) => {
        calls.write.push(id);
        records[String(id)] = clone(record);
        return { success: true, data: clone(record) };
      },
      getCharacterRecord: () => { calls.get += 1; throw new Error("normalizing read"); },
      updateCharacterRecord: () => { calls.update += 1; throw new Error("normalizing write"); },
    },
    "gameStore/index": {
      read: () => ({ success: true, data: records }),
    },
  };
  const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "MISSING" });
  return { calls, requireGame };
}

module.exports = ({ test }) => {
  test("repairVirtualRecords rewrites only LNE records with accountId 0 or a text gender, raw, idempotent", () => {
    const records = {
      140000005: { characterId: 140000005, characterName: "Bad Pilot", lneIdentityKey: "f:500019:corp:0:char:1",
        accountId: 0, gender: "Female", balance: 12, corporationID: 98000001 },
      140000006: { characterId: 140000006, characterName: "Good Pilot", lneIdentityKey: "f:500019:corp:0:char:2",
        accountId: null, gender: 1, corporationID: 98000001 },
      90000001: { characterId: 90000001, characterName: "Player", accountId: 0, gender: "Male" },
    };
    const before = clone(records);
    const vendor = fakeVendor(records);
    const adapter = createVirtualIdentitiesAdapter({ requireGame: vendor.requireGame,
      config: { virtualCorps: { characterScanCacheTtlMs: 0 } } });

    const first = adapter.repairVirtualRecords({ limit: 200 });
    assert.deepStrictEqual(first, { ok: true, scanned: 2, repaired: 1, failed: 0 });
    assert.deepStrictEqual(vendor.calls.write, [140000005]);
    assert.deepStrictEqual(records[140000005], { ...before[140000005], accountId: null, gender: 0 });
    assert.deepStrictEqual([records[140000006], records[90000001]], [before[140000006], before[90000001]]);

    const second = adapter.repairVirtualRecords({ limit: 200 });
    assert.deepStrictEqual(second, { ok: true, scanned: 2, repaired: 0, failed: 0 });
    assert.deepStrictEqual(vendor.calls.write, [140000005]);
    assert.deepStrictEqual([vendor.calls.get, vendor.calls.update], [0, 0]);
    assert.deepStrictEqual(adapter.repairVirtualRecords({ limit: 0 }), { ok: false, reason: "INVALID_LIMIT" });
  });

  test("repairVirtualRecords honours the per-pass limit in character id order", () => {
    const records = {};
    for (const id of [140000013, 140000011, 140000012]) {
      records[id] = { characterId: id, lneIdentityKey: `p:1:corp:0:char:${id}`, accountId: 0, gender: 1 };
    }
    const vendor = fakeVendor(records);
    const adapter = createVirtualIdentitiesAdapter({ requireGame: vendor.requireGame });
    assert.deepStrictEqual(adapter.repairVirtualRecords({ limit: 2 }), { ok: true, scanned: 3, repaired: 2, failed: 0 });
    assert.deepStrictEqual(vendor.calls.write, [140000011, 140000012]);
    assert.deepStrictEqual(adapter.repairVirtualRecords({ limit: 2 }), { ok: true, scanned: 3, repaired: 1, failed: 0 });
    assert.deepStrictEqual(adapter.repairVirtualRecords({ limit: 2 }).repaired, 0);
  });
};
