"use strict";

const { isModuleEnabled, SCHEMA } = require("../../../config");
const { createPoller } = require("../../presence/poller");
const { createMaterialsService } = require("./service");
const { createLedger } = require("./ledger");
const { registerMaterialsView } = require("./view");
const { createProfiles } = require("./profiles");
const { createTradeRepository, TRADE_LIST_MAX } = require("./tradeRepository");

const WARM_LABEL = "materials.warm";
const LEDGER_LABEL = "materials.ledger";
const LEDGER_KEYS = Object.freeze(["passMs", "maxEntriesPerPass", "scanWindow", "retentionDays", "viewMaxRows",
  "catchUpPasses", "catchUpBudgetMs", "lagWarnPercent"]);
const PROFILE_KEYS = Object.freeze(["maxSystemsPerFaction", "windowDays", "shortCoverPermille",
  "criticalCoverPermille", "surplusDays", "minHistoryDays"]);
const MAX_DETAIL = 120;
const DEFAULT_REFRESH_MS = (SCHEMA.find((r) => r.key === "materials.profile.refreshMs") || {}).default;

const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);

function refreshMsOf(M) {
  const ms = M.profile && M.profile.refreshMs;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : DEFAULT_REFRESH_MS;
}

function schemaDefault(key) {
  return (SCHEMA.find((r) => r.key === key) || {}).default;
}

function ledgerSettingsOf(M, retention) {
  const L = M.ledger || {};
  const out = {};
  for (const k of LEDGER_KEYS) {
    out[k] = Number.isSafeInteger(L[k]) && L[k] > 0 ? L[k] : schemaDefault(`materials.ledger.${k}`);
  }
  const days = M.profile && M.profile.windowDays;
  out.windowDays = Number.isSafeInteger(days) && days > 0 ? days : schemaDefault("materials.profile.windowDays");
  const minAge = retention && retention.minAgeMs;
  out.retentionMinAgeMs = Number.isSafeInteger(minAge) && minAge > 0 ? minAge : schemaDefault("retention.minAgeMs");
  return Object.freeze(out);
}

function startLedger(deps, M, logger) {
  if ((M.ledger || {}).enabled === false) return { ledger: null, state: "off" };
  const p = deps.persistence;
  if (!p || p.ok !== true || !p.store || !p.journal || typeof p.journal.listAfter !== "function") {
    return { ledger: null, state: "persistence_unavailable" };
  }
  const settings = ledgerSettingsOf(M, (deps.config || {}).retention);
  const ledger = createLedger({ store: p.store, journal: p.journal, settings, telemetry: deps.telemetry || null,
    logger, getStationRepository: () => {
      const st = typeof deps.getStations === "function" ? deps.getStations() : null;
      return st && st.repository ? st.repository : null;
    } });
  return { ledger, settings, state: "on" };
}

function tradeReaderOf(p, maxRows) {
  const repository = createTradeRepository({ journal: p.journal });
  const limit = Math.max(1, Math.min(TRADE_LIST_MAX, maxRows));
  return () => {
    const r = p.store.transaction("observer.materials.trades", (db) => repository.listRecent(db, limit));
    return r && r.ok === true ? r.value : r;
  };
}

function profileParamsOf(M) {
  const P = M.profile || {};
  const out = {};
  for (const k of PROFILE_KEYS) {
    out[k] = Number.isSafeInteger(P[k]) && P[k] >= 0 ? P[k] : schemaDefault(`materials.profile.${k}`);
  }
  if (out.maxSystemsPerFaction < 1) out.maxSystemsPerFaction = schemaDefault("materials.profile.maxSystemsPerFaction");
  if (out.windowDays < 1) out.windowDays = schemaDefault("materials.profile.windowDays");
  if (out.minHistoryDays < 1) out.minHistoryDays = schemaDefault("materials.profile.minHistoryDays");
  return Object.freeze(out);
}

