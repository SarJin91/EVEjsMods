"use strict";

const fs = require("fs");
const Module = require("module");
const { fingerprintFunctions } = require("./blueprintOwnerRead");

const MARKER = "__hotPathPerfSovStoreSingleCopy";
const DETAIL_MAX = 200;
const FUNCTIONS = Object.freeze([
  "normalizeInteger", "buildDefaultSovereigntyTable", "mergeSovereigntyTableDefaults",
  "readSovereigntyTable", "writeSovereigntyTable",
]);
const FINGERPRINTS = Object.freeze({
  normalizeInteger: "4b134d1d4d4ac259ca262f56b05e29a10410b442",
  buildDefaultSovereigntyTable: "ea3a1dc3e9f456a6aca3c2e6d7db17954e1062da",
  mergeSovereigntyTableDefaults: "dd128b75bd9de090aa18667c1fc06e60003ecd74",
  readSovereigntyTable: "0252f70d8434a249a89814fc7ae0ebf61c722532",
  writeSovereigntyTable: "d4a9fd462b975c131042fc30dd37602c22c299c3",
});
const PATCHED_EXPORTS = Object.freeze(["mergeSovereigntyTableDefaults", "readSovereigntyTable", "writeSovereigntyTable"]);
const SOV_STATE_TARGET = "services/sovereignty/sovState.js";
const SOV_STATE_FUNCTIONS = Object.freeze([
  "hydrateTable", "ensureLoaded", "persist", "commitSovereigntyCommandNodeCapture",
  "markSovereigntyCampaignDestroyedNotificationDelivered", "commitSovereigntyStructureDestruction",
  "wipeAllSovereigntyState",
]);
const SOV_STATE_FINGERPRINTS = Object.freeze({
  hydrateTable: "266d30362df2c6ff7bc97b85e1b4bf01d1b0f92c",
  ensureLoaded: "bce33d42699e5a4e01ad17b3325239ec18e4f19c",
  persist: "464d3a2debd2012b0cebe10262919ef721c2304e",
  commitSovereigntyCommandNodeCapture: "309172c6051c36c3806a447d9228b93dc5f7053e",
  markSovereigntyCampaignDestroyedNotificationDelivered: "a297f32a0c5c99f2c4d5e1089e70383112880326",
  commitSovereigntyStructureDestruction: "3a8cf675a14ec1606ddbae1d792487fcbfc27f84",
  wipeAllSovereigntyState: "a7f51c364773e23ad5e96638a601d0a410e8d1e3",
});
const SOV_STATE_WRITE_CALLS = 8;

function fit(text) {
  const s = String(text);
  return s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) : s;
}

function normalizeInteger(value, fallback = 0) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return fallback;
  }
  return Math.trunc(numericValue);
}

function buildDefaultSovereigntyTable() {
  return {
    _meta: {
      version: 2,
      updatedAt: null,
    },
    alliances: {},
    systems: {},
    hubs: {},
    skyhooks: {},
    mercenaryDens: {},
  };
}

/**
 * Same result as vendor mergeSovereigntyTableDefaults, one deep copy.
 * @param {unknown} value
 * @param {(v: unknown) => unknown} cloneValue
 * @returns {{ _meta: object, alliances: object, systems: object, hubs: object, skyhooks: object, mercenaryDens: object }}
 */
function mergeSingleCopy(value, cloneValue) {
  const input = value === undefined ? {} : value;
  return assembleTable(input && typeof input === "object" ? cloneValue(input) : {});
}

/**
 * Same shape as mergeSingleCopy without the copy: new root and `_meta`, sections by reference.
 * @param {unknown} value
 * @returns {{ _meta: object, alliances: object, systems: object, hubs: object, skyhooks: object, mercenaryDens: object }}
 */
function assembleNoCopy(value) {
  return assembleTable(value && typeof value === "object" ? value : {});
}

function assembleTable(table) {
  const defaults = buildDefaultSovereigntyTable();
  return {
    _meta: {
      version: Math.max(
        1,
        normalizeInteger(table && table._meta && table._meta.version, defaults._meta.version),
      ),
      updatedAt:
        table && table._meta && table._meta.updatedAt
          ? String(table._meta.updatedAt)
          : null,
      ...(typeof table._meta?.resourceDefinitionDigest === "string"
        ? { resourceDefinitionDigest: table._meta.resourceDefinitionDigest } : {}),
    },
    alliances:
      table && table.alliances && typeof table.alliances === "object"
        ? table.alliances
        : {},
    systems:
      table && table.systems && typeof table.systems === "object"
        ? table.systems
        : {},
    hubs:
      table && table.hubs && typeof table.hubs === "object"
        ? table.hubs
        : {},
    skyhooks:
      table && table.skyhooks && typeof table.skyhooks === "object"
        ? table.skyhooks
        : {},
    mercenaryDens:
      table && table.mercenaryDens && typeof table.mercenaryDens === "object"
        ? table.mercenaryDens
        : {},
  };
}

