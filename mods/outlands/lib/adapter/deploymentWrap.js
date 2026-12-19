"use strict";

const { WRAPPED } = require("./methodWrap");

const DEPLOY_EXPORT = "deployStructureFromInventoryItem";

function wrapDeployExport(exportsObject, getPolicy) {
  if (exportsObject === null || typeof exportsObject !== "object") return { ok: false, reason: "exports_missing" };
  const original = exportsObject[DEPLOY_EXPORT];
  if (typeof original !== "function") return { ok: false, reason: "export_missing" };
  if (original[WRAPPED] === true) return { ok: false, reason: "already_wrapped" };

  const wrapper = function outlandsDeployStructure() {
    let policy = null;
    try {
      policy = getPolicy();
    } catch (_err) {
      policy = null;
    }
    if (!policy || typeof policy.deploy !== "function") return original.apply(this, arguments);
    return policy.deploy(original, this, arguments);
  };
  wrapper[WRAPPED] = true;
  try {
    exportsObject[DEPLOY_EXPORT] = wrapper;
  } catch (_err) {
    return { ok: false, reason: "assign_failed" };
  }
  if (exportsObject[DEPLOY_EXPORT] !== wrapper) return { ok: false, reason: "assign_failed" };

  function restore() {
    if (exportsObject[DEPLOY_EXPORT] !== wrapper) return false;
    exportsObject[DEPLOY_EXPORT] = original;
    return true;
  }

  return { ok: true, reason: null, original, restore };
}

module.exports = { DEPLOY_EXPORT, wrapDeployExport };
