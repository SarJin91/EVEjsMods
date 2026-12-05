"use strict";

const assert = require("node:assert");
const { WING_RIG_BONUS_BY_TIER, buildBonusMap, effectiveLimit, parseTypeMap, typeMapText }
  = require("../../lib/core/wingLimit");

const T1 = 900101;
const T2 = 900102;
const OTHER_RIG = 31790;
const BONUSES = buildBonusMap({ t1: [T1], t2: [T2] });

function limit(extra) {
  return effectiveLimit({ base: 2, hardCap: 6, enabled: true, bonusesByTypeId: BONUSES, fittedTypeIds: [],
    ...extra });
}

module.exports = ({ test }) => {
  test("WL1 wing limit: base plus the sum of rig bonuses, capped by the hard cap", () => {
    assert.strictEqual(limit({ fittedTypeIds: [T1] }), 3);
    assert.strictEqual(limit({ fittedTypeIds: [T2] }), 4);
    assert.strictEqual(limit({ fittedTypeIds: [T1, T2] }), 5);
    assert.strictEqual(limit({ fittedTypeIds: [T2, T2, T2] }), 6);
    assert.strictEqual(limit({ fittedTypeIds: [T2, T2], hardCap: 5 }), 5);
    assert.strictEqual(limit({ fittedTypeIds: [T1, OTHER_RIG] }), 3);
  });

  test("WL2 wing limit: disabled, no rigs or no bonus map gives the base", () => {
    assert.strictEqual(limit({ enabled: false, fittedTypeIds: [T2, T2] }), 2);
    assert.strictEqual(limit({ enabled: undefined, fittedTypeIds: [T2] }), 2);
    assert.strictEqual(limit({ fittedTypeIds: [] }), 2);
    assert.strictEqual(limit({ fittedTypeIds: null }), 2);
    assert.strictEqual(limit({ fittedTypeIds: [OTHER_RIG] }), 2);
    assert.strictEqual(limit({ bonusesByTypeId: null, fittedTypeIds: [T2] }), 2);
    assert.strictEqual(effectiveLimit(null), 0);
  });

  test("WL3 wing limit: a cap under the base never lowers the base; bad bonus values count as zero", () => {
    assert.strictEqual(limit({ hardCap: 1, fittedTypeIds: [T2] }), 2);
    assert.strictEqual(limit({ hardCap: "x", fittedTypeIds: [T2] }), 2);
    const bonuses = new Map([[T1, -3], [T2, "2"], [OTHER_RIG, "bad"]]);
    assert.strictEqual(limit({ bonusesByTypeId: bonuses, fittedTypeIds: [T1, T2, OTHER_RIG] }), 4);
    assert.strictEqual(limit({ bonusesByTypeId: { [T1]: 1 }, fittedTypeIds: [String(T1), 0, -5, "x"] }), 3);
  });

  test("WL4 bonus table: built from typeIDs per tier, T1 +1 and T2 +2 by default", () => {
    assert.deepStrictEqual({ ...WING_RIG_BONUS_BY_TIER }, { t1: 1, t2: 2 });
    assert.deepStrictEqual({ ...buildBonusMap({ t1: [T1, "x", 0], t2: [T2], elite: [5] }) }, { [T1]: 1, [T2]: 2 });
    assert.deepStrictEqual({ ...buildBonusMap({ t1: [T1] }, { t1: 3 }) }, { [T1]: 3 });
    assert.deepStrictEqual({ ...buildBonusMap(null) }, {});
    assert.ok(Object.isFrozen(BONUSES));
  });

  test("WL5 type map text: typeID:bonus pairs or an object; bad, duplicate or empty input is null", () => {
    const map = parseTypeMap(" 341663:2, 341662:1 ");
    assert.deepStrictEqual({ ...map }, { 341662: 1, 341663: 2 });
    assert.ok(Object.isFrozen(map));
    assert.strictEqual(typeMapText(map), "341662:1,341663:2");
    assert.deepStrictEqual({ ...parseTypeMap({ 341662: 1, 341663: "2" }) }, { 341662: 1, 341663: 2 });
    for (const bad of ["", "341662", "341662:0", "341662:-1", "341662:1.5", "x:1", "341662:1,341662:2", 5, null, [],
      { 341662: 0 }]) {
      assert.strictEqual(parseTypeMap(bad), null, JSON.stringify(bad));
    }
  });
};
