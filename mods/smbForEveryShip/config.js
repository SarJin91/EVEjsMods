"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { IGNORE_ENV: OVERRIDE_IGNORE_ENV, overridePathOf, readOverrideFile } = require("./lib/settingsOverride");
const { DEFAULT_RIG_RATIOS_PERMILLE } = require("./lib/rigCapacity");

const MOD_ID = "smbForEveryShip";
const KEYS = Object.freeze({
  enabled: "EVEJS_SMB_ENABLED",
  volumeRatio: "EVEJS_SMB_VOLUME_RATIO",
  excludedGroupIds: "EVEJS_SMB_EXCLUDED_GROUP_IDS",
  maxCapacityM3: "EVEJS_SMB_MAX_CAPACITY_M3",
  fittingService: "EVEJS_SMB_FITTING_SERVICE",
  verbose: "EVEJS_SMB_VERBOSE",
  mode: "EVEJS_SMB_MODE",
  rigRatios: "EVEJS_SMB_RIG_RATIOS",
});
const MODES = Object.freeze(["global", "rig"]);
const LEGACY_KEYS = Object.freeze({
  enabled: "EVEJS_SOLO_SMB_FOR_EVERY_SHIP",
  volumeRatio: "EVEJS_SOLO_SMB_RATIO_PERMILLE",
  excludedGroupIds: "EVEJS_SOLO_SMB_EXCLUDED_GROUP_IDS",
  maxCapacityM3: "EVEJS_SOLO_SMB_MAX_CAPACITY_M3",
  fittingService: "EVEJS_SOLO_SMB_FITTING_SERVICE",
});
const VOLUME_RATIO_RANGE = Object.freeze({ min: 0.001, max: 10 });
const RATIO_DECIMALS = 3;
const RATIO_SCALE = 10 ** RATIO_DECIMALS;

/** [[typeID, permille], ...] -> "typeID:ratio,..." in typeID order. */
function rigRatiosText(pairs) {
  return [...pairs].sort((a, b) => a[0] - b[0]).map(([typeID, permille]) => `${typeID}:${permille / RATIO_SCALE}`)
    .join(",");
}

const DEFAULTS = Object.freeze({
  enabled: false,
  volumeRatio: 0.75,
  excludedGroupIds: Object.freeze([29]),
  maxCapacityM3: 0,
  fittingService: false,
  verbose: false,
  mode: "global",
  rigRatios: rigRatiosText(DEFAULT_RIG_RATIOS_PERMILLE),
});
const LEGACY_PERMILLE_RANGE = Object.freeze({ min: 1, max: 10000 });
const ID_LIST_FIELD = "excludedGroupIds";
const TRUE_WORDS = Object.freeze(["1", "true", "yes", "on", "enabled"]);
const FALSE_WORDS = Object.freeze(["0", "false", "no", "off", "disabled"]);

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function isBlank(value) {
  return value == null || (!Array.isArray(value) && String(value).trim() === "");
}

function readEnvFile(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (_) { return {}; }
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

/** @returns {boolean|null} null = not a boolean word. */
function readBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const normalized = String(value).trim().toLowerCase();
  if (TRUE_WORDS.includes(normalized)) return true;
  if (FALSE_WORDS.includes(normalized)) return false;
  return null;
}

/** @returns {number|null} the ratio when it is a number in VOLUME_RATIO_RANGE with at most RATIO_DECIMALS decimals. */
function parseVolumeRatio(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\s*[+]?(\d+(\.\d*)?|\.\d+)\s*$/u.test(value)) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  if (numeric < VOLUME_RATIO_RANGE.min || numeric > VOLUME_RATIO_RANGE.max) return null;
  if (Math.abs(numeric * RATIO_SCALE - Math.round(numeric * RATIO_SCALE)) > 1e-9) return null;
  return numeric;
}

/**
 * "typeID:ratio,..." or { typeID: ratio } -> frozen [[typeID, permille], ...] in typeID order.
 * @returns {Array<[number, number]>|null} null = not a non-empty map of positive type IDs to volume ratios.
 */
