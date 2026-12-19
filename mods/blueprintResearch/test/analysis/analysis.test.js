"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { targetPoints } = require("../../lib/core/research");
const { createItemAccess } = require("../../lib/adapter/itemAccess");
const { rowsFromGame } = require("../../lib/adapter/catalogSource");
const { createAnalysisService, CUSTODY_KEY_PREFIX, LINE_FIELDS } = require("../../lib/service/analysisService");
const { createBlueprintResearchServiceClass, SERVICE_NAME } = require("../../lib/adapter/clientService");
const { createClientDelivery, VARIANT_NO_ANALYSIS } = require("../../lib/adapter/clientDelivery");
const { createChatCommands, TEXT } = require("../../lib/service/chatCommands");
const { createRuntime } = require("../../lib/runtime");
const { applyClientSettings, buildClientPayloads, noPointsWrapped } = require("../../loader");
const { sqliteDatabase, cfg, tempDir, removeDir } = require("../helpers");

const CHAR = 90000001;
const OTHER = 90000002;
const STATION = 60003760;
const HANGAR = 4;
const HOB = 2454;
const RIFTER = 587;
const CLIENT_SOURCE = path.join(__dirname, "..", "..", "client", "blueprintResearch.py");

const AMMO = 178;
const NO_PRODUCTS = 179;

function catalogRow(productTypeId, name, categoryId = 7, outputPerRun = 1) {
  return { blueprintTypeId: productTypeId + 100000, productTypeId, maxRuns: 10, bpPublished: true, copyable: true,
    productCategoryId: categoryId, productName: name, blueprintName: `${name} Blueprint`, outputPerRun };
}

function fakeGame() {
  const items = new Map();
  const receipts = new Set();
  const transfers = [];
  const synced = [];
  const game = { items, receipts, transfers, synced, failNext: null, unclear: new Set() };
  game.characterState = { syncInventoryItemForSession: (sess, item, previous) => synced.push({ sess, item, previous }) };
  game.put = (itemID, fields) => items.set(itemID, { itemID, ownerID: CHAR, locationID: STATION, flagID: HANGAR,
    stacksize: 1, singleton: 0, categoryID: 18, itemName: "", ...fields });
  game.itemStore = {
    ITEM_FLAGS: { HANGAR },
    findItemById: (id) => (items.has(id) ? { ...items.get(id) } : null),
    listContainerItems: (owner, location, flag) => [...items.values()]
      .filter((it) => (owner === null || it.ownerID === owner) && it.locationID === location
        && (flag === null || it.flagID === flag))
      .map((it) => ({ ...it })),
    buildRemovedItemNotificationState: (previous) => ({ ...previous, locationID: 6, removed: true }),
  };
  game.custody = {
    CUSTODY_REASON: { INDUSTRY_MATERIAL_COMMIT: "industry-material-commit" },
    custodyRef: { ownerLocation: (owner, location, flag) => ({ owner, location, flag }), void: () => ({ void: true }) },
    transfer(command) {
      transfers.push(command.idempotencyKey);
      if (game.failNext) {
        const fail = game.failNext;
        game.failNext = null;
        if (fail === "throw") throw new Error("custody broke");
        return fail;
      }
      if (receipts.has(command.idempotencyKey)) return { success: true, duplicate: true };
      const held = items.get(command.items.itemID);
      if (!held) return { success: false, errorMsg: "ITEM_NOT_FOUND" };
      const previousData = { ...held };
      let change;
      if (held.stacksize > command.items.quantity) {
        held.stacksize -= command.items.quantity;
        change = { removed: false, previousData, item: { ...held } };
      } else {
        items.delete(command.items.itemID);
        change = { removed: true, previousData, item: null };
      }
      receipts.add(command.idempotencyKey);
      return { success: true, duplicate: false, data: { changes: [change] } };
    },
    getCommittedReceipt: (key) => (game.unclear.has(key)
      ? { success: false, ambiguous: true, errorMsg: "RECEIPT_UNCLEAR" }
      : { success: true, committed: receipts.has(key) }),
  };
  return game;
}

