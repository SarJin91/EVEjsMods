"use strict";

const assert = require("node:assert/strict");
const { createCoverageService } = require("../../lib/service/coverageService");
const { cfg } = require("../helpers");
const { BIG, SMALL, smallWorld } = require("./smallWorld");

function run(c) {
  const lines = [];
  const world = smallWorld(c);
  const service = createCoverageService({ cfg: c, now: () => 0, packPaths: world.packPaths,
    log: { log: (line) => lines.push(line), logError: (line) => lines.push(`ERROR ${line}`) } });
  const result = service.report({ rows: world.rows, entries: world.entries, graph: world.graph,
    starterIds: world.starterIds });
  return { lines, result, service };
}

module.exports = ({ test }) => {
  test("coverage log line has the counts and at most coverageLogExamples examples", () => {
    const on = run(cfg());
    assert.deepEqual(on.lines, ["coverage: blueprints=5 covered=3 flow=1 lab-only=0 excluded=1 orphans=1 ms=0 "
      + `e.g. Product ${SMALL.productTypeId} (${SMALL.productTypeId})`]);

    const one = run(cfg({ coverageLogExamples: 1, flowEnabled: false, claimComponentPercent: 0 }));
    assert.equal(one.lines.length, 1);
    assert.equal(one.lines[0], "coverage: blueprints=5 covered=2 flow=0 lab-only=0 excluded=1 orphans=2 ms=0 "
      + `e.g. Product ${BIG.productTypeId} (${BIG.productTypeId})`);
    assert.deepEqual([...one.service.pathsOf(BIG.productTypeId)], []);

    const none = run(cfg({ coverageLogExamples: 0 }));
    assert.ok(none.lines[0].endsWith("orphans=1 ms=0"), none.lines[0]);

    const off = run(cfg({ coverageReportEnabled: false }));
    assert.deepEqual(off.lines, []);
    assert.equal(off.result, null);
  });
};
