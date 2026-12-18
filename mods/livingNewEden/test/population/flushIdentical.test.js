"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const F = require("./fixture");
const { harness: H } = require("./registryWrite.test");
const { bootFlushRun, tableDump } = require("./flushHelper");

const N = 10000;
const BUDGET_MS = 50;
const ROW_COST_MS = 0.25;
const SHOWN = 3;

async function fullWrite(driver, budgetMs) {
  return F.withStore(driver, async (store) => {
    const run = await bootFlushRun(store, { size: N, budgetMs, rowCostMs: ROW_COST_MS });
    assert.strictEqual(run.svc.getStatus().dirty, N, "the registry attach marks every pilot dirty");
    run.clock.t = H.T0 + H.MIN;
    run.svc.stop();
    return { dump: tableDump(store), flushes: run.flushes };
  });
}

const byKey = (rows, key) => new Map(rows.map((row) => [row[key], JSON.stringify(row)]));

function mismatches(a, b) {
  const out = [];
  if (a.size !== b.size) out.push(`size ${a.size} vs ${b.size}`);
  for (const [k, v] of a) {
    if (out.length >= SHOWN) break;
    if (b.get(k) !== v) out.push(`${k}: ${v} vs ${b.get(k)}`);
  }
  return out;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("PFI1 population flush identical", `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("PFI1 10000 fresh pilots: a budget-sliced full write leaves pilots, meta and registry rows equal by key",
    async () => {
      const whole = await fullWrite(driver, 0);
      const sliced = await fullWrite(driver, BUDGET_MS);
      assert.strictEqual(whole.dump.pilots.length, N);
      assert.strictEqual(whole.dump.regPilots.length, N);
      assert.ok(sliced.flushes.length > whole.flushes.length,
        `smaller transactions: ${sliced.flushes.length} vs ${whole.flushes.length}`);
      assert.deepStrictEqual(mismatches(byKey(sliced.dump.pilots, "pilot_id"), byKey(whole.dump.pilots, "pilot_id")),
        []);
      assert.deepStrictEqual(sliced.dump.meta, whole.dump.meta);
      assert.deepStrictEqual(mismatches(byKey(sliced.dump.regPilots, "pilot_id"), byKey(whole.dump.regPilots, "pilot_id")),
        []);
      assert.deepStrictEqual(mismatches(byKey(sliced.dump.regOrgs, "org_id"), byKey(whole.dump.regOrgs, "org_id")), []);
    });
};
