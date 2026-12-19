"use strict";

const assert = require("node:assert/strict");
const { CODEX_ROW_FIELDS, rowToList } = require("../../lib/core/codexView");
const { createCodexService } = require("../../lib/service/codexService");
const { CHAR, BIG, T1, T2, gateWorld } = require("../gating/gateWorld");

function codexOf(w, gate) {
  return createCodexService({ store: w.store, catalog: w.catalog, claimService: w.claimService, cfg: w.cfg,
    now: () => 5000, sendOpen: () => null, gate });
}

function pageOf(codex) {
  const page = codex.getCodex(CHAR, "catalog", 0, "");
  assert.equal(page.ok, true, JSON.stringify(page));
  return { page, byType: new Map(page.rows.map((row) => [row.typeId, row])) };
}

module.exports = ({ test }) => {
  test("row state LOCKED with blockers; summary counts locked apart from ready", () => {
    const w = gateWorld();
    w.points(T2, 1000);
    w.points(BIG, 1000);
    const codex = codexOf(w, w.gateService);
    const { page, byType } = pageOf(codex);
    const t2 = byType.get(T2.productTypeId);
    assert.deepEqual([t2.state, t2.locked, t2.blockers], ["LOCKED", 1, `Product ${T1.productTypeId} 0/50%`]);
    assert.equal(rowToList(t2)[CODEX_ROW_FIELDS.indexOf("blockers")], `Product ${T1.productTypeId} 0/50%`);
    assert.deepEqual([byType.get(BIG.productTypeId).state, byType.get(BIG.productTypeId).locked], ["READY", 0]);
    assert.equal(byType.get(T1.productTypeId).state, "UNKNOWN");
    assert.deepEqual(page.summary, { open: 0, ready: 1, claimed: 0, starter: 1, tree: 1, locked: 1 });
    assert.deepEqual(codex.claimFromClient(CHAR, T2.productTypeId),
      { ok: false, reason: "LOCKED", blockers: `Product ${T1.productTypeId} 0/50%` });
    w.store.close();

    const off = gateWorld({ gatingEnabled: false });
    off.points(T2, 1000);
    off.points(BIG, 1000);
    const gated = pageOf(codexOf(off, off.gateService));
    const plain = pageOf(codexOf(off, undefined));
    assert.deepEqual(gated.page, plain.page);
    assert.deepEqual([gated.byType.get(T2.productTypeId).state, gated.byType.get(T2.productTypeId).locked],
      ["READY", 0]);
    assert.deepEqual(gated.page.summary, { open: 0, ready: 2, claimed: 0, starter: 1, tree: 1, locked: 0 });
    off.store.close();
  });
};
