"use strict";

const path = require("node:path");
const { WRAPPED } = require("./methodWrap");
const { buildDerivedIceRows } = require("../ice/anomalySystems");

const READS = Object.freeze(["listIceSystemAuthorityRows", "getIceSystemAuthorityRow", "isIceSystem",
  "listIceSystemIDs", "getSourceDungeonIDForSystem", "getRespawnDelayMsForSystem"]);
const CLEAR = "clearCache";
const BAND = "getSecurityBandForSystem";
const WORLD_DATA_REL = Object.freeze(["..", "..", "space", "worldData.js"]);
const MS_PER_MINUTE = 60000;

function toInt(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : fallback;
}

function reasonOf(err) {
  return String((err && err.message) || err);
}

function locateWorldData(deps) {
  const { moduleApi, authorityFile, requireFn } = deps;
  const file = path.join(path.dirname(String(authorityFile)), ...WORLD_DATA_REL);
  return () => {
    const cache = moduleApi && moduleApi._cache;
    if (cache && Object.prototype.hasOwnProperty.call(cache, file) && cache[file]) return cache[file].exports;
    return typeof requireFn === "function" ? requireFn(file) : null;
  };
}

function shapeProblem(authorityExports) {
  if (authorityExports === null || typeof authorityExports !== "object") return "exports_missing";
  for (const name of [...READS, CLEAR, BAND]) {
    if (typeof authorityExports[name] !== "function") return `export_missing: ${name}`;
    if (authorityExports[name][WRAPPED] === true) return "already_wrapped";
  }
  return null;
}

function wrapIceAuthority(authorityExports, deps) {
  const problem = shapeProblem(authorityExports);
  if (problem !== null) return { ok: false, reason: problem, stats: () => ({ derived: 0, skippedNoDonor: 0, built: false }) };
  const settings = deps.settings || {};
  const logger = deps.logger;
  const original = {};
  for (const name of [...READS, CLEAR, BAND]) original[name] = authorityExports[name];
  const state = { phase: "unbuilt", rowsById: null, sorted: null, derivedIDs: null, derived: 0, skippedNoDonor: 0 };

  function fail(reason) {
    state.phase = "failed";
    state.rowsById = null;
    state.sorted = null;
    state.derivedIDs = null;
    logger.log(`ice anomalies: off - ${reason}`);
    return false;
  }

  function build() {
    const worldData = deps.worldData();
    if (!worldData || typeof worldData.getSolarSystems !== "function") return fail("WORLD_DATA_UNAVAILABLE");
    const vendorRows = original.listIceSystemAuthorityRows.call(authorityExports);
    if (!Array.isArray(vendorRows)) return fail("VENDOR_ROWS_INVALID");
    const seed = String(settings.iceAnomalySeed);
    const result = buildDerivedIceRows({ systems: worldData.getSolarSystems(), vendorRows,
      bandOf: (system) => original[BAND].call(authorityExports, system), density: settings.iceAnomalyDensity,
      seed, slotsPerSystem: settings.iceAnomalySlotsPerSystem });
    if (!result.ok) return fail(result.reason);
    const rowsById = new Map();
    for (const row of vendorRows) rowsById.set(row.solarSystemID, row);
    for (const row of result.rows) rowsById.set(row.solarSystemID, row);
    state.rowsById = rowsById;
    state.sorted = [...rowsById.values()].sort((left, right) => left.solarSystemID - right.solarSystemID);
    state.derivedIDs = new Set(result.rows.map((row) => row.solarSystemID));
    state.derived = result.rows.length;
    state.skippedNoDonor = result.skippedNoDonor;
    state.phase = "built";
    logger.log(`ice anomalies: ${state.derived} systems added (density ${settings.iceAnomalyDensity}, `
      + `seed ${seed}, ${state.skippedNoDonor} without donor)`);
    return true;
  }

  function ready() {
    if (state.phase === "built") return true;
    if (state.phase !== "unbuilt") return false;
    state.phase = "building";
    try {
      return build();
    } catch (err) {
      return fail(`BUILD_FAILED: ${reasonOf(err)}`);
    }
  }

  function derivedRow(solarSystemID) {
    const id = toInt(solarSystemID);
    return state.derivedIDs.has(id) ? state.rowsById.get(id) : null;
  }

  function listRows(systemIDs) {
    if (!Array.isArray(systemIDs) || systemIDs.length <= 0) return [...state.sorted];
    const filter = new Set(systemIDs.map((id) => toInt(id)).filter((id) => id > 0));
    const rows = [];
    for (const id of filter) {
      const row = state.rowsById.get(id);
      if (row) rows.push(row);
    }
    return rows.sort((left, right) => left.solarSystemID - right.solarSystemID);
  }

  const wrappers = {
    listIceSystemAuthorityRows(systemIDs = null) {
      if (!ready()) return original.listIceSystemAuthorityRows.apply(this, arguments);
      return listRows(systemIDs);
    },
    getIceSystemAuthorityRow(solarSystemID) {
      if (!ready()) return original.getIceSystemAuthorityRow.apply(this, arguments);
      return state.rowsById.get(toInt(solarSystemID)) || null;
    },
    isIceSystem(solarSystemID) {
      if (!ready()) return original.isIceSystem.apply(this, arguments);
      return state.rowsById.has(toInt(solarSystemID));
    },
    listIceSystemIDs(systemIDs = null) {
      if (!ready()) return original.listIceSystemIDs.apply(this, arguments);
      return listRows(systemIDs).map((row) => row.solarSystemID);
    },
    getSourceDungeonIDForSystem(solarSystemID) {
      const row = ready() ? derivedRow(solarSystemID) : null;
      return row ? row.sourceDungeonID : original.getSourceDungeonIDForSystem.apply(this, arguments);
    },
    getRespawnDelayMsForSystem(solarSystemID) {
      const row = ready() ? derivedRow(solarSystemID) : null;
      return row ? row.respawnDelayMinutes * MS_PER_MINUTE : original.getRespawnDelayMsForSystem.apply(this, arguments);
    },
    clearCache() {
      const result = original.clearCache.apply(this, arguments);
      if (state.phase === "built") {
        state.phase = "unbuilt";
        state.rowsById = null;
        state.sorted = null;
        state.derivedIDs = null;
      }
      return result;
    },
  };

  const installed = [];
  for (const name of [...READS, CLEAR]) {
    const wrapper = wrappers[name];
    wrapper[WRAPPED] = true;
    try {
      authorityExports[name] = wrapper;
    } catch (_err) {
    }
    if (authorityExports[name] !== wrapper) {
      for (const done of installed) authorityExports[done] = original[done];
      return { ok: false, reason: "assign_failed", stats: () => ({ derived: 0, skippedNoDonor: 0, built: false }) };
    }
    installed.push(name);
  }

  return {
    ok: true,
    reason: null,
    stats: () => ({ derived: state.derived, skippedNoDonor: state.skippedNoDonor, built: state.phase === "built" }),
  };
}

function describeIceAnomalies(settings, status, pillarOk = true) {
  if (!settings || settings.iceAnomaliesEnabled !== true) return "ice anomalies: off - disabled";
  if (!(settings.iceAnomalyDensity > 0)) return "ice anomalies: off - density 0";
  if (status && status.ok === false) return `ice anomalies: off - ${status.reason}`;
  if (!status) return pillarOk ? "ice anomalies: off - NOT_INSTALLED" : "ice anomalies: off - SEAM_UNAVAILABLE: probe";
  return "ice anomalies: on";
}

module.exports = { READS, locateWorldData, wrapIceAuthority, describeIceAnomalies };
