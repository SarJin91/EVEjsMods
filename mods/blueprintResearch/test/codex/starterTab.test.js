"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { CODEX_ROW_FIELDS, rowToList } = require("../../lib/core/codexView");
const { createLazyCatalog, createStarterSource } = require("../../lib/runtime");
const { createClaimService } = require("../../lib/service/claimService");
const { createCodexService } = require("../../lib/service/codexService");
const { starterMailbox } = require("../../lib/adapter/starterMailbox");
const loader = require("../../loader");
const { sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;
const CLIENT_FILE = path.join(__dirname, "..", "..", loader.CLIENT_SOURCE_REL);
const OLD_CLIENT_FIELDS = Object.freeze(["typeId", "blueprintTypeId", "name", "categoryId", "points", "threshold",
  "state", "pct", "kills", "scans", "analysis", "bpcDrops", "bpcMax", "bpoDropped", "noPointsStock", "usage"]);

const ROWS = Object.freeze([
  { blueprintTypeId: 1075, productTypeId: 443, maxRuns: 300, bpPublished: true, copyable: true,
    productCategoryId: 7, productName: "Ship Scanner I", blueprintName: "Ship Scanner I Blueprint" },
  { blueprintTypeId: 2455, productTypeId: 2454, maxRuns: 300, bpPublished: true, copyable: true,
    productCategoryId: 18, productName: "Hobgoblin I", blueprintName: "Hobgoblin I Blueprint" },
  { blueprintTypeId: 341701, productTypeId: 341700, maxRuns: 1, bpPublished: false, copyable: false,
    productCategoryId: 22, productName: "Outlands Shelter", blueprintName: "Outlands Shelter Blueprint" },
]);

function setup() {
  const c = cfg();
  const globalObj = {};
  starterMailbox(globalObj).set("outlands", [341701]);
  const starter = createStarterSource(c, globalObj, { log: () => {} });
  const catalog = createLazyCatalog(() => ({ ok: true, rows: ROWS }), c, () => {}, () => 0, starter.ids,
    starter.events);
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
  assert.equal(opened.ok, true, opened.detail);
  const store = opened.store;
  const redeem = { grantBpo: () => ({ ok: true, tokenId: 1, duplicate: false }),
    notifyRedeemQueue: () => ({ ok: true }) };
  const claimService = createClaimService({ store, catalog, redeem, cfg: c, now: () => 5000 });
  const codex = createCodexService({ store, catalog, claimService, cfg: c, now: () => 5000, sendOpen: () => null });
  return { codex, store };
}

module.exports = ({ test }) => {
  test("codex starter tab lists starter types at 100 percent", () => {
    const { codex, store } = setup();
    const page = codex.getCodex(CHAR, "starter", 0, "");
    assert.equal(page.ok, true, JSON.stringify(page));
    assert.deepEqual(page.rows.map((row) => [row.typeId, row.blueprintTypeId, row.state, row.pct, row.starter]),
      [[443, 1075, "READY", 100, true], [341700, 341701, "READY", 100, true]]);
    assert.equal(page.summary.starter, 2);
    assert.deepEqual([page.tab, page.hasMore, page.scans], ["starter", false, []]);
    assert.deepEqual(codex.getCodex(CHAR, "starter", 0, "shelter").rows.map((row) => row.typeId), [341700]);

    assert.equal(codex.claimFromClient(CHAR, 443).ok, true);
    assert.equal(codex.claimFromClient(CHAR, 443).ok, true);
    assert.equal(codex.getCodex(CHAR, "starter", 0, "").rows[0].state, "READY");

    const catalogRows = codex.getCodex(CHAR, "catalog", 0, "").rows;
    assert.deepEqual(catalogRows.map((row) => [row.typeId, row.starter]), [[2454, false], [443, true]]);
    const plain = catalogRows[0];
    assert.equal(rowToList(plain)[CODEX_ROW_FIELDS.indexOf("starter")], 0);
    assert.equal(rowToList(page.rows[0])[CODEX_ROW_FIELDS.indexOf("starter")], 1);
    store.close();
  });

  test("codex summary leaves stored points of starter types out of open and ready", () => {
    const { codex, store } = setup();
    const add = (productTypeId, blueprintTypeId, points) => store.addPoints(CHAR, [{ productTypeId, blueprintTypeId,
      add: points, source: "scan" }]);
    const counts = () => {
      const { open, ready, claimed, starter } = codex.getCodex(CHAR, "catalog", 0, "").summary;
      return { open, ready, claimed, starter };
    };
    add(443, 1075, 5000);
    add(341700, 341701, 10);
    assert.deepEqual(counts(), { open: 0, ready: 0, claimed: 0, starter: 2 });
    add(2454, 2455, 10);
    assert.deepEqual(counts(), { open: 1, ready: 0, claimed: 0, starter: 2 });
    add(2454, 2455, 5000);
    assert.deepEqual(counts(), { open: 0, ready: 1, claimed: 0, starter: 2 });
    store.close();
  });

  test("codex row fields keep old positions and end with starter, flow, lab, locked and blockers", () => {
    assert.deepEqual(CODEX_ROW_FIELDS.slice(0, OLD_CLIENT_FIELDS.length), OLD_CLIENT_FIELDS);
    assert.deepEqual(CODEX_ROW_FIELDS.slice(OLD_CLIENT_FIELDS.length), ["starter", "flow", "lab", "locked", "blockers"]);
  });

  test("client source has the starter tab first", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8");
    assert.match(source, /CODEX_TABS = \(\('starter', 'Starter'\), \('catalog', 'Catalog'\)/);
    assert.match(source, /CODEX_STARTER_STATE = 'Starter - claim any time'/);
    assert.match(source, /CODEX_STARTER_SENT = 'Starter blueprint sent to Redeem Items\.'/);
  });
};