function parseRigRatios(value) {
  let entries;
  if (typeof value === "string") {
    entries = value.split(",").map((part) => part.trim()).filter((part) => part !== "").map((part) => {
      const separator = part.indexOf(":");
      return separator > 0 ? [part.slice(0, separator).trim(), part.slice(separator + 1).trim()] : [part, null];
    });
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    entries = Object.entries(value);
  } else {
    return null;
  }
  if (entries.length === 0) return null;
  const seen = new Set();
  const pairs = [];
  for (const [rawTypeId, rawRatio] of entries) {
    if (!/^\d+$/u.test(String(rawTypeId))) return null;
    const typeID = Number(rawTypeId);
    const ratio = parseVolumeRatio(rawRatio);
    if (!Number.isSafeInteger(typeID) || typeID <= 0 || ratio === null || seen.has(typeID)) return null;
    seen.add(typeID);
    pairs.push(Object.freeze([typeID, Math.round(ratio * RATIO_SCALE)]));
  }
  return Object.freeze(pairs.sort((a, b) => a[0] - b[0]));
}

function readSettings(modDir, problems) {
  const file = path.join(modDir, "settings.json");
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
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
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    problems.push("settings.json must contain an object");
    return {};
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (hasOwn(DEFAULTS, key)) out[key] = value[key];
    else problems.push(`settings.json: unknown setting ${key}`);
  }
  return out;
}

/** EVEJS_DATA_ROOT (trim, path.resolve) or <repo>/_local, + mods/smbForEveryShip. */
function resolveDataDir(env, modDir) {
  const configured = String((env && env.EVEJS_DATA_ROOT) || "").trim();
  const root = configured ? path.resolve(configured)
    : path.join(path.resolve(modDir || __dirname, "..", ".."), "_local");
  return path.join(root, "mods", MOD_ID);
}

/** field -> an override value of the JSON type of the default ({} without a file). */
function overrideValuesOf(modDir, env, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  const preview = opts.overrideValues !== null && typeof opts.overrideValues === "object"
    && !Array.isArray(opts.overrideValues) && env[OVERRIDE_IGNORE_ENV] !== "1";
  const values = preview ? opts.overrideValues
    : readOverrideFile(opts.overrideFilePath || overridePathOf(resolveDataDir(env, modDir)), env).values;
  const out = {};
  for (const field of Object.keys(DEFAULTS)) {
    if (!hasOwn(values, field)) continue;
    const value = values[field];
    const kind = typeof DEFAULTS[field];
    const ok = field === ID_LIST_FIELD
      ? (typeof value === "string" && value.trim() !== "") || (Array.isArray(value) && value.every((v) => typeof v === "number"))
      : typeof value === kind && (kind === "boolean" || kind === "string" || (kind === "number" && Number.isFinite(value)));
    if (ok) out[field] = value;
  }
  return out;
}

/**
 * Layers (the higher wins per field): DEFAULTS < settings.json < .env of the mod < process env < panel override.
 * In both env layers a non-blank new key wins; otherwise the legacy key of the field is read.
 * Never throws and never logs.
 */
