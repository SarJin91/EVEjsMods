"use strict";

const assert = require("node:assert");
const { DEFAULT_WING_RIG_BONUSES, effectiveLimit, parseTypeMap, typeMapText } = require("../../lib/core/wingLimit");

const T1 = 900101;
const T2 = 900102;
const OTHER_RIG = 31790;
const BONUSES = Object.freeze({ [T1]: 1, [T2]: 2 });

const RIGS = Object.freeze({
  small: { i: 341662, ii: 341663, elite: 341690 },
  medium: { i: 341664, ii: 341665, elite: 341691 },
  large: { i: 341666, ii: 341667, elite: 341692 },
  capital: { i: 341668, ii: 341669, elite: 341693 },
});
const SIZES = ["small", "medium", "large", "capital"];
const TIERS = ["i", "ii", "elite"];

function limit(extra) {
  return effectiveLimit({ base: 2, enabled: true, bonusesByTypeId: BONUSES, fittedTypeIds: [], ...extra });
}

module.exports = ({ test }) => {
  test("WL1 default wing rig table: 12 rigs, each at least +5, rising with tier and size; bonuses add up", () => {
    const table = parseTypeMap(DEFAULT_WING_RIG_BONUSES);
    assert.ok(table, "default table parses");
    assert.strictEqual(Object.keys(table).length, 12);
    for (const size of SIZES) {
      for (const tier of TIERS) assert.ok(table[RIGS[size][tier]] >= 5, `${size} ${tier}`);
      assert.ok(table[RIGS[size].ii] > table[RIGS[size].i], `${size} II above I`);
      assert.ok(table[RIGS[size].elite] > table[RIGS[size].ii], `${size} Elite above II`);
    }
    for (const tier of TIERS) {
      for (let k = 1; k < SIZES.length; k += 1) {
        assert.ok(table[RIGS[SIZES[k]][tier]] > table[RIGS[SIZES[k - 1]][tier]], `${SIZES[k]} ${tier}`);
      }
    }
    const of = (fitted) => effectiveLimit({ base: 10, enabled: true, bonusesByTypeId: table, fittedTypeIds: fitted });
    assert.strictEqual(of([RIGS.capital.ii, RIGS.capital.ii]), 40);
    assert.strictEqual(of([RIGS.capital.elite, RIGS.capital.i]), 42);
    assert.strictEqual(of([RIGS.small.i]), 15);
    assert.strictEqual(of([RIGS.small.i, OTHER_RIG]), 15);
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

  test("WL3 wing limit: no upper limit, a hardCap field is ignored; bad bonus values count as zero", () => {
    const table = parseTypeMap(DEFAULT_WING_RIG_BONUSES);
    assert.strictEqual(effectiveLimit({ base: 10, hardCap: 12, enabled: true, bonusesByTypeId: table,
      fittedTypeIds: [RIGS.capital.ii, RIGS.capital.ii] }), 40);
    assert.strictEqual(limit({ hardCap: 1, fittedTypeIds: [T2, T2, T2] }), 8);
    const bonuses = new Map([[T1, -3], [T2, "2"], [OTHER_RIG, "bad"]]);
    assert.strictEqual(limit({ bonusesByTypeId: bonuses, fittedTypeIds: [T1, T2, OTHER_RIG] }), 4);
    assert.strictEqual(limit({ bonusesByTypeId: { [T1]: 1 }, fittedTypeIds: [String(T1), 0, -5, "x"] }), 3);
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
