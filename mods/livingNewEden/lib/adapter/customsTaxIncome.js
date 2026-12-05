"use strict";

const WRAPPED = Symbol.for("livingNewEden.customsTaxIncomeWrapped");

const WRAPPED_EXPORTS = Object.freeze(["settlePlanetaryCustomsSettlement", "handleDurablePlanetaryCustomsSettlement"]);
const READ_EXPORTS = Object.freeze(["getPendingPlanetaryCustomsSettlement"]);

const SETTLEMENT_FILE = "services/planet/planetaryCustomsSettlementState.js";
const TAX_ANCHORS = Object.freeze([
  Object.freeze({ file: SETTLEMENT_FILE,
    text: "function settlePlanetaryCustomsSettlement(characterID, options = {}) {" }),
  Object.freeze({ file: SETTLEMENT_FILE, text: "async function handleDurablePlanetaryCustomsSettlement(job = {}) {" }),
  Object.freeze({ file: SETTLEMENT_FILE, text: "function getPendingPlanetaryCustomsSettlement(characterID) {" }),
  Object.freeze({ file: SETTLEMENT_FILE, text: "if (ownerID && !isNpcCorporationID(ownerID)) {" }),
  Object.freeze({ file: SETTLEMENT_FILE, text: "const operationID = `${characterID}:${operationSequence}`;" }),
  Object.freeze({ file: "services/inventory/invBroker/planetaryImportExport.js",
    text: ".settlePlanetaryCustomsSettlement(characterID, {" }),
  Object.freeze({ file: "services/scheduler/productionSchedulerRuntime.js",
    text: "planetaryCustomsSettlementOwner.handleDurablePlanetaryCustomsSettlement(job)," }),
]);

function countOccurrences(text, needle) {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n += 1;
  return n;
}

function checkTaxIncomeAnchors(readText) {
  const texts = new Map();
  const failed = [];
  for (const anchor of TAX_ANCHORS) {
    if (!texts.has(anchor.file)) {
      let text = null;
      try {
        text = readText(anchor.file);
      } catch (_err) {
        text = null;
      }
      texts.set(anchor.file, typeof text === "string" ? text.replace(/\r\n/g, "\n") : null);
    }
    const text = texts.get(anchor.file);
    if (text === null || countOccurrences(text, anchor.text) !== 1) failed.push(`${anchor.file}: ${anchor.text}`);
  }
  return failed.length === 0 ? { ok: true } : { ok: false, reason: "DRIFT", detail: failed.join("; ") };
}

const positiveInt = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

function snapshotOf(pending) {
  if (!pending || typeof pending !== "object") return null;
  const operationId = typeof pending.operationID === "string" ? pending.operationID : "";
  const characterId = positiveInt(pending.characterID);
  const ownerCorporationId = positiveInt(pending.customsOfficeOwnerID);
  if (operationId === "" || characterId === 0 || ownerCorporationId === 0) return null;
  let iskPaid = 0;
  for (const leg of Array.isArray(pending.walletLegs) ? pending.walletLegs : []) {
    const amount = Number(leg && leg.amount);
    if (Number.isFinite(amount) && amount > 0) iskPaid += amount;
  }
  return Object.freeze({ operationId, characterId, ownerCorporationId, planetId: positiveInt(pending.planetID),
    iskPaid });
}

function settledCleanly(pre, res) {
  if (!res || typeof res !== "object" || res.success !== true || res.rejected === true || res.alreadySettled === true
    || !res.data || typeof res.data !== "object") {
    return false;
  }
  return res.data.operationID === undefined || String(res.data.operationID) === pre.operationId;
}

function installCustomsTaxIncome(settlementExports, sink, deps) {
  const ex = settlementExports;
  if (!ex || [...WRAPPED_EXPORTS, ...READ_EXPORTS].some((name) => typeof ex[name] !== "function")
    || !sink || typeof sink.isActive !== "function" || typeof sink.noteSettled !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE" };
  }
  if (WRAPPED_EXPORTS.some((name) => ex[name][WRAPPED] === true)) return { ok: false, reason: "ALREADY_INSTALLED" };

  const d = deps || {};
  const telemetry = d.telemetry || null;
  const logger = d.logger || null;
  let errorLogged = false;
  const onError = (where, err) => {
    try {
      if (telemetry && typeof telemetry.count === "function") telemetry.count("customsOffices.income.error", 1);
    } catch (_err) {
    }
    if (!errorLogged) {
      errorLogged = true;
      logger?.log?.(`[customsOffices] tax income ${where} failed, vendor result kept: ${err && err.message}`);
    }
  };

  const original = Object.freeze({
    settlePlanetaryCustomsSettlement: ex.settlePlanetaryCustomsSettlement,
    handleDurablePlanetaryCustomsSettlement: ex.handleDurablePlanetaryCustomsSettlement,
  });

  function observe(where, characterID) {
    try {
      if (!sink.isActive()) return null;
      const id = positiveInt(characterID);
      return id === 0 ? null : snapshotOf(ex.getPendingPlanetaryCustomsSettlement(id));
    } catch (err) {
      onError(where, err);
      return null;
    }
  }

  function report(where, pre, res) {
    try {
      if (settledCleanly(pre, res)) sink.noteSettled(pre);
    } catch (err) {
      onError(where, err);
    }
    return res;
  }

  function finish(where, pre, res) {
    if (!pre) return res;
    if (res && typeof res.then === "function") return res.then((value) => report(where, pre, value));
    return report(where, pre, res);
  }

  function settlePlanetaryCustomsSettlement(characterID) {
    const pre = observe("settle", characterID);
    return finish("settle", pre, original.settlePlanetaryCustomsSettlement.apply(this, arguments));
  }

  function handleDurablePlanetaryCustomsSettlement(job) {
    const pre = observe("durable", job && job.payload ? job.payload.characterID : 0);
    return finish("durable", pre, original.handleDurablePlanetaryCustomsSettlement.apply(this, arguments));
  }

  const wrappers = Object.freeze({ settlePlanetaryCustomsSettlement, handleDurablePlanetaryCustomsSettlement });
  for (const name of WRAPPED_EXPORTS) {
    wrappers[name][WRAPPED] = true;
    ex[name] = wrappers[name];
  }

  let installed = true;
  function uninstall() {
    if (!installed) return;
    installed = false;
    for (const name of WRAPPED_EXPORTS) {
      if (ex[name] === wrappers[name]) {
        ex[name] = original[name];
      } else {
        logger?.log?.(`[customsOffices] ${name} was wrapped again by another module, left in place`);
      }
    }
  }

  return { ok: true, uninstall };
}

module.exports = { installCustomsTaxIncome, checkTaxIncomeAnchors, snapshotOf, TAX_ANCHORS, WRAPPED_EXPORTS,
  READ_EXPORTS, WRAPPED, CONSUMER: "customsOffices.taxIncome" };
