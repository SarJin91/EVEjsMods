"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { createFlowService } = require("../../lib/service/flowService");
const { DAY_MS } = require("../../lib/core/usage");
const { sqliteDatabase, cfg } = require("../helpers");
const F = require("./fixture");

module.exports = ({ test }) => {
  test("flow-daily-caps", () => {
    const clock = { ms: DAY_MS + 1000 };
    const now = () => clock.ms;
    const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now });
    assert.equal(opened.ok, true, opened.detail);
    const store = opened.store;
    try {
      const c = cfg({ flowDailyPointsPerType: 100, flowDailyPointsPerCharacter: 300 });
      const { catalog, graph } = F.treeWorld(c);
      const lines = [];
      const flow = createFlowService({ store, catalog, recipes: () => graph, cfg: c, now,
        log: { log: (line) => lines.push(line) } });
      const scan = () => {
        assert.equal(store.addPoints(F.CHAR, [{ ...F.SHIP, add: 1000, source: "scan" }]).ok, true);
        return flow.afterGrant(F.CHAR, [{ ...F.SHIP, add: 1000 }], "scan");
      };
      const flowPoints = () => [F.COMP_A, F.COMP_B, F.REACT_C, F.REACT_D]
        .map((ids) => (store.getProgress(F.CHAR, ids.productTypeId) || { pointsFlow: 0 }).pointsFlow);

      assert.deepEqual(scan(), { ok: true, added: 300, capped: 312 });
      assert.deepEqual(flowPoints(), [100, 100, 75, 25]);
      assert.equal(store.getProgress(F.CHAR, F.COMP_A.productTypeId).points, 100);
      assert.equal(store.getProgress(F.CHAR, F.SHIP.productTypeId).pointsFlow, 0);
      const day = store.getSourceDay(F.CHAR, 1, "flow", [F.COMP_A.productTypeId]);
      assert.equal(day.total, 300);
      assert.equal(day.perType.get(F.COMP_A.productTypeId), 100);

      assert.deepEqual(scan(), { ok: true, added: 0, capped: 612 });
      assert.deepEqual(flowPoints(), [100, 100, 75, 25]);

      clock.ms += DAY_MS;
      assert.equal(scan().added, 300);
      assert.deepEqual(flowPoints(), [200, 200, 150, 50]);
      assert.equal(store.getSourceDay(F.CHAR, 2, "flow", []).total, 300);
      assert.deepEqual(flow.counters, { calls: 3, points: 600, capped: 1236, bonus: 0, errors: 0 });

      const capped = createFlowService({ store, catalog, recipes: () => graph, now,
        cfg: cfg({ flowMaxPercent: 20 }) });
      clock.ms += DAY_MS;
      store.addPoints(F.CHAR, [{ ...F.SHIP, add: 1000, source: "scan" }]);
      assert.equal(capped.afterGrant(F.CHAR, [{ ...F.SHIP, add: 1000 }], "scan").ok, true);
      assert.deepEqual(flowPoints(), [200, 200, 200, 87]);

      clock.ms = 20 * DAY_MS;
      assert.deepEqual(flow.pruneAtStart(), { ok: true, removed: 10 });
      assert.ok(lines.includes("flow: pruned 10 old daily rows"), lines);
    } finally {
      store.close();
    }
  });
};
