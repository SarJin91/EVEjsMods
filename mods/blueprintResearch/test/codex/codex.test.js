"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { createScanRegistry } = require("../../lib/core/scanRegistry");
const { CODEX_ROW_FIELDS, rowToList } = require("../../lib/core/codexView");
const { createRedeem } = require("../../lib/adapter/redeem");
const { createClaimService } = require("../../lib/service/claimService");
const { createCodexService } = require("../../lib/service/codexService");
const research = require("../../lib/core/research");
const { createClientDelivery, buildPayload } = require("../../lib/adapter/clientDelivery");
const { createBlueprintResearchServiceClass, sendOpen, WIRE_LIMITS } = require("../../lib/adapter/clientService");
const { createChatCommands, TEXT } = require("../../lib/service/chatCommands");
const { sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;
const OTHER = 90000002;
const LOGIN = Buffer.from([0x74, 4, 0, 0, 0, 0x62, 0x61, 0x73, 0x65]);

class FakeBaseService {
  constructor(name) {
    this.name = name;
  }
}

function catalogRow(productTypeId, name, categoryId = 7) {
  return { blueprintTypeId: productTypeId + 100000, productTypeId, maxRuns: 10, bpPublished: true, copyable: true,
    productCategoryId: categoryId, productName: name, blueprintName: `${name} Blueprint` };
}

function fakeGrantOnce() {
  const receipts = new Map();
  let next = 700000000;
  return (characterID, reward) => {
    const prior = receipts.get(reward.receiptKey);
    if (prior) return { accountID: 1, tokenID: prior, duplicate: true };
    next += 1;
    receipts.set(reward.receiptKey, next);
    return { accountID: 1, tokenID: next, duplicate: false };
  };
}

function setup(settings = {}, rows = null) {
  const clock = { at: 5000000 };
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => clock.at });
  assert.equal(opened.ok, true, opened.detail);
  const store = opened.store;
  const c = cfg(settings);
  const catalog = buildCatalog(rows || [catalogRow(587, "Rifter", 6), catalogRow(2454, "Hobgoblin I"),
    catalogRow(3001, "Small Rifter Debris"), catalogRow(400, "Afterburner I"), catalogRow(401, "Zephyr Probe")], c);
  const claimService = createClaimService({ store, catalog, redeem: createRedeem({ loadGrantOnce: fakeGrantOnce }),
    cfg: c, now: () => clock.at });
  const registry = createScanRegistry({ now: () => clock.at, ttlMs: c.scanMemoryMs, maxEntries: c.maxScanEntries });
  const delivery = createClientDelivery({ encoded: buildPayload("x = 1", 1000).encoded });
  const lines = [];
  const codex = createCodexService({ store, catalog, claimService, cfg: c, now: () => clock.at,
    log: { log: (line) => lines.push(line) }, scans: () => registry, typeName: (id) => `Hull ${id}`, delivery,
    sendOpen });
  return { store, catalog, codex, registry, clock, cfg: c, lines, delivery };
}

function serviceOf(codex) {
  const ServiceClass = createBlueprintResearchServiceClass(FakeBaseService,
    { report: () => ({ ok: true }), getCodex: codex.rpcGetCodex, claim: codex.rpcClaim });
  return new ServiceClass();
}

function entriesOf(wire) {
  return new Map(wire.entries);
}

function wireViolations(value, depth = 0, out = []) {
  if (typeof value === "string" && Buffer.byteLength(value, "utf8") > WIRE_LIMITS.maxStringBytes) {
    out.push(`string ${Buffer.byteLength(value, "utf8")} B`);
  }
  if (Array.isArray(value)) {
    if (value.length > WIRE_LIMITS.maxItems) out.push(`list ${value.length}`);
    for (const item of value) wireViolations(item, depth + 1, out);
  } else if (value && value.type === "dict") {
    if (value.entries.length > WIRE_LIMITS.maxItems) out.push(`dict ${value.entries.length}`);
    for (const [key, item] of value.entries) {
      wireViolations(key, depth + 1, out);
      wireViolations(item, depth + 1, out);
    }
  } else if (value !== null && typeof value === "object") {
    out.push("unexpected object");
  }
  if (depth > WIRE_LIMITS.maxDepth) out.push(`depth ${depth}`);
  return out;
}

