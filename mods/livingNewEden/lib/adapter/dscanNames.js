"use strict";

const { TRAFFIC_OPERATOR_KIND } = require("./data/liveProfiles");

const PATHS = Object.freeze({ runtime: "space/runtime", names: "services/_shared/clientNameUtils" });
const METHODS = Object.freeze({ scan: "Handle_ConeScan", locations: "Handle_GetMultiLocationsEx" });
const MARKS = Object.freeze({
  [METHODS.scan]: Symbol.for("livingNewEden.dscanNames.scan"),
  [METHODS.locations]: Symbol.for("livingNewEden.dscanNames.locations"),
});
const COUNTER_NAMES = Object.freeze(["recorded", "suppressed", "renamed", "expired", "sceneChanged",
  "unavailable", "failed"]);
const UNAVAILABLE = "DSCAN_NAMES_UNAVAILABLE";
const LOCATION_ROW_LENGTH = 7;
const LOG_TEXT_MAX = 120;

const isObj = (v) => Boolean(v) && typeof v === "object";
const errorText = (err) => String((err && err.message) || err).slice(0, LOG_TEXT_MAX);
const placeholderOf = (id) => `Location ${id}`;

let suppressDepth = 0;

function createDscanNamesTools(deps) {
  const load = (key) => {
    const r = deps.requireGame(PATHS[key]);
    return r && r.ok === true && r.exports ? r.exports : null;
  };
  const has = (obj, name) => Boolean(obj) && typeof obj[name] === "function";

  function get() {
    const off = typeof deps.disabledReason === "function" ? deps.disabledReason() : null;
    if (off !== null && off !== undefined) return { ok: false, reason: UNAVAILABLE, detail: String(off) };
    const runtime = load("runtime");
    const names = load("names");
    const missing = [];
    if (!has(runtime, "getSceneForSession")) missing.push("getSceneForSession");
    if (!has(names, "toClientSafeDisplayName")) missing.push("toClientSafeDisplayName");
    if (missing.length > 0) return { ok: false, reason: UNAVAILABLE, detail: missing.join(",") };
    const tools = Object.freeze({
      getSceneForSession: (session) => runtime.getSceneForSession(session),
      toClientSafeDisplayName: (value, fallback) => names.toClientSafeDisplayName(value, fallback),
    });
    return { ok: true, tools };
  }

  return Object.freeze({ get });
}

function isCloaked(entity) {
  const on = (v) => v === true || (typeof v === "number" && v > 0);
  return on(entity.cloaked) || on(entity.isCloaked) || Number(entity.cloakMode) > 0;
}

function isNameableEntity(entity) {
  return isObj(entity) && entity.kind === "ship" && entity.nativeNpc === true
    && entity.operatorKind === TRAFFIC_OPERATOR_KIND && !isCloaked(entity);
}

function suppressRecording(fn) {
  suppressDepth += 1;
  try {
    return fn();
  } finally {
    suppressDepth -= 1;
  }
}

function scanEntryId(kv) {
  const entries = isObj(kv) && isObj(kv.args) && Array.isArray(kv.args.entries) ? kv.args.entries : null;
  if (!entries) return 0;
  for (const pair of entries) {
    if (Array.isArray(pair) && pair[0] === "id") {
      return Number.isSafeInteger(pair[1]) && pair[1] > 0 ? pair[1] : 0;
    }
  }
  return 0;
}

