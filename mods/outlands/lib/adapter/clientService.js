"use strict";

const SERVICE_NAME = "outlandsSvc";
const NOTIFY = Object.freeze({ OPEN: "OnOutlandsStationsOpen" });
const NOTIFY_ID_TYPE = "clientID";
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

function createOutlandsServiceClass(BaseService, handlers, deps = {}) {
  const log = deps.log || null;

  function debug(method, err) {
    try {
      if (log && typeof log.debug === "function") {
        log.debug(`${SERVICE_NAME}.${method} failed - ${(err && err.message) || err}`);
      }
    } catch (_err) {
    }
  }

  class OutlandsService extends BaseService {
    constructor() {
      super(SERVICE_NAME);
    }

    Handle_GetStations(_args, session) {
      try {
        if (typeof handlers.getStations !== "function") return toWire({ ok: false, reason: "UNAVAILABLE" });
        return toWire(handlers.getStations(session));
      } catch (err) {
        debug("GetStations", err);
        return toWire({ ok: false, reason: "INTERNAL" });
      }
    }

    Handle_GetKnownSystems(_args, session) {
      try {
        if (typeof handlers.getKnownSystems !== "function") return toWire({ ok: false, reason: "UNAVAILABLE" });
        return toWire(handlers.getKnownSystems(session));
      } catch (err) {
        debug("GetKnownSystems", err);
        return toWire({ ok: false, reason: "INTERNAL" });
      }
    }

    Handle_GetRingGalaxyProbe(_args, session) {
      try {
        if (typeof handlers.getRingGalaxyProbe !== "function") return toWire({ ok: false, reason: "UNAVAILABLE" });
        return toWire(handlers.getRingGalaxyProbe(session));
      } catch (err) {
        debug("GetRingGalaxyProbe", err);
        return toWire({ ok: false, reason: "INTERNAL" });
      }
    }

    Handle_ReportRingGalaxyProbe(args, session) {
      try {
        if (typeof handlers.reportRingGalaxyProbe !== "function") return toWire({ ok: false, reason: "UNAVAILABLE" });
        return toWire(handlers.reportRingGalaxyProbe(session, Array.isArray(args) ? args[0] : null));
      } catch (err) {
        debug("ReportRingGalaxyProbe", err);
        return toWire({ ok: false, reason: "INTERNAL" });
      }
    }
  }

  return OutlandsService;
}

function installClientServiceFromGame(adapter, world, handlers, deps = {}) {
  const loaded = adapter && typeof adapter.requireGame === "function" ? adapter.requireGame(BASE_SERVICE_PATH) : null;
  if (!loaded || !loaded.ok) return { ok: false, reason: `require_failed:${loaded && loaded.reason}` };
  if (typeof loaded.exports !== "function") return { ok: false, reason: "require_failed:not_a_class" };
  const manager = isObj(world) ? world.serviceManager : null;
  if (!isObj(manager) || typeof manager.register !== "function" || typeof manager.lookup !== "function") {
    return { ok: false, reason: "NO_SERVICE_MANAGER" };
  }
  try {
    if (manager.lookup(SERVICE_NAME)) return { ok: false, reason: "SERVICE_NAME_TAKEN" };
    const ServiceClass = createOutlandsServiceClass(loaded.exports, handlers, deps);
    const service = new ServiceClass();
    manager.register(service);
    if (manager.lookup(SERVICE_NAME) !== service) return { ok: false, reason: "REGISTER_FAILED" };
    return { ok: true, service };
  } catch (_err) {
    return { ok: false, reason: "REGISTER_FAILED" };
  }
}

function sendNotification(session, type, payload) {
  try {
    if (!isObj(session) || typeof session.sendNotification !== "function") return { ok: false, reason: "SEND_FAILED" };
    if (session.socket && session.socket.destroyed) return { ok: false, reason: "SESSION_CLOSED" };
    session.sendNotification(type, NOTIFY_ID_TYPE, [toWire(payload)]);
    return { ok: true };
  } catch (_err) {
    return { ok: false, reason: "SEND_FAILED" };
  }
}

function sendOpen(session, payload) {
  return sendNotification(session, NOTIFY.OPEN, payload);
}

module.exports = { SERVICE_NAME, NOTIFY, NOTIFY_ID_TYPE, BASE_SERVICE_PATH, toWire, createOutlandsServiceClass,
  installClientServiceFromGame, sendOpen };
