"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { IGNORE_ENV, overridePathOf, readOverrideFile } = require("./lib/settingsOverride");

const MOD_ID = "createNewEden";
const ENV_PREFIX = "EVEJS_CREATE_NEW_EDEN_";

const SPEC = Object.freeze({
  enabled: { type: "bool", def: false },
  galaxyEnabled: { type: "bool", def: false },
  outsideShiftLy: { type: "integer", def: 1000, min: 100, max: 10000 },
  outsideMinGapLy: { type: "integer", def: 20, min: 11, max: 1000 },
  wormholeSkipCapitals: { type: "bool", def: true },
  maxClientPayloadBytes: { type: "integer", def: 32768, min: 1, max: 49152 },
  maxClientDataBytes: { type: "integer", def: 98304, min: 1, max: 1048576 },
  clientHandshakeHashes: { type: "stringList", noEnv: true, minItems: 1, maxItems: 8, pattern: /^[0-9a-f]{64}$/,
    label: "sha256 hex strings",
    def: Object.freeze(["c9c35b26438d26e455f10898bad5c67907510543908a760c1e781ae89894036a"]) },
});

const DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(SPEC).map(([key, spec]) => [key, spec.def])));

const TRUE_WORDS = Object.freeze(["1", "true", "on", "yes"]);
const FALSE_WORDS = Object.freeze(["0", "false", "off", "no"]);

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function envKeyOf(key) {
  return `${ENV_PREFIX}${key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()}`;
}

function parseBool(value) {
  if (typeof value === "boolean") return { ok: true, value };
  const word = String(value).trim().toLowerCase();
  if (TRUE_WORDS.includes(word)) return { ok: true, value: true };
  if (FALSE_WORDS.includes(word)) return { ok: true, value: false };
  return { ok: false };
}

function parseInteger(value, spec) {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return { ok: false };
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric) || numeric < spec.min || numeric > spec.max) return { ok: false };
  return { ok: true, value: numeric };
}

function parseStringList(value, spec) {
  if (!Array.isArray(value) || value.length < spec.minItems || value.length > spec.maxItems) return { ok: false };
  if (value.some((item) => typeof item !== "string" || !spec.pattern.test(item))) return { ok: false };
  return { ok: true, value: Object.freeze([...value]) };
}

function parseValue(value, spec) {
  if (spec.type === "bool") return parseBool(value);
  if (spec.type === "integer") return parseInteger(value, spec);
  return parseStringList(value, spec);
}

function rangeText(spec) {
  if (spec.type === "bool") return "true or false";
  if (spec.type === "integer") return `an integer from ${spec.min} to ${spec.max}`;
  return `a list of ${spec.minItems} to ${spec.maxItems} ${spec.label}`;
}

function applyValue(settings, key, value, label, warnings) {
  const parsed = parseValue(value, SPEC[key]);
  if (parsed.ok) settings[key] = parsed.value;
  else warnings.push(`${label} must be ${rangeText(SPEC[key])} - kept ${JSON.stringify(settings[key])}`);
}

function applyLayer(settings, values, source, warnings) {
  if (!isPlainObject(values)) return;
  for (const key of Object.keys(SPEC)) {
    if (has(values, key)) applyValue(settings, key, values[key], `${source} ${key}`, warnings);
  }
}

function applyEnv(settings, env, warnings) {
  for (const key of Object.keys(SPEC)) {
    const name = envKeyOf(key);
    if (SPEC[key].noEnv === true || env[name] === undefined || String(env[name]).trim() === "") continue;
    applyValue(settings, key, env[name], name, warnings);
  }
}

function resolveDataDir(env, modDir) {
  const configured = String((env && env.EVEJS_DATA_ROOT) || "").trim();
  const root = configured ? path.resolve(configured)
    : path.join(path.resolve(modDir || __dirname, "..", ".."), "_local");
  return path.join(root, "mods", MOD_ID);
}

function readSettingsFile(modDir, warnings) {
  let text;
  try {
    text = fs.readFileSync(path.join(modDir, "settings.json"), "utf8");
  } catch (err) {
    if (!err || err.code !== "ENOENT") warnings.push("settings.json cannot be read - defaults used");
    return {};
  }
  try {
    const doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (isPlainObject(doc)) return doc;
  } catch (_err) {
  }
  warnings.push("settings.json is not a JSON object - defaults used");
  return {};
}

function loadConfig({ env = process.env, modDir = __dirname, overrideFilePath } = {}) {
  const base = env || {};
  const warnings = [];
  const settings = { ...DEFAULTS };
  const dataDir = resolveDataDir(base, modDir);
  try {
    applyLayer(settings, readSettingsFile(modDir, warnings), "settings.json", warnings);
    applyEnv(settings, base, warnings);
    const read = readOverrideFile(overrideFilePath || overridePathOf(dataDir), base);
    warnings.push(...read.warnings);
    applyLayer(settings, read.values, "settings.override.json", warnings);
  } catch (err) {
    warnings.push(`config failed (${(err && err.message) || err}) - defaults used`);
    return { settings: { ...DEFAULTS }, warnings, dataDir };
  }
  return { settings, warnings, dataDir };
}

module.exports = { MOD_ID, ENV_PREFIX, SPEC, DEFAULTS, IGNORE_ENV, envKeyOf, resolveDataDir, loadConfig };
