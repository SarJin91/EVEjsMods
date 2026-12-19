"use strict";

const WRAPPED = Symbol.for("blueprintResearch.scanner");
const SCANNER_MODULE = "space/modules/scannerModuleRuntime";
const SYMBOL = "executeScannerCycle";

function wrapScanner(exportsObject, onResult, onError) {
  if (!exportsObject || typeof exportsObject[SYMBOL] !== "function") return { ok: false, reason: "SYMBOL_MISSING" };
  const original = exportsObject[SYMBOL];
  if (original[WRAPPED] === true) return { ok: false, reason: "ALREADY_WRAPPED" };
  const wrapper = function blueprintResearchScannerCycle(args) {
    const result = original.apply(this, arguments);
    try {
      onResult(args, result);
    } catch (err) {
      try {
        if (typeof onError === "function") onError(err);
      } catch (_err) {
      }
    }
    return result;
  };
  for (const symbol of Object.getOwnPropertySymbols(original)) {
    if (symbol !== WRAPPED) wrapper[symbol] = original[symbol];
  }
  wrapper[WRAPPED] = true;
  exportsObject[SYMBOL] = wrapper;
  return { ok: true };
}

module.exports = { WRAPPED, SCANNER_MODULE, wrapScanner };
