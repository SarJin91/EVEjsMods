"use strict";

const DAY_MS = 86400000;
const KEY_PREFIX = "srf";
const EVENT_TYPE = "SITE_REINFORCEMENT_RESERVED";
const AGGREGATE = "lne_site_reinf";
const STUB_DISABLED = "disabled_by_config";
const STUB_STOPPED = "stopped";
const START_FAILED = "SITE_REINF_START_FAILED";
const DEPENDENCY_UNAVAILABLE = "SITE_REINF_DEPENDENCY_UNAVAILABLE";
const COMMANDER = "commander";
const BANDS = Object.freeze([1, 2, 3]);
const SEC_CLASSES = Object.freeze(["highsec", "lowsec", "nullsec"]);
const MAX_GROUP_COUNT = 12;

const REASON = Object.freeze({
  NOT_SITE_KILL: "NOT_SITE_KILL",
  NOT_COMBAT_ANOMALY: "NOT_COMBAT_ANOMALY",
  EXCLUDED_SITE: "EXCLUDED_SITE",
  FACTION_OFF: "FACTION_OFF",
  FACTION_MISMATCH: "FACTION_MISMATCH",
  SEC_CLASS: "SEC_CLASS",
  STANDING_UNKNOWN: "STANDING_UNKNOWN",
  STANDING_OK: "STANDING_OK",
  TOO_FEW_KILLS: "TOO_FEW_KILLS",
  SITE_WAVES_MAX: "SITE_WAVES_MAX",
  WAVE_GAP: "WAVE_GAP",
  CHANCE_MISS: "CHANCE_MISS",
  INVALID_INPUT: "INVALID_INPUT",
  SEAM_UNAVAILABLE: "SEAM_UNAVAILABLE",
  DUPLICATE: "DUPLICATE",
  LIMIT_SYSTEM: "LIMIT_SYSTEM",
  LIMIT_DAY: "LIMIT_DAY",
  TX_FAILED: "TX_FAILED",
  RESERVE_REFUSED: "RESERVE_REFUSED",
  SPAWN_FAILED: "SPAWN_FAILED",
  THREW: "THREW",
});

const DECISION_REASONS = Object.freeze([REASON.NOT_SITE_KILL, REASON.NOT_COMBAT_ANOMALY, REASON.EXCLUDED_SITE,
  REASON.FACTION_OFF, REASON.FACTION_MISMATCH, REASON.SEC_CLASS, REASON.STANDING_UNKNOWN, REASON.STANDING_OK,
  REASON.TOO_FEW_KILLS, REASON.SITE_WAVES_MAX, REASON.WAVE_GAP, REASON.CHANCE_MISS]);

function camelOf(reason) {
  return String(reason).toLowerCase().replace(/_([a-z])/g, (_m, c) => c.toUpperCase());
}

const SEAM_COUNTERS = Object.freeze({
  NOT_ELIGIBLE: "notEligible",
  NO_SHIP: "noShip",
  SCENE_NOT_LOADED: "sceneNotLoaded",
  SCENE_NPC_BUDGET: "sceneBudget",
  SEAM_UNAVAILABLE: "seamUnavailable",
});

const COUNTER_NAMES = Object.freeze(["killsSeen", "siteKills", ...DECISION_REASONS.map(camelOf), "reserved",
  "duplicate", "limitSystem", "limitDay", "spawned", "spawnFailed", "spawnRefused", ...Object.values(SEAM_COUNTERS),
  "swept", "despawnFailed", "band1", "band2", "band3", "errors"]);

const DEFAULTS = Object.freeze({
  enabled: false,
  factionIds: "500010,500011,500012,500019,500020",
  secClasses: "highsec,lowsec,nullsec",
  highsecMaxBand: 1,
  triggerKills: 3,
  band1MaxStanding: -1,
  band2MaxStanding: -3,
  band3MaxStanding: -5,
  band1Permille: 300,
  band2Permille: 600,
  band3Permille: 900,
  band1MinCount: 2,
  band1MaxCount: 3,
  band2MinCount: 3,
  band2MaxCount: 5,
  band3MinCount: 4,
  band3MaxCount: 6,
  band3Commander: true,
  maxWavesPerSite: 2,
  waveGapMs: 120000,
  maxPerSystemPerDay: 6,
  maxPerDay: 60,
  spawnDistanceMeters: 30000,
  lingerMs: 600000,
  sweepEveryMs: 30000,
  memoryMax: 4096,
});

