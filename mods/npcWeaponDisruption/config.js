"use strict";

const fs = require("fs");
const path = require("path");
const { IGNORE_ENV: OVERRIDE_IGNORE_ENV, overridePathOf, readOverrideFile } = require("./lib/settingsOverride");

const DATA_ID = "npcWeaponDisruption";

const DEFAULTS = Object.freeze({
  enabled: true,
  entityMissiles: true,
  rangeGate: true,
  statsLogMinutes: 10,
});

const ENV = Object.freeze({
  enabled: "EVEJS_NPCWD_ENABLED",
  entityMissiles: "EVEJS_NPCWD_ENTITY_MISSILES",
  rangeGate: "EVEJS_NPCWD_RANGE_GATE",
  statsLogMinutes: "EVEJS_NPCWD_STATS_MINUTES",
});

function parseValue(key, raw) {
  const def = DEFAULTS[key];
  if (typeof def === "boolean") {
    if (typeof raw === "boolean") return raw;
    const s = String(raw).trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(s)) return true;
    if (["0", "false", "no", "off"].includes(s)) return false;
    return def;
  }
  if (typeof def === "number") {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : def;
  }
  return def;
}

function resolveDataDir(env, modDir) {
  const configured = String((env && env.EVEJS_DATA_ROOT) || "").trim();
  const root = configured ? path.resolve(configured) : path.join(path.resolve(modDir, "..", ".."), "_local");
  return path.join(root, "mods", DATA_ID);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sameKind(value, def) {
  if (typeof def === "boolean") return typeof value === "boolean";
  if (typeof def === "number") return typeof value === "number" && Number.isFinite(value);
  return false;
}

function overrideValuesOf(options, env) {
  if (isPlainObject(options.overrideValues) && env[OVERRIDE_IGNORE_ENV] !== "1") return options.overrideValues;
  return readOverrideFile(options.overrideFilePath
    || overridePathOf(resolveDataDir(env, options.modDir || __dirname)), env).values;
}

function loadConfig(options = {}) {
  const env = options.env || process.env;
  const settingsPath = options.settingsPath || path.join(__dirname, "settings.json");
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) || {};
  } catch (_error) {
    settings = {};
  }
  if (!isPlainObject(settings)) settings = {};
  const over = overrideValuesOf(options, env);
  const config = {};
  for (const key of Object.keys(DEFAULTS)) {
    let value = DEFAULTS[key];
    if (Object.prototype.hasOwnProperty.call(settings, key)) value = parseValue(key, settings[key]);
    if (env[ENV[key]] !== undefined && env[ENV[key]] !== "") value = parseValue(key, env[ENV[key]]);
    if (Object.prototype.hasOwnProperty.call(over, key) && sameKind(over[key], DEFAULTS[key])) {
      value = parseValue(key, over[key]);
    }
    config[key] = value;
  }
  return Object.freeze(config);
}

module.exports = { DEFAULTS, ENV, loadConfig, resolveDataDir };