function setup(settings = {}, sharedStore = null, sharedGame = null) {
  const clock = { at: 9000000 };
  let store = sharedStore;
  if (!store) {
    const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => clock.at });
    assert.equal(opened.ok, true, opened.detail);
    store = opened.store;
  }
  const c = cfg({ log: true, ...settings });
  const catalog = buildCatalog([catalogRow(RIFTER, "Rifter", 6), catalogRow(HOB, "Hobgoblin I"),
    catalogRow(AMMO, "EMP S", 8, 100), catalogRow(NO_PRODUCTS, "Odd Charge", 8, 0)], c);
  const game = sharedGame || fakeGame();
  const items = createItemAccess({ loadStore: () => game.itemStore, loadCustody: () => game.custody,
    loadCharacterState: () => game.characterState });
  const lines = [];
  let next = 0;
  const service = createAnalysisService({ store, catalog, cfg: c, items, now: () => clock.at,
    log: { log: (line) => lines.push(line) }, quoteId: (char) => `${char}:q${(next += 1)}`,
    delivery: null, sendOpen: () => ({ ok: true }) });
  return { store, catalog, cfg: c, game, items, service, clock, lines };
}

class FakeBaseService {
  constructor(name) {
    this.name = name;
  }
}

function blueprintDefinition(productTypeId) {
  return { blueprintTypeID: productTypeId + 100000, productTypeID: productTypeId, maxProductionLimit: 300,
    activities: { manufacturing: { products: [{ typeID: productTypeId, quantity: 1 }] } } };
}

function runtimeAdapter(noPointsState) {
  const modules = {
    "services/industry/industryStaticData": { listBlueprintDefinitions: () => [blueprintDefinition(HOB)] },
    "services/inventory/itemTypeRegistry": { resolveItemByTypeID: (typeID) => ({ typeID, published: true,
      categoryID: 7, name: `type ${typeID}` }) },
    "services/inventory/blueprintRewardState": { isBlueprintCopyRewardType: () => true },
    "services/baseService": FakeBaseService,
  };
  return {
    runProbe: () => ({ passed: true, problems: [], pillars: { core: "ok", claim: "drift", discovery: "drift",
      market: "drift", noPoints: noPointsState, client: "ok", analysis: "ok" } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (modules[relPath] ? { ok: true, exports: modules[relPath] }
      : { ok: false, reason: "not_in_game_modules" }),
  };
}

function startAnalysisRuntime(options) {
  const root = tempDir("analysis-runtime");
  const game = fakeGame();
  game.put(501, { typeID: HOB });
  const source = fs.readFileSync(CLIENT_SOURCE, "utf8");
  const built = buildClientPayloads(source, cfg());
  const delivery = createClientDelivery({ encoded: built.payload.encoded,
    variants: { [VARIANT_NO_ANALYSIS]: built.limited.encoded } });
  const services = new Map();
  const world = { serviceManager: { register: (s) => services.set(s.name, s), lookup: (n) => services.get(n) } };
  const lines = [];
  const runtime = createRuntime({
    settings: cfg({ discoveryEnabled: false, claimEnabled: false, marketFilterEnabled: false,
      noPointsEnabled: options.noPointsEnabled }),
    dataDir: root,
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} },
    resolveDriver: () => ({ ok: true, Database: sqliteDatabase() }),
    now: () => 9000000,
    bootId: "boot-analysis",
    clientDelivery: { delivery, hook: { ok: true } },
    itemAccess: createItemAccess({ loadStore: () => game.itemStore, loadCustody: () => game.custody }),
    noPointsWrapped: () => options.wrapped,
  });
  runtime.start(runtimeAdapter(options.noPointsState || "ok"), world);
  const login = Buffer.from([0x74, 4, 0, 0, 0, 0x62, 0x61, 0x73, 0x65]);
  const shipped = delivery.compose(login, 77).toString("ascii");
  return { root, runtime, lines, built, shipped, service: services.get(SERVICE_NAME) };
}

function reasonOf(wire) {
  const entry = wire && wire.entries ? wire.entries.find(([key]) => key === "reason") : null;
  return entry ? entry[1] : null;
}

function session(extra = {}) {
  return { characterID: CHAR, stationid: STATION, ...extra };
}

function step(env) {
  env.clock.at += env.cfg.rpcMinIntervalMs + 1;
}

