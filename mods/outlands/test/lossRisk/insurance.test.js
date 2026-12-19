"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { INSURANCE_REFUSAL_NOTICE, makeNoPayout, makeInsureRefusal } = require("../../lib/lossRisk/insurance");
const { installInsuranceBlock, loadInsuranceSeams, createInsurancePayoutHook, MODULES,
  RUNTIME_FILE } = require("../../lib/adapter/insuranceWrap");
const { createRuntime } = require("../../lib/runtime");
const { install, buildHooks, installModuleHook } = require("../../loader");
const { cfg } = require("../helpers");

const RUNTIME_REQUEST = "../services/insurance/insuranceRuntime";
const DEATH_PARENT = Object.freeze({ filename: "/srv/server/src/space/shipDestruction.js" });
const QUIET_SETTINGS = Object.freeze({ industrySpeedOverride: "off", stationsEnabled: false, gateTollEnabled: false,
  empireMarketEnabled: false, sellTypeGuardEnabled: false, fogOfWarEnabled: false,
  iceAnomaliesEnabled: false, repairCostEnabled: false });

const SHIP_ID = 1000000123;
const RIFTER = 587;
const VENDOR_RESULT = Object.freeze({ success: true, paid: false, skipped: true });

function capture() {
  const lines = [];
  const errors = [];
  const debug = [];
  return { lines, errors, debug, logger: { log: (line) => lines.push(line), logError: (line) => errors.push(line),
    debug: (line) => debug.push(line) } };
}

function fakeVendor({ withPurchase = true, contract = true } = {}) {
  const seen = { contexts: [], voided: [], purchases: 0, refusals: [] };
  const insuranceRuntime = {
    CONTRACT_VOID_REASON: Object.freeze({ MANUAL: "manual" }),
    handleShipDestroyed(context) {
      seen.contexts.push(context);
      return VENDOR_RESULT;
    },
    getActiveContractForShip: (shipID) => (contract ? { shipID } : null),
    voidInsuranceForShip(shipID, reason, options) {
      seen.voided.push({ shipID, reason, options });
      return { success: true, changed: true };
    },
  };
  class InsuranceService {}
  if (withPurchase) {
    InsuranceService.prototype.Handle_InsureShip = function Handle_InsureShip() {
      seen.purchases += 1;
      return null;
    };
  }
  const machoErrors = {
    throwWrappedUserError(message, values) {
      seen.refusals.push({ message, values });
      throw new Error(message);
    },
  };
  return { seen, seams: { insuranceRuntime, InsuranceService, machoErrors } };
}

