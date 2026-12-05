"use strict";

const { deriveSeed } = require("../util/rng");
const { ZONES, KIND, isZone, isKind, isEntityId, parseZoneMap, parseEntityZones, weightSum, pickZone } = require("./zones");
const { PERMILLE, parseBaseCurve, zoneCurvePermille, mixPermille, isPrimeAt, alignToPrime, scaledThreshold } =
  require("./curve");

const MAX_SHIFT_HOURS = 23;
const MEMO_MIN = 1000;
const MEMO_MAX = 1000000;
const MAX_DETAIL_LENGTH = 200;
const GAUGE_STRIDE_CALLS = 1024;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);
const invalid = (detail) => ({ ok: false, reason: "INVALID_SETTINGS", detail });

function clampInt(value, min, max) {
  if (!Number.isSafeInteger(value)) return null;
  return Math.min(max, Math.max(min, value));
}

function rhythmSettingsOf(config) {
  const raw = config && config.rhythm && typeof config.rhythm === "object" ? config.rhythm : null;
  if (!raw) return invalid("rhythm");
  if (typeof raw.enabled !== "boolean") return invalid("enabled");
  const base = parseBaseCurve(raw.baseCurvePermille);
  if (!base) return invalid("baseCurvePermille");
  const shifts = parseZoneMap(raw.zoneShiftHours, 0, MAX_SHIFT_HOURS);
  if (!shifts) return invalid("zoneShiftHours");
  const weights = parseZoneMap(raw.zoneWeightsPermille, 0, PERMILLE);
  if (!weights || weightSum(weights) <= 0) return invalid("zoneWeightsPermille");
  const regionBiasPermille = clampInt(raw.regionBiasPermille, 0, PERMILLE);
  if (regionBiasPermille === null) return invalid("regionBiasPermille");
  const primeThresholdPermille = clampInt(raw.primeThresholdPermille, 0, PERMILLE);
  if (primeThresholdPermille === null) return invalid("primeThresholdPermille");
  if (!isZone(raw.capsuleerZone)) return invalid("capsuleerZone");
  const factionZones = parseEntityZones(raw.factionZones);
  if (!factionZones) return invalid("factionZones");
  const memoMax = clampInt(raw.memoMax, MEMO_MIN, MEMO_MAX);
  if (memoMax === null) return invalid("memoMax");
  return {
    ok: true,
    settings: Object.freeze({ enabled: raw.enabled, base, shifts, weights, regionBiasPermille,
      primeThresholdPermille, capsuleerZone: raw.capsuleerZone, factionZones, memoMax }),
  };
}

function isParsedSettings(s) {
  return !!s && Array.isArray(s.base) && !!s.shifts && !!s.weights && s.factionZones instanceof Map
    && Number.isSafeInteger(s.memoMax) && Number.isSafeInteger(s.regionBiasPermille)
    && Number.isSafeInteger(s.primeThresholdPermille) && isZone(s.capsuleerZone) && weightSum(s.weights) > 0;
}