module.exports = ({ test }) => {
  test("codex pages the catalog", () => {
    const rows = Array.from({ length: 45 }, (_v, i) => catalogRow(1000 + i, `Item ${String(44 - i).padStart(2, "0")}`));
    rows.push(catalogRow(587, "Rifter", 6), catalogRow(588, "Rifter Navy Issue", 6), catalogRow(589, "Breacher", 6));
    const { codex, store } = setup({}, rows);
    const first = codex.getCodex(CHAR, "catalog", 0, "");
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.rows.length, 40);
    assert.equal(first.hasMore, true);
    assert.equal(first.rows[0].name, "Breacher");
    assert.equal(first.rows[1].name, "Item 00");
    const names = first.rows.map((row) => row.name.toLowerCase());
    assert.deepEqual(names, [...names].sort());
    const second = codex.getCodex(CHAR, "catalog", 1, "");
    assert.equal(second.rows.length, 8);
    assert.equal(second.hasMore, false);
    assert.equal(second.rows[second.rows.length - 1].name, "Rifter Navy Issue");

    store.addPoints(CHAR, [{ productTypeId: 588, blueprintTypeId: 100588, add: 600, source: "scan" }]);
    const filtered = codex.getCodex(CHAR, "catalog", 0, "  RIFTER ");
    assert.deepEqual(filtered.rows.map((row) => row.typeId), [587, 588]);
    assert.equal(filtered.hasMore, false);
    assert.equal(filtered.rows[1].points, 600);
    assert.equal(filtered.rows[1].threshold, 5000);
    assert.equal(filtered.rows[1].pct, 12);
    assert.equal(filtered.rows[0].state, "UNKNOWN");

    const long = `rifter${"x".repeat(60)}`;
    assert.equal(codex.getCodex(CHAR, "catalog", 0, long).filter, long.slice(0, 48));
    assert.equal(codex.getCodex(CHAR, "catalog", 0, long).rows.length, 0);
    assert.equal(codex.getCodex(CHAR, "catalog", 0, "rifter navy issue").rows.length, 1);
    store.close();
  });

  test("codex tabs reflect progress", () => {
    const { codex, store, registry, clock } = setup();
    store.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 102454, add: 300, source: "scan" },
      { productTypeId: 400, blueprintTypeId: 100400, add: 1000, source: "scan" },
      { productTypeId: 401, blueprintTypeId: 100401, add: 1000, source: "scan" }]);
    store.recordKill({ killKey: "kill:a:1", characterId: CHAR, npcEntityId: 1, npcTypeId: 587, systemId: 1, seed: "s",
      points: [{ productTypeId: 2454, blueprintTypeId: 102454, add: 3 }],
      drop: { kind: "BPC", productTypeId: 3001, blueprintTypeId: 103001 } });
    store.addNoPoints({ eventKey: "market:1", characterId: CHAR, productTypeId: 2454, quantity: 4, source: "market" });
    store.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 102454, add: 7, source: "usage" }]);
    assert.equal(codex.claimFromClient(CHAR, 401).ok, true);

    const progress = codex.getCodex(CHAR, "progress", 0, "");
    assert.deepEqual(progress.rows.map((row) => [row.typeId, row.state]), [[400, "READY"], [2454, "OPEN"]]);
    const hob = progress.rows[1];
    for (const field of ["typeId", "blueprintTypeId", "name", "points", "threshold", "state", "sources", "bpcDrops",
      "bpcMax", "noPointsStock"]) {
      assert.ok(Object.prototype.hasOwnProperty.call(hob, field), field);
    }
    assert.deepEqual({ ...hob, sources: { ...hob.sources } }, { typeId: 2454, blueprintTypeId: 102454,
      name: "Hobgoblin I", categoryId: 7, points: 310, threshold: 1000, state: "OPEN", pct: 31,
      sources: { kills: 3, scans: 300, analysis: 0, usage: 7, flow: 0, lab: 0 }, bpcDrops: 0, bpcMax: 5, bpoDropped: 0,
      noPointsStock: 4, starter: false, locked: 0, blockers: "" });
    assert.deepEqual(progress.summary, { open: 1, ready: 1, claimed: 1, starter: 0, tree: 1, locked: 0 });
    assert.equal(rowToList(hob)[CODEX_ROW_FIELDS.indexOf("usage")], 7);

    const discovered = codex.getCodex(CHAR, "discovered", 0, "");
    assert.deepEqual(discovered.rows.map((row) => [row.typeId, row.state, row.bpcDrops]),
      [[401, "CLAIMED", 0], [3001, "OPEN", 1]]);

    registry.record(CHAR, 9001, { hullTypeId: 587, typeIds: [2454, 34, 400] });
    clock.at += 1000;
    registry.record(CHAR, 9002, { hullTypeId: 999, typeIds: [401] });
    registry.record(OTHER, 9003, { hullTypeId: 587, typeIds: [2454] });
    const scans = codex.getCodex(CHAR, "scans", 0, "");
    assert.deepEqual(scans.rows.map((row) => row.typeId), [401, 587, 2454, 400]);
    assert.deepEqual(scans.scans.map((s) => [s.shipId, s.hullName, s.first, s.count]),
      [[9002, "Hull 999", 0, 1], [9001, "Hull 587", 1, 3]]);

    const analysis = codex.getCodex(CHAR, "analysis", 0, "");
    assert.deepEqual([analysis.ok, analysis.rows.length, analysis.hasMore], [true, 0, false]);
    assert.deepEqual(codex.getCodex(OTHER, "progress", 0, "").rows, []);
    store.close();
  });

  test("summary counts ready below pointsToBpo", () => {
    const cheap = { ...catalogRow(2454, "Hobgoblin I"), materialValue: 1100 };
    const { codex, store, catalog, cfg: c } = setup({}, [cheap, catalogRow(400, "Afterburner I")]);
    assert.equal(research.targetPoints(catalog.byProduct(2454), c), 350);
    store.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 102454, add: 400, source: "scan" },
      { productTypeId: 400, blueprintTypeId: 100400, add: 400, source: "scan" }]);
    const progress = codex.getCodex(CHAR, "progress", 0, "");
    assert.deepEqual(progress.summary, { open: 1, ready: 1, claimed: 0, starter: 0, tree: 1, locked: 0 });
    store.close();
  });

  test("codex claim uses claim service", () => {
    const { codex, store, lines } = setup();
    store.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 102454, add: 1000, source: "scan" },
      { productTypeId: 400, blueprintTypeId: 100400, add: 10, source: "scan" }]);
    const sent = [];
    const session = { characterID: CHAR, sendNotification: (...args) => sent.push(args) };
    const service = serviceOf(codex);

    const claimed = entriesOf(service.Handle_Claim([2454], session));
    assert.equal(claimed.get("ok"), true, JSON.stringify([...claimed]));
    assert.equal(entriesOf(claimed.get("receipt")).get("blueprintTypeId"), 102454);
    assert.equal(store.getProgress(CHAR, 2454).claimedAtMs !== null, true);
    assert.deepEqual(sent, [["OnRedeemingQueueUpdated", "clientID", []]]);
    assert.ok(lines.some((line) => line.startsWith(`codex claim character=${CHAR} type=2454 ok blueprint=102454`)),
      lines.join("\n"));
    assert.equal(codex.getCodex(CHAR, "discovered", 0, "").rows[0].state, "CLAIMED");

    assert.deepEqual(codex.claimFromClient(CHAR, 2454), { ok: false, reason: "ALREADY_CLAIMED" });
    assert.deepEqual(codex.claimFromClient(CHAR, 400), { ok: false, reason: "NOT_READY", points: 10, target: 1000 });
    assert.deepEqual(codex.claimFromClient(CHAR, 34), { ok: false, reason: "UNKNOWN_TYPE" });
    assert.deepEqual(codex.claimFromClient(CHAR, "2454"), { ok: false, reason: "UNKNOWN_TYPE" });
    assert.deepEqual(codex.claimFromClient(0, 2454), { ok: false, reason: "NO_CHARACTER" });
    assert.equal(entriesOf(service.Handle_Claim([2454], {})).get("reason"), "NO_CHARACTER");
    assert.equal(codex.counters.claims, 1);
    store.close();
  });

  test("codex rpc refuses bad input", () => {
    const { codex, store, clock, delivery } = setup();
    const service = serviceOf(codex);
    const session = { characterID: CHAR };
    const reason = (wire) => entriesOf(wire).get("reason");

    assert.equal(entriesOf(service.Handle_GetCodex(["catalog", 0, ""], session)).get("ok"), true);
    assert.equal(reason(service.Handle_GetCodex(["catalog", 0, ""], session)), "RATE_LIMITED");
    assert.equal(reason(service.Handle_Claim([2454], session)), "NOT_READY");
    assert.equal(reason(service.Handle_Claim([2454], session)), "RATE_LIMITED");
    assert.equal(codex.counters.rateLimited, 2);
    clock.at += cfg().rpcMinIntervalMs;
    assert.equal(entriesOf(service.Handle_GetCodex([Buffer.from("progress", "latin1"), 1, null], session)).get("ok"),
      true);

    for (const [args, expected] of [
      [["market", 0, ""], "BAD_TAB"], [[null, 0, ""], "BAD_TAB"], [["catalog", -1, ""], "BAD_PAGE"],
      [["catalog", 501, ""], "BAD_PAGE"], [["catalog", "1", ""], "BAD_PAGE"], [["catalog", 0, 7], "BAD_INPUT"],
      [["catalog", 0, "x".repeat(300)], "BAD_INPUT"], [null, "BAD_TAB"],
    ]) {
      assert.equal(reason(service.Handle_GetCodex(args, session)), expected, JSON.stringify(args));
    }
    assert.equal(reason(service.Handle_GetCodex(["catalog", 0, ""], {})), "NO_CHARACTER");

    const sent = [];
    const client = { characterID: CHAR, clientID: 55, sendNotification: (...args) => sent.push(args) };
    const chat = createChatCommands({ claimService: {}, cfg: cfg(), codex: (s) => codex.open(s) });
    assert.equal(chat.handle(client, "!bpr codex"), TEXT.probeNoClient);
    delivery.setReady(true);
    delivery.compose(LOGIN, 55);
    assert.equal(chat.handle(client, "!bpr codex"), TEXT.codexOpened);
    assert.deepEqual(sent, [["OnBlueprintResearchOpen", "clientID", [{ type: "dict",
      entries: [["view", "codex"], ["pollMs", 5000], ["pageSize", 40]] }]]]);
    assert.equal(codex.counters.opens, 1);
    store.close();
  });

  test("codex page fits wire limits", () => {
    const longName = "Very Long Name ".repeat(30);
    const rows = Array.from({ length: 150 }, (_v, i) => catalogRow(1000 + i, `${longName}${i}`));
    const { codex, store, registry, clock } = setup({ codexPageSize: 100, codexScanRowsMax: 50,
      codexScanTypesMax: 64 }, rows);
    for (let ship = 0; ship < 50; ship += 1) {
      registry.record(CHAR, 5000 + ship, { hullTypeId: 1000 + ship,
        typeIds: Array.from({ length: 64 }, (_v, i) => 1000 + ((ship + i) % 150)) });
    }
    const service = serviceOf(codex);
    for (const tab of ["catalog", "scans"]) {
      clock.at += 1000;
      const wire = service.Handle_GetCodex([tab, 0, ""], { characterID: CHAR });
      const page = entriesOf(wire);
      assert.equal(page.get("ok"), true, tab);
      assert.equal(page.get("rows").length, 100, tab);
      assert.equal(page.get("hasMore"), true, tab);
      assert.equal(page.get("rows")[0].length, CODEX_ROW_FIELDS.length);
      assert.deepEqual(page.get("fields"), CODEX_ROW_FIELDS);
      assert.deepEqual(wireViolations(wire), [], tab);
    }
    store.close();
  });
};
