"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { IGNORE_ENV, overridePathOf, readOverrideFile } = require("./lib/settingsOverride");
const { SITE_KINDS, PRESET_NAMES, DEFAULT_PRESET } = require("./lib/fittedNpcs/presets");
const { standInPairsOf } = require("./lib/fittedNpcs/demand");
const { skillLevelsValid } = require("./lib/starter/pack");

const MOD_ID = "outlands";
const ENV_PREFIX = "EVEJS_OUTLANDS_";
const MAX_STAND_IN_PAIRS = 32;
const MAX_STARTER_SKILLS = 32;
const SKILL_LEVELS_LABEL = "skill levels typeID:level (level 1 to 5, each skill once)";

function noRepeats(items) {
  return new Set(items).size === items.length;
}

function standInPairsValid(items) {
  return standInPairsOf(items).length === items.length;
}

const SPEC = Object.freeze({
  enabled: { type: "bool", def: true },
  industryJobSpeedMultiplier: { type: "number", def: 1000, min: 0, minExclusive: true },
  industrySpeedOverride: { type: "choice", def: "ifDefault", choices: Object.freeze(["ifDefault", "always", "off"]) },
  stationsEnabled: { type: "bool", def: true },
  stationFreeCorporation: { type: "bool", def: true },
  stationFreeAlliance: { type: "bool", def: true },
  stationGrantSkills: { type: "bool", def: true },
  stationPublicDocking: { type: "bool", def: true },
  stationAnchoringMinutes: { type: "number", integer: true, def: 15, min: 3, max: 1440 },
  stationMiniPerPilot: { type: "number", integer: true, def: 2, min: 0 },
  stationStandardPerPilot: { type: "number", integer: true, def: 1, min: 0 },
  stationHugePerPilot: { type: "number", integer: true, def: 1, min: 0 },
  stationAbandonGuard: { type: "bool", def: true },
  stationAbandonRefreshMinutes: { type: "number", integer: true, def: 360, min: 10, max: 1440 },
  stationAbandonHoldHours: { type: "number", integer: true, def: 168, min: 96, max: 336 },
  stationBuiltInServices: { type: "bool", def: true },
  stationBuiltInReprocessing: { type: "bool", def: true },
  stationBuiltInManufacturing: { type: "bool", def: true },
  stationBuiltInCloneBay: { type: "bool", def: true },
  stationServicesRetryMinutes: { type: "number", integer: true, def: 10, min: 1, max: 1440 },
  hangarLimitsEnabled: { type: "bool", def: true },
  stationMiniShipLimit: { type: "number", integer: true, def: 5, min: 0 },
  stationStandardShipLimit: { type: "number", integer: true, def: 10, min: 0 },
  stationHugeShipLimit: { type: "number", integer: true, def: 20, min: 0 },
  stationMiniHangarVolumeLimit: { type: "number", def: 200000000, min: 0 },
  stationStandardHangarVolumeLimit: { type: "number", def: 200000000, min: 0 },
  stationHugeHangarVolumeLimit: { type: "number", def: 200000000, min: 0 },
  hangarIndustryCheck: { type: "bool", def: true },
  hangarContainerDepth: { type: "number", integer: true, def: 4, min: 1, max: 16 },
  stationsWindowEnabled: { type: "bool", def: true },
  clientNeocomEnabled: { type: "bool", def: true },
  stationsWindowPollSeconds: { type: "number", integer: true, def: 10, min: 3, max: 120 },
  stationsWindowDestroyedHours: { type: "number", integer: true, def: 168, min: 0, max: 720 },
  rpcMinIntervalMs: { type: "number", integer: true, def: 1000, min: 0, max: 60000 },
  maxClientPayloadBytes: { type: "number", integer: true, def: 24576, min: 1, max: 49152 },
  iceAnomaliesEnabled: { type: "bool", def: true },
  iceAnomalyDensity: { type: "number", def: 0.5, min: 0, max: 1 },
  iceAnomalySeed: { type: "number", integer: true, def: 1, min: 0, max: 2147483647 },
  iceAnomalySlotsPerSystem: { type: "number", integer: true, def: 1, min: 1, max: 5 },
  iceBuyOrdersEnabled: { type: "bool", def: true },
  iceBuyPriceHeavyWater: { type: "number", def: 110, min: 0 },
  iceBuyPriceLiquidOzone: { type: "number", def: 90, min: 0 },
  iceBuyPriceHeliumIsotopes: { type: "number", def: 715, min: 0 },
  iceBuyPriceStrontiumClathrates: { type: "number", def: 4235, min: 0 },
  iceBuyPriceOxygenIsotopes: { type: "number", def: 590, min: 0 },
  iceBuyPriceNitrogenIsotopes: { type: "number", def: 575, min: 0 },
  iceBuyPriceHydrogenIsotopes: { type: "number", def: 545, min: 0 },
  iceBuyOrderQuantity: { type: "number", integer: true, def: 1000000, min: 1, max: 100000000 },
  iceBuyOrderRefillBelow: { type: "number", integer: true, def: 100000, min: 0, max: 100000000 },
  iceBuyOrdersMaxPlacePerPass: { type: "number", integer: true, def: 200, min: 1, max: 5000 },
  iceBuyOrdersPassSeconds: { type: "number", integer: true, def: 30, min: 5, max: 3600 },
  iceBuyOrdersRefreshMinutes: { type: "number", integer: true, def: 60, min: 5, max: 1440 },
  gateFuelEnabled: { type: "bool", def: true },
  gateFuelTypeIds: { type: "intList", def: Object.freeze([16274, 17887, 17888, 17889]) },
  gateFuelTonnesPerUnit: { type: "number", def: 500, min: 1 },
  gateFuelMinUnits: { type: "number", integer: true, def: 1, min: 0 },
  gateFuelMaxUnits: { type: "number", integer: true, def: 10000, min: 1 },
  gateFuelFreeGroupIds: { type: "intList", def: Object.freeze([29, 31, 237]) },
  gateFuelBayEnabled: { type: "bool", def: true },
  gateFuelBayJumps: { type: "number", integer: true, def: 4, min: 1, max: 1000 },
  gateFuelBayMinM3: { type: "number", def: 1, min: 0 },
  starterKitEnabled: { type: "bool", def: true },
  starterKitTypeIds: { type: "intList", noEnv: true, def: Object.freeze([37450, 341700]) },
  starterKitSurvivalEnabled: { type: "bool", def: true },
  starterKitSurvivalTypeIds: { type: "intList", noEnv: true, def: Object.freeze([2046, 523, 377, 399, 2454, 2486]) },
  starterKitMiningEnabled: { type: "bool", def: true },
  starterKitMiningTypeIds: { type: "intList", noEnv: true, def: Object.freeze([32880, 483, 10246]) },
  starterSkillsEnabled: { type: "bool", def: true },
  starterSurvivalSkillLevels: { type: "stringList", text: true, noEnv: true, minItems: 0, maxItems: MAX_STARTER_SKILLS,
    pattern: /^\d+:[1-5]$/, check: skillLevelsValid, label: SKILL_LEVELS_LABEL,
    def: Object.freeze(["3393:2", "3416:2", "24241:2", "3436:2"]) },
  starterMiningSkillLevels: { type: "stringList", text: true, noEnv: true, minItems: 0, maxItems: MAX_STARTER_SKILLS,
    pattern: /^\d+:[1-5]$/, check: skillLevelsValid, label: SKILL_LEVELS_LABEL,
    def: Object.freeze(["3386:3", "32918:3", "3438:2", "3436:2"]) },
  gateTollEnabled: { type: "bool", def: false },
  gateTollIskPerTonne: { type: "number", def: 1, min: 0 },
  gateTollMinIsk: { type: "number", integer: true, def: 100, min: 0 },
  gateTollMaxIsk: { type: "number", integer: true, def: 10000000, min: 0 },
  repairCostEnabled: { type: "bool", def: true },
  repairCostMultiplier: { type: "number", def: 10, min: 0, minExclusive: true, max: 1000 },
  empireMarketEnabled: { type: "bool", def: true },
  empireMarketFreeFactionIds: { type: "intList",
    def: Object.freeze([500010, 500011, 500012, 500019, 500020, 500029]) },
  empireMarketAllowedCategoryIds: { type: "intList", def: Object.freeze([9, 16, 25, 42]) },
  empireMarketAllowedGroupIds: { type: "intList", def: Object.freeze([423, 711, 4168]) },
  empireMarketExemptTypeIds: { type: "intList", def: Object.freeze([]) },
  empireMarketRestrictStructures: { type: "bool", def: false },
  empireMarketRefuseListings: { type: "bool", def: true },
  sellTypeGuardEnabled: { type: "bool", def: true },
  fogOfWarEnabled: { type: "bool", def: true },
  fogOfWarSystemItemsKeepGroupIds: { type: "intList", def: Object.freeze([6, 10]) },
  clientHandshakeHashes: { type: "stringList", noEnv: true, minItems: 1, maxItems: 8, pattern: /^[0-9a-f]{64}$/,
    label: "sha256 hex strings",
    def: Object.freeze(["c9c35b26438d26e455f10898bad5c67907510543908a760c1e781ae89894036a"]) },
  insuranceBlockEnabled: { type: "bool", def: true },
  fullLootEnabled: { type: "bool", def: true },
  medicalCloneRuleEnabled: { type: "bool", def: true },
  medicalCloneNeedsCloneBay: { type: "bool", def: true },
  mapVisitedOnlyEnabled: { type: "bool", def: true },
  mapVisitedOnlyStyle: { type: "choice", def: "neighbors", choices: Object.freeze(["neighbors", "dim", "hide"]) },
  mapVisitedOnlyFetchMinIntervalMs: { type: "number", integer: true, def: 5000, min: 1000, max: 60000 },
  mapVisitedOnlyProbe: { type: "bool", def: false },
  fittedNpcsEnabled: { type: "bool", def: true },
  fittedNpcsDifficulty: { type: "choice", def: DEFAULT_PRESET, choices: PRESET_NAMES },
  fittedNpcsSiteKinds: { type: "stringList", text: true, minItems: 0, maxItems: SITE_KINDS.length,
    choices: SITE_KINDS, check: noRepeats, label: `site kinds without repeats (${SITE_KINDS.join(", ")})`,
    noneWord: "none", def: SITE_KINDS },
  fittedNpcsIncursions: { type: "bool", def: false },
  fittedNpcsStandInFactions: { type: "stringList", text: true, minItems: 0, maxItems: MAX_STAND_IN_PAIRS,
    pattern: /^\d+:\d+$/, check: standInPairsValid,
    label: "faction ID pairs from:to (positive IDs, from differs from to, each from once)",
    def: Object.freeze([]) },
  ringGalaxyEnabled: { type: "bool", def: false },
  ringGalaxySeed: { type: "text", pattern: /^[A-Za-z0-9_.-]{1,64}$/,
    label: "1 to 64 letters, digits, dots, dashes or underscores", def: "outlands" },
  ringGalaxySystemsPerFaction: { type: "number", integer: true, def: 80, min: 20, max: 160 },
  ringGalaxyZoneMinJumps: { type: "number", integer: true, def: 3, min: 1, max: 8 },
  ringGalaxyAllowEnclaves: { type: "bool", def: true },
  ringGalaxyCoreFactionIds: { type: "intList", def: Object.freeze([500019]) },
  ringGalaxyEmpireFactionIds: { type: "intList", def: Object.freeze([500001, 500002, 500003, 500004]) },
  ringGalaxyPirateFactionIds: { type: "intList", def: Object.freeze([500010, 500011, 500012, 500020, 500025]) },
  ringGalaxyIncludePochven: { type: "bool", def: true },
  ringGalaxyWormholeSkipCapitals: { type: "bool", def: true },
  ringGalaxyWormholeKspaceStaticShare: { type: "number", def: 1, min: 0, max: 1 },
  ringGalaxyClientProbe: { type: "bool", def: false },
});

