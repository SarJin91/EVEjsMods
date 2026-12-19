"use strict";

const assert = require("node:assert/strict");
const { LAB_CUSTODY_KEY_PREFIX } = require("../../lib/service/labService");
const { CUSTODY_KEY_PREFIX } = require("../../lib/service/analysisService");
const F = require("./fixture");

function labOp(key, itemId, quantity, gain) {
  return { opKey: key, quoteId: "lq", characterId: F.CHAR, itemId, typeId: F.MAT_B,
    blueprintTypeId: F.TARGET.blueprintTypeId, quantity, gain, noPointsUsed: 0,
    custodyKey: `${LAB_CUSTODY_KEY_PREFIX}${key}`, mode: "lab", targetTypeId: F.TARGET.productTypeId,
    targetBlueprintTypeId: F.TARGET.blueprintTypeId };
}

function analysisOp(key, gain) {
  return { opKey: key, quoteId: "aq", characterId: F.CHAR, itemId: 903, typeId: F.HOB.productTypeId,
    blueprintTypeId: F.HOB.blueprintTypeId, quantity: 1, gain, noPointsUsed: 0,
    custodyKey: `${CUSTODY_KEY_PREFIX}${key}` };
}

function withReceiptCleanup(game, failWith = null) {
  game.retired = [];
  game.custody.retireCommittedReceipts = (keys) => {
    if (failWith) return { success: false, errorMsg: failWith };
    for (const key of keys) {
      game.retired.push(key);
      game.receipts.delete(key);
    }
    return { success: true, removed: keys.length };
  };
  game.custody.pruneCommittedReceipts = (isDead) => {
    let removed = 0;
    for (const key of [...game.receipts]) {
      if (isDead(key) !== true) continue;
      game.receipts.delete(key);
      removed += 1;
    }
    return { success: true, removed };
  };
}

module.exports = ({ test }) => {
  test("lab quote counts pending lab ops against the daily limit", () => {
    const env = F.labSetup();
    assert.equal(env.store.insertAnalysisOps([labOp("lab:pending", 990, 15, 150)]).ok, true);
    env.game.put(701, { typeID: F.MAT_B, stacksize: 100 });
    const quoted = env.lab.quote(env.session, F.TARGET.productTypeId, [701]);
    assert.equal(quoted.ok, true, quoted.reason);
    assert.deepEqual(quoted.lines.map((line) => [line.units, line.gain]), [[5, 50]]);
    const page = env.lab.inputs(env.session, F.TARGET.productTypeId, 0);
    assert.equal(page.target.today, 150);
  });

  test("analysis finish reports no gain when the row was claimed meanwhile", () => {
    const env = F.labSetup();
    assert.equal(env.store.addPoints(F.CHAR, [{ productTypeId: F.HOB.productTypeId,
      blueprintTypeId: F.HOB.blueprintTypeId, add: 5, source: "scan" }]).ok, true);
    assert.equal(env.store.markClaimed(F.CHAR, F.HOB.productTypeId, { tokenId: 1 }).ok, true);
    assert.equal(env.store.insertAnalysisOps([analysisOp("an:claimed", 6)]).ok, true);
    env.game.receipts.add(`${CUSTODY_KEY_PREFIX}an:claimed`);
    assert.deepEqual(env.runner.recoverAtStart(), { ok: true, done: 1, aborted: 0, ambiguous: 0 });
    assert.equal(env.store.getAnalysisOp("an:claimed").state, "DONE");
    assert.equal(env.store.getProgress(F.CHAR, F.HOB.productTypeId).points, 5);
    assert.equal(env.counters.analysis.points, 0);
    assert.deepEqual(env.grants, []);
  });

  test("settled analysis and lab ops retire their custody receipts", () => {
    const env = F.labSetup();
    withReceiptCleanup(env.game);
    env.game.put(701, { typeID: F.MAT_B, stacksize: 100 });
    const quoted = env.lab.quote(env.session, F.TARGET.productTypeId, [701]);
    assert.equal(env.lab.run(env.session, quoted.quoteId).ok, true);
    const key = `${LAB_CUSTODY_KEY_PREFIX}${quoted.quoteId}:701`;
    assert.deepEqual(env.game.retired, [key]);
    assert.equal(env.game.receipts.has(key), false);

    const boot = F.labSetup();
    withReceiptCleanup(boot.game);
    assert.equal(boot.store.insertAnalysisOps([labOp("lab:old", 901, 4, 40), labOp("lab:open", 902, 3, 30),
      analysisOp("an:old", 6)]).ok, true);
    assert.equal(boot.store.finishAnalysisOp("lab:old", 1).ok, true);
    assert.equal(boot.store.finishAnalysisOp("an:old", 1).ok, true);
    for (const k of [`${LAB_CUSTODY_KEY_PREFIX}lab:old`, `${CUSTODY_KEY_PREFIX}an:old`, "foreign:key"]) {
      boot.game.receipts.add(k);
    }
    boot.game.unclear.add(`${LAB_CUSTODY_KEY_PREFIX}lab:open`);
    assert.deepEqual(boot.runner.recoverAtStart(), { ok: true, done: 0, aborted: 0, ambiguous: 1 });
    assert.deepEqual([...boot.game.receipts], ["foreign:key"]);
    assert.equal(boot.store.getAnalysisOp("lab:open").state, "PENDING");

    const failing = F.labSetup();
    withReceiptCleanup(failing.game, "LEDGER_LOCKED");
    for (const itemId of [701, 702]) failing.game.put(itemId, { typeID: F.MAT_B, stacksize: 2 });
    for (const itemId of [701, 702]) {
      const q = failing.lab.quote(failing.session, F.TARGET.productTypeId, [itemId]);
      assert.equal(failing.lab.run(failing.session, q.quoteId).ok, true);
    }
    assert.deepEqual(failing.lines.filter((line) => line.startsWith("custody receipts")),
      ["custody receipts not retired - LEDGER_LOCKED"]);
  });
};
