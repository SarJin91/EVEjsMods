"use strict";

const assert = require("node:assert");

const { MINERAL_KEYS, basketPermille, splitBasket, basketCostIsk } =
  require("../../../lib/strategy/allianceFactions/minerals");
const { qtyWithin } = require("../../../lib/strategy/allianceFactions/supply");

const sum = (o) => Object.values(o).reduce((s, n) => s + n, 0);

module.exports = ({ test }) => {
  test("MB1 mineral basket: permille from the combat hull recipes sums to 1000, split by largest remainder sums to "
    + "the quantity, cost rises with the markup and the ISK cap scales the quantity down", () => {
    const p = basketPermille();
    assert.deepStrictEqual(Object.keys(p), MINERAL_KEYS);
    assert.strictEqual(sum(p), 1000);
    assert.ok(p["type:34"] > p["type:35"] && p["type:35"] > p["type:36"], JSON.stringify(p));
    assert.ok(Object.values(p).every((v) => Number.isSafeInteger(v) && v >= 0));
    for (const qty of [1, 7, 999983]) {
      const s = splitBasket(qty);
      assert.deepStrictEqual(Object.keys(s), MINERAL_KEYS);
      assert.strictEqual(sum(s), qty, String(qty));
    }
    assert.deepStrictEqual(splitBasket(1), { ...Object.fromEntries(MINERAL_KEYS.map((k) => [k, 0])), "type:34": 1 });
    assert.strictEqual(sum(splitBasket(0)), 0);
    const base = basketCostIsk(1000000, 1000);
    assert.ok(base > 0 && basketCostIsk(1000000, 1200) > base && basketCostIsk(1000000, 5000) > basketCostIsk(1000000,
      1200));
    assert.strictEqual(basketCostIsk(0, 1200), 0);
    const cfg = { markupPermille: 1200, maxIskPerCheck: Math.floor(basketCostIsk(500000, 1200) / 3) };
    const r = qtyWithin(500000, cfg);
    assert.ok(r.qty > 0 && r.qty < 500000 && r.isk <= cfg.maxIskPerCheck, JSON.stringify(r));
    assert.ok(r.qty > Math.floor(500000 / 3) - 1000, JSON.stringify(r));
    assert.deepStrictEqual(qtyWithin(10, { markupPermille: 1200, maxIskPerCheck: 1e12 }),
      { qty: 10, isk: basketCostIsk(10, 1200) });
  });
};
