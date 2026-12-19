"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { SEED_WRAPPED, INDUSTRY_WRAPPED, wrapSeedDelivery,
  wrapIndustryDelivery } = require("../../lib/adapter/noPointsHooks");
const { createRuntime, STORE_FILE } = require("../../lib/runtime");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const loader = require("../../loader");
const { cfg, sqliteDatabase, tempDir, removeDir } = require("../helpers");

const CHAR = 90000001;
const INSTALLER = 90000002;
const STATION = 60003760;
const HOB = Object.freeze({ productTypeId: 2454, blueprintTypeId: 2455, outputPerRun: 1 });
const AMMO = Object.freeze({ productTypeId: 178, blueprintTypeId: 1178, outputPerRun: 100 });
const UNKNOWN_TYPE = 999;
const CUSTODY_PATH = "/srv/services/inventory/marketItemCustody";
const INDUSTRY_PATH = "/srv/services/industry/industryRuntimeState";
const PARENT = Object.freeze({ filename: "/srv/services/market/marketProxyService.js" });
const QUIET = Object.freeze({ log() {}, logError() {}, debug() {} });

function definitionOf(entry) {
  return { blueprintTypeID: entry.blueprintTypeId, productTypeID: entry.productTypeId, maxProductionLimit: 300,
    activities: { manufacturing: { products: [{ typeID: entry.productTypeId, quantity: entry.outputPerRun }] } } };
}

function fakeAdapter(noPointsState = "ok") {
  const modules = {
    "services/industry/industryStaticData": { listBlueprintDefinitions: () => [definitionOf(HOB), definitionOf(AMMO)] },
    "services/inventory/itemTypeRegistry": { resolveItemByTypeID: (typeID) => ({ typeID, published: true,
      categoryID: 7, name: `type ${typeID}` }) },
    "services/inventory/blueprintRewardState": { isBlueprintCopyRewardType: () => true },
  };
  return {
    runProbe: () => ({ passed: true, problems: [],
      pillars: { core: "ok", claim: "drift", discovery: "drift", market: "drift", noPoints: noPointsState } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (modules[relPath] ? { ok: true, exports: modules[relPath] }
      : { ok: false, reason: "not_in_game_modules" }),
  };
}

function startRuntime(root, options = {}) {
  const Database = sqliteDatabase();
  const lines = [];
  const runtime = createRuntime({
    settings: cfg({ discoveryEnabled: false, claimEnabled: false, marketFilterEnabled: false,
      ...(options.settings || {}) }),
    dataDir: root,
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} },
    resolveDriver: () => ({ ok: true, Database }),
    now: options.now || (() => 10000),
    bootId: "boot-no-points",
    noPointsWrapped: () => true,
  });
  runtime.start(fakeAdapter(options.noPointsState));
  return { runtime, lines };
}

function countEvents(root) {
  const Database = sqliteDatabase();
  const raw = new Database(path.join(root, STORE_FILE), { readonly: true });
  try {
    return raw.prepare("SELECT COUNT(*) AS n FROM no_points_events").get().n;
  } finally {
    raw.close();
  }
}

function custodyModule() {
  const state = { last: null };
  const exportsObject = {
    grantSeedItem(command) {
      state.last = command.typeID > 0 ? { success: true, data: { changes: [{ item: { typeID: command.typeID } }] } }
        : { success: false, errorMsg: "MARKET_CUSTODY_ROUTE_INVALID" };
      return state.last;
    },
  };
  return { exportsObject, state };
}

function industryModule(jobs) {
  const state = { last: null };
  function deliver(session, jobID) {
    const job = jobs[jobID];
    if (job.fail) throw job.fail;
    state.last = { success: true, data: { ...job } };
    return state.last;
  }
  const exportsObject = {
    deliverIndustryJob: deliver,
    deliverManufacturingJob: (session, jobID) => deliver(session, jobID),
    getJobByID: (jobID) => jobs[jobID],
  };
  return { exportsObject, state };
}

function installLoader(root, settings, modules) {
  const moduleApi = { _load: (request) => modules[request] || {}, _cache: {}, _resolveFilename: (request) => request };
  const installed = loader.install({ settings: cfg(settings), dataDir: root, moduleApi, globalObj: {}, logger: QUIET,
    env: {}, isMainThread: true });
  assert.equal(installed.ok, true);
  moduleApi._load(CUSTODY_PATH, PARENT);
  moduleApi._load(INDUSTRY_PATH, PARENT);
  return installed.ctx;
}

function purchase(typeID, quantity, idempotencyKey) {
  return { ownerID: CHAR, locationID: STATION, flagID: 4, typeID, quantity, options: {}, actor: CHAR,
    idempotencyKey };
}

