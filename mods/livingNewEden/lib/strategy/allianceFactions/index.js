"use strict";

const { createPoller } = require("../../presence/poller");
const { createAllianceFactionsService } = require("./service");
const { createFactionWriter } = require("./writer");

const ALLIANCE_FACTIONS_METHODS = Object.freeze(["check", "listBindings", "getStatus", "stop"]);

const messageOf = (err) => String((err && err.message) || err);

function createUnavailableAllianceFactions(reason, detail) {
  const r = String(reason || "unavailable");
  const status = Object.freeze({ state: r === "disabled_by_config" ? "off" : "unavailable", reason: r,
    ...(detail ? { detail: String(detail) } : {}) });
  const refusal = Object.freeze({ ok: false, reason: r });
  return Object.freeze({ check: () => refusal, listBindings: () => refusal, getStatus: () => status, stop() {} });
}

function startAllianceFactions(deps) {
  try {
    const { config, persistence, clock, strategy } = deps || {};
    const cfg = config && config.strategy && config.strategy.allianceFactions;
    if (!cfg || cfg.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!persistence || persistence.ok !== true || !persistence.store || !persistence.journal) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "ALLIANCE_FACTIONS_START_FAILED", detail: "clock" };
    }
    if (!strategy || !strategy.registry || !strategy.repository || !strategy.allianceSlots) {
      return { ok: false, reason: "dependency_disabled:strategy" };
    }
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const service = createAllianceFactionsService({ store: persistence.store, journal: persistence.journal, clock,
      config, strategy, telemetry: deps.telemetry || null, logger, graph: deps.graph || null,
      getPopulation: deps.getPopulation, getWorld: deps.getWorld, getOccupation: deps.getOccupation,
      getStations: deps.getStations, getFleets: deps.getFleets, getTreasury: deps.getTreasury,
      getSovProjection: deps.getSovProjection, retireHooks: deps.retireHooks });
    const booted = service.boot();
    if (!booted.ok) {
      service.stop();
      return { ok: false, reason: "ALLIANCE_FACTIONS_START_FAILED", detail: `boot ${booted.reason}` };
    }
    const poller = createPoller({
      runPass: () => service.check(clock.now()),
      intervalMs: cfg.checkIntervalMs,
      now: () => clock.now(),
      setTimer: deps.setTimer,
      onError: (err) => logger.log(`strategy: alliance factions check threw - ${messageOf(err)}`),
    });
    const started = poller.start();
    if (!started.ok) {
      service.stop();
      return { ok: false, reason: "ALLIANCE_FACTIONS_START_FAILED", detail: `poller ${started.reason}` };
    }
    const writer = createFactionWriter({ journal: persistence.journal, strategy, config,
      telemetry: deps.telemetry || null, getStations: deps.getStations, getTreasury: deps.getTreasury });
    logger.log(`strategy: alliance factions running active=${booted.active} maxActive=${cfg.maxActive}`
      + ` everyMs=${cfg.checkIntervalMs}`);
    return { ok: true, writer, allianceFactions: Object.freeze({
      check: (now) => service.check(now),
      listBindings: () => service.listBindings(),
      getStatus: () => service.getStatus(),
      stop() {
        if (service.isStopped()) return;
        poller.stop();
        writer.stop();
        service.stop();
      },
    }) };
  } catch (err) {
    return { ok: false, reason: "ALLIANCE_FACTIONS_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startAllianceFactions, createUnavailableAllianceFactions, ALLIANCE_FACTIONS_METHODS };
