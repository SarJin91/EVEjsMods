"use strict";

const { isModuleEnabled } = require("../../../config");
const { createPoller } = require("../../presence/poller");
const { stationCorporationOf } = require("../stationSeed");
const S = require("./schema");
const repo = require("./repository");
const { createCivilService, SERVICE_METHODS } = require("./service");
const { buildCivilView } = require("./view");

const CIVIL_METHODS = Object.freeze(["getMode", "runPass", "readForUpkeepInTx", "getStatus", "stop"]);

const messageOf = (err) => String((err && err.message) || err);

function safeCall(fn, fallback = null) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createUnavailableCivilStructures(reason, detail) {
  const refusal = Object.freeze({ ok: false, reason: String(reason), ...(detail ? { detail: String(detail) } : {}) });
  const status = Object.freeze({ state: "unavailable", mode: "off", reason: String(reason) });
  return Object.freeze({ getMode: () => "off", runPass: () => refusal, readForUpkeepInTx: () => refusal,
    getStatus: () => status, stop() {} });
}

function readFactionNames(adapter) {
  if (!adapter || typeof adapter.readFactionNames !== "function") return new Map();
  const r = safeCall(() => adapter.readFactionNames());
  return r && r.ok && r.names instanceof Map ? r.names : new Map();
}

function startCivilStructures(deps) {
  try {
    const { config, persistence, clock } = deps || {};
    if (!config || !config.civilStructures || config.civilStructures.enabled !== true) {
      return { ok: false, reason: "disabled_by_config" };
    }
    const read = S.civilSettingsOf(config);
    if (!read.ok) return { ok: false, reason: "CIVIL_START_FAILED", detail: read.detail };
    const P = read.settings;
    if (P.enabled !== true || !isModuleEnabled(config, "strategy") || !config.stations
      || config.stations.enabled !== true) {
      return { ok: false, reason: "disabled_by_config" };
    }
    if (!persistence || persistence.ok !== true || !persistence.store || !persistence.journal) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    const strategy = deps.strategy;
    const registry = strategy && strategy.registry;
    if (!registry || typeof registry.listActiveFactions !== "function" || typeof strategy.getFaction !== "function") {
      return { ok: false, reason: "dependency_disabled:strategy" };
    }
    if (!deps.graph || typeof deps.graph.getGraph !== "function") return { ok: false, reason: "dependency_disabled:graph" };
    if (!clock || typeof clock.now !== "function") return { ok: false, reason: "CIVIL_START_FAILED", detail: "clock" };
    const worldSeed = Number.isSafeInteger(persistence.worldSeed) ? persistence.worldSeed
      : safeCall(() => persistence.store.getWorldSeed());
    if (!Number.isSafeInteger(worldSeed)) return { ok: false, reason: "CIVIL_START_FAILED", detail: "worldSeed" };
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const getGraph = () => {
      const r = deps.graph.getGraph();
      return r && r.ok === true && r.graph ? r.graph : null;
    };
    const corporationOf = (f) => {
      const faction = registry.getFaction(f);
      return faction ? stationCorporationOf(registry, faction) : null;
    };
    const getWorldRepository = () => (deps.world && deps.world.repository
      && typeof deps.world.repository.getSystems === "function" ? deps.world.repository : null);
    if (P.pirate.enabled === true && !getWorldRepository()) {
      logger.log("civilStructures: pirate sites off - world repository unavailable");
    }
    const service = createCivilService({ store: persistence.store, journal: persistence.journal, registry,
      settings: P, worldSeed, getGraph, corporationOf, getFaction: (f) => strategy.getFaction(f),
      getWorldRepository, telemetry: deps.telemetry || null, logger, nowMs: deps.nowMs });
    const kindCount = (kind) => safeCall(() => registry.listActiveFactions().filter((e) => e.kind === kind).length, 0);
    const empires = kindCount(S.EMPIRE_KIND);
    const perFaction = P.bands.reduce((n, b) => n + (P.targets[b] || 0), 0);
    const pirates = P.pirate && P.pirate.enabled === true ? kindCount(S.PIRATE_KIND) : 0;
    const perPirate = pirates > 0 ? P.pirate.perFaction : 0;
    if (perFaction * empires + perPirate * pirates > P.maxTotal) {
      logger.log(`civilStructures: warning - targets ${perFaction} x ${empires} empires`
        + (pirates > 0 ? ` + ${perPirate} x ${pirates} pirates` : "") + ` > maxTotal ${P.maxTotal}`);
    }
    const poller = createPoller({ runPass: () => service.runPass(clock.now()), intervalMs: P.planMs,
      now: () => clock.now(), setTimer: deps.setTimer,
      onError: (err) => logger.log(`civilStructures: pass threw - ${messageOf(err)}`) });
    const started = poller.start();
    if (!started.ok) {
      service.stop();
      return { ok: false, reason: "CIVIL_START_FAILED", detail: `poller ${started.reason}` };
    }
    let unregisterView = null;
    const views = deps.views;
    if (views && typeof views.registerView === "function") {
      const r = safeCall(() => views.registerView(S.VIEW_ID, buildCivilView({ store: persistence.store, repo,
        getStatus: service.getStatus, getGovernor: deps.getGovernor, getGraph,
        factionNames: readFactionNames(deps.adapter), maxRows: P.maxTotal })));
      if (r && r.ok === true && typeof r.unregister === "function") unregisterView = () => r.unregister();
      else logger.log(`civilStructures: view ${S.VIEW_ID} not registered - ${(r && r.reason) || "no result"}`);
    }
    logger.log(`civilStructures: running bands=${P.bands.join(",")} targets=${P.bands.map((b) => P.targets[b])
      .join("/")} maxTotal=${P.maxTotal} planMs=${P.planMs}`);
    const facade = {
      getMode: service.getMode,
      runPass: (now) => service.runPass(now),
      readForUpkeepInTx: (tx, f) => service.readForUpkeepInTx(tx, f),
      getStatus: service.getStatus,
      stop() {
        if (service.isStopped()) return;
        poller.stop();
        service.stop();
        if (unregisterView) safeCall(unregisterView);
      },
    };
    return { ok: true, civilStructures: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "CIVIL_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startCivilStructures, createUnavailableCivilStructures, CIVIL_METHODS, SERVICE_METHODS };
