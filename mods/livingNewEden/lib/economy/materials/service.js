"use strict";

const { createLocalResources } = require("../trade/localResources");
const ORE_TYPES_DATA = require("../data/oreTypes");
const { ORE_YIELD } = require("../data/oreYield");
const { ORE_BANDS } = require("../data/industryCatalog");
const { YIELD_SEC_CLASSES } = require("../schema");
const { SCHEMA } = require("../../../config");
const { systemMixOf } = require("./systemMix");

const MODE_ON = "on";
const MODE_RESOURCES = "resources";
const MODE_STOPPED = "stopped";
const MIX_SOURCES = Object.freeze({ SYSTEM: "system", BAND: "band" });
const MAX_DETAIL = 120;
const DEFAULT_UNLISTED = (SCHEMA.find((r) => r.key === "materials.unlistedOreSharePermille") || {}).default;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createMaterialsService(deps) {
  const config = deps.config || {};
  const M = config.materials || {};
  const T = config.trade || {};
  const enabled = M.enabled === true;
  const mixEnabled = enabled && M.systemMixEnabled !== false;
  const includeAnomalies = M.includeAnomalies !== false;
  const unlisted = Number.isSafeInteger(M.unlistedOreSharePermille) ? M.unlistedOreSharePermille : DEFAULT_UNLISTED;
  const warmMax = Number.isSafeInteger(T.localResourcesWarmMaxSystems) ? T.localResourcesWarmMaxSystems : 0;
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const mixOpts = Object.freeze({ oreYield: ORE_YIELD, oreBands: ORE_BANDS, unlistedSharePermille: unlisted,
    includeAnomalies });
  const local = createLocalResources({ readLocalResources: deps.readLocalResources, oreTypes: ORE_TYPES_DATA,
    getGraph: deps.getGraph, config, clock: deps.clock, telemetry, logger });
  const shared = Object.freeze({ localResourcesFor: local.localResourcesFor, warm: local.warm,
    getStatus: local.getStatus });
  const mixCounts = { system: 0, band: 0 };
  let mode = enabled ? MODE_ON : MODE_RESOURCES;
  let warmState = Object.freeze({ state: enabled ? "pending" : "skipped", reason: enabled ? null : "disabled" });
  let warmPasses = 0;

  function log(line) {
    try {
      logger.log(line);
    } catch (_err) {
    }
  }

  function metric(name, n) {
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(name, n);
    } catch (_err) {
    }
  }

  function secClassOf(systemId, secClass) {
    if (YIELD_SEC_CLASSES.includes(secClass)) return secClass;
    const graph = call(() => (typeof deps.getGraph === "function" ? deps.getGraph() : null), null);
    const v = graph && typeof graph.getSystem === "function" ? call(() => graph.getSystem(systemId), null) : null;
    return v && typeof v.secClass === "string" ? v.secClass : null;
  }

  function mixForSystem(systemId, secClass) {
    if (mode === MODE_STOPPED) return { ok: false, reason: "MATERIALS_STOPPED" };
    if (!mixEnabled) return { ok: false, reason: "MATERIALS_OFF" };
    return mixOfSystem(systemId, secClass);
  }

  function mixOfSystem(systemId, secClass) {
    if (mode === MODE_STOPPED) return { ok: false, reason: "MATERIALS_STOPPED" };
    if (!isId(systemId)) return { ok: false, reason: "INVALID_INPUT" };
    const sec = secClassOf(systemId, secClass);
    if (sec === null) return { ok: false, reason: "UNKNOWN_SYSTEM" };
    const views = call(() => local.localResourcesFor([systemId], { read: false, selfOnly: true,
      includeAnomalies: true }), null);
    const view = views instanceof Map ? views.get(systemId) || null : null;
    return systemMixOf(view, sec, mixOpts);
  }

  function noteMix(source) {
    const key = source === "SYSTEM" ? MIX_SOURCES.SYSTEM : source === "BAND" ? MIX_SOURCES.BAND : null;
    if (key === null || mode === MODE_STOPPED) return;
    mixCounts[key] += 1;
    if (key === MIX_SOURCES.SYSTEM) metric("materials.mix.system", 1);
    else metric("materials.mix.band", 1);
  }

  function warmFactionSystems() {
    if (mode === MODE_STOPPED) return { ok: false, reason: "MATERIALS_STOPPED" };
    if (!enabled) return { ok: false, reason: "MATERIALS_OFF" };
    if (warmMax === 0) {
      warmState = Object.freeze({ state: "skipped", reason: "warm_max_0" });
      return { ok: true, requested: 0, read: 0, truncated: false };
    }
    let listed;
    try {
      listed = typeof deps.listFactionSystems === "function" ? deps.listFactionSystems(warmMax) : null;
    } catch (err) {
      listed = { ok: false, reason: "WORLD_READ_FAILED", detail: messageOf(err) };
    }
    if (!listed || listed.ok !== true || !Array.isArray(listed.systemIds)) {
      const reason = String((listed && listed.reason) || "WORLD_READ_FAILED");
      warmState = Object.freeze({ state: "failed", reason });
      return { ok: false, reason };
    }
    const r = local.warm(listed.systemIds, { selfOnly: true });
    const truncated = r.truncated === true || listed.truncated === true;
    warmPasses += 1;
    warmState = Object.freeze({ state: r.ok ? "done" : "failed", reason: r.ok ? null : r.reason,
      systems: listed.systemIds.length, read: r.read, truncated, ms: r.ms, passes: warmPasses });
    if (!r.ok) log(`materials: warm-up failed systems=${listed.systemIds.length} reason=${r.reason}`);
    else if (warmPasses === 1 || r.read > 0) {
      log(`materials: warmed ${listed.systemIds.length} faction systems (${r.ms} ms) read=${r.read}`
        + `${truncated ? " truncated" : ""}`);
    }
    return r.ok ? { ok: true, requested: r.requested, read: r.read, truncated }
      : { ok: false, reason: r.reason, requested: r.requested, read: r.read, truncated };
  }

  function getStatus() {
    return Object.freeze({ mode, systemMixEnabled: mixEnabled, includeAnomalies, unlistedOreSharePermille: unlisted,
      warm: warmState, mix: Object.freeze({ ...mixCounts }), localResources: local.getStatus() });
  }

  function stop() {
    if (mode === MODE_STOPPED) return;
    mode = MODE_STOPPED;
    local.stop();
  }

  return Object.freeze({
    getMode: () => mode,
    mixForSystem,
    mixOfSystem,
    noteMix,
    warmFactionSystems,
    localResourcesFor: (systemIds, opts) => local.localResourcesFor(systemIds, opts),
    getLocalResources: () => (mode === MODE_STOPPED ? null : shared),
    getStatus,
    stop,
  });
}

module.exports = { createMaterialsService };