function listControlledByFactionOf(world) {
  return (maxPerFaction) => {
    if (!world || typeof world.listSystems !== "function") return { ok: false, reason: "WORLD_UNAVAILABLE" };
    const pageLimit = world.repository && world.repository.limits
      && Number.isSafeInteger(world.repository.limits.maxListLimit) ? world.repository.limits.maxListLimit
      : maxPerFaction;
    const byFaction = new Map();
    let truncated = false;
    let after = 0;
    for (;;) {
      const page = world.listSystems({ afterSystemId: after, limit: pageLimit, includeInfluence: false });
      if (!page || page.ok !== true || !Array.isArray(page.systems)) {
        return { ok: false, reason: String((page && page.reason) || "WORLD_READ_FAILED") };
      }
      for (const s of page.systems) {
        if (!s || !Number.isSafeInteger(s.controllerFactionId) || s.controllerFactionId <= 0) continue;
        if (!byFaction.has(s.controllerFactionId)) byFaction.set(s.controllerFactionId, []);
        const ids = byFaction.get(s.controllerFactionId);
        if (ids.length < maxPerFaction) ids.push(s.systemId);
        else truncated = true;
      }
      if (page.nextAfterSystemId === null || page.nextAfterSystemId === undefined) {
        for (const ids of byFaction.values()) ids.sort((a, b) => a - b);
        return { ok: true, byFaction, truncated };
      }
      after = page.nextAfterSystemId;
    }
  };
}

function readFactionNamesOf(adapter) {
  if (!adapter || typeof adapter.readFactionNames !== "function") return new Map();
  const r = adapter.readFactionNames();
  return r && r.ok === true && r.names instanceof Map ? r.names : new Map();
}

function swallow(fn) {
  try { fn(); } catch (_err) {}
}

function universeGraphOf(getGraph) {
  if (typeof getGraph !== "function") return null;
  try {
    const facade = getGraph();
    const r = facade && typeof facade.getGraph === "function" ? facade.getGraph() : null;
    return r && r.ok === true && r.graph ? r.graph : null;
  } catch (_err) {
    return null;
  }
}

function listFactionSystemsOf(world) {
  return (limit) => {
    if (!world || typeof world.listSystems !== "function") return { ok: false, reason: "WORLD_UNAVAILABLE" };
    const pageLimit = world.repository && world.repository.limits
      && Number.isSafeInteger(world.repository.limits.maxListLimit) ? world.repository.limits.maxListLimit : limit;
    const systemIds = [];
    let after = 0;
    for (;;) {
      const page = world.listSystems({ afterSystemId: after, limit: pageLimit, includeInfluence: false });
      if (!page || page.ok !== true || !Array.isArray(page.systems)) {
        return { ok: false, reason: String((page && page.reason) || "WORLD_READ_FAILED") };
      }
      for (const s of page.systems) {
        if (!s || !Number.isSafeInteger(s.controllerFactionId)) continue;
        if (systemIds.length >= limit) return { ok: true, systemIds, truncated: true };
        systemIds.push(s.systemId);
      }
      if (page.nextAfterSystemId === null || page.nextAfterSystemId === undefined) {
        return { ok: true, systemIds, truncated: false };
      }
      after = page.nextAfterSystemId;
    }
  };
}