const RING_GALAXY_FACTION_KEYS = Object.freeze([
  "ringGalaxyCoreFactionIds", "ringGalaxyEmpireFactionIds", "ringGalaxyPirateFactionIds",
]);

const ABANDON_WARNING_HOURS = 72;

const VOLUME_ALIAS = Object.freeze({
  key: "stationHangarVolumeLimit",
  spec: Object.freeze({ type: "number", min: 0 }),
  sizes: Object.freeze([
    Object.freeze({ size: "mini", key: "stationMiniHangarVolumeLimit" }),
    Object.freeze({ size: "standard", key: "stationStandardHangarVolumeLimit" }),
    Object.freeze({ size: "huge", key: "stationHugeHangarVolumeLimit" }),
  ]),
});

const DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(SPEC).map(([key, spec]) => [key, spec.def])));

const TRUE_WORDS = Object.freeze(["1", "true", "on", "yes"]);
const FALSE_WORDS = Object.freeze(["0", "false", "off", "no"]);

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
  if (spec.minExclusive === true && numeric <= spec.min) return { ok: false };
  if (spec.max !== undefined && numeric > spec.max) return { ok: false };
  return { ok: true, value: numeric };
}

function parseIntList(value) {
  let items;
  if (Array.isArray(value)) items = value;
  else if (typeof value === "string") items = value.split(",").map((part) => part.trim()).filter((part) => part !== "");
  else return { ok: false };
  const ids = [];
  for (const item of items) {
    if (typeof item === "boolean" || item === null || (typeof item === "string" && !/^\d+$/.test(item))) {
      return { ok: false };
    }
    const numeric = Number(item);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) return { ok: false };
    ids.push(numeric);
  }
  return { ok: true, value: Object.freeze(ids) };
}

