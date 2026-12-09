"use strict";

const { REASON, settingsOf } = require("./schema");
const { COUNTER_NAMES, createHubsService } = require("./service");
const { ROUTE_COUNTER_NAMES, createRouteService } = require("./routeService");
const hubsView = require("./view");
const { sharedTexts } = require("../../i18n/content");

const messageOf = (err) => String((err && err.message) || err).slice(0, 160);
const ROUTES_OFF_STATUS = Object.freeze({ state: "off", reason: REASON.ROUTES_OFF, routes: 0, truncated: false,
  unreachable: 0, buildMs: null, lastPassMs: null, passes: 0, flowIskTotal: 0,
  counters: Object.freeze(Object.fromEntries(ROUTE_COUNTER_NAMES.map((n) => [n, 0]))) });

const offLabels = () => {
  try {
    return hubsView.labelsOf(sharedTexts());
  } catch (_err) {
    return {};
  }
};

function createUnavailableHubs(reason, detail) {
  const why = String(reason || "HUBS_UNAVAILABLE");
  const status = Object.freeze({ state: "off", reason: why, ...(detail ? { detail: String(detail) } : {}), hubs: 0,
    primary: 0, regional: 0, dropped: 0, systems: 0, truncated: false, bootMs: null,
    counters: Object.freeze(Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]))), routes: ROUTES_OFF_STATUS });
  const off = () => ({ ok: false, reason: REASON.OFF });
  return Object.freeze({
    getStatus: () => status,
    isReady: () => false,
    isHub: () => false,
    hubOf: off,
    listHubs: off,
    marketEligible: off,
    listRoutes: off,
    routesAt: off,
    systemFlowIsk: off,
    hubInflowIsk: off,
    routeRisk: off,
    regionNetFlow: off,
    runRoutesPass: off,
    systemName: () => null,
    viewData: () => hubsView.buildHubsView(null, { state: "off", reason: why, labels: offLabels() }),
    viewCacheKey: () => "hboff",
    stop() {},
  });
}

function startHubs(deps) {
  try {
    const { config } = deps || {};
    const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const C = config && config.hubs;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    const parsed = settingsOf(config);
    if (!parsed.ok) return { ok: false, reason: REASON.START_FAILED, detail: parsed.detail };
    for (const k of ["getGraph", "listStations"]) {
      if (typeof deps[k] !== "function") return { ok: false, reason: REASON.START_FAILED, detail: k };
    }
    const S = parsed.settings;
    const getTradeRouting = typeof deps.getTradeRouting === "function" ? deps.getTradeRouting : () => null;
    const routeService = S.routes.enabled ? createRouteService({ settings: S.routes, telemetry: deps.telemetry || null,
      logger, yieldTurn: deps.yieldTurn, nowMs: deps.nowMs, clock: deps.clock, setTimer: deps.setTimer,
      getPrices: deps.getPrices, getLossReplacement: deps.getLossReplacement, getHighsecLife: deps.getHighsecLife,
      getStore: deps.getStore }) : null;
    const service = createHubsService({ settings: S, getGraph: deps.getGraph, listStations: deps.listStations,
      telemetry: deps.telemetry || null, logger, yieldTurn: deps.yieldTurn, nowMs: deps.nowMs,
      onReady: routeService ? (graph, registry) => routeService.build(graph, registry) : null });
    const routesOff = () => ({ ok: false, reason: REASON.ROUTES_OFF });
    const routeCall = (fn) => (routeService ? fn(routeService) : routesOff());
    const routeStatus = () => (routeService ? routeService.getStatus() : ROUTES_OFF_STATUS);
    const routing = () => {
      try {
        return getTradeRouting() || null;
      } catch (_err) {
        return null;
      }
    };
    const viewData = () => {
      const labels = offLabels();
      const status = service.getStatus();
      if (status.state === "stopped") {
        return hubsView.buildHubsView(null, { state: "off", reason: "HUBS_STOPPED", labels });
      }
      const graph = service.graph();
      const listed = service.listHubs();
      const routeList = routeService ? routeService.listRoutes() : null;
      return hubsView.buildHubsView({ status, hubs: listed.ok ? listed.hubs : [], dropped: service.dropped(),
        routing: routing(), routeStatus: routeStatus(), routes: routeList && routeList.ok ? routeList.routes : [] },
      { state: "on", labels, pageRows: S.view.pageRows,
        systemOf: (id) => (graph ? graph.getSystem(id) : null),
        systemName: (id) => {
          const v = graph ? graph.getSystem(id) : null;
          return v && v.name ? v.name : null;
        },
        regionName: (id) => (graph && typeof graph.getRegionName === "function" ? graph.getRegionName(id) : null) });
    };
    const facade = Object.freeze({
      getStatus: () => Object.freeze({ ...service.getStatus(), routes: routeStatus() }),
      isReady: () => service.isReady(),
      isHub: (systemId) => service.isHub(systemId),
      hubOf: (systemId) => service.hubOf(systemId),
      listHubs: () => service.listHubs(),
      marketEligible: (systemId, maxJumps) => service.marketEligible(systemId, maxJumps),
      listRoutes: () => routeCall((r) => r.listRoutes()),
      routesAt: (systemId) => routeCall((r) => r.routesAt(systemId)),
      systemFlowIsk: (systemId) => routeCall((r) => r.systemFlowIsk(systemId)),
      hubInflowIsk: (hubSystemId) => routeCall((r) => r.hubInflowIsk(hubSystemId)),
      routeRisk: (fromSystemId, toSystemId) => routeCall((r) => r.routeRisk(fromSystemId, toSystemId)),
      regionNetFlow: (regionId, commodity) => routeCall((r) => r.regionNetFlow(regionId, commodity)),
      runRoutesPass: () => routeCall((r) => r.runPass()),
      systemName: (id) => {
        const graph = service.graph();
        const v = graph ? graph.getSystem(id) : null;
        return v && v.name ? v.name : null;
      },
      viewData,
      viewCacheKey: () => {
        const s = service.getStatus();
        const rs = routeStatus();
        const r = routing();
        const key = r ? hubsView.ROUTING_KEYS.map((k) => (Number.isSafeInteger(r[k]) ? r[k] : 0)).join(",") : "-";
        return `hb:${s.state}:${s.hubs}:${key}:${rs.state}:${rs.passes}`;
      },
      stop: (reason) => {
        if (routeService) routeService.stop(reason);
        service.stop(reason);
      },
    });
    logger.log(`hubs: loading primary=${S.primarySystemIds.length} regionalMode=${S.regionalMode} `
      + `bands=${S.bands.join(",")} maxHubJumps=${S.maxHubJumps} routes=${routeService ? "on" : "off"}`);
    service.boot().catch((err) => logger.log(`hubs: boot threw - ${messageOf(err)}`));
    return { ok: true, hubs: facade };
  } catch (err) {
    return { ok: false, reason: REASON.START_FAILED, detail: messageOf(err) };
  }
}

module.exports = { startHubs, createUnavailableHubs };
