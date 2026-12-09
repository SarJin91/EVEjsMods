"use strict";

const TIER = Object.freeze({ PRIMARY: "PRIMARY", REGIONAL: "REGIONAL" });
const REASON = Object.freeze({
  OFF: "HUBS_OFF",
  NOT_READY: "HUBS_NOT_READY",
  NO_HUB: "NO_HUB",
  INVALID_INPUT: "HUBS_INVALID_INPUT",
  GRAPH_INVALID: "GRAPH_INVALID",
  START_FAILED: "HUBS_START_FAILED",
  STATIONS_UNAVAILABLE: "STATIONS_UNAVAILABLE",
  ROUTES_OFF: "ROUTES_OFF",
  ROUTES_NOT_READY: "ROUTES_NOT_READY",
});
const ROUTE_INT_KEYS = Object.freeze(["passMs", "maxPassMs", "maxRoutes", "routesPerSlice", "routeRiskCacheSize",
  "baseFlowPrimaryIskPerDay", "baseFlowRegionalIskPerDay", "capacityPrimaryIskPerDay", "capacityRegionalIskPerDay",
  "weightMineralPermille", "weightOrePermille", "weightHullPermille", "minGapPermille", "gapRefPermille",
  "maxFlowsPerRoute", "riskLowsecPerJumpPermille", "riskNullsecPerJumpPermille", "riskWarWeightPermille",
  "riskWarRefIsk", "riskGankPerKillPermille", "riskGankCapPermille", "riskWindowDays", "riskMaxPermille",
  "gankScanLimit"]);
const ROUTE_POSITIVE_KEYS = Object.freeze(["passMs", "maxPassMs", "maxRoutes", "routesPerSlice", "routeRiskCacheSize",
  "gapRefPermille", "maxFlowsPerRoute", "riskWarRefIsk", "riskWindowDays", "gankScanLimit"]);
const PERMILLE_MAX = 1000;
const ROUTE_PERMILLE_KEYS = Object.freeze(["riskLowsecPerJumpPermille", "riskNullsecPerJumpPermille",
  "riskWarWeightPermille", "riskGankPerKillPermille", "riskGankCapPermille", "riskMaxPermille"]);
const DROP = Object.freeze({
  UNKNOWN_SYSTEM: "UNKNOWN_SYSTEM",
  BAD_BAND: "BAD_BAND",
  REGION_HAS_PRIMARY: "REGION_HAS_PRIMARY",
  DUPLICATE_REGION: "DUPLICATE_REGION",
  NO_STATIONS: "NO_STATIONS",
});
const BANDS = Object.freeze(["highsec", "lowsec", "nullsec"]);
const REGIONAL_MODES = Object.freeze(["auto", "off"]);
const MAX_PRIMARY_IDS = 16;
const MAX_REGIONAL_IDS = 128;
const INT_KEYS = Object.freeze(["regionalMinStations", "maxHubJumps", "bootSystemsPerSlice",
  "stationsMaxFailedPercent"]);
const POSITIVE_KEYS = Object.freeze(["regionalMinStations", "bootSystemsPerSlice"]);

function splitList(value) {
  if (typeof value !== "string") return null;
  if (value.trim() === "") return [];
  const parts = value.split(",").map((p) => p.trim());
  return parts.every((p) => p !== "") ? parts : null;
}

function idList(value, minLength, maxLength) {
  const parts = splitList(value);
  if (!parts || parts.length < minLength || parts.length > maxLength) return null;
  const out = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isSafeInteger(n) || n < 1) return null;
    out.push(n);
  }
  return new Set(out).size === out.length ? Object.freeze(out) : null;
}

const parsePrimaryIds = (value) => idList(value, 1, MAX_PRIMARY_IDS);
const parseRegionalIds = (value) => (value === undefined || value === null ? Object.freeze([])
  : idList(value, 0, MAX_REGIONAL_IDS));