function stringItemOk(item, spec) {
  if (typeof item !== "string") return false;
  if (spec.pattern && !spec.pattern.test(item)) return false;
  return !spec.choices || spec.choices.includes(item);
}

function parseStringList(value, spec) {
  const trim = (item) => (typeof item === "string" ? item.trim() : item);
  if (spec.noneWord && typeof value === "string" && value.trim().toLowerCase() === spec.noneWord) {
    return { ok: true, value: Object.freeze([]) };
  }
  let items;
  if (Array.isArray(value)) items = spec.text === true ? value.map(trim) : value;
  else if (spec.text === true && typeof value === "string") {
    items = value.split(",").map((part) => part.trim()).filter((part) => part !== "");
  } else return { ok: false };
  if (items.length < spec.minItems || items.length > spec.maxItems
    || items.some((item) => !stringItemOk(item, spec))) {
    return { ok: false };
  }
  if (typeof spec.check === "function" && !spec.check(items)) return { ok: false };
  return { ok: true, value: Object.freeze([...items]) };
}

function parseValue(value, spec) {
  switch (spec.type) {
    case "bool":
      return parseBool(value);
    case "number":
      return parseNumber(value, spec);
    case "choice": {
      const text = typeof value === "string" ? value.trim().toLowerCase() : "";
      const match = spec.choices.find((choice) => choice.toLowerCase() === text);
      return match === undefined ? { ok: false } : { ok: true, value: match };
    }
    case "stringList":
      return parseStringList(value, spec);
    case "text": {
      const text = typeof value === "string" ? value.trim() : "";
      return spec.pattern.test(text) ? { ok: true, value: text } : { ok: false };
    }
    case "intList":
      return parseIntList(value);
    default:
      return { ok: false };
  }
}

