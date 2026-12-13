"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ENV_PREFIX = "EVEJS_DANGERNPC_";

const SCHEMA = Object.freeze({
  "enabled": Object.freeze({ type: "boolean", default: true }),
  "roles.focusFire": Object.freeze({ type: "boolean", default: true }),
  "roles.tackle": Object.freeze({ type: "boolean", default: true }),
  "roles.neut": Object.freeze({ type: "boolean", default: true }),
  "roles.logistics": Object.freeze({ type: "boolean", default: true }),
  "fits.dpsEnabled": Object.freeze({ type: "boolean", default: false }),
  "driver.intervalMs": Object.freeze({ type: "integer", default: 2000, min: 500, max: 10000 }),
  "driver.sceneMissingExpireMs": Object.freeze({ type: "integer", default: 300000, min: 0, max: 86400000 }),
  "limits.maxFleets": Object.freeze({ type: "integer", default: 32, min: 1, max: 256 }),
  "limits.maxMembersPerFleet": Object.freeze({ type: "integer", default: 40, min: 2, max: 200 }),
  "limits.maxFleetsPerPass": Object.freeze({ type: "integer", default: 16, min: 1, max: 256 }),
  "limits.maxOrdersPerPass": Object.freeze({ type: "integer", default: 64, min: 1, max: 1000 }),
  "planner.primaryMaxRangeMeters": Object.freeze({ type: "integer", default: 150000, min: 10000, max: 500000 }),
  "planner.tackleLeashMeters": Object.freeze({ type: "integer", default: 30000, min: 5000, max: 100000 }),
  "planner.neutMinCapPermille": Object.freeze({ type: "integer", default: 100, min: 0, max: 1000 }),
  "planner.logiMinNeedPermille": Object.freeze({ type: "integer", default: 50, min: 1, max: 1000 }),
  "planner.logiFollowRangeMeters": Object.freeze({ type: "integer", default: 15000, min: 1000, max: 100000 }),
  "strength.horizonSec": Object.freeze({ type: "integer", default: 60, min: 1, max: 600 }),
  "strength.neutPermilleEach": Object.freeze({ type: "integer", default: 50, min: 0, max: 500 }),
  "strength.tacklePermilleEach": Object.freeze({ type: "integer", default: 25, min: 0, max: 500 }),
  "strength.maxSupportBonusPermille": Object.freeze({ type: "integer", default: 500, min: 0, max: 2000 }),
  "telemetry.statsLogIntervalMs": Object.freeze({ type: "integer", default: 600000, min: 0, max: 86400000 }),
});

const TRUE_WORDS = Object.freeze(["1", "true", "yes", "on"]);
const FALSE_WORDS = Object.freeze(["0", "false", "no", "off"]);

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function envNameOf(key) {
  return ENV_PREFIX + key.split(".").map((part) => part.replace(/([a-z0-9])([A-Z])/gu, "$1_$2").toUpperCase()).join("_");
}

const ENV_TO_KEY = Object.freeze(Object.fromEntries(Object.keys(SCHEMA).map((key) => [envNameOf(key), key])));

function readBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const word = String(value).trim().toLowerCase();
  if (TRUE_WORDS.includes(word)) return true;
  if (FALSE_WORDS.includes(word)) return false;
  return null;
}

function readInteger(value) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value !== "string" || !/^\s*-?\d+\s*$/u.test(value)) return null;
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : null;
}

function readEnvFile(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (_error) { return {}; }
  const result = {};
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (value.length >= 2 && ["\"", "'"].includes(value[0]) && value.endsWith(value[0])) value = value.slice(1, -1);
    result[key] = value;
  }
  return result;
}

function flattenSettings(value, prefix, out) {
  for (const name of Object.keys(value)) {
    const key = prefix ? `${prefix}.${name}` : name;
    const item = value[name];
    if (item && typeof item === "object" && !Array.isArray(item) && !hasOwn(SCHEMA, key)) flattenSettings(item, key, out);
    else out.push([key, item]);
  }
  return out;
}

function readSettings(modDir, warnings) {
  let text;
  try { text = fs.readFileSync(path.join(modDir, "settings.json"), "utf8"); } catch (_error) { return []; }
  let value;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (_error) {
    warnings.push("settings.json is not valid JSON; ignored");
    return [];
  }
  if (value === null) return [];
  if (typeof value !== "object" || Array.isArray(value)) {
    warnings.push("settings.json must contain an object; ignored");
    return [];
  }
  return flattenSettings(value, "", []);
}

function coerce(key, raw, source, warnings) {
  const spec = SCHEMA[key];
  if (spec.type === "boolean") {
    const parsed = readBoolean(raw);
    if (parsed === null) {
      warnings.push(`${source} ${key}: not a boolean (${String(raw)}); ignored`);
      return { ok: false };
    }
    return { ok: true, value: parsed };
  }
  const parsed = readInteger(raw);
  if (parsed === null) {
    warnings.push(`${source} ${key}: not an integer (${String(raw)}); ignored`);
    return { ok: false };
  }
  const clamped = Math.min(spec.max, Math.max(spec.min, parsed));
  if (clamped !== parsed) warnings.push(`${source} ${key}: ${parsed} outside ${spec.min}-${spec.max}; using ${clamped}`);
  return { ok: true, value: clamped };
}

function nest(flat) {
  const out = {};
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split(".");
    let node = out;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!hasOwn(node, parts[i])) node[parts[i]] = {};
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = value;
  }
  for (const value of Object.values(out)) if (value && typeof value === "object") Object.freeze(value);
  return out;
}

/**
 * Layers: defaults < settings.json < mod .env file < process environment (EVEJS_DANGERNPC_*).
 * @param {{modDir?:string, env?:object}} [options]
 */
function loadConfig(options = {}) {
  const modDir = options.modDir || __dirname;
  const env = options.env || process.env;
  const warnings = [];
  const flat = {};
  for (const [key, spec] of Object.entries(SCHEMA)) flat[key] = spec.default;

  for (const [key, raw] of readSettings(modDir, warnings)) {
    if (!hasOwn(SCHEMA, key)) {
      warnings.push(`settings.json: unknown setting ${key}; ignored`);
      continue;
    }
    const result = coerce(key, raw, "settings.json", warnings);
    if (result.ok) flat[key] = result.value;
  }

  const applyEnv = (source, values) => {
    for (const name of Object.keys(values)) {
      if (!name.startsWith(ENV_PREFIX)) continue;
      const raw = values[name];
      if (raw === undefined || String(raw).trim() === "") continue;
      if (!hasOwn(ENV_TO_KEY, name)) {
        warnings.push(`${source}: unknown key ${name}; ignored`);
        continue;
      }
      const key = ENV_TO_KEY[name];
      const result = coerce(key, raw, name, warnings);
      if (result.ok) flat[key] = result.value;
    }
  };
  applyEnv(".env", readEnvFile(path.join(modDir, ".env")));
  applyEnv("env", env);

  const config = nest(flat);
  config.warnings = Object.freeze(warnings);
  return Object.freeze(config);
}

module.exports = { SCHEMA, ENV_PREFIX, envNameOf, loadConfig };