function startMaterials(deps) {
  let service = null;
  let poller = null;
  let ledgerPoller = null;
  let ledger = null;
  let ledgerState = "off";
  let view = null;
  let profiles = null;
  try {
    const { config, adapter, clock } = deps || {};
    if (!isModuleEnabled(config, "strategy")) return { ok: false, reason: "disabled_by_config" };
    const M = config.materials || {};
    const T = config.trade || {};
    const enabled = M.enabled === true;
    const forTrade = T.enabled === true && T.localResourcesEnabled !== false;
    if (!enabled && !forTrade) return { ok: false, reason: "disabled_by_config" };
    if (!adapter || typeof adapter.readLocalResources !== "function") {
      return { ok: false, reason: "MATERIALS_SEAM_UNAVAILABLE", detail: "readLocalResources" };
    }
    if (!clock || typeof clock.now !== "function") return { ok: false, reason: "MATERIALS_START_FAILED", detail: "clock" };
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    service = createMaterialsService({ config, clock, telemetry: deps.telemetry || null, logger,
      readLocalResources: (ids, families) => adapter.readLocalResources(ids, families),
      getGraph: () => universeGraphOf(deps.getGraph),
      listFactionSystems: listFactionSystemsOf(deps.world || null) });
    const svc = service;
    if (enabled) {
      const started = startLedger(deps, M, logger);
      ledgerState = started.state;
      ledger = started.ledger;
      if (ledger) {
        const L = ledger;
        profiles = createProfiles({ params: profileParamsOf(M), logger,
          listControlled: listControlledByFactionOf(deps.world || null),
          readInputs: (now, factionIds) => L.readProfileInputs(now, factionIds),
          mixOf: (systemId) => svc.mixOfSystem(systemId) });
        ledgerPoller = createPoller({ label: LEDGER_LABEL, runPass: () => { L.runLedgerPass(clock.now()); },
          intervalMs: started.settings.passMs, now: () => clock.now(), setTimer: deps.setTimer,
          onError: (err) => logger.log(`materials: ledger pass failed - ${messageOf(err)}`) });
        view = registerMaterialsView({ views: deps.views || null, ledger: L, profiles, now: () => clock.now(),
          maxRows: started.settings.viewMaxRows, windowDays: started.settings.windowDays,
          readTrades: tradeReaderOf(deps.persistence, started.settings.viewMaxRows),
          readFactionNames: () => readFactionNamesOf(adapter), log: (line) => logger.log(line) });
      }
      const P = profiles;
      const warmPass = () => {
        svc.warmFactionSystems();
        if (P) P.refresh(clock.now());
      };
      poller = createPoller({ label: WARM_LABEL, runPass: warmPass,
        intervalMs: refreshMsOf(M), now: () => clock.now(), setTimer: deps.setTimer,
        onError: (err) => logger.log(`materials: warm-up pass failed - ${messageOf(err)}`) });
      const warmer = poller;
      const pump = ledgerPoller;
      Promise.resolve()
        .then(() => {
          const stations = typeof deps.getStations === "function" ? deps.getStations() : null;
          return stations && typeof stations.whenReady === "function" ? stations.whenReady() : null;
        })
        .then(() => {
          if (svc.getMode() === "stopped") return;
          if (pump) pump.start();
          warmPass();
          warmer.start();
        })
        .catch((err) => logger.log(`materials: warm-up not started - ${messageOf(err)}`));
    }
    const ledgerRef = ledger;
    const ledgerStateRef = ledgerState;
    const profilesRef = profiles;
    const profileOff = Object.freeze({ ok: false, reason: "MATERIALS_PROFILE_OFF" });
    const facade = Object.freeze({
      getMode: svc.getMode,
      mixForSystem: svc.mixForSystem,
      noteMix: svc.noteMix,
      warmFactionSystems: svc.warmFactionSystems,
      localResourcesFor: svc.localResourcesFor,
      getLocalResources: svc.getLocalResources,
      runLedgerPass: (now) => (ledgerRef ? ledgerRef.runLedgerPass(now)
        : { ok: false, reason: "MATERIALS_LEDGER_OFF" }),
      profileOf: (factionId) => (profilesRef ? profilesRef.profileOf(factionId) : profileOff),
      listShortages: (opts) => (profilesRef ? profilesRef.listShortages(opts) : profileOff),
      listSurpluses: (opts) => (profilesRef ? profilesRef.listSurpluses(opts) : profileOff),
      refreshProfiles: (now) => (profilesRef ? profilesRef.refresh(now) : profileOff),
      getProfileSeq: () => (profilesRef ? profilesRef.getSeq() : 0),
      getStatus: () => Object.freeze({ ...svc.getStatus(), ledger: ledgerRef
        ? Object.freeze({ state: ledgerStateRef, ...ledgerRef.getStatus() }) : Object.freeze({ state: ledgerStateRef }),
        profile: profilesRef ? profilesRef.getStatus() : Object.freeze({ state: "off" }) }),
      stop() {
        if (ledgerPoller) swallow(() => ledgerPoller.stop());
        if (view) swallow(() => view.unregister());
        if (profilesRef) swallow(() => profilesRef.stop());
        if (ledgerRef) swallow(() => ledgerRef.stop());
        if (poller) swallow(() => poller.stop());
        svc.stop();
      },
    });
    return { ok: true, materials: facade };
  } catch (err) {
    if (ledgerPoller) swallow(() => ledgerPoller.stop());
    if (view) swallow(() => view.unregister());
    if (poller) swallow(() => poller.stop());
    if (service) swallow(() => service.stop());
    return { ok: false, reason: "MATERIALS_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startMaterials, listFactionSystemsOf };
