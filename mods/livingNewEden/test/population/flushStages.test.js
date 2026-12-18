"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const F = require("./fixture");
const { harness: H } = require("./registryWrite.test");
const { bootFlushRun } = require("./flushHelper");

const N = 40;
const STAGES = ["pool", "market", "corps", "alliances", "pilots", "meta", "registry"];

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("PFS1 population flush stages", `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("PFS1 a flush with pilots and the registry reports every stage in metrics and in the slow flush line",
    async () => {
      await F.withStore(driver, async (store) => {
        const run = await bootFlushRun(store, { size: N, corps: H.corpsOn(), rowCostMs: 1, slowOpMs: 1 });
        run.clock.t = H.T0 + H.MIN;
        run.svc.runPass(run.clock.t);
        assert.ok(run.flushes.length > 0 && run.flushes[0] > 0, `flushes ${run.flushes.join(",")}`);
        for (const stage of STAGES) {
          const values = run.observed.get(`population.flush.stageMs.${stage}`) || [];
          assert.strictEqual(values.length, run.flushes.length, `stage ${stage} observed once per flush`);
          assert.ok(values.every((v) => Number.isFinite(v) && v >= 0), `stage ${stage}: ${values.join(",")}`);
        }
        const slow = run.logs.filter((l) => l.startsWith("population: slow flush "));
        assert.ok(slow.length > 0, run.logs.join(" | "));
        const parts = /stages=(\S+)$/.exec(slow[0]);
        assert.ok(parts, slow[0]);
        assert.deepStrictEqual(parts[1].split(",").map((p) => p.split(":")[0]), STAGES);
        run.svc.stop();
      });
    });
};