function parseBands(value) {
  const parts = splitList(value);
  if (!parts || parts.length === 0 || parts.some((p) => !BANDS.includes(p)) || new Set(parts).size !== parts.length) {
    return null;
  }
  return Object.freeze(parts);
}

const isRegionalMode = (value) => REGIONAL_MODES.includes(value);

function settingsOf(config) {
  const C = config && config.hubs;
  if (!C || typeof C !== "object") return { ok: false, reason: REASON.START_FAILED, detail: "hubs missing" };
  if (typeof C.enabled !== "boolean") return { ok: false, reason: REASON.START_FAILED, detail: "hubs.enabled" };
  const primarySystemIds = parsePrimaryIds(C.primarySystemIds);
  if (!primarySystemIds) return { ok: false, reason: REASON.START_FAILED, detail: "hubs.primarySystemIds" };
  const regionalSystemIds = parseRegionalIds(C.regionalSystemIds);
  if (!regionalSystemIds) return { ok: false, reason: REASON.START_FAILED, detail: "hubs.regionalSystemIds" };
  if (!isRegionalMode(C.regionalMode)) return { ok: false, reason: REASON.START_FAILED, detail: "hubs.regionalMode" };
  const bands = parseBands(C.bands);
  if (!bands) return { ok: false, reason: REASON.START_FAILED, detail: "hubs.bands" };
  for (const key of INT_KEYS) {
    if (!Number.isSafeInteger(C[key]) || C[key] < 0) {
      return { ok: false, reason: REASON.START_FAILED, detail: `hubs.${key}` };
    }
  }
  for (const key of POSITIVE_KEYS) {
    if (C[key] < 1) return { ok: false, reason: REASON.START_FAILED, detail: `hubs.${key}` };
  }
  if (C.stationsMaxFailedPercent > 100) {
    return { ok: false, reason: REASON.START_FAILED, detail: "hubs.stationsMaxFailedPercent" };
  }
  const V = C.view;
  if (!V || typeof V !== "object" || !Number.isSafeInteger(V.pageRows) || V.pageRows < 1) {
    return { ok: false, reason: REASON.START_FAILED, detail: "hubs.view.pageRows" };
  }
  const routes = routeSettingsOf(C.routes);
  if (!routes.ok) return { ok: false, reason: REASON.START_FAILED, detail: routes.detail };
  return { ok: true, settings: Object.freeze({ enabled: C.enabled, primarySystemIds, regionalSystemIds,
    regionalMode: C.regionalMode, bands, ...Object.fromEntries(INT_KEYS.map((k) => [k, C[k]])),
    view: Object.freeze({ pageRows: V.pageRows }), routes: routes.settings }) };
}

function routeSettingsOf(R) {
  if (!R || typeof R !== "object" || typeof R.enabled !== "boolean") return { ok: false, detail: "hubs.routes.enabled" };
  for (const key of ROUTE_INT_KEYS) {
    if (!Number.isSafeInteger(R[key]) || R[key] < 0) return { ok: false, detail: `hubs.routes.${key}` };
  }
  for (const key of ROUTE_POSITIVE_KEYS) if (R[key] < 1) return { ok: false, detail: `hubs.routes.${key}` };
  for (const key of ROUTE_PERMILLE_KEYS) if (R[key] > PERMILLE_MAX) return { ok: false, detail: `hubs.routes.${key}` };
  return { ok: true, settings: Object.freeze({ enabled: R.enabled,
    ...Object.fromEntries(ROUTE_INT_KEYS.map((k) => [k, R[k]])) }) };
}

module.exports = { TIER, REASON, DROP, BANDS, REGIONAL_MODES, MAX_PRIMARY_IDS, MAX_REGIONAL_IDS, PERMILLE_MAX,
  parsePrimaryIds, parseRegionalIds, parseBands, isRegionalMode, settingsOf, routeSettingsOf };