function defaultResolveDeps(filename) {
  const req = Module.createRequire(filename);
  return {
    database: req("../../gameStore"),
    SOVEREIGNTY_TABLE: req("./sovConstants").SOVEREIGNTY_TABLE,
    cloneValue: req("../../common/clone").cloneValue,
  };
}

function defaultReadSource(filename) {
  return fs.readFileSync(filename, "utf8");
}

function markWrapped(wrapper, original) {
  Object.defineProperty(wrapper, MARKER, { value: original });
  Object.defineProperty(wrapper, "name", { value: original.name });
  return wrapper;
}

function emptyWindow() {
  return { reads: 0, writes: 0, merges: 0 };
}

function isSovStateFile(filename) {
  const normalized = String(filename || "").replace(/\\/g, "/");
  return normalized.endsWith(`/${SOV_STATE_TARGET}`);
}

function countWriteCalls(text) {
  return (String(text).match(/writeSovereigntyTable\(/g) || []).length;
}

function createSovStoreSingleCopy(options = {}) {
  const config = options.config || {};
  const log = options.log || (() => {});
  const fingerprints = options.fingerprints || FINGERPRINTS;
  const sovStateFingerprints = options.sovStateFingerprints || SOV_STATE_FINGERPRINTS;
  const resolveDeps = typeof options.resolveDeps === "function" ? options.resolveDeps : defaultResolveDeps;
  const readSource = typeof options.readSource === "function" ? options.readSource : defaultReadSource;
  const clock = typeof options.clock === "function" ? options.clock : () => new Date();
  let disabledReason = null;
  let patched = false;
  let window = emptyWindow();
  let noCopyWrites = 0;
  let writeNoCopy = null;
  let variant = null;
  let noCopyDisabledReason = null;

  function noCopyWanted() {
    return config.sovStateWriteNoCopy === true;
  }

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = String(reason);
    log(`WARN sovStoreSingleCopy disabled: ${disabledReason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function disableNoCopy(reason, detail) {
    if (noCopyDisabledReason || !noCopyWanted()) return;
    noCopyDisabledReason = String(reason);
    log(`WARN sovStateWriteNoCopy disabled: ${noCopyDisabledReason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function checkSovStateSource(text) {
    const got = fingerprintFunctions(text, SOV_STATE_FUNCTIONS);
    for (const name of SOV_STATE_FUNCTIONS) {
      if (got.get(name) === null || got.get(name) !== sovStateFingerprints[name]) return name;
    }
    const calls = countWriteCalls(text);
    return calls === SOV_STATE_WRITE_CALLS ? null : `writeSovereigntyTable calls ${calls}`;
  }

  function variantFor(exportsValue, parentFilename) {
    if (!noCopyWanted() || noCopyDisabledReason || !patched || !writeNoCopy) return null;
    if (!isSovStateFile(parentFilename)) return null;
    if (variant) return variant;
    let text;
    try {
      text = readSource(parentFilename);
    } catch (error) {
      disableNoCopy("drift", `source unreadable: ${error && error.code || error && error.message || error}`);
      return null;
    }
    const drifted = checkSovStateSource(text);
    if (drifted) {
      disableNoCopy("drift", drifted);
      return null;
    }
    variant = Object.assign(Object.create(null), exportsValue, { writeSovereigntyTable: writeNoCopy });
    return variant;
  }

  function hookDone() {
    if (!patched || !noCopyWanted()) return true;
    return Boolean(variant || noCopyDisabledReason);
  }

  function refuse(reason, detail) {
    disable(reason, detail);
    return { ok: false, reason: disabledReason };
  }

  function checkFingerprints(text) {
    const got = fingerprintFunctions(text, FUNCTIONS);
    for (const name of FUNCTIONS) {
      if (got.get(name) === null || got.get(name) !== fingerprints[name]) return name;
    }
    return null;
  }

  function seamOf(deps) {
    const missing = [];
    const database = deps && deps.database;
    if (!database || typeof database.read !== "function") missing.push("database.read");
    if (!database || typeof database.write !== "function") missing.push("database.write");
    if (typeof (deps && deps.SOVEREIGNTY_TABLE) !== "string" || deps.SOVEREIGNTY_TABLE === "") missing.push("SOVEREIGNTY_TABLE");
    if (typeof (deps && deps.cloneValue) !== "function") missing.push("cloneValue");
    return missing;
  }

  function replace(exportsValue, deps) {
    const { database, SOVEREIGNTY_TABLE, cloneValue } = deps;
    const original = {};
    for (const name of PATCHED_EXPORTS) original[name] = exportsValue[name];
    exportsValue.mergeSovereigntyTableDefaults = markWrapped(function mergeSovereigntyTableDefaults(value) {
      window.merges += 1;
      return mergeSingleCopy(value, cloneValue);
    }, original.mergeSovereigntyTableDefaults);
    exportsValue.readSovereigntyTable = markWrapped(function readSovereigntyTable() {
      window.reads += 1;
      const result = database.read(SOVEREIGNTY_TABLE, "/");
      return mergeSingleCopy(result && result.success ? result.data : {}, cloneValue);
    }, original.readSovereigntyTable);
    exportsValue.writeSovereigntyTable = markWrapped(function writeSovereigntyTable(table) {
      window.writes += 1;
      const nextTable = mergeSingleCopy(table, cloneValue);
      nextTable._meta.updatedAt = clock().toISOString();
      const result = database.write(SOVEREIGNTY_TABLE, "/", nextTable);
      if (!result || !result.success) throw new Error(result && result.errorMsg || "SOVEREIGNTY_WRITE_FAILED");
      return nextTable;
    }, original.writeSovereigntyTable);
    writeNoCopy = markWrapped(function writeSovereigntyTable(table) {
      noCopyWrites += 1;
      const nextTable = assembleNoCopy(table);
      nextTable._meta.updatedAt = clock().toISOString();
      const result = database.write(SOVEREIGNTY_TABLE, "/", nextTable);
      if (!result || !result.success) throw new Error(result && result.errorMsg || "SOVEREIGNTY_WRITE_FAILED");
      return nextTable;
    }, original.writeSovereigntyTable);
  }

  function patch(exportsValue, filename, sourceText) {
    if (config.sovStoreSingleCopy !== true) return { ok: false, reason: "off" };
    if (disabledReason) return { ok: false, reason: disabledReason };
    if (patched) return { ok: true, reason: "patched" };
    if (!exportsValue || typeof exportsValue !== "object") return refuse("seam", "sovStore exports");
    const notFunctions = PATCHED_EXPORTS.filter((name) => typeof exportsValue[name] !== "function");
    if (notFunctions.length > 0) return refuse("seam", notFunctions.join(", "));
    if (PATCHED_EXPORTS.some((name) => exportsValue[name][MARKER])) return { ok: true, reason: "already_patched" };
    let text = sourceText;
    if (typeof text !== "string") {
      try {
        text = readSource(filename);
      } catch (error) {
        return refuse("drift", `source unreadable: ${error && error.code || error && error.message || error}`);
      }
    }
    const drifted = checkFingerprints(text);
    if (drifted) return refuse("drift", drifted);
    let deps;
    try {
      deps = resolveDeps(filename);
    } catch (error) {
      return refuse("seam", error && error.message || error);
    }
    const missing = seamOf(deps);
    if (missing.length > 0) return refuse("seam", missing.join(", "));
    replace(exportsValue, deps);
    patched = true;
    return { ok: true, reason: "patched" };
  }

  function stateText() {
    if (config.sovStoreSingleCopy !== true) return "off";
    if (disabledReason) return "disabled";
    return patched ? "on" : "waiting";
  }

  function status() {
    return { state: stateText(), disabledReason, patched };
  }

  function snapshot() {
    return { ...status(), ...window };
  }

  function noCopyStateText() {
    if (!noCopyWanted()) return "off";
    if (noCopyDisabledReason || disabledReason) return "disabled";
    return variant ? "on" : "waiting";
  }

  function noCopyStatus() {
    return { state: noCopyStateText(), disabledReason: noCopyDisabledReason || disabledReason, hooked: Boolean(variant) };
  }

  function drainStatsLines() {
    const w = window;
    window = emptyWindow();
    const lines = [`stats sovStoreSingleCopy state=${stateText()} reads=${w.reads} writes=${w.writes} merges=${w.merges}` +
      `${disabledReason ? ` reason=${disabledReason}` : ""}`];
    if (noCopyWanted()) {
      const n = noCopyStatus();
      lines.push(`stats sovStateWriteNoCopy state=${n.state} writes=${noCopyWrites}` +
        `${n.disabledReason ? ` reason=${n.disabledReason}` : ""}`);
      noCopyWrites = 0;
    }
    return lines;
  }

  return { patch, snapshot, status, disable, drainStatsLines, variantFor, hookDone, noCopyStatus, disableNoCopy };
}

module.exports = {
  createSovStoreSingleCopy, mergeSingleCopy, assembleNoCopy, isSovStateFile, FUNCTIONS, FINGERPRINTS, PATCHED_EXPORTS,
  MARKER, SOV_STATE_FUNCTIONS, SOV_STATE_FINGERPRINTS, SOV_STATE_WRITE_CALLS,
};
