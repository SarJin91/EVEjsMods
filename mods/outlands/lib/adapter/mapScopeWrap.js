"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { wrapClassMethod } = require("./methodWrap");
const { runScope } = require("./mapScope");
const { positiveInt } = require("../fogOfWar/knowledge");

const MAP_SERVICE = "services/map/mapService";
const TELEMETRY = "services/map/mapTelemetryState";
const VISIT_ROWS = "listSolarSystemVisitRows";
const SCOPED_METHOD = "callMethod";

const MAP_SEAM_TEXT = Object.freeze([
  "const {\n  buildDict,\n  buildDbRowset,\n  buildList,\n  buildRowset,\n} = require(path.join(__dirname, \"../_shared/serviceHelpers\"));",
  "super.callMethod(method, args, session, kwargs)",
  "HISTORY_COLUMNS = Object.freeze([\"solarSystemID\"",
  "INDUSTRY_JOBS_COLUMNS = Object.freeze([\"solarSystemID\"",
  "buildRowset(HISTORY_COLUMNS, buildHistoryRows(statID, hours)",
  "buildRowset(INDUSTRY_JOBS_COLUMNS, rows",
  "return buildDict(entries);",
  "buildRowset(SOLAR_SYSTEM_ITEM_COLUMNS, rows",
  "const {\n  listCurrentSovData,\n  listRecentSovActivity,\n} = require(path.join(__dirname, \"../sovereignty/sovState\"));",
  "buildCurrentSovDataPayload(listCurrentSovData(locationID))",
  "buildRecentSovActivityPayload(listRecentSovActivity())",
  "const incursionRuntime = require(path.join(\n  __dirname,\n  \"../incursion/incursionRuntime\",\n));",
]);

const MAP_SEAM_CALLS = Object.freeze([
  Object.freeze({ text: "incursionRuntime.listActiveIncursions()", count: 2 }),
]);

function occurrences(text, fragment) {
  return text.split(fragment).length - 1;
}

function refused(detail) {
  return { ok: false, reason: "SEAM_UNAVAILABLE", detail };
}

function mapServiceTextReader(getServerSrc, readFile = fs.readFileSync) {
  return () => {
    const srcDir = typeof getServerSrc === "function" ? getServerSrc() : null;
    if (typeof srcDir !== "string" || srcDir === "") throw new Error("server_src_unknown");
    return String(readFile(path.join(srcDir, `${MAP_SERVICE}.js`), "utf8"));
  };
}

function loadMapSeams(requireGame, readText) {
  if (typeof requireGame !== "function") return refused("requireGame");
  const map = requireGame(MAP_SERVICE);
  if (!map || map.ok !== true) return refused(`${MAP_SERVICE}: ${(map && map.reason) || "not_loaded"}`);
  const MapService = map.exports;
  if (typeof MapService !== "function" || !MapService.prototype
    || typeof MapService.prototype[SCOPED_METHOD] !== "function") {
    return refused(`${MAP_SERVICE}.${SCOPED_METHOD}`);
  }
  const telemetry = requireGame(TELEMETRY);
  if (!telemetry || telemetry.ok !== true) return refused(`${TELEMETRY}: ${(telemetry && telemetry.reason) || "not_loaded"}`);
  const telemetryExports = telemetry.exports;
  if (!telemetryExports || typeof telemetryExports[VISIT_ROWS] !== "function") return refused(`${TELEMETRY}.${VISIT_ROWS}`);
  let text;
  try {
    text = typeof readText === "function" ? readText() : null;
  } catch (err) {
    return refused(`${MAP_SERVICE}.js: ${(err && err.message) || err}`);
  }
  const normalize = typeof MapService.normalizeMethodName === "function"
    ? (method) => MapService.normalizeMethodName(method) : (method) => String(method);
  return { ok: true, seams: Object.freeze({ MapService, mapServiceText: text, normalizeMethodName: normalize,
    readVisitRows: (characterID) => telemetryExports[VISIT_ROWS](characterID) }) };
}

function mapSeamDrift(mapServiceText) {
  if (typeof mapServiceText !== "string") return { ok: false, reason: "DRIFT", detail: `${MAP_SERVICE}.js missing` };
  const text = mapServiceText.replace(/\r\n/g, "\n");
  for (const fragment of MAP_SEAM_TEXT) {
    if (!text.includes(fragment)) return { ok: false, reason: "DRIFT", detail: fragment.replace(/\s+/g, " ") };
  }
  for (const call of MAP_SEAM_CALLS) {
    const found = occurrences(text, call.text);
    if (found !== call.count) return { ok: false, reason: "DRIFT", detail: `${call.text} x${found}, expected ${call.count}` };
  }
  return { ok: true, reason: null, detail: null };
}

function methodName(method, normalize) {
  try {
    return String(normalize(method));
  } catch (_err) {
    return String(method);
  }
}

function scopeFor(method, args, session, normalize, deps) {
  const name = methodName(method, normalize);
  if (!deps.scoped(name)) return null;
  const characterID = positiveInt(session && (session.characterID || session.charid));
  if (characterID === 0) {
    deps.onNoCharacter(name);
    return null;
  }
  const currentSystemID = positiveInt(session.solarsystemid2 || session.solarsystemid);
  deps.onScope(name);
  let memo = null;
  return Object.freeze({
    method: name,
    args: Array.isArray(args) ? args : [],
    characterID,
    currentSystemID,
    known() {
      if (memo === null) memo = deps.knownFor(characterID, currentSystemID);
      return memo;
    },
  });
}

function installMapScope(seams, deps) {
  if (!seams || !deps || typeof deps.knownFor !== "function" || typeof deps.scoped !== "function") {
    return { ok: false, reason: "deps_missing" };
  }
  const normalize = seams.normalizeMethodName;
  const hooks = { scoped: deps.scoped, knownFor: deps.knownFor,
    onScope: typeof deps.onScope === "function" ? deps.onScope : () => {},
    onNoCharacter: typeof deps.onNoCharacter === "function" ? deps.onNoCharacter : () => {} };
  return wrapClassMethod(seams.MapService, SCOPED_METHOD, (original) => function outlandsMapScope(method, args, session) {
    let store = null;
    try {
      store = scopeFor(method, args, session, normalize, hooks);
    } catch (_err) {
      store = null;
    }
    if (store === null) return original.apply(this, arguments);
    return runScope(store, () => original.apply(this, arguments));
  });
}

module.exports = { MAP_SERVICE, TELEMETRY, MAP_SEAM_TEXT, MAP_SEAM_CALLS, mapServiceTextReader, loadMapSeams, mapSeamDrift,
  installMapScope };
