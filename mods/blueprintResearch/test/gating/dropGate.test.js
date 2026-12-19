"use strict";

const assert = require("node:assert/strict");
const { createScanRegistry } = require("../../lib/core/scanRegistry");
const { createDiscoveryService } = require("../../lib/service/discoveryService");
const { createGateService } = require("../../lib/service/gateService");
const { CHAR, BIG, T1, T2, gateWorld } = require("./gateWorld");

const NPC_SHIP = 500;

const ITEMS = Object.freeze({
  salvageFixActive: () => true,
  buildBpcEntry: (blueprintTypeId, runs) => ({ typeID: blueprintTypeId, kind: "BPC", runs }),
  buildBpoEntry: (blueprintTypeId) => ({ typeID: blueprintTypeId, kind: "BPO" }),
});

function lootOf(w, gate = w.gateService) {
  const registry = createScanRegistry({ now: () => 1000, ttlMs: 60000, maxEntries: 10 });
  const counters = {};
  const service = createDiscoveryService({ registry, store: w.store, catalog: w.catalog, cfg: w.cfg, npc: {}, counters,
    log: { log() {} }, isReady: () => true, items: ITEMS, bootId: "boot-gate", gate });
  registry.record(CHAR, NPC_SHIP, { hullTypeId: 0, typeIds: [T2.productTypeId] });
  const ctx = service.beginKill(1, { itemID: NPC_SHIP, typeID: 1 }, { ownerCharacterID: CHAR });
  const entries = [];
  service.onLootRoll(entries);
  service.endKill(ctx);
  return { kinds: entries.map((e) => [e.kind, e.typeID]), drop: counters.drop };
}

module.exports = ({ test }) => {
  test("locked candidate gets no BPO, BPC still drops", () => {
    const bpo = gateWorld({ dropChance: 1, bpoShare: 1 });
    const locked = lootOf(bpo);
    assert.deepEqual(locked.kinds, []);
    assert.deepEqual([locked.drop.none.LIMIT, locked.drop.lockedBpoSkipped, locked.drop.BPO], [1, 1, 0]);

    const failing = createGateService({ store: { getProgressMany: () => ({ ok: false, reason: "STORE_READ_FAILED" }) },
      catalog: bpo.catalog, cfg: bpo.cfg, gate: () => bpo.gate });
    const unreadable = lootOf(bpo, failing);
    assert.deepEqual(unreadable.kinds, []);
    assert.equal(unreadable.drop.lockedErrors, 1);

    bpo.points(T1, 500);
    bpo.points(BIG, 500);
    assert.deepEqual(lootOf(bpo).kinds, [["BPO", T2.blueprintTypeId]]);
    bpo.store.close();

    const bpc = gateWorld({ dropChance: 1, bpoShare: 0 });
    const copy = lootOf(bpc);
    assert.deepEqual(copy.kinds, [["BPC", T2.blueprintTypeId]]);
    assert.equal(copy.drop.lockedBpoSkipped, 0);
    bpc.store.close();

    const off = gateWorld({ gatingEnabled: false, dropChance: 1, bpoShare: 1 });
    assert.deepEqual(lootOf(off).kinds, [["BPO", T2.blueprintTypeId]]);
    off.store.close();
  });
};
