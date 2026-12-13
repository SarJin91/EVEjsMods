"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SCHEMA = Object.freeze({
  enabled: Object.freeze({ env: "EVEJS_POSANYWHERE_ENABLED", type: "boolean", default: true }),
  snapToMoon: Object.freeze({ env: "EVEJS_POSANYWHERE_SNAP_TO_MOON", type: "boolean", default: false }),
  allowFieldOverlap: Object.freeze({ env: "EVEJS_POSANYWHERE_ALLOW_FIELD_OVERLAP", type: "boolean", default: false }),
  minFieldGapMeters: Object.freeze({
    env: "EVEJS_POSANYWHERE_MIN_FIELD_GAP_M",
    type: "integer",
    default: 0,
    min: 0,
    max: 1000000,
  }),
});

const DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(SCHEMA).map(([field, spec]) => [field, spec.default])));
const KEYS = Object.freeze(Object.fromEntries(Object.entries(SCHEMA).map(([field, spec]) => [field, spec.env])));

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

function readEnvFile(file) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (_error) {
    return {};
  }
  const result = {};
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (value.length >= 2 && ["\"", "'"].includes(value[0]) && value.endsWith(value[0])) value = value.slice(1, -1);
    if (key) result[key] = value;
  }
  return result;
}

function readSettings(modDir, problems) {
  let text;
  try {
    text = fs.readFileSync(path.join(modDir, "settings.json"), "utf8");
  } catch (_error) {
    return {};
  }
  let value;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (_error) {
    problems.push("settings.json is not valid JSON");
    return {};
  }
  if (value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    problems.push("settings.json must contain an object");
    return {};
  }
  return value;
}

function parseBoolean(value) {
  if (typeof value === "boolean") return { ok: true, value };
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on", "enabled"].includes(normalized)) return { ok: true, value: true };
  if (["0", "false", "no", "off", "disabled"].includes(normalized)) return { ok: true, value: false };
  return { ok: false };
}

function parseInteger(value, spec) {
  let numeric = null;
  if (typeof value === "number" && Number.isInteger(value)) numeric = value;
  else if (typeof value === "string" && /^\s*-?\d+\s*$/u.test(value)) numeric = Number(value);
  if (numeric === null || !Number.isSafeInteger(numeric)) return { ok: false };
  if (numeric < spec.min || numeric > spec.max) return { ok: false };
  return { ok: true, value: numeric };
}

function coerce(field, raw, source, problems) {
  const spec = SCHEMA[field];
  const parsed = spec.type === "boolean" ? parseBoolean(raw) : parseInteger(raw, spec);
  if (parsed.ok) return parsed;
  const expected = spec.type === "boolean"
    ? "a boolean (1/0, true/false, on/off)"
    : `an integer ${spec.min}..${spec.max}`;
  problems.push(`${source} ${spec.env} must be ${expected}, got ${JSON.stringify(String(raw))}`);
  return parsed;
}

function load(modDir, environment = process.env) {
  const env = environment || {};
  const problems = [];
  const values = { ...DEFAULTS };
  try {
    const settings = readSettings(modDir, problems);
    for (const field of Object.keys(settings)) {
      if (!hasOwn(SCHEMA, field)) continue;
      if (isBlank(settings[field])) continue;
      const parsed = coerce(field, settings[field], "settings.json", problems);
      if (parsed.ok) values[field] = parsed.value;
    }
    const fileValues = readEnvFile(path.join(modDir, ".env"));
    for (const [source, layer] of [[".env", fileValues], ["env", env]]) {
      for (const field of Object.keys(SCHEMA)) {
        const raw = layer[SCHEMA[field].env];
        if (isBlank(raw)) continue;
        const parsed = coerce(field, raw, source, problems);
        if (parsed.ok) values[field] = parsed.value;
      }
    }
  } catch (error) {
    problems.push(`configuration could not be read: ${error && error.message ? error.message : String(error)}`);
  }
  return Object.freeze({ ...values, problems: Object.freeze(problems) });
}

module.exports = {
  DEFAULTS,
  KEYS,
  SCHEMA,
  load,
  parseBoolean,
  readEnvFile,
};
