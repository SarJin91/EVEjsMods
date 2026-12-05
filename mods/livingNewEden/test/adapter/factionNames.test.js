"use strict";

const assert = require("node:assert");

const { createAdapter } = require("../../lib/adapter");
const { createFactionNameOverlay } = require("../../lib/adapter/factionNames");
const { ALLIANCE_SLOT_IDS } = require("../../lib/util/allianceSlots");

module.exports = ({ test }) => {
  test("FN1 faction names: slot fallback, live slot name in a map taken before the source, null source and "
    + "throwing source fall back, other factions unchanged", () => {
    const adapter = createAdapter({ moduleApi: { _cache: {} }, gameModules: [] });
    const r = adapter.readFactionNames();
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const names = r.names;
    assert.ok(names instanceof Map);
    const pirate = names.get(500010);
    assert.strictEqual(typeof pirate, "string");
    assert.strictEqual(names.get(590002), "Alliance faction 2");
    assert.strictEqual(names.get(590008), "Alliance faction 8");
    assert.ok([...names.values()].includes("Alliance faction 1"));
    assert.ok(ALLIANCE_SLOT_IDS.every((id) => names.has(id)));

    const bound = new Map([[590002, "Red Alliance"]]);
    assert.deepStrictEqual(adapter.setSlotNameSource((slot) => bound.get(slot) || null), { ok: true });
    assert.strictEqual(names.get(590002), "Red Alliance");
    assert.strictEqual(names.get("590002"), "Red Alliance");
    assert.strictEqual(names.get(590003), "Alliance faction 3");
    assert.strictEqual(names.get(500010), pirate);
    assert.strictEqual(adapter.readFactionNames().names.get(590002), "Red Alliance");

    bound.set(590002, "");
    assert.strictEqual(names.get(590002), "Alliance faction 2");
    adapter.setSlotNameSource(() => { throw new Error("boom"); });
    assert.strictEqual(names.get(590002), "Alliance faction 2");
    bound.set(590002, "Red Alliance");
    adapter.setSlotNameSource(null);
    assert.strictEqual(names.get(590002), "Alliance faction 2");
  });

  test("FN2 overlay keeps names already present for a slot and survives an empty base", () => {
    const overlay = createFactionNameOverlay();
    const m = overlay.wrap(new Map([[590001, "Preset"], [500001, "Caldari State"]]));
    assert.strictEqual(m.get(590001), "Preset");
    assert.strictEqual(m.get(590004), "Alliance faction 4");
    assert.strictEqual(m.get(500001), "Caldari State");
    assert.strictEqual(overlay.wrap(null).get(590005), "Alliance faction 5");
  });
};