function rangeText(spec) {
  if (spec.type === "bool") return "true or false";
  if (spec.type === "choice") return `one of ${spec.choices.join(", ")}`;
  if (spec.type === "stringList") {
    const none = spec.noneWord ? ` or ${spec.noneWord}` : "";
    return `a list of ${spec.minItems} to ${spec.maxItems} ${spec.label}${none}`;
  }
  if (spec.type === "intList") return "a list of positive integers";
  if (spec.type === "text") return spec.label;
  const kind = spec.integer === true ? "an integer" : "a number";
  if (spec.minExclusive === true && spec.max !== undefined) return `${kind} > ${spec.min} and <= ${spec.max}`;
  if (spec.minExclusive === true) return `${kind} > ${spec.min}`;
  if (spec.min !== undefined && spec.max !== undefined) return `${kind} from ${spec.min} to ${spec.max}`;
  if (spec.min !== undefined) return `${kind} >= ${spec.min}`;
  return kind;
}

function listText(words) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function applyVolumeAlias(settings, raw, setInLayer, label, warnings, rejected) {
  const parsed = parseValue(raw, VOLUME_ALIAS.spec);
  if (!parsed.ok) {
    warnings.push(`${label} must be ${rangeText(VOLUME_ALIAS.spec)} - ignored`);
    return;
  }
  const applied = VOLUME_ALIAS.sizes.filter((entry) => !setInLayer(entry.key));
  for (const entry of applied) {
    settings[entry.key] = parsed.value;
    rejected.delete(entry.key);
  }
  const sizes = applied.length > 0 ? `applied to ${listText(applied.map((entry) => entry.size))}` : "not applied";
  warnings.push(`${label} is replaced by the per-size keys - ${sizes}`);
}

function applyLayer(settings, values, source, warnings, rejected) {
  if (!isPlainObject(values)) return;
  const has = (key) => Object.prototype.hasOwnProperty.call(values, key);
  if (has(VOLUME_ALIAS.key)) {
    applyVolumeAlias(settings, values[VOLUME_ALIAS.key], has, `${source} ${VOLUME_ALIAS.key}`, warnings, rejected);
  }
  for (const [key, spec] of Object.entries(SPEC)) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
    if (spec.noneWord && typeof values[key] === "string" && values[key].trim() === "") continue;
    const parsed = parseValue(values[key], spec);
    if (parsed.ok) {
      settings[key] = parsed.value;
      rejected.delete(key);
    } else {
      warnings.push(`${source} ${key} must be ${rangeText(spec)} - kept ${JSON.stringify(settings[key])}`);
      rejected.add(key);
    }
  }
}

