"use strict";

const { createPoller } = require("../presence/poller");
const { settingsOf } = require("./schema");
const { createPopulationService } = require("./service");
const { populationLossSettingsOf } = require("./corps/lossCover");

const VIEW = require("./view");
const CORPS_VIEW = require("./corpsView");

const POPULATION_METHODS = Object.freeze(["getStatus", "countIn", "listIn", "pilot", "runPass", "whenReady", "stop",
  "tierOf", "arrivalsInto", "onTierChange", "localIdsIn", "liveCandidatesIn", "claimLive", "releaseLive",
  "liveGroupOf", "releaseGroupMember", "listAffiliations", "listAffiliationCorps", "identityKeyOf", "killVirtual",
  "gankCandidatesIn", "liveGankViewOf", "corpsPanel", "corpsNewsAfter", "identityCharacterIds",
  "allianceFactionStats", "bindFaction", "unbindFaction", "offerRefund", "setFactionWriter", "setMarketWriter",
  "regionOfSystem", "localStateOf", "dockedGuestsAt"]);

const messageOf = (err) => String((err && err.message) || err);

function populationPricesOf(config, getPrices) {
  const P = config && config.prices && config.prices.population;
  if (!P || P.enabled !== true || typeof getPrices !== "function") return undefined;
  return Object.freeze({ getPrices, maxCachedRegions: P.maxCachedRegions });
}

function populationMarketOf(config) {
  const M = config && config.market;
  return M && M.populationSales && M.populationSales.enabled === true ? M : undefined;
}

const EMPTY = Object.freeze([]);
const NOT_RUNNING = Object.freeze({ ok: false, reason: "NOT_RUNNING" });
const POPULATION_NOT_RUNNING = Object.freeze({ ok: false, reason: "POPULATION_NOT_RUNNING" });

function createUnavailablePopulation(reason, detail) {
  const status = Object.freeze({ state: String(reason) === "disabled_by_config" ? "disabled_by_config" : "unavailable",
    reason: String(reason), ...(detail ? { detail: String(detail) } : {}) });
  const refusal = Object.freeze({ ok: false, reason: String(reason) });
  return Object.freeze({ getStatus: () => status, countIn: () => 0, listIn: () => EMPTY, pilot: () => null,
    runPass: () => refusal, whenReady: () => Promise.resolve(status.state),
    stop: () => Object.freeze({ ok: true, flushed: 0 }), tierOf: () => "FAR", arrivalsInto: () => EMPTY,
    onTierChange: () => refusal, localIdsIn: () => EMPTY, localStateOf: () => null, dockedGuestsAt: () => EMPTY,
    liveCandidatesIn: () => EMPTY, claimLive: () => refusal,
    releaseLive: () => Object.freeze({ ok: true, applied: false }),
    liveGroupOf: () => refusal, releaseGroupMember: () => Object.freeze({ ok: true, applied: false }),
    listAffiliations: () => refusal, listAffiliationCorps: () => refusal, identityKeyOf: () => 0,
    killVirtual: () => NOT_RUNNING, gankCandidatesIn: () => EMPTY, liveGankViewOf: () => NOT_RUNNING,
    corpsPanel: () => NOT_RUNNING, corpsNewsAfter: () => NOT_RUNNING, identityCharacterIds: () => EMPTY,
    allianceFactionStats: () => POPULATION_NOT_RUNNING, bindFaction: () => POPULATION_NOT_RUNNING,
    unbindFaction: () => POPULATION_NOT_RUNNING, offerRefund: () => POPULATION_NOT_RUNNING,
    setFactionWriter: () => POPULATION_NOT_RUNNING, setMarketWriter: () => POPULATION_NOT_RUNNING,
    regionOfSystem: () => -1 });
}

function registerViews(deps, service, S, log) {
  const views = deps.views;
  if (!views || typeof views.registerView !== "function") return [];
  const defs = [];
  if (S.observer.panelEnabled === true) {
    defs.push([VIEW.VIEW_ID, () => VIEW.buildPopulationPanel({ service, settings: S, clock: deps.clock })]);
  }
  if (S.corps.observer.panelEnabled === true) {
    if (S.corps.enabled === true) {
      defs.push([CORPS_VIEW.CORPS_VIEW_ID, () => CORPS_VIEW.buildCorpsPanel({ service, settings: S,
        clock: deps.clock })]);
    } else {
      log(`population: view ${CORPS_VIEW.CORPS_VIEW_ID} off - corps disabled`);
    }
  }
  const observer = (deps.config && deps.config.observer) || {};
  if (observer.galaxyEnabled === true && S.observer.layerEnabled === true) {
    defs.push([VIEW.LAYER_ID, () => VIEW.buildPopulationLayer({ service, settings: S, clock: deps.clock })]);
  }
  const out = [];
  for (const [id, build] of defs) {
    try {
      const r = views.registerView(id, build());
      if (r && r.ok === true && typeof r.unregister === "function") out.push(() => r.unregister());
      else log(`population: view ${id} not registered - ${(r && r.reason) || "no result"}`);
    } catch (err) {
      log(`population: view ${id} not registered - ${messageOf(err)}`);
    }
  }
  return out;
}

