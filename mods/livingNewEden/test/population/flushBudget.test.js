"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const F = require("./fixture");
const { harness: H } = require("./registryWrite.test");
const { bootFlushRun, tableDump } = require("./flushHelper");

const N = 1000;
const BUDGET_MS = 50;
const ROW_COST_MS = 0.25;
const ROWS_MIN = 10;

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("PFB1 population flush budget", `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("PFB1 a measured row cost caps the slice at budget / cost rows; the whole population is still written",
    async () => {
      await F.withStore(driver, async (store) => {
        const run = await bootFlushRun(store, { size: N, budgetMs: BUDGET_MS, rowCostMs: ROW_COST_MS,
          rowsMin: ROWS_MIN });
        run.clock.t = H.T0 + H.MIN;
        run.svc.stop();
        const cap = Math.floor(BUDGET_MS / ROW_COST_MS);
        assert.strictEqual(run.flushes[0], ROWS_MIN, "the first slice probes the row cost with flushRowsMin rows");
        assert.ok(run.flushes.slice(1).every((n) => n <= cap), `slices ${run.flushes.join(",")} above ${cap}`);
        assert.strictEqual(run.flushes.reduce((a, n) => a + n, 0), N);
        assert.strictEqual(run.svc.getStatus().dirty, 0);
        assert.strictEqual(tableDump(store).regPilots.length, N);
      });
    });

  test("PFB2 budget 0 keeps flushRowsPerSlice slices", async () => {
    await F.withStore(driver, async (store) => {
      const run = await bootFlushRun(store, { size: N, budgetMs: 0, rowCostMs: ROW_COST_MS, rowsMin: ROWS_MIN });
      run.clock.t = H.T0 + H.MIN;
      run.svc.stop();
      assert.ok(run.flushes[0] > Math.floor(BUDGET_MS / ROW_COST_MS), `first slice ${run.flushes[0]}`);
      assert.strictEqual(run.flushes.reduce((a, n) => a + n, 0), N);
    });
  });
};