function applyEnv(settings, env, warnings, rejected) {
  const has = (key) => {
    const envKey = envKeyOf(key);
    return Object.prototype.hasOwnProperty.call(env, envKey) && env[envKey] !== undefined
      && String(env[envKey]).trim() !== "";
  };
  if (has(VOLUME_ALIAS.key)) {
    applyVolumeAlias(settings, env[envKeyOf(VOLUME_ALIAS.key)], has, envKeyOf(VOLUME_ALIAS.key), warnings, rejected);
  }
  for (const [key, spec] of Object.entries(SPEC)) {
    if (spec.noEnv === true) continue;
    const envKey = envKeyOf(key);
    if (!Object.prototype.hasOwnProperty.call(env, envKey)) continue;
    const raw = env[envKey];
    if (raw === undefined) continue;
    if (String(raw).trim() === "") continue;
    const parsed = parseValue(raw, spec);
    if (parsed.ok) {
      settings[key] = parsed.value;
      rejected.delete(key);
    } else {
      warnings.push(`${envKey} must be ${rangeText(spec)} - kept ${JSON.stringify(settings[key])}`);
      rejected.add(key);
    }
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
  const rejected = new Set();
  const dataDir = resolveDataDir(base, modDir);
  try {
    applyLayer(settings, readSettingsFile(modDir, warnings), "settings.json", warnings, rejected);
    applyEnv(settings, base, warnings, rejected);
    const read = readOverrideFile(overrideFilePath || overridePathOf(dataDir), base);
    warnings.push(...read.warnings);
    applyLayer(settings, read.values, "settings.override.json", warnings, rejected);
  } catch (err) {
    warnings.push(`config failed (${(err && err.message) || err}) - defaults used`);
    return { settings: { ...DEFAULTS }, warnings, dataDir };
  }
  if (rejected.has("industryJobSpeedMultiplier") && settings.industrySpeedOverride !== "off") {
    warnings.push("industryJobSpeedMultiplier is invalid - the EveJS industry speed is left unchanged");
    settings.industrySpeedOverride = "off";
  }
  if (settings.stationAbandonHoldHours * 60 <= ABANDON_WARNING_HOURS * 60 + settings.stationAbandonRefreshMinutes) {
    warnings.push(`stationAbandonHoldHours must exceed ${ABANDON_WARNING_HOURS} hours plus `
      + "stationAbandonRefreshMinutes - both kept at their defaults");
    settings.stationAbandonHoldHours = DEFAULTS.stationAbandonHoldHours;
    settings.stationAbandonRefreshMinutes = DEFAULTS.stationAbandonRefreshMinutes;
  }
  if (settings.iceBuyOrderRefillBelow > settings.iceBuyOrderQuantity) {
    warnings.push("iceBuyOrderRefillBelow must not exceed iceBuyOrderQuantity - kept at iceBuyOrderQuantity");
    settings.iceBuyOrderRefillBelow = settings.iceBuyOrderQuantity;
  }
  if (settings.gateFuelMinUnits > settings.gateFuelMaxUnits) {
    warnings.push("gateFuelMinUnits must not exceed gateFuelMaxUnits - both kept at their defaults");
    settings.gateFuelMinUnits = DEFAULTS.gateFuelMinUnits;
    settings.gateFuelMaxUnits = DEFAULTS.gateFuelMaxUnits;
  }
  if (settings.gateTollMinIsk > settings.gateTollMaxIsk) {
    warnings.push("gateTollMinIsk must not exceed gateTollMaxIsk - both kept at their defaults");
    settings.gateTollMinIsk = DEFAULTS.gateTollMinIsk;
    settings.gateTollMaxIsk = DEFAULTS.gateTollMaxIsk;
  }
  const factionLists = RING_GALAXY_FACTION_KEYS.map((key) => settings[key]);
  const factionIds = factionLists.flat();
  if (factionLists.some((list) => list.length === 0) || new Set(factionIds).size !== factionIds.length) {
    warnings.push("ring galaxy faction lists must be non-empty and must not share IDs"
      + " - all three kept at their defaults");
    for (const key of RING_GALAXY_FACTION_KEYS) settings[key] = DEFAULTS[key];
  }
  return { settings, warnings, dataDir };
}

module.exports = { MOD_ID, ENV_PREFIX, SPEC, DEFAULTS, IGNORE_ENV, envKeyOf, resolveDataDir, loadConfig };