function startPopulation(deps) {
  try {
    const { config, persistence, clock } = deps || {};
    const S = settingsOf(config);
    if (!S || S.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!persistence || persistence.ok !== true || !persistence.store) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "POPULATION_START_FAILED", detail: "clock" };
    }
    const worldSeed = Number.isSafeInteger(deps.worldSeed) ? deps.worldSeed
      : Number.isSafeInteger(persistence.worldSeed) ? persistence.worldSeed : null;
    if (worldSeed === null) return { ok: false, reason: "POPULATION_START_FAILED", detail: "worldSeed" };
    for (const k of ["getGraph", "listStations", "buildHubDistance"]) {
      if (typeof deps[k] !== "function") return { ok: false, reason: "POPULATION_START_FAILED", detail: k };
    }
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const T = config.telemetry || {};
    const service = createPopulationService({ store: persistence.store, worldSeed, settings: S, clock,
      telemetry: deps.telemetry || null, logger, getGraph: deps.getGraph, getGovernor: deps.getGovernor,
      listStations: deps.listStations, buildHubDistance: deps.buildHubDistance, yieldTurn: deps.yieldTurn,
      nowMs: deps.nowMs, slowOpMs: T.slowOpMs, slowOpLogPerMin: T.slowOpLogPerMin, getPresence: deps.getPresence,
      liveMaxOwned: deps.liveMaxOwned, contextSources: deps.contextSources, standingFactions: deps.standingFactions,
      generateName: deps.generateName, orgNameTaken: deps.orgNameTaken, activityIntents: deps.activityIntents, presentationOf: deps.presentationOf,
      getVirtualCorps: deps.getVirtualCorps, bloodlinesOf: deps.bloodlinesOf, noteOrgNameTaken: deps.noteOrgNameTaken,
      ownerCharacterBudget: deps.ownerCharacterBudget, getHubs: deps.getHubs, setTimer: deps.setTimer,
      allianceFactions: config.strategy && config.strategy.allianceFactions,
      getAffiliation: deps.getAffiliation, getLiberation: deps.getLiberation,
      lossCover: populationLossSettingsOf(config, deps.getSurvival), getLossReplacement: deps.getLossReplacement,
      prices: populationPricesOf(config, deps.getPrices), getSurvival: deps.getSurvival,
      market: populationMarketOf(config),
      newsFeed: Boolean(config.news && config.news.populationCorpsEnabled === true) });
    const unregisterViews = registerViews(deps, service, S, (line) => logger.log(line));
    const poller = createPoller({
      runPass: () => service.runPass(clock.now()),
      intervalMs: S.passIntervalMs,
      now: () => clock.now(),
      setTimer: deps.setTimer,
      onError: (err) => logger.log(`population: pass threw - ${messageOf(err)}`),
    });
    service.boot().then((st) => {
      if (st !== "running" || service.isStopped()) return;
      const started = poller.start();
      if (!started.ok) logger.log(`population: poller not started - ${started.reason}`);
    }, (err) => logger.log(`population: boot rejected - ${messageOf(err)}`));
    const facade = {
      getStatus: () => service.getStatus(),
      countIn: (systemId) => service.countIn(systemId),
      listIn: (systemId, limit) => service.listIn(systemId, limit),
      localIdsIn: (systemId, limit) => service.localIdsIn(systemId, limit),
      localStateOf: (pilotId) => service.localStateOf(pilotId),
      dockedGuestsAt: (stationId, limit) => service.dockedGuestsAt(stationId, limit),
      pilot: (pilotId) => service.pilot(pilotId),
      runPass: (now) => service.runPass(now),
      whenReady: () => service.whenReady(),
      tierOf: (systemId) => service.tierOf(systemId),
      arrivalsInto: (systemId, sinceMs, limit) => service.arrivalsInto(systemId, sinceMs, limit),
      onTierChange: (cb) => service.onTierChange(cb),
      liveCandidatesIn: (systemId, sinceMs, limit, acceptHull) => service.liveCandidatesIn(systemId, sinceMs, limit,
        acceptHull),
      claimLive: (pilotId, systemId, now) => service.claimLive(pilotId, systemId, now),
      releaseLive: (pilotId, token, outcome, now) => service.releaseLive(pilotId, token, outcome, now),
      liveGroupOf: (leaderId, systemId, now) => service.liveGroupOf(leaderId, systemId, now),
      releaseGroupMember: (memberId, leaderId, token, now) => service.releaseGroupMember(memberId, leaderId, token, now),
      listAffiliations: (afterPilotId, limit, needName) => service.listAffiliations(afterPilotId, limit, needName),
      listAffiliationCorps: (afterCorpId, limit) => service.listAffiliationCorps(afterCorpId, limit),
      identityKeyOf: (pilotId) => service.identityKeyOf(pilotId),
      killVirtual: (pilotId, systemId, expectedSeq, now) => service.killVirtual(pilotId, systemId, expectedSeq, now),
      gankCandidatesIn: (systemId, opts) => service.gankCandidatesIn(systemId, opts),
      liveGankViewOf: (pilotId, systemId, opts) => service.liveGankViewOf(pilotId, systemId, opts),
      corpsPanel: (topN) => service.corpsPanel(topN),
      corpsNewsAfter: (afterSeq, limit) => service.corpsNewsAfter(afterSeq, limit),
      identityCharacterIds: () => service.identityCharacterIds(),
      allianceFactionStats: () => service.allianceFactionStats(),
      bindFaction: (allianceId, factionId, gen, open) => service.bindFaction(allianceId, factionId, gen, open),
      unbindFaction: (allianceId) => service.unbindFaction(allianceId),
      offerRefund: (allianceId, gen, isk) => service.offerRefund(allianceId, gen, isk),
      setFactionWriter: (writer) => service.setFactionWriter(writer),
      setMarketWriter: (writer) => service.setMarketWriter(writer),
      regionOfSystem: (systemId) => service.regionOfSystem(systemId),
      stop() {
        poller.stop();
        for (const unregister of unregisterViews) {
          try {
            unregister();
          } catch (_err) {
          }
        }
        return service.stop();
      },
    };
    return { ok: true, population: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "POPULATION_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startPopulation, createUnavailablePopulation, POPULATION_METHODS };