function createRhythm(deps) {
  const { settings, worldSeed } = deps || {};
  if (!isParsedSettings(settings)) return invalid("settings");
  if (!Number.isSafeInteger(worldSeed)) return { ok: false, reason: "NO_SEED" };
  const regionOf = typeof deps.regionOf === "function" ? deps.regionOf : () => null;
  const { base, shifts, weights, regionBiasPermille: bias, primeThresholdPermille: threshold } = settings;
  const memo = new Map();
  const counters = { calls: 0, memoClears: 0, unknownSystem: 0 };
  const telemetry = deps.telemetry && typeof deps.telemetry.gauge === "function" ? deps.telemetry : null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;
  let unknownLogged = false;

  function noteUnknown(systemId) {
    counters.unknownSystem += 1;
    if (unknownLogged || !logger) return;
    unknownLogged = true;
    try {
      logger.log(`rhythm: no region for system ${String(systemId).slice(0, MAX_DETAIL_LENGTH)}, using zone mix only`);
    } catch {
      return;
    }
  }

  const statusOf = () => ({ ok: true, enabled: true, calls: counters.calls, memoSize: memo.size,
    memoClears: counters.memoClears, unknownSystem: counters.unknownSystem });

  function publish() {
    if (!telemetry) return;
    try {
      const s = statusOf();
      telemetry.gauge("rhythm.calls", s.calls);
      telemetry.gauge("rhythm.memoSize", s.memoSize);
      telemetry.gauge("rhythm.memoClears", s.memoClears);
      telemetry.gauge("rhythm.unknownSystem", s.unknownSystem);
    } catch {
      return;
    }
  }

  function tick() {
    counters.calls += 1;
    if (counters.calls % GAUGE_STRIDE_CALLS === 0) publish();
  }

  const mixAt = (atMs) => mixPermille(base, shifts, weights, atMs);

  function zoneFor(kind, id) {
    if (kind === KIND.CAPSULEER) return settings.capsuleerZone;
    if (!isKind(kind) || !isEntityId(id)) return null;
    if (kind === KIND.FACTION && settings.factionZones.has(id)) return settings.factionZones.get(id);
    const key = `${kind}:${id}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const zone = pickZone(deriveSeed(worldSeed, "rhythm", kind, id), weights);
    if (memo.size >= settings.memoMax) {
      memo.clear();
      counters.memoClears += 1;
    }
    memo.set(key, zone);
    return zone;
  }

  const entityAt = (kind, id, atMs) => {
    const zone = zoneFor(kind, id);
    return zone ? zoneCurvePermille(base, shifts, zone, atMs) : mixAt(atMs);
  };

  const primeFor = (kind, id) => {
    const zone = zoneFor(kind, id);
    return zone ? (ms) => isPrimeAt(base, shifts, zone, threshold, ms) : (ms) => mixAt(ms) >= threshold;
  };

  function safeRegionOf(systemId) {
    try {
      const regionId = regionOf(systemId);
      return isEntityId(regionId) ? regionId : null;
    } catch {
      return null;
    }
  }

  const rhythm = Object.freeze({
    available: true,
    zoneOf(kind, id) {
      tick();
      return zoneFor(kind, id);
    },
    zonePermille(zone, atMs) {
      tick();
      return isZone(zone) ? zoneCurvePermille(base, shifts, zone, atMs) : mixAt(atMs);
    },
    entityPermille(kind, id, atMs) {
      tick();
      return entityAt(kind, id, atMs);
    },
    activityPermille(systemId, atMs) {
      tick();
      const mix = mixAt(atMs);
      const regionId = safeRegionOf(systemId);
      if (regionId === null) {
        noteUnknown(systemId);
        return mix;
      }
      const regional = entityAt(KIND.REGION, regionId, atMs);
      const value = Math.round((mix * (PERMILLE - bias) + regional * bias) / PERMILLE);
      return Math.min(PERMILLE, Math.max(0, value));
    },
    isPrime(kind, id, atMs) {
      tick();
      return primeFor(kind, id)(atMs);
    },
    alignToPrime(kind, id, atMs, maxShiftMs) {
      tick();
      return alignToPrime(primeFor(kind, id), atMs, maxShiftMs);
    },
    status() {
      publish();
      return statusOf();
    },
  });
  return { ok: true, rhythm };
}

function createUnavailableRhythm(reason, detail) {
  const status = Object.freeze({ ok: false, reason: String(reason || "RHYTHM_UNAVAILABLE"),
    ...(detail ? { detail: String(detail).slice(0, MAX_DETAIL_LENGTH) } : {}) });
  return Object.freeze({
    available: false,
    zoneOf: () => null,
    zonePermille: () => PERMILLE,
    entityPermille: () => PERMILLE,
    activityPermille: () => PERMILLE,
    isPrime: () => true,
    alignToPrime: (kind, id, atMs) => atMs,
    status: () => status,
  });
}

function graphRegionLookup(getGraph) {
  let graph = null;
  const resolve = () => {
    const facade = getGraph();
    if (!facade) return null;
    if (typeof facade.getSystem === "function") return facade;
    const got = typeof facade.getGraph === "function" ? facade.getGraph() : facade;
    return got && got.ok === true && got.graph && typeof got.graph.getSystem === "function" ? got.graph : null;
  };
  return (systemId) => {
    if (!graph) graph = resolve();
    if (!graph) return null;
    const sys = graph.getSystem(systemId);
    return sys && isEntityId(sys.regionId) ? sys.regionId : null;
  };
}

function startRhythm(deps) {
  try {
    const { config, worldSeed } = deps || {};
    if (!config || !config.rhythm || config.rhythm.enabled !== true) return { ok: false, reason: "RHYTHM_DISABLED" };
    const parsed = rhythmSettingsOf(config);
    if (!parsed.ok) return parsed;
    if (!Number.isSafeInteger(worldSeed)) return { ok: false, reason: "NO_SEED" };
    const getGraph = typeof deps.getGraph === "function" ? deps.getGraph : () => null;
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;
    const created = createRhythm({ settings: parsed.settings, worldSeed, regionOf: graphRegionLookup(getGraph),
      telemetry: deps.telemetry || null, logger });
    if (!created.ok) return created;
    if (logger) {
      const w = parsed.settings.weights;
      logger.log(`rhythm: running weights=${ZONES.map((z) => `${z}:${w[z]}`).join(",")}`);
    }
    return created;
  } catch (err) {
    return { ok: false, reason: "RHYTHM_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { rhythmSettingsOf, createRhythm, startRhythm, createUnavailableRhythm, scaledThreshold, ZONES,
  KIND };