module.exports = ({ test }) => {
  test("seed purchase adds no-points stock once", () => {
    const root = tempDir("no-points-seed");
    const { runtime, lines } = startRuntime(root);
    try {
      assert.equal(runtime.pillars.noPoints, "on");
      assert.ok(lines.some((line) => / noPoints=on /.test(line)), lines.join("\n"));
      const custody = custodyModule();
      const ctx = installLoader(root, {}, { [CUSTODY_PATH]: custody.exportsObject });
      ctx.runtime = runtime;
      const grant = custody.exportsObject.grantSeedItem;
      assert.equal(grant[SEED_WRAPPED], true);

      const first = grant(purchase(HOB.productTypeId, 3, "op-1:inventory:deliver"));
      assert.equal(first, custody.state.last);
      assert.deepEqual(runtime.store.getNoPoints(CHAR, HOB.productTypeId), { stock: 3, bought: 3, built: 0 });
      grant(purchase(HOB.productTypeId, 3, "op-1:inventory:deliver"));
      assert.deepEqual(runtime.store.getNoPoints(CHAR, HOB.productTypeId), { stock: 3, bought: 3, built: 0 });
      assert.equal(runtime.counters.noPoints.duplicate, 1);

      const refused = grant(purchase(0, 3, "op-2:inventory:deliver"));
      assert.equal(refused.success, false);
      grant(purchase(UNKNOWN_TYPE, 5, "op-3:inventory:deliver"));
      assert.equal(runtime.store.getNoPoints(CHAR, UNKNOWN_TYPE), null);
      assert.equal(countEvents(root), 1);

      grant(purchase(AMMO.productTypeId, 200));
      assert.deepEqual(runtime.store.getNoPoints(CHAR, AMMO.productTypeId), { stock: 200, bought: 200, built: 0 });
      assert.equal(runtime.counters.noPoints.noKey, 1);
      assert.equal(runtime.counters.noPoints.market, 2);
      assert.equal(runtime.counters.noPoints.skipped, 2);
      assert.match(runtime.summary(), /noPointsMarket=2 noPointsIndustry=0/);
    } finally {
      runtime.stop();
      removeDir(root);
    }
  });

  test("manufacturing delivery adds no-points stock once", () => {
    const root = tempDir("no-points-industry");
    const { runtime } = startRuntime(root);
    try {
      const failure = new Error("IndustryJobNotReady");
      const jobs = {
        501: { jobID: 501, activityID: 1, productTypeID: AMMO.productTypeId, runs: 3, installerID: INSTALLER },
        502: { jobID: 502, activityID: 5, productTypeID: HOB.productTypeId, runs: 2, installerID: INSTALLER },
        503: { jobID: 503, activityID: 8, productTypeID: HOB.productTypeId, runs: 2, installerID: INSTALLER },
        504: { jobID: 504, activityID: 3, productTypeID: HOB.productTypeId, runs: 2, installerID: INSTALLER },
        505: { jobID: 505, activityID: 1, productTypeID: HOB.productTypeId, runs: 2, installerID: INSTALLER,
          fail: failure },
        506: { jobID: 506, activityID: 1, productTypeID: HOB.productTypeId, runs: 2, installerID: 0 },
      };
      const industry = industryModule(jobs);
      const ctx = installLoader(root, {}, { [INDUSTRY_PATH]: industry.exportsObject });
      ctx.runtime = runtime;
      const api = industry.exportsObject;
      assert.equal(api.deliverIndustryJob[INDUSTRY_WRAPPED], true);
      assert.equal(api.deliverManufacturingJob[INDUSTRY_WRAPPED], true);
      const session = { characterID: CHAR };

      assert.equal(api.deliverIndustryJob(session, 501), industry.state.last);
      assert.deepEqual(runtime.store.getNoPoints(INSTALLER, AMMO.productTypeId), { stock: 300, bought: 0, built: 300 });
      assert.equal(runtime.store.getNoPoints(CHAR, AMMO.productTypeId), null);
      api.deliverManufacturingJob(session, 501);
      assert.deepEqual(runtime.store.getNoPoints(INSTALLER, AMMO.productTypeId), { stock: 300, bought: 0, built: 300 });
      assert.equal(runtime.counters.noPoints.duplicate, 1);

      for (const jobID of [502, 503, 504]) api.deliverIndustryJob(session, jobID);
      assert.throws(() => api.deliverIndustryJob(session, 505), (err) => err === failure);
      assert.equal(runtime.store.getNoPoints(INSTALLER, HOB.productTypeId), null);
      assert.equal(countEvents(root), 1);

      api.deliverManufacturingJob(session, 506);
      assert.deepEqual(runtime.store.getNoPoints(CHAR, HOB.productTypeId), { stock: 2, bought: 0, built: 2 });
      assert.equal(runtime.counters.noPoints.industry, 2);
      assert.equal(runtime.counters.noPoints.errors, 0);
    } finally {
      runtime.stop();
      removeDir(root);
    }
  });

  test("no-points hooks are transparent when off", () => {
    const root = tempDir("no-points-off");
    try {
      const custody = custodyModule();
      const industry = industryModule({ 1: { jobID: 1, activityID: 1, productTypeID: HOB.productTypeId, runs: 1,
        installerID: CHAR } });
      const before = { grant: custody.exportsObject.grantSeedItem, deliver: industry.exportsObject.deliverIndustryJob,
        manufacture: industry.exportsObject.deliverManufacturingJob };
      const offCtx = installLoader(root, { noPointsEnabled: false },
        { [CUSTODY_PATH]: custody.exportsObject, [INDUSTRY_PATH]: industry.exportsObject });
      assert.deepEqual(offCtx.state.noPointsWraps, { seedCustody: null, industryRuntime: null });
      assert.equal(custody.exportsObject.grantSeedItem, before.grant);
      assert.equal(industry.exportsObject.deliverIndustryJob, before.deliver);
      assert.equal(industry.exportsObject.deliverManufacturingJob, before.manufacture);

      const ctx = installLoader(root, {},
        { [CUSTODY_PATH]: custody.exportsObject, [INDUSTRY_PATH]: industry.exportsObject });
      assert.deepEqual(ctx.state.noPointsWraps, { seedCustody: true, industryRuntime: true });
      const again = installLoader(root, {},
        { [CUSTODY_PATH]: custody.exportsObject, [INDUSTRY_PATH]: industry.exportsObject });
      assert.deepEqual(again.state.noPointsWraps, { seedCustody: false, industryRuntime: false });
      const grant = custody.exportsObject.grantSeedItem;
      const deliver = industry.exportsObject.deliverIndustryJob;
      assert.equal(grant(purchase(HOB.productTypeId, 1, "k-1")), custody.state.last);

      const { runtime } = startRuntime(root);
      try {
        runtime.ready = false;
        ctx.runtime = runtime;
        assert.equal(grant(purchase(HOB.productTypeId, 1, "k-2")), custody.state.last);
        assert.equal(deliver({ characterID: CHAR }, 1), industry.state.last);
        assert.equal(runtime.store.getNoPoints(CHAR, HOB.productTypeId), null);
      } finally {
        runtime.stop();
      }
      const { runtime: drift } = startRuntime(root, { noPointsState: "drift" });
      try {
        assert.equal(drift.pillars.noPoints, "drift");
        ctx.runtime = drift;
        assert.equal(grant(purchase(HOB.productTypeId, 1, "k-3")), custody.state.last);
        assert.equal(drift.store.getNoPoints(CHAR, HOB.productTypeId), null);
      } finally {
        drift.stop();
      }

      const seen = [];
      ctx.runtime = { onSeedDelivered() { throw new Error("handler broke"); }, onNoPointsError: (err) => seen.push(err) };
      assert.equal(grant(purchase(HOB.productTypeId, 1, "k-4")), custody.state.last);
      assert.equal(seen.length, 1);

      assert.deepEqual(wrapSeedDelivery(custody.exportsObject, () => {}), { ok: false, reason: "ALREADY_WRAPPED" });
      assert.deepEqual(wrapIndustryDelivery(industry.exportsObject, () => {}), { ok: false, reason: "ALREADY_WRAPPED" });
      assert.deepEqual(wrapSeedDelivery({}, () => {}), { ok: false, reason: "SYMBOL_MISSING" });
      assert.deepEqual(wrapIndustryDelivery({ deliverIndustryJob() {} }, () => {}),
        { ok: false, reason: "SYMBOL_MISSING" });
    } finally {
      removeDir(root);
    }
  });

  test("no-points events pruned at start", () => {
    const root = tempDir("no-points-prune");
    const retention = 3600000;
    const settings = { noPointsEventRetentionMs: retention, noPointsPruneBatch: 1 };
    try {
      let clock = 1000;
      const opened = openStore({ Database: sqliteDatabase(), filePath: path.join(root, STORE_FILE), now: () => clock });
      assert.equal(opened.ok, true, opened.detail);
      const add = (key) => opened.store.addNoPoints({ eventKey: key, characterId: CHAR,
        productTypeId: HOB.productTypeId, quantity: 2, source: "market" });
      add("market:old-1");
      clock = 2000;
      add("market:old-2");
      clock = retention + 5000;
      add("market:new");
      opened.store.close();

      for (const expected of [2, 1, 1]) {
        const { runtime } = startRuntime(root, { settings, now: () => retention + 10000 });
        try {
          assert.deepEqual(runtime.store.getNoPoints(CHAR, HOB.productTypeId), { stock: 6, bought: 6, built: 0 });
        } finally {
          runtime.stop();
        }
        assert.equal(countEvents(root), expected);
      }
    } finally {
      removeDir(root);
    }
  });
};
