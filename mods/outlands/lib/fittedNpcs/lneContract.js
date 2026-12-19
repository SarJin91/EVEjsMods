"use strict";

const { DEMAND_SOURCE } = require("./demand");

const DEMANDS_KEY = Symbol.for("evejs.lne.realFits.demands");
const API_KEY = Symbol.for("evejs.lne.realFits.api");
const SUPPORTED_API_VERSION = 1;

function isHolder(globalObj) {
  return globalObj !== null && (typeof globalObj === "object" || typeof globalObj === "function");
}

/**
 * Map created when missing; entry replaced, never merged.
 * @returns {{ok:boolean, reason:string|null}}
 */
function registerDemand(globalObj, demand) {
  if (!isHolder(globalObj)) return { ok: false, reason: "NO_GLOBAL" };
  if (!demand || typeof demand !== "object" || demand.source !== DEMAND_SOURCE) {
    return { ok: false, reason: "BAD_DEMAND" };
  }
  if (!(globalObj[DEMANDS_KEY] instanceof Map)) globalObj[DEMANDS_KEY] = new Map();
  globalObj[DEMANDS_KEY].set(DEMAND_SOURCE, demand);
  return { ok: true, reason: null };
}

/** @returns {{ok:boolean, reason:string|null}} */
function unregisterDemand(globalObj) {
  if (!isHolder(globalObj)) return { ok: false, reason: "NO_GLOBAL" };
  const registry = globalObj[DEMANDS_KEY];
  if (registry instanceof Map) registry.delete(DEMAND_SOURCE);
  return { ok: true, reason: null };
}

/**
 * @returns {{present:false}|{present:true, apiVersion:number, status:object|null, reason:string|null}}
 */
function readLneStatus(globalObj) {
  const api = isHolder(globalObj) ? globalObj[API_KEY] : undefined;
  if (!api || typeof api !== "object") return { present: false };
  const apiVersion = api.apiVersion;
  if (apiVersion !== SUPPORTED_API_VERSION) {
    return { present: true, apiVersion, status: null, reason: "API_VERSION" };
  }
  if (typeof api.status !== "function") return { present: true, apiVersion, status: null, reason: "NO_STATUS" };
  let status;
  try {
    status = api.status();
  } catch (_err) {
    return { present: true, apiVersion, status: null, reason: "STATUS_FAILED" };
  }
  if (!status || typeof status !== "object") {
    return { present: true, apiVersion, status: null, reason: "STATUS_INVALID" };
  }
  const reason = status.ready === true ? null : String(status.reason || "UNKNOWN");
  return { present: true, apiVersion, status, reason };
}

/** @returns {string} start line of the fitted NPCs pillar, without the log prefix */
function statusLine(settings, lne) {
  const opts = settings || {};
  if (opts.fittedNpcsEnabled !== true) return "fitted NPCs: off";
  if (!lne || lne.present !== true) return "fitted NPCs: off - Living New Eden not loaded, NPC spawns stay EveJS";
  if (lne.apiVersion !== SUPPORTED_API_VERSION) {
    return `fitted NPCs: Living New Eden API v${String(lne.apiVersion)} not supported`
      + " - NPC spawns follow its own config";
  }
  const preset = opts.fittedNpcsDifficulty;
  const sources = lne.status && Array.isArray(lne.status.sources) ? lne.status.sources : [];
  const accepted = sources.includes(DEMAND_SOURCE);
  if (lne.reason === null && accepted) return `fitted NPCs: ${preset} via Living New Eden - ready`;
  const reason = lne.reason === null ? "REFUSED" : lne.reason;
  return `fitted NPCs: ${preset} via Living New Eden - not ready (${reason})`;
}

module.exports = { DEMANDS_KEY, API_KEY, SUPPORTED_API_VERSION, registerDemand, unregisterDemand, readLneStatus,
  statusLine };
