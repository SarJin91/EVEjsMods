"use strict";

const { wrapClassMethod, wrapExportFunction } = require("./methodWrap");
const { makeNoPayout, makeInsureRefusal } = require("../lossRisk/insurance");

const MODULES = Object.freeze({
  runtime: "services/insurance/insuranceRuntime",
  service: "services/insurance/insuranceService",
  errors: "common/machoErrors",
});
const PAYOUT_EXPORT = "handleShipDestroyed";
const PURCHASE_METHOD = "Handle_InsureShip";
const MARKER = Symbol.for("outlands.insuranceBlock");
const REFUSAL_ERROR = "CustomNotify";
const RUNTIME_REQUEST = /[\\/]insurance[\\/]insuranceRuntime(\.js)?$/;
const RUNTIME_FILE = /[\\/]services[\\/]insurance[\\/]insuranceRuntime\.js$/;

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function payoutSeamsPresent(insuranceRuntime) {
  if (insuranceRuntime === null || typeof insuranceRuntime !== "object") return false;
  const reasons = insuranceRuntime.CONTRACT_VOID_REASON;
  return typeof insuranceRuntime[PAYOUT_EXPORT] === "function"
    && typeof insuranceRuntime.getActiveContractForShip === "function"
    && typeof insuranceRuntime.voidInsuranceForShip === "function"
    && Boolean(reasons) && typeof reasons.MANUAL === "string";
}

function wrapPayout(insuranceRuntime, logger) {
  const voidContract = (shipID) => {
    if (!insuranceRuntime.getActiveContractForShip(shipID)) return;
    const result = insuranceRuntime.voidInsuranceForShip(shipID, insuranceRuntime.CONTRACT_VOID_REASON.MANUAL,
      { notify: false });
    if (result && result.success === false) throw new Error(result.errorMsg || "void refused");
  };
  return wrapExportFunction(insuranceRuntime, PAYOUT_EXPORT,
    (original) => makeNoPayout(original, { voidContract, logger }), MARKER);
}

function insuranceRuntimeCached(moduleApi) {
  const cache = moduleApi && moduleApi._cache;
  return Boolean(cache) && Object.keys(cache).some((file) => RUNTIME_FILE.test(file));
}

function createInsurancePayoutHook({ logger } = {}) {
  let status = { wrapped: false, reason: "NOT_LOADED" };
  let restore = null;
  let released = false;
  return {
    name: "insurancePayout",
    request: RUNTIME_REQUEST,
    match: (request, exportsObject) => RUNTIME_REQUEST.test(request) && payoutSeamsPresent(exportsObject),
    run(exportsObject) {
      if (released) return;
      const wrapped = wrapPayout(exportsObject, logger);
      if (wrapped.ok) {
        restore = wrapped.restore;
        status = { wrapped: true, reason: null, exportsObject };
      } else {
        status = { wrapped: false, reason: wrapped.reason };
      }
    },
    state: () => ({ wrapped: status.wrapped, reason: status.reason }),
    wraps: (insuranceRuntime) => status.wrapped === true && status.exportsObject === insuranceRuntime,
    release() {
      released = true;
      if (!restore) return false;
      const undo = restore;
      restore = null;
      status = { wrapped: false, reason: "RELEASED" };
      return undo();
    },
  };
}

function missedPayoutHook(reason) {
  return { state: () => ({ wrapped: false, reason }), wraps: () => false, release: () => false };
}

function loadInsuranceSeams(requireGame) {
  try {
    const loaded = {};
    for (const [key, relPath] of Object.entries(MODULES)) {
      const result = typeof requireGame === "function" ? requireGame(relPath) : null;
      if (!result || result.ok !== true || !result.exports) {
        return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
      }
      loaded[key] = result.exports;
    }
    const reasons = loaded.runtime.CONTRACT_VOID_REASON;
    const checks = [
      [typeof loaded.runtime[PAYOUT_EXPORT] === "function", `${MODULES.runtime}.${PAYOUT_EXPORT}`],
      [typeof loaded.runtime.getActiveContractForShip === "function", `${MODULES.runtime}.getActiveContractForShip`],
      [typeof loaded.runtime.voidInsuranceForShip === "function", `${MODULES.runtime}.voidInsuranceForShip`],
      [Boolean(reasons) && typeof reasons.MANUAL === "string", `${MODULES.runtime}.CONTRACT_VOID_REASON.MANUAL`],
      [typeof loaded.service === "function", MODULES.service],
      [typeof loaded.errors.throwWrappedUserError === "function", `${MODULES.errors}.throwWrappedUserError`],
    ];
    const missing = checks.find(([present]) => !present);
    if (missing) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: missing[1] };
    return {
      ok: true,
      seams: Object.freeze({ insuranceRuntime: loaded.runtime, InsuranceService: loaded.service,
        machoErrors: loaded.errors }),
    };
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

function refusalOf(target, wrapped) {
  const reason = wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE";
  return { ok: false, reason, detail: `${target}: ${wrapped.reason}` };
}

function installInsuranceBlock(seams, deps) {
  const logger = deps && deps.logger;
  const restores = [];
  const rollback = () => {
    while (restores.length > 0) restores.pop()();
    return true;
  };
  const preload = deps && deps.payout;
  try {
    const { insuranceRuntime, InsuranceService, machoErrors } = seams;
    const payoutAtLoad = Boolean(preload) && preload.wraps(insuranceRuntime) === true;
    if (payoutAtLoad) {
      restores.push(() => preload.release());
    } else {
      const payout = wrapPayout(insuranceRuntime, logger);
      if (!payout.ok) return refusalOf(PAYOUT_EXPORT, payout);
      restores.push(payout.restore);
    }
    const refuse = (notify) => machoErrors.throwWrappedUserError(REFUSAL_ERROR, { notify });
    const purchase = wrapClassMethod(InsuranceService, PURCHASE_METHOD,
      (original) => makeInsureRefusal(original, { refuse }), MARKER);
    if (!purchase.ok) {
      rollback();
      return refusalOf(PURCHASE_METHOD, purchase);
    }
    restores.push(purchase.restore);
    return { ok: true, restore: rollback, payoutAtLoad };
  } catch (err) {
    rollback();
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

module.exports = { MODULES, PAYOUT_EXPORT, PURCHASE_METHOD, RUNTIME_FILE, loadInsuranceSeams, installInsuranceBlock,
  insuranceRuntimeCached, createInsurancePayoutHook, missedPayoutHook };
