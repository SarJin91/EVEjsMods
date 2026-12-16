"use strict";

const NEED = Object.freeze({ DEFAULTS: "object", loadConfig: "function" });

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createSpecConfigReader(modId, deps) {
  const loaded = deps && deps.loaded;
  if (!loaded || loaded.ok !== true || !loaded.exports) {
    return { ok: false, reason: (loaded && loaded.reason) || "CONFIG_MISSING" };
  }
  const cfg = loaded.exports;
  if (!isPlainObject(cfg.DEFAULTS) || typeof cfg.loadConfig !== "function") return { ok: false, reason: "CONFIG_SHAPE" };
  const env = deps.env || process.env;
  const r = cfg.loadConfig({ env, modDir: loaded.modDir });
  if (!isPlainObject(r) || !isPlainObject(r.settings)) return { ok: false, reason: "CONFIG_SHAPE" };
  const values = {};
  for (const key of Object.keys(cfg.DEFAULTS)) {
    if (Object.prototype.hasOwnProperty.call(r.settings, key)) values[key] = r.settings[key];
  }
  const frozen = Object.freeze(values);
  return { ok: true, provider: Object.freeze({ modId, readOnly: true, current: () => frozen }) };
}

const readerFor = (modId) => (deps) => createSpecConfigReader(modId, deps);

module.exports = { NEED, createSpecConfigReader, readerFor };