function rawNameOf(entity) {
  for (const value of [entity.slimName, entity.itemName, entity.name]) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

function markWrapper(wrapper, methodName) {
  Object.defineProperty(wrapper, MARKS[methodName], { value: true });
  return wrapper;
}

function createDscanNames(deps) {
  const scans = new WeakMap();

  function wrapScan(original) {
    return markWrapper(function dscanNamesScan(args, session) {
      const result = original.apply(this, arguments);
      if (suppressDepth > 0) {
        deps.count("suppressed");
        return result;
      }
      if (!isObj(session) || !Array.isArray(result) || !deps.isEnabled()) return result;
      try {
        const got = deps.toolsOf();
        if (!got || got.ok !== true) {
          deps.count("unavailable");
          return result;
        }
        const scene = got.tools.getSceneForSession(session);
        if (!isObj(scene)) {
          scans.delete(session);
          return result;
        }
        if (typeof scene.getEntityByID !== "function") {
          deps.count("unavailable");
          return result;
        }
        const max = deps.maxNamesOf();
        const names = new Map();
        for (const kv of result) {
          if (names.size >= max) break;
          const id = scanEntryId(kv);
          if (id <= 0) continue;
          const entity = scene.getEntityByID(id);
          if (!isNameableEntity(entity)) continue;
          const raw = rawNameOf(entity);
          if (raw === null) continue;
          const placeholder = placeholderOf(id);
          const safe = got.tools.toClientSafeDisplayName(raw, placeholder);
          if (safe === placeholder) continue;
          names.set(id, { entity, name: safe });
        }
        if (names.size > 0) {
          scans.set(session, { scene, names, expiresAt: deps.now() + deps.ttlMsOf() });
          deps.count("recorded");
        } else {
          scans.delete(session);
        }
      } catch (err) {
        deps.count("failed");
        deps.logLine(`dscanNames: scan addition failed - ${errorText(err)}`);
      }
      return result;
    }, METHODS.scan);
  }

  function renameRow(row, scan) {
    if (!Array.isArray(row) || row.length !== LOCATION_ROW_LENGTH) return row;
    const id = Number(row[0]);
    const entry = scan.names.get(id);
    if (!entry || row[1] !== placeholderOf(id)) return row;
    if (scan.scene.getEntityByID(id) !== entry.entity || !isNameableEntity(entry.entity)) return row;
    return [row[0], entry.name, null, row[3], row[4], row[5], row[6]];
  }

  function wrapLocations(original) {
    return markWrapper(function dscanNamesLocations(args, session) {
      const response = original.apply(this, arguments);
      if (!isObj(session) || !deps.isEnabled()) return response;
      const scan = scans.get(session);
      if (!scan) return response;
      try {
        if (deps.now() >= scan.expiresAt) {
          scans.delete(session);
          deps.count("expired");
          return response;
        }
        if (!(Array.isArray(response) && response.length === 2 && Array.isArray(response[1]))) return response;
        const got = deps.toolsOf();
        if (!got || got.ok !== true) {
          deps.count("unavailable");
          return response;
        }
        if (got.tools.getSceneForSession(session) !== scan.scene) {
          scans.delete(session);
          deps.count("sceneChanged");
          return response;
        }
        let renamed = 0;
        const rows = response[1].map((row) => {
          const next = renameRow(row, scan);
          if (next !== row) renamed += 1;
          return next;
        });
        if (renamed === 0) return response;
        deps.count("renamed", renamed);
        return [response[0], rows];
      } catch (err) {
        deps.count("failed");
        deps.logLine(`dscanNames: location rename failed - ${errorText(err)}`);
        return response;
      }
    }, METHODS.locations);
  }

  const hasScan = (session) => isObj(session) && scans.has(session);

  return Object.freeze({ wrapScan, wrapLocations, hasScan });
}

function installDscanNames(serviceClass, methodName, makeWrapper) {
  try {
    const mark = MARKS[methodName];
    const proto = serviceClass && serviceClass.prototype;
    if (!mark || !proto || typeof proto[methodName] !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE" };
    if (proto[methodName][mark] === true) return { ok: true, alreadyInstalled: true };
    const desc = Object.getOwnPropertyDescriptor(proto, methodName);
    if (Object.isFrozen(proto) || !desc || (!desc.writable && typeof desc.set !== "function")) {
      return { ok: false, reason: "NOT_WRITABLE" };
    }
    const wrapped = makeWrapper(proto[methodName]);
    if (typeof wrapped !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE" };
    if (wrapped[mark] !== true) markWrapper(wrapped, methodName);
    proto[methodName] = wrapped;
    return { ok: true, alreadyInstalled: false };
  } catch (_err) {
    return { ok: false, reason: "NOT_WRITABLE" };
  }
}

module.exports = {
  PATHS,
  METHODS,
  COUNTER_NAMES,
  createDscanNamesTools,
  isNameableEntity,
  suppressRecording,
  createDscanNames,
  installDscanNames,
};
