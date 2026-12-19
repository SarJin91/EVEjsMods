"use strict";

const assert = require("node:assert/strict");
const { dayKeyOf } = require("../../lib/core/usage");
const { LAB_CUSTODY_KEY_PREFIX } = require("../../lib/service/labService");
const F = require("./fixture");

module.exports = ({ test }) => {
  test("lab run destroys the used units once and credits the target once", () => {
    const env = F.labSetup();
    env.game.put(701, { typeID: F.MAT_B, stacksize: 100 });
    env.game.put(702, { typeID: F.DATACORE, stacksize: 3 });
    const quoted = env.lab.quote(env.session, F.TARGET.productTypeId, [701, 702]);
    assert.equal(quoted.ok, true, quoted.reason);
    assert.deepEqual(quoted.lines.map((line) => [line.units, line.gain]), [[20, 200], [0, 0]]);
    assert.equal(quoted.lines[1].reason, "DAILY_LIMIT");

    const done = env.lab.run(env.session, quoted.quoteId);
    assert.deepEqual(done, { ok: true, done: 1, aborted: 0, pending: 0, points: 200 });
    assert.deepEqual(env.game.transfers, [{ key: `${LAB_CUSTODY_KEY_PREFIX}${quoted.quoteId}:701`, quantity: 20 }]);
    assert.equal(env.game.items.get(701).stacksize, 80);
    assert.equal(env.game.items.get(702).stacksize, 3);
    const row = env.store.getProgress(F.CHAR, F.TARGET.productTypeId);
    assert.deepEqual([row.points, row.pointsLab, row.pointsAnalysis], [200, 200, 0]);
    const day = env.store.getSourceDay(F.CHAR, dayKeyOf(env.clock.at), "lab", [F.TARGET.productTypeId]);
    assert.deepEqual([day.total, day.perType.get(F.TARGET.productTypeId)], [200, 200]);
    assert.deepEqual(env.grants, [{ characterId: F.CHAR, source: "lab",
      list: [{ productTypeId: F.TARGET.productTypeId, add: 200 }] }]);
    assert.ok(env.lines.includes(`lab character=${F.CHAR} target=${F.TARGET.productTypeId} quote=${quoted.quoteId} `
      + "done=1 aborted=0 pending=0 points=200"));

    assert.equal(env.lab.run(env.session, quoted.quoteId).reason, "QUOTE_USED");
    const fresh = F.labSetup();
    assert.equal(fresh.lab.run(fresh.session, quoted.quoteId).reason, "QUOTE_UNKNOWN");
    assert.equal(env.game.transfers.length, 1);
    assert.equal(env.counters.lab.points, 200);
    assert.equal(env.counters.analysis.points, 0);
  });
};
