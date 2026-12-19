"use strict";

const { WRAPPED } = require("../adapter/methodWrap");

const SERVICE_EXPORT = "setStructureServiceState";
const REFUSAL = Object.freeze({ success: false, errorMsg: "SERVICE_NOT_AVAILABLE" });

function wrapServiceStateExport(structureState, isStationStructure, ids) {
  if (structureState === null || typeof structureState !== "object") return { ok: false, reason: "exports_missing" };
  const original = structureState[SERVICE_EXPORT];
  if (typeof original !== "function") return { ok: false, reason: "export_missing" };
  if (original[WRAPPED] === true) return { ok: false, reason: "already_wrapped" };
  const officesID = Number(ids && ids.officesServiceID);
  const onlineState = Number(ids && ids.onlineState);
  if (!(officesID > 0) || !(onlineState > 0)) return { ok: false, reason: "constants_missing" };

  function refused(structureID, serviceID, serviceState) {
    if (Number(serviceID) !== officesID || Number(serviceState) !== onlineState) return false;
    try {
      return isStationStructure(structureID) === true;
    } catch (_err) {
      return false;
    }
  }

  const wrapper = function outlandsSetStructureServiceState(structureID, serviceID, serviceState) {
    if (refused(structureID, serviceID, serviceState)) return { ...REFUSAL };
    return original.apply(this, arguments);
  };
  wrapper[WRAPPED] = true;
  try {
    structureState[SERVICE_EXPORT] = wrapper;
  } catch (_err) {
    return { ok: false, reason: "assign_failed" };
  }
  if (structureState[SERVICE_EXPORT] !== wrapper) return { ok: false, reason: "assign_failed" };

  function restore() {
    if (structureState[SERVICE_EXPORT] !== wrapper) return false;
    structureState[SERVICE_EXPORT] = original;
    return true;
  }

  return { ok: true, reason: null, original, restore };
}

module.exports = { SERVICE_EXPORT, wrapServiceStateExport };
