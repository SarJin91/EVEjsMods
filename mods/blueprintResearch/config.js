"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { IGNORE_ENV, overridePathOf, readOverrideFile } = require("./lib/settingsOverride");
const { parseCategoryPercents } = require("./lib/core/gating");

const MOD_ID = "blueprintResearch";
const ENV_PREFIX = "EVEJS_BPR_";

const SPEC = Object.freeze({
  enabled: { type: "bool", def: true },
  discoveryEnabled: { type: "bool", def: true },
  claimEnabled: { type: "bool", def: true },
  debugCommands: { type: "bool", def: false },
  log: { type: "bool", def: true },
  logSummaryEvery: { type: "int", def: 50, min: 0 },
  pointsToBpo: { type: "int", def: 1000, min: 1 },
  shipPointsMultiplier: { type: "int", def: 5, min: 1 },
  pointsScaleEnabled: { type: "bool", def: true },
  pointsScaleReferenceValue: { type: "number", def: 40000, min: 1 },
  pointsScaleExponent: { type: "number", def: 0.3, min: 0, max: 1 },
  pointsScaleMin: { type: "int", def: 100, min: 1 },
  pointsScaleMax: { type: "int", def: 50000, min: 1 },
  pointsScaleStep: { type: "int", def: 50, min: 1 },
  pointsScaleRecipeDepth: { type: "int", def: 8, min: 0, max: 16 },
  pointsScalePlaceholderValue: { type: "number", def: 50, min: 0 },
  scanPoints: { type: "int", def: 25, min: 0 },
  killPoints: { type: "int", def: 50, min: 0 },
  dropChance: { type: "number", def: 0.02, min: 0, max: 1 },
  bpoShare: { type: "number", def: 0.10, min: 0, max: 1 },
  bpcLimitPerType: { type: "int", def: 5, min: 0 },
  bpoDropLimitPerType: { type: "int", def: 1, min: 0 },
  bpcRuns: { type: "int", def: 10, min: 1 },
  bpcRunsShip: { type: "int", def: 1, min: 1 },
  scanMemoryMs: { type: "int", def: 7200000, min: 60000 },
  maxScanEntries: { type: "int", def: 5000, min: 1 },
  scanIncludeCharges: { type: "bool", def: true },
  discoveryLoadoutPrefixes: { type: "stringList", def: Object.freeze(["lne_fit_"]), noEnv: true },
  discoveryVanillaShips: { type: "bool", def: true },
  excludeTypeIdMin: { type: "int", def: 340000 },
  excludeTypeIdMax: { type: "int", def: 349999 },
  generatedBlueprintsEnabled: { type: "bool", def: true },
  generatedBlueprintTypeIdMin: { type: "int", def: 342000, min: 1 },
  generatedBlueprintTypeIdMax: { type: "int", def: 346999, min: 1 },
  seedSalt: { type: "string", def: "blueprintResearch" },
  statusListLimit: { type: "int", def: 5, min: 1, max: 20 },
  starterEnabled: { type: "bool", def: true },
  starterTypeIds: { type: "intList", def: Object.freeze([443, 597, 603, 594, 587, 450, 562, 484, 10629,
    499, 246, 222, 185, 2512, 212]), noEnv: true },
  starterExternalEnabled: { type: "bool", def: true },
  starterMaxTypes: { type: "int", def: 32, min: 1, max: 500 },
  starterClaimCooldownMs: { type: "int", def: 0, min: 0 },
  marketFilterEnabled: { type: "bool", def: true },
  marketFilterCategoryIds: { type: "intList", def: Object.freeze([9]), noEnv: true },
  marketFilterBuys: { type: "bool", def: true },
  marketFilterSummaries: { type: "bool", def: true },
  marketSeedOrderIdMin: { type: "digits", def: "2000000000000000000" },
  noPointsEnabled: { type: "bool", def: true },
  noPointsEventRetentionMs: { type: "int", def: 2592000000, min: 3600000 },
  noPointsPruneBatch: { type: "int", def: 5000, min: 1, max: 100000 },
  clientWindowEnabled: { type: "bool", def: true },
  clientHandshakeHashes: { type: "stringList",
    def: Object.freeze(["c9c35b26438d26e455f10898bad5c67907510543908a760c1e781ae89894036a"]), noEnv: true },
  maxClientPayloadBytes: { type: "int", def: 45056, min: 1, max: 49152 },
  clientProbeEnabled: { type: "bool", def: true },
  clientNeocomEnabled: { type: "bool", def: true },
  rpcMinIntervalMs: { type: "int", def: 500, min: 0 },
  reportMinIntervalMs: { type: "int", def: 60000, min: 0 },
  reportMaxPairs: { type: "int", def: 64, min: 1, max: 64 },
  reportMaxValueChars: { type: "int", def: 96, min: 1, max: 96 },
  codexPageSize: { type: "int", def: 40, min: 5, max: 100 },
  codexMaxPage: { type: "int", def: 500, min: 1 },
  codexFilterMaxChars: { type: "int", def: 48, min: 1, max: 96 },
  codexScanRowsMax: { type: "int", def: 20, min: 1, max: 50 },
  codexScanTypesMax: { type: "int", def: 24, min: 1, max: 64 },
  codexPollMs: { type: "int", def: 5000, min: 1000 },
  catalogRetryMs: { type: "int", def: 60000, min: 1000, max: 3600000 },
  analysisEnabled: { type: "bool", def: true },
  analysisPoints: { type: "int", def: 10, min: 0 },
  analysisPointsPerRun: { type: "bool", def: true },
  analysisMaxItems: { type: "int", def: 20, min: 1, max: 50 },
  analysisListMax: { type: "int", def: 200, min: 1, max: 1000 },
  analysisQuoteTtlMs: { type: "int", def: 120000, min: 10000 },
  analysisRecoverMax: { type: "int", def: 500, min: 1 },
  analysisBlockedSingletonCategoryIds: { type: "intList", def: Object.freeze([6]), noEnv: true },
  usageEnabled: { type: "bool", def: true },
  usageModulesEnabled: { type: "bool", def: true },
  usageChargesEnabled: { type: "bool", def: true },
  usageHullsEnabled: { type: "bool", def: true },
  usageCountPlayerTargets: { type: "bool", def: false },
  usageCyclesPerPoint: { type: "int", def: 20, min: 1 },
  usageChargeCyclesPerPoint: { type: "int", def: 50, min: 1 },
  usageHullMsPerPoint: { type: "int", def: 60000, min: 1000 },
  usageDailyPointsPerType: { type: "int", def: 50, min: 0 },
  usageDailyPointsPerCharacter: { type: "int", def: 300, min: 0 },
  usageMaxPercent: { type: "int", def: 50, min: 0, max: 100 },
  usageCombatGraceMs: { type: "int", def: 30000, min: 0 },
  usageSampleMs: { type: "int", def: 10000, min: 1000 },
  usageFlushMs: { type: "int", def: 60000, min: 5000 },
  usageMinCycleMs: { type: "int", def: 500, min: 100 },
  usageMaxActivationMs: { type: "int", def: 21600000, min: 60000 },
  usageMaxTracked: { type: "int", def: 4000, min: 1 },
  usageMaxPending: { type: "int", def: 20000, min: 1 },
  usagePendingIdleMs: { type: "int", def: 3600000, min: 60000, max: 604800000 },
  usageFlushMaxRows: { type: "int", def: 500, min: 1, max: 5000 },
  usageDailyRetentionDays: { type: "int", def: 7, min: 1 },
  usageDailyPruneBatch: { type: "int", def: 5000, min: 1 },
  flowEnabled: { type: "bool", def: true },
  flowFactor: { type: "number", def: 0.5, min: 0, max: 1 },
  flowMaxDepth: { type: "int", def: 4, min: 1, max: 8 },
  flowMaxNodesPerGrant: { type: "int", def: 64, min: 1, max: 512 },
  flowDailyPointsPerType: { type: "int", def: 250, min: 0 },
  flowDailyPointsPerCharacter: { type: "int", def: 2000, min: 0 },
  flowMaxPercent: { type: "int", def: 100, min: 0, max: 100 },
  flowSources: { type: "stringList",
    def: Object.freeze(["scan", "kill", "analysis", "usage", "lab", "debug"]), noEnv: true },
  claimComponentPercent: { type: "int", def: 25, min: 0, max: 100 },
  reactionFormulasEnabled: { type: "bool", def: true },
  packPathsEnabled: { type: "bool", def: true },
  packPathsFile: { type: "string", def: "" },
  coverageReportEnabled: { type: "bool", def: true },
  coverageLogExamples: { type: "int", def: 5, min: 0, max: 20 },
  coverageCombatCategoryIds: { type: "intList", def: Object.freeze([6, 7, 8, 18, 87]), noEnv: true },
  labEnabled: { type: "bool", def: true },
  labRecipeEfficiency: { type: "number", def: 0.1, min: 0, max: 1 },
  labRecipeDepth: { type: "int", def: 1, min: 1, max: 2 },
  labDatacorePoints: { type: "number", def: 5, min: 0 },
  labDatacoreGroupIds: { type: "intList", def: Object.freeze([333]), noEnv: true },
  labRelatedEfficiency: { type: "number", def: 0.02, min: 0, max: 1 },
  labDailyPointsPerType: { type: "int", def: 200, min: 0 },
  labDailyPointsPerCharacter: { type: "int", def: 1000, min: 0 },
  labMaxPercent: { type: "int", def: 100, min: 0, max: 100 },
  labMaxItems: { type: "int", def: 20, min: 1, max: 50 },
  labQuoteTtlMs: { type: "int", def: 120000, min: 10000 },
  labInputsPageSize: { type: "int", def: 40, min: 5, max: 200 },
  labOverridesFile: { type: "string", def: "" },
  codexTreeEnabled: { type: "bool", def: true },
  codexTreeMaxDepth: { type: "int", def: 4, min: 1, max: 6 },
  codexTreeMaxNodes: { type: "int", def: 80, min: 10, max: 128 },
  gatingEnabled: { type: "bool", def: false },
  gatingRequirePercent: { type: "int", def: 50, min: 1, max: 100 },
  gatingMaxPrerequisites: { type: "int", def: 3, min: 1, max: 16 },
  gatingMinShare: { type: "number", def: 0.05, min: 0, max: 1 },
  gatingInventionPrerequisite: { type: "bool", def: true },
  gatingCategoryPercents: { type: "stringList", def: Object.freeze([]), noEnv: true },
});

