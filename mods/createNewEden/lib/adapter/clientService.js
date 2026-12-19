"use strict";

const SERVICE_NAME = "createNewEdenSvc";
const BASE_SERVICE_PATH = "services/baseService";

function isObj(value) {
  return value !== null && typeof value === "object";
}

function isPlainObject(value) {
  if (!isObj(value) || Array.isArray(value) || Buffer.isBuffer(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function toWire(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (Number.isInteger(value)) return value;
    return Number.isFinite(value) ? Math.round(value) : null;
  }
  if (Array.isArray(value)) return value.map(toWire);
  if (isPlainObject(value)) {
    return { type: "dict", entries: Object.keys(value).map((key) => [key, toWire(value[key])]) };
  }
  return null;
}

function createServiceClass(BaseService, handlers, deps = {}) {
  const log = deps.log || null;

  function answer(method, call) {
    try {
      return toWire(call());
    } catch (err) {
      if (log) log.debug(`${SERVICE_NAME}.${method} failed - ${(err && err.message) || err}`);
      return toWire({ ok: false, reason: "INTERNAL" });
    }
  }

  return class CreateNewEdenService extends BaseService {
    constructor() {
      super(SERVICE_NAME);
    }

    Handle_GetGalaxy(args, session) {
      return answer("GetGalaxy", () => handlers.getGalaxy(session, Array.isArray(args) ? args[0] : null));
    }

    Handle_ReportClient(args, session) {
      return answer("ReportClient", () => handlers.reportClient(session, Array.isArray(args) ? args[0] : null));
    }
  };
}

function installClientServiceFromGame(adapter, world, handlers, deps = {}) {
  const loaded = adapter.requireGame(BASE_SERVICE_PATH);
  if (!loaded.ok) return { ok: false, reason: `require_failed:${loaded.reason}` };
  if (typeof loaded.exports !== "function") return { ok: false, reason: "require_failed:not_a_class" };
  const manager = isObj(world) ? world.serviceManager : null;
  if (!isObj(manager) || typeof manager.register !== "function" || typeof manager.lookup !== "function") {
    return { ok: false, reason: "NO_SERVICE_MANAGER" };
  }
  try {
    if (manager.lookup(SERVICE_NAME)) return { ok: false, reason: "SERVICE_NAME_TAKEN" };
    const ServiceClass = createServiceClass(loaded.exports, handlers, deps);
    const service = new ServiceClass();
    manager.register(service);
    if (manager.lookup(SERVICE_NAME) !== service) return { ok: false, reason: "REGISTER_FAILED" };
    return { ok: true, service };
  } catch (_err) {
    return { ok: false, reason: "REGISTER_FAILED" };
  }
}

module.exports = { SERVICE_NAME, BASE_SERVICE_PATH, toWire, createServiceClass, installClientServiceFromGame };