module.exports = ({ test }) => {
  test("insurance no-payout passes skipInsurance and voids the contract", () => {
    const seen = [];
    const voided = [];
    const { logger, errors } = capture();
    const wrapped = makeNoPayout((context) => {
      seen.push(context);
      return VENDOR_RESULT;
    }, { voidContract: (shipID) => voided.push(shipID), logger });
    const context = Object.freeze({ shipID: SHIP_ID, typeID: RIFTER, ownerID: 90000001 });
    const result = wrapped(context);
    assert.equal(result, VENDOR_RESULT);
    assert.deepEqual(seen, [{ shipID: SHIP_ID, typeID: RIFTER, ownerID: 90000001, skipInsurance: true,
      insuranceSuppressedReason: "outlands" }]);
    assert.deepEqual(voided, [SHIP_ID]);
    assert.deepEqual(context, { shipID: SHIP_ID, typeID: RIFTER, ownerID: 90000001 });
    wrapped({ itemID: SHIP_ID + 1, typeID: RIFTER });
    assert.deepEqual(voided, [SHIP_ID, SHIP_ID + 1]);
    assert.deepEqual(errors, []);
  });

  test("insurance no-payout keeps the vendor result when voiding fails", () => {
    const { logger, errors } = capture();
    const wrapped = makeNoPayout(() => VENDOR_RESULT, { voidContract: () => {
      throw new Error("WRITE_ERROR");
    }, logger });
    assert.equal(wrapped({ shipID: SHIP_ID, typeID: RIFTER }), VENDOR_RESULT);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /WRITE_ERROR/);
  });

  test("insurance purchase refused without calling the vendor", () => {
    let originalCalls = 0;
    const notices = [];
    const handler = makeInsureRefusal(() => {
      originalCalls += 1;
    }, { refuse: (notice) => {
      notices.push(notice);
      throw new Error("refused");
    } });
    assert.throws(() => handler([SHIP_ID, 100, 0], {}, {}), /refused/);
    assert.deepEqual(notices, [INSURANCE_REFUSAL_NOTICE]);
    assert.equal(originalCalls, 0);
  });

  test("insurance block install, double install, partial install and runtime switch", () => {
    const vendor = fakeVendor();
    const originalPayout = vendor.seams.insuranceRuntime.handleShipDestroyed;
    const originalPurchase = vendor.seams.InsuranceService.prototype.Handle_InsureShip;
    const { logger } = capture();
    const installed = installInsuranceBlock(vendor.seams, { logger });
    assert.equal(installed.ok, true);
    assert.equal(vendor.seams.insuranceRuntime.handleShipDestroyed({ shipID: SHIP_ID, typeID: RIFTER }), VENDOR_RESULT);
    assert.equal(vendor.seen.contexts[0].skipInsurance, true);
    assert.deepEqual(vendor.seen.voided, [{ shipID: SHIP_ID, reason: "manual", options: { notify: false } }]);
    assert.throws(() => new vendor.seams.InsuranceService().Handle_InsureShip([SHIP_ID], {}, {}), /CustomNotify/);
    assert.deepEqual(vendor.seen.refusals, [{ message: "CustomNotify", values: { notify: INSURANCE_REFUSAL_NOTICE } }]);
    assert.equal(vendor.seen.purchases, 0);
    const again = installInsuranceBlock(vendor.seams, { logger });
    assert.equal(again.ok, false);
    assert.equal(again.reason, "already_wrapped");
    assert.equal(installed.restore(), true);
    assert.equal(vendor.seams.insuranceRuntime.handleShipDestroyed, originalPayout);
    assert.equal(vendor.seams.InsuranceService.prototype.Handle_InsureShip, originalPurchase);

    const noContract = fakeVendor({ contract: false });
    const quiet = installInsuranceBlock(noContract.seams, { logger });
    noContract.seams.insuranceRuntime.handleShipDestroyed({ shipID: SHIP_ID, typeID: RIFTER });
    assert.deepEqual(noContract.seen.voided, []);
    quiet.restore();

    const partial = fakeVendor({ withPurchase: false });
    const partialPayout = partial.seams.insuranceRuntime.handleShipDestroyed;
    const refused = installInsuranceBlock(partial.seams, { logger });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "SEAM_UNAVAILABLE");
    assert.equal(partial.seams.insuranceRuntime.handleShipDestroyed, partialPayout);

    const live = fakeVendor();
    const exportsOf = { [MODULES.runtime]: live.seams.insuranceRuntime, [MODULES.service]: live.seams.InsuranceService,
      [MODULES.errors]: live.seams.machoErrors };
    const requireGame = (relPath) => (exportsOf[relPath] ? { ok: true, exports: exportsOf[relPath] }
      : { ok: false, reason: "file_not_found" });
    const startWith = (settings, pillarState) => {
      const run = capture();
      const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false,
        gateTollEnabled: false, empireMarketEnabled: false, sellTypeGuardEnabled: false,
        fogOfWarEnabled: false, ...settings }), logger: run.logger });
      runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1, pillarState,
        requireGame });
      return { runtime, line: run.lines.find((entry) => entry.startsWith("insurance")) };
    };
    const livePayout = live.seams.insuranceRuntime.handleShipDestroyed;
    const disabled = startWith({ insuranceBlockEnabled: false }, () => "ok");
    assert.equal(disabled.line, "insurance: vendor - disabled");
    assert.equal(live.seams.insuranceRuntime.handleShipDestroyed, livePayout);
    const drift = startWith({}, (pillar) => (pillar === "insuranceBlock" ? "drift" : "ok"));
    assert.equal(drift.line, "insurance: vendor - SEAM_UNAVAILABLE: probe");
    assert.equal(live.seams.insuranceRuntime.handleShipDestroyed, livePayout);
    const on = startWith({}, () => "ok");
    assert.equal(on.line, "insurance: off for ship losses, purchase refused");
    assert.notEqual(live.seams.insuranceRuntime.handleShipDestroyed, livePayout);
    on.runtime.insuranceBlock.restore();
    assert.equal(live.seams.insuranceRuntime.handleShipDestroyed, livePayout);
    assert.deepEqual(loadInsuranceSeams(() => ({ ok: false, reason: "file_not_found" })),
      { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${MODULES.runtime}: file_not_found` });
  });

  test("insurance payout blocked between bootWorld call and boot, released when the mod does not start", async () => {
    const vendor = fakeVendor();
    const originalPayout = vendor.seams.insuranceRuntime.handleShipDestroyed;
    let finishBoot = null;
    const exportsBy = {
      [RUNTIME_REQUEST]: vendor.seams.insuranceRuntime,
      "../server/bootstrap": {
        bootWorld() {
          moduleApi._load(RUNTIME_REQUEST, DEATH_PARENT).handleShipDestroyed({ shipID: SHIP_ID, typeID: RIFTER });
          return new Promise((resolve) => { finishBoot = resolve; });
        },
      },
    };
    const moduleApi = { _cache: {}, _load: (request) => exportsBy[request] };
    const { lines, logger } = capture();
    const installed = install({ env: {}, logger, isMainThread: true, globalObj: {}, moduleApi,
      settings: cfg(QUIET_SETTINGS) });
    assert.equal(installed.ok, true);
    const booting = moduleApi._load("../server/bootstrap", { filename: "/srv/server/index.js" }).bootWorld();
    assert.equal(vendor.seen.contexts.length, 1);
    assert.equal(vendor.seen.contexts[0].skipInsurance, true);
    finishBoot({});
    await booting;
    assert.ok(lines.includes("boot: not starting - world_invalid"));
    assert.equal(vendor.seams.insuranceRuntime.handleShipDestroyed, originalPayout);
  });

  test("insurance payout guard released before first load and when bootWorld fails", () => {
    const early = fakeVendor();
    const earlyPayout = early.seams.insuranceRuntime.handleShipDestroyed;
    const moduleApi = { _cache: {}, _load: () => early.seams.insuranceRuntime };
    const hook = createInsurancePayoutHook({ logger: capture().logger });
    installModuleHook(moduleApi, [hook], capture().logger);
    assert.equal(hook.release(), false);
    moduleApi._load(RUNTIME_REQUEST, DEATH_PARENT);
    assert.equal(early.seams.insuranceRuntime.handleShipDestroyed, earlyPayout);
    assert.equal(hook.wraps(early.seams.insuranceRuntime), false);

    const failing = fakeVendor();
    const failingPayout = failing.seams.insuranceRuntime.handleShipDestroyed;
    const exportsBy = {
      [RUNTIME_REQUEST]: failing.seams.insuranceRuntime,
      "../server/bootstrap": { bootWorld: () => null },
    };
    const bootApi = { _cache: {}, _load: (request) => exportsBy[request] };
    const { lines, logger } = capture();
    assert.equal(install({ env: {}, logger, isMainThread: true, globalObj: {}, moduleApi: bootApi,
      settings: cfg(QUIET_SETTINGS) }).ok, true);
    bootApi._load(RUNTIME_REQUEST, DEATH_PARENT);
    assert.notEqual(failing.seams.insuranceRuntime.handleShipDestroyed, failingPayout);
    bootApi._load("../server/bootstrap", { filename: "/srv/server/index.js" }).bootWorld();
    assert.ok(lines.includes("boot: not starting - boot_not_promise"));
    assert.equal(failing.seams.insuranceRuntime.handleShipDestroyed, failingPayout);
  });

  test("insurance payout guard at first load, drift, failed purchase wrap and first load missed", () => {
    const probe = () => ({ passed: true, pillars: {}, problems: [] });
    const startWith = (vendor, payout, pillarState) => {
      const run = capture();
      const runtime = createRuntime({ settings: cfg(QUIET_SETTINGS), logger: run.logger,
        insurancePayout: () => payout });
      const exportsOf = { [MODULES.runtime]: vendor.seams.insuranceRuntime,
        [MODULES.service]: vendor.seams.InsuranceService, [MODULES.errors]: vendor.seams.machoErrors };
      runtime.start({ runProbe: probe, moduleCount: 1, pillarState, requireGame: (relPath) => ({ ok: true,
        exports: exportsOf[relPath] }) });
      return { runtime, lines: run.lines.filter((line) => line.startsWith("insurance")) };
    };
    const firstLoad = (vendor) => {
      const ctx = { settings: cfg(), logger: capture().logger, moduleApi: { _cache: {},
        _load: () => vendor.seams.insuranceRuntime } };
      const hooks = buildHooks(ctx).filter((hook) => hook.name === "insurancePayout");
      assert.equal(hooks.length, 1);
      installModuleHook(ctx.moduleApi, hooks, capture().logger);
      ctx.moduleApi._load(RUNTIME_REQUEST, DEATH_PARENT);
      return ctx.insurancePayout;
    };

    const live = fakeVendor();
    const livePayout = live.seams.insuranceRuntime.handleShipDestroyed;
    const livePreload = firstLoad(live);
    const guarded = live.seams.insuranceRuntime.handleShipDestroyed;
    assert.notEqual(guarded, livePayout);
    const on = startWith(live, livePreload, () => "ok");
    assert.deepEqual(on.lines, ["insurance: off for ship losses, purchase refused"]);
    assert.equal(on.runtime.insuranceBlock.payoutAtLoad, true);
    assert.equal(live.seams.insuranceRuntime.handleShipDestroyed, guarded);
    on.runtime.insuranceBlock.restore();
    assert.equal(live.seams.insuranceRuntime.handleShipDestroyed, livePayout);

    const drifted = fakeVendor();
    const driftedPayout = drifted.seams.insuranceRuntime.handleShipDestroyed;
    const drift = startWith(drifted, firstLoad(drifted), (pillar) => (pillar === "insuranceBlock" ? "drift" : "ok"));
    assert.deepEqual(drift.lines, ["insurance: vendor - SEAM_UNAVAILABLE: probe"]);
    assert.equal(drifted.seams.insuranceRuntime.handleShipDestroyed, driftedPayout);

    const partial = fakeVendor({ withPurchase: false });
    const partialPayout = partial.seams.insuranceRuntime.handleShipDestroyed;
    const refused = startWith(partial, firstLoad(partial), () => "ok");
    assert.equal(refused.runtime.insuranceBlock.reason, "SEAM_UNAVAILABLE");
    assert.equal(partial.seams.insuranceRuntime.handleShipDestroyed, partialPayout);

    const cachedFile = path.resolve("/srv/server/src/services/insurance/insuranceRuntime.js");
    assert.ok(RUNTIME_FILE.test(cachedFile));
    const cached = { settings: cfg(), logger: capture().logger, moduleApi: { _cache: { [cachedFile]: {} } } };
    assert.equal(buildHooks(cached).some((hook) => hook.name === "insurancePayout"), false);
    assert.deepEqual(cached.insurancePayout.state(), { wrapped: false, reason: "FIRST_LOAD_MISSED" });
    const missed = fakeVendor();
    const late = startWith(missed, cached.insurancePayout, () => "ok");
    assert.deepEqual(late.lines, ["insurance: off for ship losses, purchase refused",
      "insurance: payout guard installed at start, losses before it paid - FIRST_LOAD_MISSED"]);
    assert.equal(late.runtime.insuranceBlock.payoutAtLoad, false);
    missed.seams.insuranceRuntime.handleShipDestroyed({ shipID: SHIP_ID, typeID: RIFTER });
    assert.equal(missed.seen.contexts[0].skipInsurance, true);
    assert.equal(buildHooks({ settings: cfg({ insuranceBlockEnabled: false }), logger: capture().logger,
      moduleApi: { _cache: {} } }).some((hook) => hook.name === "insurancePayout"), false);
  });
};
