"use strict";

const MOD_ID = "sharedStorePerfFix";
const NEED = Object.freeze({ DEFAULTS: "object", KEYS: "object", load: "function" });

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createSharedStorePerfFixReader(deps) {
  const loaded = deps && deps.loaded;
  if (!loaded || loaded.ok !== true || !loaded.exports) {
    return { ok: false, reason: (loaded && loaded.reason) || "CONFIG_MISSING" };
  }
  const cfg = loaded.exports;
  const env = deps.env || process.env;
  const r = cfg.load(loaded.modDir, env);
  if (!isPlainObject(r)) return { ok: false, reason: "CONFIG_SHAPE" };
  if (Array.isArray(r.problems) && r.problems.length > 0) return { ok: false, reason: "CONFIG_INVALID" };
  const values = {};
  for (const key of Object.keys(cfg.DEFAULTS)) {
    if (Object.prototype.hasOwnProperty.call(r, key)) values[key] = r[key];
  }
  const frozen = Object.freeze(values);
  return { ok: true, provider: Object.freeze({ modId: MOD_ID, readOnly: true, current: () => frozen }) };
}

module.exports = { MOD_ID, NEED, createSharedStorePerfFixReader };
