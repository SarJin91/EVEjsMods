"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { createRedeem } = require("../../lib/adapter/redeem");
const { createClaimService } = require("../../lib/service/claimService");
const { createFlowService } = require("../../lib/service/flowService");
const { createLazyCatalog } = require("../../lib/runtime");
const { buildRecipeGraph } = require("../../lib/core/recipes");
const { sqliteDatabase, cfg, tempDir, removeDir } = require("../helpers");
const F = require("./fixture");

const CHAR_OFF = F.CHAR + 1;
const CHAR_STARTER = F.CHAR + 2;

function fakeRedeem() {
  const receipts = new Map();
  return createRedeem({ loadGrantOnce: () => (characterID, reward) => {
    const prior = receipts.get(reward.receiptKey);
    const tokenID = prior || 700000000 + receipts.size + 1;
    receipts.set(reward.receiptKey, tokenID);
    return { accountID: 77, tokenID, duplicate: Boolean(prior) };
  } });
}

function world(store, c, starterIds = []) {
  const rows = F.treeRows();
  const catalog = createLazyCatalog(() => ({ ok: true, rows }), c, () => {}, () => 1000, () => starterIds);
  const graph = buildRecipeGraph(rows, catalog, F.typeFacts, c);
  const flow = createFlowService({ store, catalog, recipes: () => graph, cfg: c, now: () => 2000 });
  const claims = createClaimService({ store, catalog, redeem: fakeRedeem(), cfg: c, now: () => 2000, flow });
  return { catalog, flow, claims };
}

module.exports = ({ test }) => {
  test("flow-claim-bonus-once", () => {
    const Database = sqliteDatabase();
    const dir = tempDir("flow-claim");
    const filePath = path.join(dir, "blueprintResearch.sqlite");
    const session = { characterID: F.CHAR, sendNotification: () => {} };
    const points = (store, characterId, ids) => (store.getProgress(characterId, ids.productTypeId) || {}).points || 0;
    let store = null;
    try {
      let opened = openStore({ Database, filePath, now: () => 2000 });
      assert.equal(opened.ok, true, opened.detail);
      store = opened.store;
      const c = cfg({ flowEnabled: false });
      const on = world(store, c);
      for (const characterId of [F.CHAR, CHAR_OFF, CHAR_STARTER]) {
        store.addPoints(characterId, [{ ...F.SHIP, add: 5000, source: "scan" }]);
      }
      store.addPoints(F.CHAR, [{ ...F.COMP_B, add: 900, source: "scan" }]);

      assert.equal(on.claims.claim(F.CHAR, F.SHIP.productTypeId, session).ok, true);
      assert.equal(points(store, F.CHAR, F.COMP_A), 250);
      assert.equal(store.getProgress(F.CHAR, F.COMP_A.productTypeId).pointsFlow, 250);
      assert.equal(points(store, F.CHAR, F.COMP_B), 1000);
      assert.equal(points(store, F.CHAR, F.REACT_C), 0);
      assert.equal(on.flow.counters.bonus, 350);
      assert.equal(on.claims.claim(F.CHAR, F.SHIP.productTypeId, session).reason, "ALREADY_CLAIMED");
      const bonus = [{ ...F.COMP_A, add: 250, source: "flow" }];
      assert.deepEqual(store.markClaimed(F.CHAR, F.SHIP.productTypeId, { tokenId: 1 }, bonus),
        { ok: true, alreadyClaimed: true });
      store.close();

      opened = openStore({ Database, filePath, now: () => 3000 });
      assert.equal(opened.ok, true, opened.detail);
      store = opened.store;
      assert.deepEqual(store.markClaimed(F.CHAR, F.SHIP.productTypeId, { tokenId: 1 }, bonus),
        { ok: true, alreadyClaimed: true });
      assert.equal(points(store, F.CHAR, F.COMP_A), 250);

      const off = world(store, cfg({ flowEnabled: false, claimComponentPercent: 0 }));
      assert.equal(off.claims.claim(CHAR_OFF, F.SHIP.productTypeId, session).ok, true);
      assert.equal(store.getProgress(CHAR_OFF, F.COMP_A.productTypeId), null);
      assert.equal(store.getProgress(CHAR_OFF, F.COMP_B.productTypeId), null);
      assert.equal(off.flow.counters.bonus, 0);

      const starter = world(store, c, [F.COMP_A.blueprintTypeId]);
      assert.equal(starter.catalog.byProduct(F.COMP_A.productTypeId).starter, true);
      assert.equal(starter.claims.claim(CHAR_STARTER, F.SHIP.productTypeId, session).ok, true);
      assert.equal(store.getProgress(CHAR_STARTER, F.COMP_A.productTypeId), null);
      assert.equal(points(store, CHAR_STARTER, F.COMP_B), 250);
    } finally {
      if (store) store.close();
      removeDir(dir);
    }
  });
};
