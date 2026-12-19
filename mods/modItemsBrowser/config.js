"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { IGNORE_ENV, overridePathOf, readOverrideFile } = require("./lib/settingsOverride");

const MOD_ID = "modItemsBrowser";
const ENV_PREFIX = "EVEJS_MIB_";

const SPEC = Object.freeze({
  enabled: { type: "bool", def: true },
  clientWindowEnabled: { type: "bool", def: true },
  clientNeocomEnabled: { type: "bool", def: true },
  pageSize: { type: "number", integer: true, def: 50, min: 10, max: 200 },
  maxFacetEntries: { type: "number", integer: true, def: 60, min: 10, max: 200 },
  rpcMinIntervalMs: { type: "number", integer: true, def: 250, min: 0, max: 60000 },
  maxClientPayloadBytes: { type: "number", integer: true, def: 16384, min: 1, max: 49152 },
  maxCatalogTypes: { type: "number", integer: true, def: 20000, min: 1, max: 1000000 },
  clientHandshakeHashes: { type: "stringList", noEnv: true, minItems: 1, maxItems: 8, pattern: /^[0-9a-f]{64}$/,
    label: "sha256 hex strings",
    def: Object.freeze(["c9c35b26438d26e455f10898bad5c67907510543908a760c1e781ae89894036a"]) },
});

const DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(SPEC).map(([key, spec]) => [key, spec.def])));

const TRUE_WORDS = Object.freeze(["1", "true", "on", "yes"]);
const FALSE_WORDS = Object.freeze(["0", "false", "off", "no"]);
const ENV_LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;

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

function parseNumber(value, spec) {
  if (typeof value === "boolean" || value === null || (typeof value === "string" && value.trim() === "")) {
    return { ok: false };
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return { ok: false };
  if (spec.integer === true && !Number.isInteger(numeric)) return { ok: false };
  if (spec.min !== undefined && numeric < spec.min) return { ok: false };
  if (spec.max !== undefined && numeric > spec.max) return { ok: false };
  return { ok: true, value: numeric };
}

function parseStringList(value, spec) {
  if (!Array.isArray(value)) return { ok: false };
  if (value.length < spec.minItems || value.length > spec.maxItems
    || value.some((item) => typeof item !== "string" || !spec.pattern.test(item))) {
    return { ok: false };
  }
  return { ok: true, value: Object.freeze([...value]) };
}

function parseValue(value, spec) {
  if (spec.type === "bool") return parseBool(value);
  if (spec.type === "number") return parseNumber(value, spec);
  if (spec.type === "stringList") return parseStringList(value, spec);
  return { ok: false };
}

function rangeText(spec) {
  if (spec.type === "bool") return "true or false";
  if (spec.type === "stringList") return `a list of ${spec.minItems} to ${spec.maxItems} ${spec.label}`;
  const kind = spec.integer === true ? "an integer" : "a number";
  return `${kind} from ${spec.min} to ${spec.max}`;
}

function applyLayer(settings, values, source, warnings) {
  if (!isPlainObject(values)) return;
  for (const [key, spec] of Object.entries(SPEC)) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
    const parsed = parseValue(values[key], spec);
    if (parsed.ok) settings[key] = parsed.value;
    else warnings.push(`${source} ${key} must be ${rangeText(spec)} - kept ${JSON.stringify(settings[key])}`);
  }
}

function applyEnv(settings, env, source, warnings) {
  for (const [key, spec] of Object.entries(SPEC)) {
    if (spec.noEnv === true) continue;
    const envKey = envKeyOf(key);
    if (!Object.prototype.hasOwnProperty.call(env, envKey)) continue;
    const raw = env[envKey];
    if (raw === undefined || String(raw).trim() === "") continue;
    const parsed = parseValue(raw, spec);
    if (parsed.ok) settings[key] = parsed.value;
    else warnings.push(`${source}${envKey} must be ${rangeText(spec)} - kept ${JSON.stringify(settings[key])}`);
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

function readEnvFile(modDir, warnings) {
  let text;
  try {
    text = fs.readFileSync(path.join(modDir, ".env"), "utf8");
  } catch (err) {
    if (!err || err.code !== "ENOENT") warnings.push(".env cannot be read - ignored");
    return {};
  }
  const values = {};
  String(text).split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === "" || line.trim().startsWith("#")) return;
    const match = ENV_LINE.exec(line);
    if (match) values[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
    else warnings.push(`.env line ${index + 1} is not KEY=value - ignored`);
  });
  return values;
}

function loadConfig({ env = process.env, modDir = __dirname, overrideFilePath } = {}) {
  const base = env || {};
  const warnings = [];
  const settings = { ...DEFAULTS };
  const dataDir = resolveDataDir(base, modDir);
  try {
    applyLayer(settings, readSettingsFile(modDir, warnings), "settings.json", warnings);
    applyEnv(settings, readEnvFile(modDir, warnings), ".env ", warnings);
    applyEnv(settings, base, "", warnings);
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