const INT_RANGES = Object.freeze({
  highsecMaxBand: [0, 3],
  triggerKills: [1, 50],
  band1Permille: [0, 1000],
  band2Permille: [0, 1000],
  band3Permille: [0, 1000],
  band1MinCount: [1, MAX_GROUP_COUNT],
  band1MaxCount: [1, MAX_GROUP_COUNT],
  band2MinCount: [1, MAX_GROUP_COUNT],
  band2MaxCount: [1, MAX_GROUP_COUNT],
  band3MinCount: [1, MAX_GROUP_COUNT],
  band3MaxCount: [1, MAX_GROUP_COUNT],
  maxWavesPerSite: [1, 5],
  waveGapMs: [0, 3600000],
  maxPerSystemPerDay: [1, 100],
  maxPerDay: [1, 2000],
  spawnDistanceMeters: [5000, 150000],
  lingerMs: [60000, 3600000],
  sweepEveryMs: [5000, 300000],
  memoryMax: [64, 65536],
});

const STANDING_RANGE = Object.freeze([-10, 0]);

function listOf(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter((v) => v !== "");
  if (typeof value !== "string") return null;
  return value.split(",").map((v) => v.trim()).filter((v) => v !== "");
}

function refused(detail) {
  return { ok: false, reason: START_FAILED, detail };
}

function settingsOf(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const merged = {};
  for (const key of Object.keys(DEFAULTS)) {
    merged[key] = Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined ? src[key] : DEFAULTS[key];
  }
  if (typeof merged.enabled !== "boolean" || typeof merged.band3Commander !== "boolean") return refused("settings");
  for (const [key, [lo, hi]] of Object.entries(INT_RANGES)) {
    const v = merged[key];
    if (!Number.isSafeInteger(v) || v < lo || v > hi) return refused(`settings.${key}`);
  }
  for (const band of BANDS) {
    const v = merged[`band${band}MaxStanding`];
    if (typeof v !== "number" || !Number.isFinite(v) || v < STANDING_RANGE[0] || v > STANDING_RANGE[1]) {
      return refused(`settings.band${band}MaxStanding`);
    }
    if (merged[`band${band}MinCount`] > merged[`band${band}MaxCount`]) return refused(`settings.band${band}Count`);
  }
  if (!(merged.band1MaxStanding > merged.band2MaxStanding && merged.band2MaxStanding > merged.band3MaxStanding)) {
    return refused("settings.bandOrder");
  }
  const factions = listOf(merged.factionIds);
  const factionIds = factions ? factions.map(Number) : null;
  if (!factionIds || factionIds.length === 0 || !factionIds.every((id) => Number.isSafeInteger(id) && id > 0)) {
    return refused("settings.factionIds");
  }
  const secClasses = listOf(merged.secClasses);
  if (!secClasses || secClasses.length === 0 || !secClasses.every((c) => SEC_CLASSES.includes(c))) {
    return refused("settings.secClasses");
  }
  return { ok: true, settings: Object.freeze({ ...merged, factionIds: Object.freeze([...new Set(factionIds)]),
    secClasses: Object.freeze([...new Set(secClasses)]) }) };
}

function dayOf(ms) {
  return Math.floor(Number(ms) / DAY_MS);
}

function waveKey(day, systemId, instanceId, characterId, waveIndex) {
  return `${KEY_PREFIX}:${day}:${systemId}:${instanceId}:${characterId}:${waveIndex}`;
}

function systemRangeOf(day, systemId) {
  const prefix = `${KEY_PREFIX}:${day}:${systemId}`;
  return [`${prefix}:`, `${prefix};`];
}

function dayRangeOf(day) {
  const prefix = `${KEY_PREFIX}:${day}`;
  return [`${prefix}:`, `${prefix};`];
}

const RETENTION_PATTERN = /^srf:\d+:\d+:\d+:\d+:\d+$/;

const RETENTION_CLASS = Object.freeze({
  id: "journal-site-reinforcements",
  table: "journal",
  prefix: `${KEY_PREFIX}:`,
  pattern: RETENTION_PATTERN,
  family: "T",
  guard: (key) => key,
  minAgeOf: () => 2 * DAY_MS,
});

module.exports = { DAY_MS, KEY_PREFIX, EVENT_TYPE, AGGREGATE, STUB_DISABLED, STUB_STOPPED, START_FAILED,
  DEPENDENCY_UNAVAILABLE, COMMANDER, BANDS, SEC_CLASSES, MAX_GROUP_COUNT, REASON, DECISION_REASONS, SEAM_COUNTERS,
  COUNTER_NAMES, DEFAULTS, INT_RANGES, STANDING_RANGE, camelOf, settingsOf, dayOf, waveKey, systemRangeOf, dayRangeOf,
  RETENTION_CLASS };
