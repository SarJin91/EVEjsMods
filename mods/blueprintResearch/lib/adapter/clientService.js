"use strict";

const SERVICE_NAME = "blueprintResearchSvc";
const NOTIFY = Object.freeze({ OPEN: "OnBlueprintResearchOpen" });
const NOTIFY_ID_TYPE = "clientID";
const BASE_SERVICE_PATH = "services/baseService";
const WIRE_LIMITS = Object.freeze({ maxDepth: 3, maxItems: 128, maxStringBytes: 256 });
const REPORT_WIRE_LIMITS = Object.freeze({ maxDepth: 2, maxItems: 128, maxStringBytes: 256 });
const STRING_DESCRIPTORS = Object.freeze(["wstring", "rawstr", "token"]);

const BAD = Symbol("bad");

function isObj(value) {
  return value !== null && typeof value === "object";
}

function fromWire(value, limits = WIRE_LIMITS) {
  const lim = { ...WIRE_LIMITS, ...(isObj(limits) ? limits : {}) };

  function text(s) {
    return Buffer.byteLength(s, "utf8") <= lim.maxStringBytes ? s : BAD;
  }

  function list(items, depth) {
    if (depth >= lim.maxDepth || items.length > lim.maxItems) return BAD;
    const out = [];
    for (const item of items) {
      const v = conv(item, depth + 1);
      if (v === BAD) return BAD;
      out.push(v);
    }
    return out;
  }

  function conv(v, depth) {
    if (v === null || v === undefined) return null;
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isSafeInteger(v) ? v : BAD;
    if (typeof v === "bigint") {
      return v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(v) : BAD;
    }
    if (typeof v === "string") return text(v);
    if (Buffer.isBuffer(v)) return v.length <= lim.maxStringBytes ? v.toString("latin1") : BAD;
    if (Array.isArray(v)) return list(v, depth);
    if (!isObj(v)) return BAD;
    if ((v.type === "list" || v.type === "tuple") && Array.isArray(v.items)) return list(v.items, depth);
    if (STRING_DESCRIPTORS.includes(v.type) && typeof v.value === "string") return text(v.value);
    if (v.type === "dict" && Array.isArray(v.entries)) {
      if (depth >= lim.maxDepth || v.entries.length > lim.maxItems) return BAD;
      const out = new Map();
      for (const entry of v.entries) {
        if (!Array.isArray(entry) || entry.length !== 2) return BAD;
        const key = conv(entry[0], depth + 1);
        if (typeof key !== "string") return BAD;
        const val = conv(entry[1], depth + 1);
        if (val === BAD) return BAD;
        out.set(key, val);
      }
      return out;
    }
    return BAD;
  }

  try {
    const value2 = conv(value, 0);
    return value2 === BAD ? { ok: false, reason: "BAD_ARGS" } : { ok: true, value: value2 };
  } catch (_err) {
    return { ok: false, reason: "BAD_ARGS" };
  }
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

function createBlueprintResearchServiceClass(BaseService, handlers, deps = {}) {
  const log = deps.log || null;

  function debug(method, err) {
    try {
      if (log && typeof log.debug === "function") {
        log.debug(`${SERVICE_NAME}.${method} failed - ${(err && err.message) || err}`);
      }
    } catch (_err) {
    }
  }

  class BlueprintResearchService extends BaseService {
    constructor() {
      super(SERVICE_NAME);
    }

    Handle_Report(args, session) {
      try {
        const input = fromWire(Array.isArray(args) ? args[0] : undefined, REPORT_WIRE_LIMITS);
        return toWire(handlers.report(session, input.ok ? input.value : null));
      } catch (err) {
        debug("Report", err);
        return toWire({ ok: false, reason: "INTERNAL" });
      }
    }

    Handle_GetCodex(args, session) {
      try {
        if (typeof handlers.getCodex !== "function") return toWire({ ok: false, reason: "UNAVAILABLE" });
        const input = fromWire(Array.isArray(args) ? args.slice(0, 3) : [], WIRE_LIMITS);
        if (!input.ok) return toWire({ ok: false, reason: "BAD_INPUT" });
        const [tab, page, filter] = input.value;
        return toWire(handlers.getCodex(session, tab, page, filter));
      } catch (err) {
        debug("GetCodex", err);
        return toWire({ ok: false, reason: "INTERNAL" });
      }
    }

    Handle_GetTree(args, session) {
      return single("GetTree", handlers.getTree, args, session);
    }

    Handle_Claim(args, session) {
      return single("Claim", handlers.claim, args, session);
    }

    Handle_GetAnalysisItems(args, session) {
      return single("GetAnalysisItems", handlers.analysisItems, args, session);
    }

    Handle_QuoteAnalysis(args, session) {
      return single("QuoteAnalysis", handlers.quoteAnalysis, args, session);
    }

    Handle_Analyze(args, session) {
      return single("Analyze", handlers.analyze, args, session);
    }

    Handle_LabInputs(args, session) {
      return single("LabInputs", handlers.labInputs, args, session, 2);
    }

    Handle_LabQuote(args, session) {
      return single("LabQuote", handlers.labQuote, args, session, 2);
    }

    Handle_LabRun(args, session) {
      return single("LabRun", handlers.labRun, args, session);
    }
  }

  function single(method, handler, args, session, count = 1) {
    try {
      if (typeof handler !== "function") return toWire({ ok: false, reason: "UNAVAILABLE" });
      const input = fromWire(Array.isArray(args) ? args.slice(0, count) : [], WIRE_LIMITS);
      if (!input.ok) return toWire({ ok: false, reason: "BAD_INPUT" });
      return toWire(handler(session, ...input.value));
    } catch (err) {
      debug(method, err);
      return toWire({ ok: false, reason: "INTERNAL" });
    }
  }

  return BlueprintResearchService;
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
    const ServiceClass = createBlueprintResearchServiceClass(loaded.exports, handlers, deps);
    const service = new ServiceClass();
    manager.register(service);
    if (manager.lookup(SERVICE_NAME) !== service) return { ok: false, reason: "REGISTER_FAILED" };
    return { ok: true, service };
  } catch (_err) {
    return { ok: false, reason: "REGISTER_FAILED" };
  }
}

function sendOpen(session, payload) {
  try {
    if (!isObj(session) || typeof session.sendNotification !== "function") return { ok: false, reason: "SEND_FAILED" };
    if (session.socket && session.socket.destroyed) return { ok: false, reason: "SESSION_CLOSED" };
    session.sendNotification(NOTIFY.OPEN, NOTIFY_ID_TYPE, [toWire(payload)]);
    return { ok: true };
  } catch (_err) {
    return { ok: false, reason: "SEND_FAILED" };
  }
}

module.exports = {
  SERVICE_NAME, NOTIFY, NOTIFY_ID_TYPE, BASE_SERVICE_PATH, WIRE_LIMITS, REPORT_WIRE_LIMITS,
  fromWire, toWire, createBlueprintResearchServiceClass, installClientServiceFromGame, sendOpen,
};
