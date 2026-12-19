"use strict";

const assert = require("node:assert/strict");
const { makeRepairPrice } = require("../../lib/travel/repairPrice");
const { createRepairPriceHook, describeRepairCost } = require("../../lib/adapter/repairPriceHook");
const { installModuleHook, buildHooks } = require("../../loader");
const { cfg } = require("../helpers");

const SRC = "/app/server/src/services";
const STATICS_REQUEST = `${SRC}/reprocessing/reprocessingStaticData`;
const REPAIR_FILE = `${SRC}/station/repairRuntime.js`;
const quietLogger = { log() {}, logError() {}, debug() {} };

function vendorStatics() {
  return { getAdjustedAveragePrice: (typeID) => (typeID === 34 ? 2000 : 0), getReprocessingYield: () => 0.5 };
}

function parentAt(filename) {
  return { filename, require: () => null };
}

function hookedModuleApi(statics, hooks, cache = {}) {
  const moduleApi = { _cache: cache, _load: () => statics };
  installModuleHook(moduleApi, hooks, quietLogger);
  return moduleApi;
}

function hooksFor(settings, cache = {}) {
  const ctx = { settings: cfg({ stationsEnabled: false, iceAnomaliesEnabled: false, ...settings }),
    moduleApi: { _cache: cache }, logger: quietLogger, repairCost: null };
  const hooks = buildHooks(ctx);
  return { ctx, repair: hooks.find((hook) => hook.name === "repairPrice") };
}

module.exports = ({ test }) => {
  test("repair price multiplies a positive vendor price and returns a zero price unchanged", () => {
    const price = makeRepairPrice(vendorStatics().getAdjustedAveragePrice, 10);
    assert.equal(price(34), 20000);
    assert.equal(price(1), 0);
    assert.equal(price(999), 0);
    assert.equal(makeRepairPrice(() => null, 10)(1), null);
    const original = vendorStatics().getAdjustedAveragePrice;
    assert.equal(makeRepairPrice(original, 1), original);
  });

  test("repair price hook gives only the repair code a multiplied view", () => {
    const statics = vendorStatics();
    const originalPrice = statics.getAdjustedAveragePrice;
    const hook = createRepairPriceHook({ settings: cfg() });
    const moduleApi = hookedModuleApi(statics, [hook]);
    const other = moduleApi._load(STATICS_REQUEST, parentAt(`${SRC}/reprocessing/reprocessingService.js`));
    assert.equal(other, statics);
    assert.equal(hook.state().applied, false);
    const view = moduleApi._load(STATICS_REQUEST, parentAt(REPAIR_FILE));
    assert.notEqual(view, statics);
    assert.equal(view.getAdjustedAveragePrice(34), 20000);
    assert.equal(view.getAdjustedAveragePrice(1), 0);
    assert.equal(view.getReprocessingYield, statics.getReprocessingYield);
    const { getAdjustedAveragePrice } = view;
    assert.equal(getAdjustedAveragePrice(34), 20000);
    assert.equal(statics.getAdjustedAveragePrice, originalPrice);
    assert.equal(hook.state().applied, true);
    assert.equal(describeRepairCost(cfg(), hook.state()), "repair cost: x10 at NPC stations");
    assert.equal(moduleApi._load(STATICS_REQUEST, parentAt(`${SRC}/industry/industryRuntime.js`)), statics);
  });

  test("repair price hook stays off when disabled, unchanged, too late or without the export", () => {
    for (const settings of [{ repairCostEnabled: false }, { repairCostMultiplier: 1 }]) {
      const { ctx, repair } = hooksFor(settings);
      assert.equal(repair, undefined);
      assert.equal(ctx.repairCost, null);
      assert.equal(describeRepairCost(ctx.settings, null), "repair cost: off - DISABLED");
    }
    const late = hooksFor({}, { [REPAIR_FILE]: {} });
    assert.equal(late.repair, undefined);
    assert.equal(describeRepairCost(late.ctx.settings, late.ctx.repairCost()), "repair cost: off - FIRST_LOAD_MISSED");

    const armed = hooksFor({});
    assert.equal(armed.repair.name, "repairPrice");
    assert.equal(describeRepairCost(armed.ctx.settings, armed.ctx.repairCost()), "repair cost: off - NOT_LOADED");
    const bare = { getReprocessingYield: () => 0.5 };
    const moduleApi = hookedModuleApi(bare, [armed.repair]);
    assert.equal(moduleApi._load(STATICS_REQUEST, parentAt(REPAIR_FILE)), bare);
    assert.equal(describeRepairCost(armed.ctx.settings, armed.ctx.repairCost()), "repair cost: off - EXPORT_MISSING");
  });
};
