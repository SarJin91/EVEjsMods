"use strict";

const { ROLE_BY_HULL_GROUP } = require("./data/dangerNpcFactions");

const API_KEY = Symbol.for("evejs.dangerNPC.api");
const API_VERSION = 1;
const CLIENT = "livingNewEden";
const ROLES = Object.freeze(["dps", "logistics", "tackle", "neut"]);
const SKIP_REASONS = Object.freeze(["NOT_LOADED", "API_MISMATCH", "DISABLED", "READ_FAILED"]);

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const minorOf = (api) => (Number.isSafeInteger(api.minorVersion) && api.minorVersion > 0 ? api.minorVersion : 0);

/**
 * Reads the dangerNPC API v1; never throws. An API without a minor version reads as minor 0.
 * @returns {{ok:true, api:object, minorVersion:number}|{ok:false, reason:"NOT_LOADED"|"API_MISMATCH"|"DISABLED"|"READ_FAILED"}}
 */
function readDangerNpcApi(globalObject = globalThis) {
  try {
    const api = globalObject ? globalObject[API_KEY] : undefined;
    if (!api || typeof api !== "object") return { ok: false, reason: "NOT_LOADED" };
    if (api.apiVersion !== API_VERSION) return { ok: false, reason: "API_MISMATCH" };
    for (const name of ["status", "registerFleet", "updateFleet", "releaseFleet", "fitFor", "profileRowOf"]) {
      if (typeof api[name] !== "function") return { ok: false, reason: "API_MISMATCH" };
    }
    const status = api.status();
    if (!status || typeof status !== "object" || status.ok === false) return { ok: false, reason: "READ_FAILED" };
    if (status.enabled !== true) return { ok: false, reason: "DISABLED" };
    return { ok: true, api, minorVersion: minorOf(api) };
  } catch (_err) {
    return { ok: false, reason: "READ_FAILED" };
  }
}

function roleOfHullGroup(hullGroup) {
  return typeof hullGroup === "string" && hasOwn(ROLE_BY_HULL_GROUP, hullGroup) ? ROLE_BY_HULL_GROUP[hullGroup] : "dps";
}

/** @returns {{ok:true, roles:Array<"dps"|"logistics"|"tackle"|"neut">}} */
function rolesOf(members) {
  const list = Array.isArray(members) ? members : [];
  return { ok: true, roles: list.map((m) => roleOfHullGroup(m && m.hullGroup)) };
}

module.exports = { API_KEY, API_VERSION, CLIENT, ROLES, SKIP_REASONS, readDangerNpcApi, roleOfHullGroup, rolesOf };
