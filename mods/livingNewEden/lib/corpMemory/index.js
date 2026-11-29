"use strict";

const { isModuleEnabled } = require("../../config");
const { createPoller } = require("../presence/poller");
const killObservation = require("../adapter/killObservation");
const { TIER, CORP_MEMORY_METHODS, COUNTER_NAMES, settingsOf } = require("./schema");
const { createCorpMemoryService } = require("./service");
const repo = require("./repository");
const { startCorpMemoryAggro, createUnavailableCorpMemoryAggro } = require("./aggro");

const messageOf = (err) => String((err && err.message) || err).slice(0, 160);

function createUnavailableCorpMemory(reason, detail) {
  const why = String(reason || "CORP_MEMORY_UNAVAILABLE");
  const refusal = Object.freeze({ ok: false, reason: why });
  const status = Object.freeze({ state: "unavailable", reason: why, ...(detail ? { detail: String(detail) } : {}),
    kills: "no_wrap", rows: 0, characters: 0, owners: 0,
    counters: Object.freeze(Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]))), lastRefusal: null });
  const none = Object.freeze({ heat: 0, tier: TIER.NONE, kills: 0, lastKillAt: null, lastSystemId: null,
    ownerKind: null, factionId: null });
  return Object.freeze({
    addListener: () => refusal,
    getStatus: () => status,
    grudgesOf: () => [],
    haters: () => [],
    heatOf: () => none,
    onNpcKill: () => Object.freeze({ ok: false, reason: "STOPPED" }),
    pruneNow: () => refusal,
    stop() {},
  });
}

function startCorpMemory(deps) {
  try {
    const { config, clock, persistence } = deps || {};
    const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const C = config && config.corpMemory;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!isModuleEnabled(config, "world")) return { ok: false, reason: "dependency_disabled:world" };
    if (!persistence || persistence.ok !== true || !persistence.store
      || typeof persistence.store.transaction !== "function") {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "CORP_MEMORY_START_FAILED", detail: "clock" };
    }
    const parsed = settingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "INVALID_SETTINGS", detail: parsed.detail };
    const S = parsed.settings;
    const loaded = persistence.store.transaction("corpMemory.load", (db) => repo.loadAll(db, S.maxRows + 1));
    if (!loaded.ok) return { ok: false, reason: "CORP_MEMORY_LOAD_FAILED", detail: loaded.reason };
    const kills = killObservation.killWrapMounted() === true ? "on" : "no_wrap";
    const service = createCorpMemoryService({ store: persistence.store, settings: S, clock,
      telemetry: deps.telemetry || null, classifyOwner: deps.classifyOwner, nowMs: deps.nowMs, kills,
      readers: S.registryEnabled === true && deps.readers ? deps.readers : null });
    const rows = loaded.value;
    const truncated = rows.length > S.maxRows;
    service.load(truncated ? rows.slice(0, S.maxRows) : rows);
    if (truncated) service.bump("loadTruncated");
    const poller = createPoller({ label: "corpMemory:prune", runPass: () => {
      service.pruneNow();
    }, intervalMs: S.pruneEveryMs, now: () => clock.now(), setTimer: deps.setTimer,
    onError: (err) => logger.log(`corpMemory: prune pass threw - ${messageOf(err)}`) });
    const started = poller.start();
    if (!started.ok) {
      service.stop("start_failed");
      return { ok: false, reason: "CORP_MEMORY_START_FAILED", detail: `prune poller ${started.reason}` };
    }
    const listener = kills === "on" ? Object.freeze({ onNpcKill: (k) => service.onNpcKill(k) }) : null;
    if (listener) killObservation.setCorpMemory(listener);
    logger.log(`corpMemory: running rows=${service.getStatus().rows}${truncated ? " (truncated)" : ""} kills=${kills}`);
    let stopped = false;
    const facade = {
      addListener: (l) => service.addListener(l),
      getStatus: () => service.getStatus(),
      grudgesOf: (characterId, opts) => service.grudgesOf(characterId, opts),
      haters: (ownerId, opts) => service.haters(ownerId, opts),
      heatOf: (characterId, ownerId) => service.heatOf(characterId, ownerId),
      onNpcKill: (k) => service.onNpcKill(k),
      pruneNow: () => service.pruneNow(),
      stop(reason) {
        if (stopped) return;
        stopped = true;
        if (listener && killObservation.getCorpMemory() === listener) killObservation.setCorpMemory(null);
        poller.stop();
        service.stop(reason);
      },
    };
    return { ok: true, corpMemory: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "CORP_MEMORY_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startCorpMemory, createUnavailableCorpMemory, CORP_MEMORY_METHODS, startCorpMemoryAggro,
  createUnavailableCorpMemoryAggro };
