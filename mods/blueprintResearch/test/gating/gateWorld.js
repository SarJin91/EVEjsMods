"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { buildRecipeGraph } = require("../../lib/core/recipes");
const { planPrerequisites } = require("../../lib/core/gating");
const { createLazyCatalog, createStarterSource } = require("../../lib/runtime");
const { createGateService } = require("../../lib/service/gateService");
const { createClaimService } = require("../../lib/service/claimService");
const { sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;
const BIG = Object.freeze({ productTypeId: 22000, blueprintTypeId: 22001 });
const SMALL = Object.freeze({ productTypeId: 23000, blueprintTypeId: 23001 });
const STARTER = Object.freeze({ productTypeId: 24000, blueprintTypeId: 24001 });
const T1 = Object.freeze({ productTypeId: 26000, blueprintTypeId: 26001 });
const T2 = Object.freeze({ productTypeId: 27000, blueprintTypeId: 27001 });
const PRICES = Object.freeze({ [BIG.productTypeId]: 900, [SMALL.productTypeId]: 100 });

function row(ids, categoryId, materials = [], inventions = []) {
  return { ...ids, maxRuns: 10, bpPublished: true, copyable: true, productCategoryId: categoryId,
    activity: "manufacturing", reaction: false, materials, inventions, productName: `Product ${ids.productTypeId}`,
    blueprintName: `Blueprint ${ids.blueprintTypeId}` };
}

function rows() {
  const part = (ids) => ({ typeId: ids.productTypeId, quantity: 1 });
  return [
    row(T1, 7, [part(BIG), part(SMALL)], [{ blueprintTypeId: T2.blueprintTypeId, materials: [] }]),
    row(T2, 7, [part(BIG)]),
    row(BIG, 17),
    row(SMALL, 17),
    row(STARTER, 4),
  ];
}

function fakeRedeem() {
  const grants = [];
  return {
    grants,
    grantBpo(characterId, reward) {
      grants.push({ characterId, ...reward });
      return { ok: true, tokenId: 700000000 + grants.length, duplicate: false };
    },
    notifyRedeemQueue: () => ({ ok: true }),
  };
}

function gateWorld(overrides = {}, globalObj = {}) {
  const c = cfg({ gatingEnabled: true, starterTypeIds: [STARTER.productTypeId], ...overrides });
  const all = rows();
  const starter = createStarterSource(c, globalObj, { log() {} });
  const catalog = createLazyCatalog(() => ({ ok: true, rows: all }), c, () => {}, () => 0, starter.ids,
    starter.events);
  const built = buildCatalog(all, c);
  const graph = buildRecipeGraph(all, built, (typeId) => ({ basePrice: PRICES[typeId] || 0 }), c);
  const gate = planPrerequisites({ entries: built.sortedByName(), catalog: built, graph,
    isStarterType: (typeId) => typeId === STARTER.productTypeId, cfg: c });
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
  assert.equal(opened.ok, true, opened.detail);
  const store = opened.store;
  const gateService = createGateService({ store, catalog, cfg: c, gate: () => gate });
  const redeem = fakeRedeem();
  const claimService = createClaimService({ store, catalog, redeem, cfg: c, now: () => 5000, gate: gateService });
  const points = (ids, add) => store.addPoints(CHAR, [{ productTypeId: ids.productTypeId,
    blueprintTypeId: ids.blueprintTypeId, add, source: "scan" }]);
  return { cfg: c, catalog, graph, gate, store, gateService, redeem, claimService, points };
}

module.exports = { CHAR, BIG, SMALL, STARTER, T1, T2, rows, fakeRedeem, gateWorld };
