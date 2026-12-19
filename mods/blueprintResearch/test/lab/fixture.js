"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { buildRecipeGraph } = require("../../lib/core/recipes");
const { createItemAccess } = require("../../lib/adapter/itemAccess");
const { createLabService } = require("../../lib/service/labService");
const { createAnalysisService } = require("../../lib/service/analysisService");
const { createOpsCounters, createOpsRunner } = require("../../lib/service/opsRunner");
const { sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;
const STATION = 60003760;
const HANGAR = 4;
const TARGET = Object.freeze({ productTypeId: 20000, blueprintTypeId: 20001 });
const T1 = Object.freeze({ productTypeId: 19000, blueprintTypeId: 19001 });
const HOB = Object.freeze({ productTypeId: 2454, blueprintTypeId: 102454 });
const MAT_A = 30;
const MAT_B = 31;
const DATACORE = 20410;
const PART = 40;
const CHEAP = 20100;
const DEAR = 20200;
const UNPRICED = 20300;
const HIDDEN = 20400;
const EXTRA = 50;
const GROUP = 1500;

const FACTS = Object.freeze({
  [TARGET.productTypeId]: { basePrice: 1000, groupId: GROUP, published: true, name: "Lab Target" },
  [MAT_A]: { basePrice: 30, groupId: 18, published: true, name: "Mat A" },
  [MAT_B]: { basePrice: 100, groupId: GROUP, published: true, name: "Mat B" },
  [DATACORE]: { basePrice: 1, groupId: 333, published: true, name: "Datacore - Test" },
  [PART]: { basePrice: 5, groupId: 1, published: true, name: "Part" },
  [CHEAP]: { basePrice: 500, groupId: GROUP, published: true, name: "Cheap Cousin" },
  [DEAR]: { basePrice: 3000, groupId: GROUP, published: true, name: "Dear Cousin" },
  [UNPRICED]: { basePrice: 0, groupId: GROUP, published: true, name: "Unpriced" },
  [HIDDEN]: { basePrice: 100, groupId: GROUP, published: false, name: "Hidden" },
});

function typeFacts(typeId) {
  return FACTS[typeId] ? { categoryId: 4, ...FACTS[typeId] } : null;
}

function groupTypes(groupId) {
  return groupId === GROUP ? [MAT_B, TARGET.productTypeId, CHEAP, DEAR, UNPRICED, HIDDEN] : [];
}

function row(ids, materials, extra = {}) {
  return { ...ids, maxRuns: 10, bpPublished: true, copyable: true, productCategoryId: 65, activity: "manufacturing",
    reaction: false, materials, productName: `Product ${ids.productTypeId}`, blueprintName: `BP ${ids.blueprintTypeId}`,
    productGroupId: GROUP, ...extra };
}

function labRows() {
  return [
    row(TARGET, [{ typeId: MAT_A, quantity: 10 }, { typeId: MAT_B, quantity: 7 }]),
    row(T1, [{ typeId: PART, quantity: 1 }], { productGroupId: 1, inventions: [{ blueprintTypeId: TARGET.blueprintTypeId,
      materials: [{ typeId: DATACORE, quantity: 2 }, { typeId: PART, quantity: 1 }] }] }),
    row(HOB, [{ typeId: PART, quantity: 3 }], { productCategoryId: 18, productGroupId: 100 }),
  ];
}

function labWorld(settings = {}) {
  const c = cfg({ log: true, rpcMinIntervalMs: 0, ...settings });
  const rows = labRows();
  const catalog = buildCatalog(rows, c);
  const graph = buildRecipeGraph(rows, catalog, typeFacts, c);
  return { cfg: c, rows, catalog, graph };
}

function fakeGame() {
  const items = new Map();
  const receipts = new Set();
  const transfers = [];
  const game = { items, receipts, transfers, unclear: new Set() };
  game.put = (itemID, fields) => items.set(itemID, { itemID, ownerID: CHAR, locationID: STATION, flagID: HANGAR,
    stacksize: 1, singleton: 0, categoryID: 4, itemName: "", ...fields });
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
      transfers.push({ key: command.idempotencyKey, quantity: command.items.quantity });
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
  game.characterState = { syncInventoryItemForSession: () => {} };
  return game;
}

function labSetup(settings = {}, overrides = {}) {
  const world = labWorld(settings);
  const clock = { at: 86400000 * 20 + 5000 };
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => clock.at });
  assert.equal(opened.ok, true, opened.detail);
  const store = opened.store;
  const game = fakeGame();
  const items = createItemAccess({ loadStore: () => game.itemStore, loadCustody: () => game.custody,
    loadCharacterState: () => game.characterState });
  const lines = [];
  const grants = [];
  const flow = { afterGrant: (characterId, list, source) => grants.push({ characterId, list, source }) };
  const log = { log: (line) => lines.push(line) };
  const counters = { analysis: createOpsCounters(), lab: createOpsCounters() };
  const runner = createOpsRunner({ store, items, cfg: world.cfg, now: () => clock.at, log, flow,
    countersOf: (mode) => counters[mode] });
  let next = 0;
  const lab = createLabService({ store, catalog: world.catalog, cfg: world.cfg, items, now: () => clock.at, log,
    counters: counters.lab, runner, recipes: () => world.graph, typeFacts, groupTypes, overrides,
    quoteId: (char) => `${char}:lab${(next += 1)}`, delivery: null, sendOpen: () => ({ ok: true }) });
  const analysis = createAnalysisService({ store, catalog: world.catalog, cfg: world.cfg, items, now: () => clock.at,
    log, counters: counters.analysis, runner, delivery: null, sendOpen: () => ({ ok: true }) });
  const session = { characterID: CHAR, stationid: STATION };
  return { ...world, store, game, items, lab, analysis, runner, clock, lines, grants, counters, session };
}

module.exports = { CHAR, STATION, TARGET, T1, HOB, MAT_A, MAT_B, DATACORE, PART, CHEAP, DEAR, UNPRICED, HIDDEN, EXTRA,
  GROUP, typeFacts, groupTypes, labWorld, labSetup };