function load(modDir, environment = process.env, options = {}) {
  const env = environment || {};
  const problems = [];
  const legacyKeysUsed = [];
  const fileValues = readEnvFile(path.join(modDir, ".env"));
  const settings = readSettings(modDir, problems);
  const over = overrideValuesOf(modDir, env, options);

  const pick = (field) => {
    if (hasOwn(over, field)) return { raw: over[field], legacy: false, from: "settings.override.json" };
    for (const layer of [env, fileValues]) {
      const key = KEYS[field];
      if (!isBlank(layer[key])) return { raw: layer[key], legacy: false, from: key };
      const legacyKey = LEGACY_KEYS[field];
      if (legacyKey && !isBlank(layer[legacyKey])) return { raw: layer[legacyKey], legacy: true, from: legacyKey };
    }
    if (hasOwn(settings, field)) return { raw: settings[field], legacy: false, from: "settings.json" };
    return null;
  };
  const noteLegacy = (picked) => {
    if (picked && picked.legacy && !legacyKeysUsed.includes(picked.from)) legacyKeysUsed.push(picked.from);
  };

  const readFlag = (field) => {
    const picked = pick(field);
    noteLegacy(picked);
    if (!picked || isBlank(picked.raw)) return DEFAULTS[field];
    const value = readBoolean(picked.raw);
    if (value === null) {
      problems.push(`${field} must be true or false (${picked.from})`);
      return DEFAULTS[field];
    }
    return value;
  };

  const readRatio = () => {
    const picked = pick("volumeRatio");
    noteLegacy(picked);
    if (!picked || isBlank(picked.raw)) return DEFAULTS.volumeRatio;
    if (picked.legacy) {
      const permille = Number(picked.raw);
      if (!Number.isInteger(permille) || permille < LEGACY_PERMILLE_RANGE.min || permille > LEGACY_PERMILLE_RANGE.max) {
        problems.push(`${picked.from} must be an integer from ${LEGACY_PERMILLE_RANGE.min} to `
          + `${LEGACY_PERMILLE_RANGE.max} (per mille of the hull volume)`);
        return DEFAULTS.volumeRatio;
      }
      return permille / RATIO_SCALE;
    }
    const ratio = parseVolumeRatio(picked.raw);
    if (ratio === null) {
      problems.push(`volumeRatio must be a number from ${VOLUME_RATIO_RANGE.min} to ${VOLUME_RATIO_RANGE.max} `
        + `with at most ${RATIO_DECIMALS} decimals, e.g. 0.75 (got ${JSON.stringify(picked.raw)} from ${picked.from})`);
      return DEFAULTS.volumeRatio;
    }
    return ratio;
  };

  const readNonNegative = (field) => {
    const picked = pick(field);
    noteLegacy(picked);
    if (!picked || isBlank(picked.raw)) return DEFAULTS[field];
    const numeric = typeof picked.raw === "boolean" ? NaN : Number(picked.raw);
    if (!Number.isFinite(numeric) || numeric < 0) {
      problems.push(`${field} must be a finite number of 0 or more, 0 = no limit (${picked.from})`);
      return DEFAULTS[field];
    }
    return numeric;
  };

  const readIdList = (field) => {
    const picked = pick(field);
    noteLegacy(picked);
    if (!picked || isBlank(picked.raw)) return DEFAULTS[field];
    const parts = Array.isArray(picked.raw) ? picked.raw : String(picked.raw).split(",").map((part) => part.trim());
    const values = [];
    for (const part of parts) {
      const numeric = (typeof part === "string" && part === "") || typeof part === "boolean" ? NaN : Number(part);
      if (!Number.isInteger(numeric) || numeric <= 0) {
        problems.push(`${field} must be a comma-separated list of integers greater than 0 (${picked.from})`);
        return DEFAULTS[field];
      }
      if (!values.includes(numeric)) values.push(numeric);
    }
    return Object.freeze(values);
  };

  const readMode = () => {
    const picked = pick("mode");
    if (!picked || isBlank(picked.raw)) return DEFAULTS.mode;
    const mode = typeof picked.raw === "string" ? picked.raw.trim().toLowerCase() : null;
    if (!MODES.includes(mode)) {
      problems.push(`mode must be one of ${MODES.join(", ")} (got ${JSON.stringify(picked.raw)} from ${picked.from})`);
      return DEFAULTS.mode;
    }
    return mode;
  };

  const readRigRatios = () => {
    const picked = pick("rigRatios");
    const fallback = parseRigRatios(DEFAULTS.rigRatios);
    if (!picked || isBlank(picked.raw)) return fallback;
    const pairs = parseRigRatios(picked.raw);
    if (pairs === null) {
      problems.push("rigRatios must be a comma-separated list of typeID:ratio with distinct type IDs greater than 0 "
        + `and ratios from ${VOLUME_RATIO_RANGE.min} to ${VOLUME_RATIO_RANGE.max} with at most ${RATIO_DECIMALS} `
        + `decimals, e.g. 341650:0.5 (${picked.from})`);
      return fallback;
    }
    return pairs;
  };

  const enabled = readFlag("enabled");
  const volumeRatio = readRatio();
  const excludedGroupIds = readIdList("excludedGroupIds");
  const maxCapacityM3 = readNonNegative("maxCapacityM3");
  const fittingService = readFlag("fittingService");
  const verbose = readFlag("verbose");
  const mode = readMode();
  const rigRatiosPermille = readRigRatios();
  return Object.freeze({
    enabled,
    volumeRatio,
    ratioPermille: Math.round(volumeRatio * RATIO_SCALE),
    excludedGroupIds,
    maxCapacityM3,
    fittingService,
    verbose,
    mode,
    rigRatios: rigRatiosText(rigRatiosPermille),
    rigRatiosPermille,
    legacyKeysUsed: Object.freeze(legacyKeysUsed),
    problems: Object.freeze(problems),
  });
}

module.exports = {
  DEFAULTS,
  KEYS,
  LEGACY_KEYS,
  LEGACY_PERMILLE_RANGE,
  MODES,
  MOD_ID,
  RATIO_DECIMALS,
  VOLUME_RATIO_RANGE,
  load,
  parseRigRatios,
  parseVolumeRatio,
  readBoolean,
  readEnvFile,
  resolveDataDir,
};
