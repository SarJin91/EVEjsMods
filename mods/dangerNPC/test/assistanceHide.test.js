"use strict";

const assert = require("node:assert/strict");

const assistanceHide = require("../lib/adapter/assistanceHide");

const entry = (itemID, family) => ({ moduleItem: { itemID }, effectName: "effect", definition: { family } });

function fakeEquipment() {
  const list = [entry(1, "remoteArmor"), entry(2, "remoteShield"), entry(3, "remoteHull"), entry(4, "remoteCapacitor"),
    entry(5, "remoteSensorBoost")];
  return { list, exports: { getNpcAssistanceModules: () => list } };
}

const logiSeven = (entityId) => (entityId === 7 ? { ok: true, key: "a", role: "logistics" } : { ok: false, reason: "NOT_MANAGED" });

module.exports = ({ test }) => {
  test("registered logistics loses remote repair families in the view only", () => {
    const { list, exports } = fakeEquipment();
    const original = exports.getNpcAssistanceModules;
    const result = assistanceHide.hiddenView(exports, { roleOf: logiSeven });
    assert.equal(result.ok, true);
    assert.equal(result.original(), list);
    assert.deepEqual(result.view.getNpcAssistanceModules({ itemID: 7 }).map((item) => item.definition.family),
      ["remoteSensorBoost"]);
    assert.equal(exports.getNpcAssistanceModules, original);
    assert.equal(exports.getNpcAssistanceModules({ itemID: 7 }), list);
  });

  test("unregistered entity and other roles get the original array", () => {
    const { list, exports } = fakeEquipment();
    const roleOf = (entityId) => (entityId === 8 ? { ok: true, key: "a", role: "dps" } : { ok: false, reason: "NOT_MANAGED" });
    const { view } = assistanceHide.hiddenView(exports, { roleOf });
    assert.equal(view.getNpcAssistanceModules({ itemID: 9 }), list);
    assert.equal(view.getNpcAssistanceModules({ itemID: 8 }), list);
  });

  test("roleOf that throws or a driver that cannot run returns the original result", () => {
    const { list, exports } = fakeEquipment();
    const throwing = assistanceHide.hiddenView(exports, { roleOf: () => { throw new Error("boom"); } });
    assert.equal(throwing.view.getNpcAssistanceModules({ itemID: 7 }), list);
    const idle = assistanceHide.hiddenView(exports, { roleOf: logiSeven, isActive: () => false });
    assert.equal(idle.view.getNpcAssistanceModules({ itemID: 7 }), list);
  });
};
