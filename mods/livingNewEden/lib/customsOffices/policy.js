"use strict";

const OWNER_REASON = Object.freeze({
  OWNED: "OWNED",
  HIGHSEC: "HIGHSEC",
  WORMHOLE: "WORMHOLE",
  NO_CONTROLLER: "NO_CONTROLLER",
  EXCLUDED_FACTION: "EXCLUDED_FACTION",
  EXCLUDED_KIND: "EXCLUDED_KIND",
  NO_CORPORATION: "NO_CORPORATION",
  UNKNOWN_SYSTEM: "UNKNOWN_SYSTEM",
});

const OWNER_SOURCE = Object.freeze({ WORLD_ROW: "WORLD_ROW", OWN_SPACE: "OWN_SPACE" });
const OWNER_KIND = Object.freeze({ EMPIRE: "empire", PIRATE: "pirate", NEUTRAL: "neutral" });
const BAND = Object.freeze({ HIGH: "high", GOOD: "good", NEUTRAL: "neutral", BAD: "bad", HORRIBLE: "horrible" });

const STANDING_MIN = -10;
const STANDING_MAX = 10;
const STANDING_HIGH_ABOVE = 5;
const STANDING_BAD_FROM = -5;
const RATE_PRECISION = 1e10;
const CUSTOMS_ROLE = "customs";

const CONFIG_PREFIX = "customsOffices.";

const { SCHEMA } = require("../../config");

function schemaRowsOf() {
  const rows = new Map();
  for (const row of SCHEMA) {
    if (row.key.startsWith(CONFIG_PREFIX)) rows.set(row.key.slice(CONFIG_PREFIX.length), row);
  }
  return rows;
}

const ROWS = schemaRowsOf();
const WORLD_LIST_LIMIT_DEFAULT = SCHEMA.find((r) => r.key === "world.maxListLimit").default;

function rowOf(name) {
  const row = ROWS.get(name);
  if (!row) throw new Error(`config row ${CONFIG_PREFIX}${name} missing`);
  return row;
}

const defaultOf = (name) => rowOf(name).default;
const rangeOf = (name) => {
  const row = rowOf(name);
  return Number.isFinite(row.min) && Number.isFinite(row.max) ? [row.min, row.max] : null;
};
const csvOf = (text) => String(text).split(",").map((s) => s.trim()).filter((s) => s.length > 0);

const DEFAULTS = Object.freeze({
  enabled: defaultOf("enabled"),
  startDelayMs: defaultOf("startDelayMs"),
  refreshMs: defaultOf("refreshMs"),
  lowsecOwnSpace: defaultOf("lowsecOwnSpace"),
  ownerKinds: Object.freeze(csvOf(defaultOf("ownerKinds"))),
  excludeFactionIds: Object.freeze(csvOf(defaultOf("excludeFactionIds")).map(Number)),
  tax: Object.freeze(Object.fromEntries(["empireRate", "pirateRate", "neutralRate", "bandHigh", "bandGood",
    "bandNeutral", "bandBad", "bandHorrible", "minRate", "maxRate"].map((k) => [k, defaultOf(`tax.${k}`)]))),
  access: Object.freeze({
    denyEnabled: defaultOf("access.denyEnabled"),
    denyBelowStanding: defaultOf("access.denyBelowStanding"),
  }),
});

const RANGES = Object.freeze({
  startDelayMs: rangeOf("startDelayMs"),
  refreshMs: rangeOf("refreshMs"),
  rate: rangeOf("tax.minRate"),
  band: rangeOf("tax.bandHigh"),
  standing: rangeOf("access.denyBelowStanding"),
});

const isId = (v) => Number.isSafeInteger(v) && v > 0;

function clamp(value, [lo, hi]) {
  return Math.min(hi, Math.max(lo, value));
}

function numberOr(value, fallback, range) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return range ? clamp(n, range) : n;
}

function intOr(value, fallback, range) {
  const n = numberOr(value, fallback, range);
  return Number.isSafeInteger(n) ? n : Math.trunc(n);
}

function boolOr(value, fallback) {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

function listOf(value, fallback) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  return fallback;
}

function normalizeCustomsConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const tax = src.tax && typeof src.tax === "object" ? src.tax : {};
  const access = src.access && typeof src.access === "object" ? src.access : {};
  const D = DEFAULTS;
  let minRate = numberOr(tax.minRate, D.tax.minRate, RANGES.rate);
  let maxRate = numberOr(tax.maxRate, D.tax.maxRate, RANGES.rate);
  if (minRate > maxRate) {
    minRate = D.tax.minRate;
    maxRate = D.tax.maxRate;
  }
  const ownerKinds = listOf(src.ownerKinds, D.ownerKinds).map((k) => String(k).trim()).filter((k) => k.length > 0);
  const excludeFactionIds = listOf(src.excludeFactionIds, D.excludeFactionIds).map(Number).filter(isId);
  return Object.freeze({
    enabled: boolOr(src.enabled, D.enabled),
    startDelayMs: intOr(src.startDelayMs, D.startDelayMs, RANGES.startDelayMs),
    refreshMs: intOr(src.refreshMs, D.refreshMs, RANGES.refreshMs),
    lowsecOwnSpace: boolOr(src.lowsecOwnSpace, D.lowsecOwnSpace),
    ownerKinds: Object.freeze([...new Set(ownerKinds)]),
    excludeFactionIds: Object.freeze([...new Set(excludeFactionIds)]),
    tax: Object.freeze({
      empireRate: numberOr(tax.empireRate, D.tax.empireRate, RANGES.rate),
      pirateRate: numberOr(tax.pirateRate, D.tax.pirateRate, RANGES.rate),
      neutralRate: numberOr(tax.neutralRate, D.tax.neutralRate, RANGES.rate),
      bandHigh: numberOr(tax.bandHigh, D.tax.bandHigh, RANGES.band),
      bandGood: numberOr(tax.bandGood, D.tax.bandGood, RANGES.band),
      bandNeutral: numberOr(tax.bandNeutral, D.tax.bandNeutral, RANGES.band),
      bandBad: numberOr(tax.bandBad, D.tax.bandBad, RANGES.band),
      bandHorrible: numberOr(tax.bandHorrible, D.tax.bandHorrible, RANGES.band),
      minRate,
      maxRate,
    }),
    access: Object.freeze({
      denyEnabled: boolOr(access.denyEnabled, D.access.denyEnabled),
      denyBelowStanding: numberOr(access.denyBelowStanding, D.access.denyBelowStanding, RANGES.standing),
    }),
  });
}

function normalizeSkyhookConfig(raw) {
  const src = raw && typeof raw === "object" && raw.skyhook && typeof raw.skyhook === "object" ? raw.skyhook : {};
  return Object.freeze({ blockOnLneOffice: boolOr(src.blockOnLneOffice, defaultOf("skyhook.blockOnLneOffice")) });
}

function ownerResult(owner, reason) {
  return { ok: true, owner, reason };
}

function corporationOf(faction) {
  const roles = faction.corporationRoles;
  const roleCorp = roles && typeof roles === "object" ? roles[CUSTOMS_ROLE] : undefined;
  const corp = roleCorp ?? faction.ownerCorporationId;
  return isId(corp) ? corp : null;
}

function corporationFactionIndex(factions, cfg) {
  const c = cfg && Array.isArray(cfg.ownerKinds) && Array.isArray(cfg.excludeFactionIds) ? cfg
    : normalizeCustomsConfig(cfg);
  const index = new Map();
  for (const faction of factions && typeof factions[Symbol.iterator] === "function" ? factions : []) {
    if (!faction || !isId(faction.factionId) || !c.ownerKinds.includes(faction.kind)
      || c.excludeFactionIds.includes(faction.factionId)) {
      continue;
    }
    const corp = corporationOf(faction);
    if (corp !== null && !index.has(corp)) index.set(corp, faction.factionId);
  }
  return index;
}