module.exports = ({ test }) => {
  test("analysis quote counts no-points stock", () => {
    const env = setup();
    const entry = env.catalog.byProduct(HOB);
    assert.equal(env.store.addNoPoints({ eventKey: "buy-1", characterId: CHAR, productTypeId: HOB, quantity: 3,
      source: "market" }).ok, true);
    env.game.put(501, { typeID: HOB, stacksize: 2 });
    env.game.put(502, { typeID: HOB, stacksize: 4 });
    const quoted = env.service.quote(session(), [501, 502]);
    assert.equal(quoted.ok, true, quoted.reason);
    const [first, second] = quoted.lines;
    assert.deepEqual([first.ok, first.noPointsUsed, first.gain], [true, 2, 0]);
    assert.deepEqual([second.ok, second.noPointsUsed, second.gain], [true, 1, 3 * env.cfg.analysisPoints]);
    assert.equal(second.pointsBefore, 0);
    assert.equal(second.pointsAfter, Math.min(targetPoints(entry, env.cfg), 3 * env.cfg.analysisPoints));
    assert.equal(second.threshold, targetPoints(entry, env.cfg));

    step(env);
    const wire = env.service.rpcQuote(session(), [501, 502]);
    assert.equal(wire.total, 3 * env.cfg.analysisPoints);
    assert.deepEqual(wire.fields, LINE_FIELDS);
    assert.equal(wire.lines.length, 2);
  });

  test("analysis quote refuses bad items", () => {
    const off = setup({ analysisEnabled: false });
    assert.equal(off.service.quote(session(), [1]).reason, "DISABLED");
    assert.equal(off.service.open(session()).reason, "DISABLED");

    const env = setup();
    assert.equal(env.service.quote(session({ stationid: undefined }), [1]).reason, "NOT_DOCKED");
    assert.equal(env.service.quote({ stationid: STATION }, [1]).reason, "NO_CHARACTER");
    assert.equal(env.service.quote(session(), "x").reason, "BAD_INPUT");
    step(env);
    assert.equal(env.service.quote(session(), [1]).ok, true);
    assert.equal(env.service.quote(session(), [1]).reason, "RATE_LIMITED");
    step(env);
    const many = Array.from({ length: env.cfg.analysisMaxItems + 1 }, (_, i) => i + 1);
    assert.equal(env.service.quote(session(), many).reason, "TOO_MANY");

    env.game.put(601, { typeID: HOB, ownerID: OTHER });
    env.game.put(602, { typeID: HOB, flagID: 5 });
    env.game.put(603, { typeID: HOB + 100000, categoryID: 9 });
    env.game.put(604, { typeID: RIFTER, singleton: 1, categoryID: 6 });
    env.game.put(605, { typeID: HOB });
    env.game.put(606, { typeID: 3001 });
    env.game.put(607, { typeID: HOB, locationID: 605 });
    env.game.put(608, { typeID: HOB, locationID: STATION + 1 });
    step(env);
    const quoted = env.service.quote(session(), [601, 602, 603, 604, 605, 606, 699, 608]);
    assert.equal(quoted.ok, true);
    assert.deepEqual(quoted.lines.map((l) => [l.itemId, l.ok, l.reason || null]), [
      [601, false, "NOT_IN_HANGAR"], [602, false, "NOT_IN_HANGAR"], [603, false, "NOT_ANALYZABLE"],
      [604, false, "NOT_ANALYZABLE"], [605, false, "NOT_ANALYZABLE"], [606, false, "NOT_IN_CATALOG"],
      [699, false, "NOT_FOUND"], [608, false, "NOT_IN_HANGAR"]]);
    step(env);
    assert.equal(env.service.analyze(session(), quoted.quoteId).reason, "EMPTY");
    assert.deepEqual(env.game.transfers, []);

    const done = env.store.insertAnalysisOps([{ opKey: "seed:1", quoteId: "seed", characterId: CHAR, itemId: 1,
      typeId: HOB, blueprintTypeId: HOB + 100000, quantity: 1, gain: 1, noPointsUsed: 0, custodyKey: "k" }]);
    assert.equal(done.ok, true);
    assert.equal(env.store.finishAnalysisOp("seed:1").ok, true);
    assert.equal(env.store.markClaimed(CHAR, HOB, { tokenId: 5 }).ok, true);
    env.game.items.delete(605);
    env.game.put(609, { typeID: HOB });
    step(env);
    assert.equal(env.service.quote(session(), [609]).lines[0].reason, "ALREADY_COMPLETE");

    const commands = createChatCommands({ claimService: null, catalog: null, cfg: env.cfg,
      analysis: () => ({ ok: false, reason: "DISABLED" }) });
    assert.equal(commands.handle(session(), "!bpr analyze"), TEXT.analysisOff);
    const opened = createChatCommands({ claimService: null, catalog: null, cfg: env.cfg,
      analysis: () => ({ ok: true }) });
    assert.equal(opened.handle(session(), "!bpr analyze"), TEXT.analysisOpened);

    const source = fs.readFileSync(CLIENT_SOURCE, "utf8");
    assert.match(source, /^ {4}ANALYSIS_MENU = True\r?$/m);
    assert.match(applyClientSettings(source, { analysisEnabled: false }), /^ {4}ANALYSIS_MENU = False\r?$/m);
    assert.equal(applyClientSettings(source, { analysisEnabled: true }), source);
    assert.equal(applyClientSettings("a\r\nANALYSIS_MENU = True\r\nb", {}), "a\r\nANALYSIS_MENU = False\r\nb");
  });

  test("analysis points count per production run", () => {
    const env = setup();
    env.game.put(1001, { typeID: AMMO, stacksize: 100, categoryID: 8 });
    env.game.put(1002, { typeID: AMMO, stacksize: 1000, categoryID: 8 });
    env.game.put(1003, { typeID: AMMO, stacksize: 50, categoryID: 8 });
    env.game.put(1004, { typeID: AMMO, stacksize: 5, categoryID: 8 });
    env.game.put(1005, { typeID: HOB, stacksize: 3 });
    const quoted = env.service.quote(session(), [1001, 1002, 1003, 1004, 1005]);
    assert.equal(quoted.ok, true, quoted.reason);
    assert.deepEqual(quoted.lines.map((l) => [l.itemId, l.ok, l.gain, l.reason || null]), [
      [1001, true, 10, null], [1002, true, 100, null], [1003, true, 5, null], [1004, false, 0, "BELOW_ONE_RUN"],
      [1005, true, 3 * env.cfg.analysisPoints, null]]);

    const result = env.service.analyze(session(), quoted.quoteId);
    assert.deepEqual([result.done, result.points], [4, 115 + 3 * env.cfg.analysisPoints]);
    assert.equal(env.game.items.has(1004), true);
    assert.equal(env.game.transfers.some((key) => key.endsWith(":1004")), false);
    assert.equal(env.store.getProgress(CHAR, AMMO).points, 115);

    step(env);
    env.game.put(1006, { typeID: AMMO, stacksize: 105, categoryID: 8 });
    assert.equal(env.store.addNoPoints({ eventKey: "build-1", characterId: CHAR, productTypeId: AMMO, quantity: 100,
      source: "industry" }).ok, true);
    const stocked = env.service.quote(session(), [1006]).lines[0];
    assert.deepEqual([stocked.ok, stocked.noPointsUsed, stocked.gain], [true, 100, 0]);

    const perUnit = setup({ analysisPointsPerRun: false });
    perUnit.game.put(1101, { typeID: AMMO, stacksize: 5, categoryID: 8 });
    perUnit.game.put(1102, { typeID: NO_PRODUCTS, stacksize: 5, categoryID: 8 });
    const plain = perUnit.service.quote(session(), [1101, 1102]);
    assert.deepEqual(plain.lines.map((l) => [l.ok, l.gain]), [[true, 50], [true, 50]]);
    const single = setup();
    single.game.put(1201, { typeID: NO_PRODUCTS, stacksize: 5, categoryID: 8 });
    assert.deepEqual(single.service.quote(session(), [1201]).lines.map((l) => [l.ok, l.gain]), [[true, 50]]);
    const rows = rowsFromGame({ listBlueprintDefinitions: () => [{ blueprintTypeID: 1179, productTypeID: NO_PRODUCTS,
      activities: {} }], resolveItemByTypeID: (typeID) => ({ typeID, name: "x", categoryID: 8 }),
      isBlueprintCopyRewardType: () => true });
    assert.equal(rows[0].outputPerRun, 1);
  });

  test("analysis destroys item once", () => {
    const env = setup();
    assert.equal(env.store.addNoPoints({ eventKey: "buy-1", characterId: CHAR, productTypeId: HOB, quantity: 1,
      source: "market" }).ok, true);
    env.game.put(701, { typeID: HOB, stacksize: 3 });
    const quoted = env.service.quote(session(), [701]);
    const gain = quoted.lines[0].gain;
    assert.equal(gain, 2 * env.cfg.analysisPoints);

    const result = env.service.analyze(session(), quoted.quoteId);
    assert.deepEqual(result, { ok: true, done: 1, aborted: 0, pending: 0, points: gain });
    assert.equal(env.game.items.has(701), false);
    assert.deepEqual(env.game.transfers, [`${CUSTODY_KEY_PREFIX}${quoted.quoteId}:701`]);
    const row = env.store.getProgress(CHAR, HOB);
    assert.deepEqual([row.points, row.pointsAnalysis], [gain, gain]);
    assert.equal(env.store.getNoPoints(CHAR, HOB).stock, 0);
    assert.equal(env.store.getAnalysisOp(`${quoted.quoteId}:701`).state, "DONE");
    assert.ok(env.lines.some((line) => line.startsWith(`analysis character=${CHAR} quote=${quoted.quoteId} done=1`)));

    assert.equal(env.service.analyze(session(), quoted.quoteId).reason, "QUOTE_USED");
    const restarted = setup({}, env.store, env.game);
    assert.equal(restarted.service.analyze(session(), quoted.quoteId).reason, "QUOTE_USED");
    assert.equal(restarted.service.analyze(session(), "nope").reason, "QUOTE_UNKNOWN");
    assert.equal(env.game.transfers.length, 1);
    assert.equal(env.store.getProgress(CHAR, HOB).points, gain);

    env.game.put(702, { typeID: HOB, stacksize: 2 });
    step(env);
    const stale = env.service.quote(session(), [702]);
    env.game.items.get(702).stacksize = 1;
    assert.equal(env.service.analyze(session(), stale.quoteId).reason, "QUOTE_STALE");
    step(env);
    const moved = env.service.quote(session(), [702]);
    assert.equal(env.service.analyze(session({ stationid: STATION + 1 }), moved.quoteId).reason, "QUOTE_STALE");
    step(env);
    const late = env.service.quote(session(), [702]);
    env.clock.at += env.cfg.analysisQuoteTtlMs + 1;
    assert.equal(env.service.analyze(session(), late.quoteId).reason, "QUOTE_EXPIRED");
    assert.equal(env.game.transfers.length, 1);

    step(env);
    const lost = env.service.quote(session(), [702]);
    env.game.failNext = "throw";
    assert.deepEqual(env.service.analyze(session(), lost.quoteId),
      { ok: true, done: 0, aborted: 0, pending: 1, points: 0 });
    assert.equal(env.store.getAnalysisOp(`${lost.quoteId}:702`).state, "PENDING");

    step(env);
    const refused = env.service.quote(session(), [702]);
    env.game.failNext = { success: false, errorMsg: "ITEM_LOCKED" };
    assert.deepEqual(env.service.analyze(session(), refused.quoteId),
      { ok: true, done: 0, aborted: 1, pending: 0, points: 0 });
    const aborted = env.store.getAnalysisOp(`${refused.quoteId}:702`);
    assert.deepEqual([aborted.state, aborted.abortReason], ["ABORTED", "ITEM_LOCKED"]);
    assert.equal(env.game.items.has(702), true);

    const ServiceClass = createBlueprintResearchServiceClass(class { constructor(name) { this.name = name; } },
      { report: () => ({ ok: true }), analyze: () => { throw new Error("boom"); } });
    const wired = new ServiceClass();
    assert.equal(typeof wired.Handle_Analyze, "function");
    assert.equal(typeof wired.Handle_QuoteAnalysis, "function");
    assert.equal(typeof wired.Handle_GetAnalysisItems, "function");
  });

  test("analysis tells the client which items are gone", () => {
    const env = setup();
    env.game.put(801, { typeID: HOB, stacksize: 1 });
    env.game.put(802, { typeID: HOB, stacksize: 1 });
    const quoted = env.service.quote(session(), [801, 802]);
    const who = session();
    assert.equal(env.service.analyze(who, quoted.quoteId).done, 2);
    assert.deepEqual(env.game.synced.map((entry) => [entry.sess, entry.item.itemID, entry.item.locationID,
      entry.previous.locationID]), [[who, 801, 6, STATION], [who, 802, 6, STATION]]);

    const vendorShaped = env.items.syncToSession(who, [
      { removed: true, previousData: { itemID: 811, locationID: STATION }, item: { itemID: 811, locationID: 6 } },
      { removed: false, previousData: { itemID: 812, stacksize: 2 }, item: { itemID: 812, stacksize: 1 } }]);
    assert.deepEqual(vendorShaped, { ok: true, sent: 2 });
    assert.deepEqual(env.game.synced.slice(-2).map((entry) => [entry.item.itemID, entry.item.locationID,
      entry.item.stacksize]), [[811, 6, undefined], [812, undefined, 1]]);

    env.game.characterState = null;
    env.game.put(803, { typeID: HOB, stacksize: 1 });
    step(env);
    const later = env.service.quote(session(), [803]);
    assert.equal(env.service.analyze(session(), later.quoteId).done, 1);
    assert.equal(env.game.items.has(803), false);
    assert.ok(env.lines.some((line) => line.includes("analysis client sync failed reason=SYNC_UNAVAILABLE")));
  });

  test("analysis needs active no-points counter", () => {
    const cases = [
      { name: "config off", options: { noPointsEnabled: false, wrapped: false }, pillar: "off" },
      { name: "wrap missing", options: { noPointsEnabled: true, wrapped: false }, pillar: "drift" },
      { name: "probe drift", options: { noPointsEnabled: true, wrapped: true, noPointsState: "drift" },
        pillar: "drift" },
    ];
    for (const entry of cases) {
      const env = startAnalysisRuntime(entry.options);
      try {
        assert.equal(env.runtime.pillars.noPoints, entry.pillar, entry.name);
        assert.equal(env.runtime.pillars.analysis, "drift", entry.name);
        assert.equal(env.runtime.analysis, null, entry.name);
        assert.ok(env.lines.includes(`analysis off - noPoints=${entry.pillar}, bought and built items would count`),
          `${entry.name}\n${env.lines.join("\n")}`);
        assert.ok(env.lines.some((line) => line.includes(" analysis=drift ")), entry.name);
        assert.equal(env.runtime.pillars.client, "on", entry.name);
        assert.equal(reasonOf(env.service.Handle_QuoteAnalysis([[501]], session())), "DISABLED", entry.name);
        assert.equal(reasonOf(env.service.Handle_Analyze(["q"], session())), "DISABLED", entry.name);
        assert.equal(reasonOf(env.service.Handle_GetAnalysisItems([0], session())), "DISABLED", entry.name);
        assert.ok(env.shipped.includes(env.built.limited.encoded), entry.name);
        assert.equal(env.shipped.includes(env.built.payload.encoded), false, entry.name);
      } finally {
        env.runtime.stop();
        removeDir(env.root);
      }
    }

    const on = startAnalysisRuntime({ noPointsEnabled: true, wrapped: true });
    try {
      assert.deepEqual([on.runtime.pillars.noPoints, on.runtime.pillars.analysis], ["on", "on"]);
      const quoted = on.service.Handle_QuoteAnalysis([[501]], session());
      assert.equal(reasonOf(quoted), null, JSON.stringify(quoted));
      assert.ok(on.shipped.includes(on.built.payload.encoded));
      assert.equal(on.shipped.includes(on.built.limited.encoded), false);
    } finally {
      on.runtime.stop();
      removeDir(on.root);
    }

    const source = fs.readFileSync(CLIENT_SOURCE, "utf8");
    const both = buildClientPayloads(source, cfg());
    assert.notEqual(both.payload.encoded, both.limited.encoded);
    const offOnly = buildClientPayloads(source, cfg({ analysisEnabled: false }));
    assert.equal(offOnly.payload, offOnly.limited);
    assert.equal(offOnly.payload.encoded, both.limited.encoded);

    const ctx = (seedCustody, industryRuntime) => ({ state: { noPointsWraps: { seedCustody, industryRuntime } } });
    assert.equal(noPointsWrapped(ctx(true, true)), true);
    assert.equal(noPointsWrapped(ctx(true, false)), false);
    assert.equal(noPointsWrapped(ctx(null, true)), false);
    assert.equal(noPointsWrapped(ctx(null, null)), false);
  });

  test("analysis recovery reaches ops behind ambiguous ones", () => {
    const env = setup({ analysisRecoverMax: 1 });
    const op = (n, itemId) => ({ opKey: `h:${n}`, quoteId: "h", characterId: CHAR, itemId, typeId: HOB,
      blueprintTypeId: HOB + 100000, quantity: 1, gain: 4, noPointsUsed: 0, custodyKey: `${CUSTODY_KEY_PREFIX}h:${n}` });
    assert.equal(env.store.insertAnalysisOps([op(1, 901)]).ok, true);
    env.clock.at += 1;
    assert.equal(env.store.insertAnalysisOps([op(2, 902)]).ok, true);
    env.game.unclear.add(`${CUSTODY_KEY_PREFIX}h:1`);
    env.game.receipts.add(`${CUSTODY_KEY_PREFIX}h:2`);

    assert.deepEqual(env.service.recoverAtStart(), { ok: true, done: 0, aborted: 0, ambiguous: 1 });
    assert.equal(env.store.getAnalysisOp("h:1").state, "PENDING");
    assert.deepEqual(env.service.recoverAtStart(), { ok: true, done: 1, aborted: 0, ambiguous: 0 });
    assert.equal(env.store.getAnalysisOp("h:2").state, "DONE");
    assert.equal(env.store.getProgress(CHAR, HOB).points, 4);
    assert.deepEqual(env.service.recoverAtStart(), { ok: true, done: 0, aborted: 0, ambiguous: 1 });
  });

  test("analysis recovers pending ops", () => {
    const env = setup();
    env.game.put(801, { typeID: HOB, stacksize: 2 });
    env.game.put(803, { typeID: HOB, stacksize: 1 });
    const op = (n, itemId, quantity) => ({ opKey: `r:${n}`, quoteId: "r", characterId: CHAR, itemId, typeId: HOB,
      blueprintTypeId: HOB + 100000, quantity, gain: 5, noPointsUsed: 0, custodyKey: `${CUSTODY_KEY_PREFIX}r:${n}` });
    assert.equal(env.store.insertAnalysisOps([op(1, 800, 1), op(2, 801, 2), op(3, 802, 1), op(4, 803, 1)]).ok, true);
    env.game.receipts.add(`${CUSTODY_KEY_PREFIX}r:1`);
    env.game.unclear.add(`${CUSTODY_KEY_PREFIX}r:4`);

    assert.deepEqual(env.service.recoverAtStart(), { ok: true, done: 1, aborted: 1, ambiguous: 2 });
    assert.equal(env.store.getAnalysisOp("r:1").state, "DONE");
    const notDestroyed = env.store.getAnalysisOp("r:2");
    assert.deepEqual([notDestroyed.state, notDestroyed.abortReason], ["ABORTED", "NOT_DESTROYED"]);
    assert.equal(env.store.getAnalysisOp("r:3").state, "PENDING");
    assert.equal(env.store.getAnalysisOp("r:4").state, "PENDING");
    assert.equal(env.store.getProgress(CHAR, HOB).points, 5);
    assert.equal(env.service.counters.ambiguous, 2);
    assert.ok(env.lines.includes("analysis recovery done=1 aborted=1 ambiguous=2 first=r:3"));

    assert.deepEqual(env.service.recoverAtStart(), { ok: true, done: 0, aborted: 0, ambiguous: 2 });
    env.game.receipts.add(`${CUSTODY_KEY_PREFIX}r:3`);
    env.game.unclear.clear();
    assert.deepEqual(env.service.recoverAtStart(), { ok: true, done: 1, aborted: 1, ambiguous: 0 });
    assert.equal(env.store.getProgress(CHAR, HOB).points, 10);
    assert.deepEqual(env.game.transfers, []);
  });
};
