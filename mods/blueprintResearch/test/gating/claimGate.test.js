"use strict";

const assert = require("node:assert/strict");
const { createClaimService } = require("../../lib/service/claimService");
const { createChatCommands } = require("../../lib/service/chatCommands");
const { starterMailbox } = require("../../lib/adapter/starterMailbox");
const { CHAR, BIG, STARTER, T1, T2, fakeRedeem, gateWorld } = require("./gateWorld");

function blocker(ids, pct) {
  return { typeId: ids.productTypeId, name: `Product ${ids.productTypeId}`, pct, need: 50 };
}

module.exports = ({ test }) => {
  test("claim LOCKED until the part reaches need, then READY claim works; grantBpo not called while locked", () => {
    const w = gateWorld();
    assert.deepEqual(w.gate.prerequisitesOf(T2.productTypeId).map((p) => [p.typeId, p.why]),
      [[T1.productTypeId, "invention"], [BIG.productTypeId, "recipe"]]);
    const chat = createChatCommands({ claimService: w.claimService, catalog: w.catalog, cfg: w.cfg });
    w.points(T2, 1000);

    assert.deepEqual(w.claimService.claim(CHAR, T2.productTypeId, null), { ok: false, reason: "LOCKED",
      blockers: [blocker(T1, 0), blocker(BIG, 0)] });
    assert.equal(w.redeem.grants.length, 0);
    assert.equal(w.store.getProgress(CHAR, T2.productTypeId).claimedAtMs, null);
    assert.equal(chat.handle({ characterID: CHAR }, `!bpr claim ${T2.productTypeId}`),
      `Locked - research first: Product ${T1.productTypeId} 0/50%; Product ${BIG.productTypeId} 0/50%.`);
    assert.match(chat.handle({ characterID: CHAR }, `!bpr status ${T2.productTypeId}`), /BPC 0\/5 locked$/);

    w.points(T1, 500);
    w.points(BIG, 499);
    assert.deepEqual(w.claimService.claim(CHAR, T2.productTypeId, null).blockers, [blocker(BIG, 49)]);
    assert.equal(w.redeem.grants.length, 0);

    w.points(BIG, 1);
    assert.match(chat.handle({ characterID: CHAR }, `!bpr status ${T2.productTypeId}`), /BPC 0\/5 ready$/);
    const claimed = w.claimService.claim(CHAR, T2.productTypeId, null);
    assert.equal(claimed.ok, true, JSON.stringify(claimed));
    assert.equal(w.redeem.grants.length, 1);
    assert.equal(w.redeem.grants[0].blueprintTypeId, T2.blueprintTypeId);
    w.store.close();
  });

  test("starter claim and gating off behave as before", () => {
    const globalObj = {};
    starterMailbox(globalObj).set("outlands", [T1.blueprintTypeId]);
    const on = gateWorld({}, globalObj);
    assert.ok(on.gate.prerequisitesOf(T1.productTypeId).length > 0);
    for (const ids of [STARTER, T1]) {
      const result = on.claimService.claim(CHAR, ids.productTypeId, null);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.starter, true);
    }
    assert.deepEqual(on.redeem.grants.map((g) => g.blueprintTypeId), [STARTER.blueprintTypeId, T1.blueprintTypeId]);
    on.store.close();

    const off = gateWorld({ gatingEnabled: false });
    assert.equal(off.gateService.active(), false);
    off.points(T2, 1000);
    const plain = createClaimService({ store: off.store, catalog: off.catalog, redeem: fakeRedeem(), cfg: off.cfg,
      now: () => 5000 });
    assert.deepEqual(off.claimService.status(CHAR), plain.status(CHAR));
    assert.deepEqual(off.claimService.status(CHAR, T2.productTypeId), plain.status(CHAR, T2.productTypeId));
    assert.deepEqual(off.gateService.lockOf(CHAR, off.catalog.byProduct(T2.productTypeId)),
      { ok: true, locked: false, blockers: [] });
    const chat = createChatCommands({ claimService: off.claimService, catalog: off.catalog, cfg: off.cfg });
    assert.match(chat.handle({ characterID: CHAR }, `!bpr status ${T2.productTypeId}`), /BPC 0\/5 ready$/);
    assert.deepEqual(off.claimService.claim(CHAR, T2.productTypeId, null),
      { ok: true, blueprintTypeId: T2.blueprintTypeId, tokenId: 700000001, duplicate: false });
    off.store.close();
  });
};