function resolveSystemOwner(input) {
  const { systemId, vertex, row, factionById, cfg } = input || {};
  if (!vertex || typeof vertex !== "object") return ownerResult(null, OWNER_REASON.UNKNOWN_SYSTEM);
  const secClass = vertex.secClass;
  if (secClass === "highsec") return ownerResult(null, OWNER_REASON.HIGHSEC);
  if (secClass !== "lowsec" && secClass !== "nullsec") return ownerResult(null, OWNER_REASON.WORMHOLE);

  let factionId = null;
  let source = null;
  if (row) {
    factionId = isId(row.controllerFactionId) ? row.controllerFactionId : null;
    source = OWNER_SOURCE.WORLD_ROW;
  } else if (secClass === "lowsec" && cfg && cfg.lowsecOwnSpace === true && isId(vertex.factionId)) {
    factionId = vertex.factionId;
    source = OWNER_SOURCE.OWN_SPACE;
  }
  if (factionId === null) return ownerResult(null, OWNER_REASON.NO_CONTROLLER);

  const excluded = cfg && Array.isArray(cfg.excludeFactionIds) ? cfg.excludeFactionIds : [];
  if (excluded.includes(factionId)) return ownerResult(null, OWNER_REASON.EXCLUDED_FACTION);
  const faction = typeof factionById === "function" ? factionById(factionId) : null;
  const kinds = cfg && Array.isArray(cfg.ownerKinds) ? cfg.ownerKinds : [];
  if (!faction || !kinds.includes(faction.kind)) return ownerResult(null, OWNER_REASON.EXCLUDED_KIND);
  const corporationId = corporationOf(faction);
  if (corporationId === null) return ownerResult(null, OWNER_REASON.NO_CORPORATION);

  return ownerResult(Object.freeze({
    systemId,
    factionId,
    corporationId,
    allianceId: 0,
    ownerKind: faction.kind,
    source,
  }), OWNER_REASON.OWNED);
}

function standingBand(standing) {
  const raw = typeof standing === "number" && Number.isFinite(standing) ? standing : 0;
  const value = clamp(raw, [STANDING_MIN, STANDING_MAX]);
  if (value > STANDING_HIGH_ABOVE) return BAND.HIGH;
  if (value > 0) return BAND.GOOD;
  if (value === 0) return BAND.NEUTRAL;
  if (value >= STANDING_BAD_FROM) return BAND.BAD;
  return BAND.HORRIBLE;
}

const BAND_KEY = Object.freeze({
  [BAND.HIGH]: "bandHigh",
  [BAND.GOOD]: "bandGood",
  [BAND.NEUTRAL]: "bandNeutral",
  [BAND.BAD]: "bandBad",
  [BAND.HORRIBLE]: "bandHorrible",
});

function baseRateOf(ownerKind, tax) {
  if (ownerKind === OWNER_KIND.EMPIRE) return tax.empireRate;
  if (ownerKind === OWNER_KIND.PIRATE) return tax.pirateRate;
  return tax.neutralRate;
}

function taxFor(input) {
  const { ownerKind, standing, cfg } = input || {};
  const c = cfg && cfg.tax && cfg.access ? cfg : normalizeCustomsConfig(cfg);
  const value = typeof standing === "number" && Number.isFinite(standing) ? standing : 0;
  const band = standingBand(value);
  if (c.access.denyEnabled === true && value < c.access.denyBelowStanding) {
    return { ok: true, allowed: false, rate: null, band };
  }
  const raw = baseRateOf(ownerKind, c.tax) + c.tax[BAND_KEY[band]];
  const rate = Math.round(clamp(raw, [c.tax.minRate, c.tax.maxRate]) * RATE_PRECISION) / RATE_PRECISION;
  return { ok: true, allowed: true, rate, band };
}

module.exports = {
  OWNER_REASON,
  OWNER_SOURCE,
  OWNER_KIND,
  BAND,
  DEFAULTS,
  WORLD_LIST_LIMIT_DEFAULT,
  normalizeCustomsConfig,
  normalizeSkyhookConfig,
  corporationFactionIndex,
  configDefaultOf: defaultOf,
  configRangeOf: rangeOf,
  numberOr,
  intOr,
  boolOr,
  resolveSystemOwner,
  standingBand,
  taxFor,
};
