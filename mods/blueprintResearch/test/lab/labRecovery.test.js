"use strict";

const assert = require("node:assert/strict");
const { LAB_CUSTODY_KEY_PREFIX } = require("../../lib/service/labService");
const { CUSTODY_KEY_PREFIX } = require("../../lib/service/analysisService");
const F = require("./fixture");

function labOp(key, itemId, quantity, gain) {
  return { opKey: key, quoteId: "lq", characterId: F.CHAR, itemId, typeId: F.MAT_B,
    blueprintTypeId: F.TARGET.blueprintTypeId, quantity, gain, noPointsUsed: 0, custodyKey: `${LAB_CUSTODY_KEY_PREFIX}${key}`,
    mode: "lab", targetTypeId: F.TARGET.productTypeId, targetBlueprintTypeId: F.TARGET.blueprintTypeId };
}

module.exports = ({ test }) => {
  test("lab recovery credits the target once, aborts kept items and settles analysis ops beside them", () => {
    const env = F.labSetup();
    env.game.put(902, { typeID: F.MAT_B, stacksize: 10 });
    const analysisOp = { opKey: "an:1", quoteId: "aq", characterId: F.CHAR, itemId: 903, typeId: F.HOB.productTypeId,
      blueprintTypeId: F.HOB.blueprintTypeId, quantity: 1, gain: 6, noPointsUsed: 0,
      custodyKey: `${CUSTODY_KEY_PREFIX}an:1` };
    assert.equal(env.store.insertAnalysisOps([labOp("lab:1", 901, 4, 40), labOp("lab:2", 902, 3, 30),
      analysisOp]).ok, true);
    env.game.receipts.add(`${LAB_CUSTODY_KEY_PREFIX}lab:1`);
    env.game.receipts.add(`${CUSTODY_KEY_PREFIX}an:1`);

    assert.deepEqual(env.runner.recoverAtStart(), { ok: true, done: 2, aborted: 1, ambiguous: 0 });
    assert.deepEqual(env.runner.recoverAtStart(), { ok: true, done: 0, aborted: 0, ambiguous: 0 });
    const target = env.store.getProgress(F.CHAR, F.TARGET.productTypeId);
    assert.deepEqual([target.points, target.pointsLab], [40, 40]);
    const hob = env.store.getProgress(F.CHAR, F.HOB.productTypeId);
    assert.deepEqual([hob.points, hob.pointsAnalysis, hob.pointsLab], [6, 6, 0]);
    assert.equal(env.store.getAnalysisOp("lab:2").abortReason, "NOT_DESTROYED");
    assert.equal(env.store.getProgress(F.CHAR, F.MAT_B), null);
    assert.deepEqual(env.grants.map((grant) => [grant.source, grant.list[0].productTypeId]).sort(),
      [["analysis", F.HOB.productTypeId], ["lab", F.TARGET.productTypeId]]);
    assert.deepEqual([env.counters.lab.recovered, env.counters.analysis.recovered], [1, 1]);
    assert.deepEqual(env.game.transfers, []);
  });
};
