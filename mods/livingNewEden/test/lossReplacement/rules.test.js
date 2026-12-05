"use strict";

const assert = require("node:assert");

const { premiumOf, splitPremium, payoutOf, coverPerShip, checkPool } = require("../../lib/lossReplacement/insuranceRules");

module.exports = ({ test }) => {
  test("LRP1 insurance rules: premium, burn and cap split, payout limits, pool invariant", () => {
    assert.strictEqual(premiumOf(1000000, 100), 100000);
    assert.strictEqual(premiumOf(1999, 100), 199);
    assert.strictEqual(premiumOf(1e15, 1000), 1e15);
    assert.deepStrictEqual([premiumOf(-1, 100), premiumOf(100, 1001), premiumOf(1.5, 10)], [0, 0, 0]);

    assert.deepStrictEqual(splitPremium({ premium: 1000, burnPermille: 200, balance: 0, capIsk: 1e9 }),
      { toPool: 800, burned: 200 });
    const capped = splitPremium({ premium: 1000, burnPermille: 200, balance: 9500, capIsk: 10000 });
    assert.deepStrictEqual(capped, { toPool: 500, burned: 500 });
    assert.strictEqual(capped.toPool + capped.burned, 1000);
    assert.deepStrictEqual(splitPremium({ premium: 1000, burnPermille: 0, balance: 20000, capIsk: 10000 }),
      { toPool: 0, burned: 1000 });
    assert.deepStrictEqual(splitPremium({ premium: -5, burnPermille: 0, balance: 0, capIsk: 1 }),
      { toPool: 0, burned: 0 });

    assert.deepStrictEqual(payoutOf({ dueIsk: 1000, coverLeftIsk: 600, availableIsk: 5000, roomIsk: 5000 }),
      { paid: 600, unpaid: 400 });
    assert.deepStrictEqual(payoutOf({ dueIsk: 1000, coverLeftIsk: 5000, availableIsk: 300, roomIsk: 5000 }),
      { paid: 300, unpaid: 700 });
    assert.deepStrictEqual(payoutOf({ dueIsk: 1000, coverLeftIsk: 5000, availableIsk: 5000, roomIsk: 100 }),
      { paid: 100, unpaid: 900 });
    assert.deepStrictEqual(payoutOf({ dueIsk: 1000, coverLeftIsk: 5000, availableIsk: 5000, roomIsk: 5000 }),
      { paid: 1000, unpaid: 0 });

    assert.deepStrictEqual([coverPerShip(1000, 3), coverPerShip(1000, 0), coverPerShip(-1, 2)], [333, 0, 0]);

    assert.deepStrictEqual(checkPool({ balance: 500, premiums: 1000, burned: 200, payouts: 300 }), { ok: true });
    assert.deepStrictEqual(checkPool({ balance: 501, premiums: 1000, burned: 200, payouts: 300 }),
      { ok: false, reason: "POOL_INVARIANT" });
    assert.deepStrictEqual(checkPool({ balance: -100, premiums: 0, burned: 100, payouts: 0 }),
      { ok: false, reason: "POOL_INVARIANT" });
  });
};