const FLOW_SOURCE = "flow";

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
  if (spec.type === "int" && !Number.isSafeInteger(numeric)) return { ok: false };
  if (spec.min !== undefined && numeric < spec.min) return { ok: false };
  if (spec.max !== undefined && numeric > spec.max) return { ok: false };
  return { ok: true, value: numeric };
}

function parseValue(value, spec) {
  switch (spec.type) {
    case "bool":
      return parseBool(value);
    case "int":
    case "number":
      return parseNumber(value, spec);
    case "string": {
      const text = typeof value === "string" ? value.trim() : "";
      return text === "" ? { ok: false } : { ok: true, value: text };
    }
    case "stringList":
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === "")) return { ok: false };
      return { ok: true, value: Object.freeze([...value]) };
    case "intList":
      if (!Array.isArray(value) || value.some((item) => !Number.isSafeInteger(item) || item <= 0)) return { ok: false };
      return { ok: true, value: Object.freeze([...value]) };
    case "digits": {
      const text = typeof value === "string" ? value.trim() : "";
      return /^[1-9]\d*$/.test(text) ? { ok: true, value: text } : { ok: false };
    }
    default:
      return { ok: false };
  }
}

function rangeText(spec) {
  if (spec.type === "bool") return "true or false";
  if (spec.type === "stringList") return "a list of non-empty strings";
  if (spec.type === "intList") return "a list of positive integers";
  if (spec.type === "digits") return "a positive whole number written as a string of digits";
  if (spec.type === "string") return "a non-empty string";
  const kind = spec.type === "int" ? "an integer" : "a number";
  if (spec.min !== undefined && spec.max !== undefined) return `${kind} from ${spec.min} to ${spec.max}`;
  if (spec.min !== undefined) return `${kind} >= ${spec.min}`;
  return kind;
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

function applyEnv(settings, env, warnings) {
  for (const [key, spec] of Object.entries(SPEC)) {
    if (spec.noEnv === true) continue;
    const envKey = envKeyOf(key);
    if (!Object.prototype.hasOwnProperty.call(env, envKey)) continue;
    const raw = env[envKey];
    if (raw === undefined || String(raw).trim() === "") continue;
    const parsed = parseValue(raw, spec);
    if (parsed.ok) settings[key] = parsed.value;
    else warnings.push(`${envKey} must be ${rangeText(spec)} - kept ${JSON.stringify(settings[key])}`);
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
  for (const [minKey, maxKey] of [["excludeTypeIdMin", "excludeTypeIdMax"],
    ["generatedBlueprintTypeIdMin", "generatedBlueprintTypeIdMax"], ["pointsScaleMin", "pointsScaleMax"]]) {
    if (settings[minKey] <= settings[maxKey]) continue;
    warnings.push(`${minKey} is above ${maxKey} - both kept at their defaults`);
    settings[minKey] = DEFAULTS[minKey];
    settings[maxKey] = DEFAULTS[maxKey];
  }
  if (settings.flowSources.includes(FLOW_SOURCE)) {
    warnings.push(`flowSources must not contain "${FLOW_SOURCE}" - entry dropped`);
    settings.flowSources = Object.freeze(settings.flowSources.filter((source) => source !== FLOW_SOURCE));
  }
  const categoryPercents = parseCategoryPercents(settings.gatingCategoryPercents);
  if (categoryPercents.problems.length > 0) {
    warnings.push(...categoryPercents.problems);
    settings.gatingCategoryPercents = Object.freeze(settings.gatingCategoryPercents
      .filter((item) => parseCategoryPercents([item]).problems.length === 0));
  }
  return { settings, warnings, dataDir };
}

module.exports = { MOD_ID, ENV_PREFIX, SPEC, DEFAULTS, IGNORE_ENV, envKeyOf, resolveDataDir, loadConfig };
