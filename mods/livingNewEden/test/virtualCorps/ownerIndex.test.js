"use strict";

const assert = require("node:assert");

const virtualCorps = require("../../lib/virtualCorps");
const { buildImportRows } = require("../../lib/virtualCorps/ownerIndex");
const { IDENTITY_STATES } = require("../../lib/virtualCorps/schema");

const row = (kind, ownerKind, ownerId, evejsId, key) => ({ kind, owner_kind: ownerKind, owner_id: ownerId,
  evejs_id: evejsId, identity_key: key, name: `n${evejsId}`, ticker: kind === "corporation" ? "TCK" : null });

const LINKED = Object.freeze([
  row("alliance", "faction", 500001, 99000001, "f:500001:alliance"),
  row("corporation", "faction", 500001, 98000001, "f:500001:corp:0"),
  row("corporation", "faction", 500001, 98000002, "f:500001:corp:1"),
  row("character", "faction", 500001, 91000001, "f:500001:corp:0:char:0"),
  row("character", "faction", 500001, 91000002, "f:500001:corp:1:char:0"),
  row("corporation", "free", 7, 98000007, "i:7:corp:0"),
  row("character", "free", 7, 91000007, "i:7:corp:0:char:0"),
  row("character", "outlaw", 3, 91000030, "o:3:corp:0:char:0"),
  row("character", "civilian", 1, null, "v:1:corp:0:char:0"),
  row("character", "alien", 1, 91000099, "x:1:corp:0:char:0"),
]);

module.exports = ({ test }) => {
  test("VI1 buildImportRows projects linked identities with corporation and alliance keys", () => {
    const out = buildImportRows(LINKED);
    assert.deepStrictEqual(out.alliances, [{ identityKey: "f:500001:alliance", ownerKind: "faction", ownerId: 500001,
      name: "n99000001", ticker: null, evejsId: 99000001 }]);
    assert.deepStrictEqual(out.corporations.map((c) => [c.identityKey, c.allianceKey]),
      [["f:500001:corp:0", "f:500001:alliance"], ["f:500001:corp:1", "f:500001:alliance"], ["i:7:corp:0", undefined]]);
    assert.strictEqual(out.corporations[0].ticker, "TCK");
    const chars = new Map(out.characters.map((c) => [c.evejsId, c]));
    assert.deepStrictEqual([chars.get(91000002).corpKey, chars.get(91000002).allianceKey],
      ["f:500001:corp:1", "f:500001:alliance"]);
    assert.deepStrictEqual([chars.get(91000007).corpKey, chars.get(91000007).allianceKey], ["i:7:corp:0", undefined]);
    assert.strictEqual(chars.get(91000030).corpKey, "o:3:corp:0");
    assert.strictEqual(chars.has(91000099), false, "unknown owner kind skipped");
    assert.strictEqual(out.characters.length, 4, "rows without an EveJS id skipped");
  });

  test("VI2 listImportRows is built once per map version, the stub refuses, stop clears it", () => {
    const linked = LINKED.slice();
    const repo = { readByState: (state) => ({ ok: true, rows: state === IDENTITY_STATES.LINKED ? linked.slice() : [] }) };
    virtualCorps.stopVirtualCorps();
    try {
      assert.deepStrictEqual(virtualCorps.listImportRows(), { ok: false, reason: "DISABLED" });
      virtualCorps.setRepoForTest(repo);
      assert.strictEqual(virtualCorps.getStatus().ownerIndexBuilds, 0, "no build without a read");
      const a = virtualCorps.listImportRows();
      assert.strictEqual(a.ok, true);
      assert.strictEqual(a.characters.length, 4);
      const b = virtualCorps.listImportRows();
      assert.strictEqual(b.characters, a.characters);
      assert.strictEqual(virtualCorps.getStatus().ownerIndexBuilds, 1, "same map version = one build");
      linked.push(row("character", "free", 7, 91000008, "i:7:corp:0:char:1"));
      virtualCorps.setRepoForTest(repo);
      assert.strictEqual(virtualCorps.getStatus().ownerIndexBuilds, 1, "rebuildMaps alone does not build");
      const c = virtualCorps.listImportRows();
      assert.strictEqual(c.characters.length, 5);
      assert.ok(c.version > a.version);
      assert.strictEqual(virtualCorps.getStatus().ownerIndexBuilds, 2, "new map version = second build");
      const stub = virtualCorps.createUnavailableVirtualCorps("VIRTUAL_CORPS_DISABLED");
      assert.deepStrictEqual(stub.listImportRows(), { ok: false, reason: "VIRTUAL_CORPS_DISABLED" });
    } finally {
      virtualCorps.stopVirtualCorps();
    }
    assert.strictEqual(virtualCorps.getStatus().ownerIndexBuilds, 0, "stop clears the index");
    assert.deepStrictEqual(virtualCorps.listImportRows(), { ok: false, reason: "DISABLED" });
  });
};
