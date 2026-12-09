"use strict";

const { REASON } = require("./schema");
const { planRoutePairs, findHubRoute, routeOfPair } = require("./routes");
const { riskOf } = require("./risk");
const { flowsOf } = require("./flows");
const { createPoller } = require("../../presence/poller");

const COUNTER_NAMES = Object.freeze(["sourceFailed", "routeFailed", "passOverBudget"]);
const LOSS_OFF_REASONS = Object.freeze(["LOSS_REPLACEMENT_OFF", "LOSS_REPLACEMENT_DISABLED",
  "LOSS_REPLACEMENT_UNAVAILABLE"]);
const GANK_NO_TABLE = "NO_TABLE";
const DAY_MS = 86400000;
const STATE = Object.freeze({ WAITING: "waiting", BUILDING: "building", READY: "ready", FAILED: "failed",
  STOPPED: "stopped" });

const defaultYield = () => new Promise((resolve) => setImmediate(resolve));
const messageOf = (err) => String((err && err.message) || err).slice(0, 160);
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isRegion = (v) => Number.isSafeInteger(v) && v >= 0;

function safeCall(fn) {
  try {
    return typeof fn === "function" ? fn() : null;
  } catch (_err) {
    return null;
  }
}

function regionsOfSystems(graph, systems) {
  const out = [];
  const seen = new Set();
  for (const id of systems) {
    const v = graph.getSystem(id);
    if (v && Number.isSafeInteger(v.regionId) && !seen.has(v.regionId)) {
      seen.add(v.regionId);
      out.push(v.regionId);
    }
  }
  return out;
}

function createRouteService(deps) {
  const R = deps.settings;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const telemetry = deps.telemetry || null;
  const yieldTurn = typeof deps.yieldTurn === "function" ? deps.yieldTurn : defaultYield;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const clock = deps.clock && typeof deps.clock.now === "function" ? deps.clock : null;
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let state = STATE.WAITING;
  let reason = null;
  let graph = null;
  let routes = [];
  let truncated = false;
  let unreachable = 0;
  let buildMs = null;
  let lastPassMs = null;
  let passes = 0;
  let snap = null;
  let inputs = { secClassOf: () => null, regionLossIsk: null, gankKills: null };
  const riskCache = new Map();

  const tele = (fn) => {
    if (!telemetry) return;
    try {
      fn(telemetry);
    } catch (_err) {
    }
  };
  const bump = (name) => {
    counters[name] += 1;
    tele((t) => typeof t.count === "function" && t.count(`hubs.${name}`, 1));
  };

  const poller = createPoller({ label: "hubs:routes", runPass: () => {
    runPass();
  }, intervalMs: R.passMs, now: () => (clock ? clock.now() : nowMs()), setTimer: deps.setTimer,
  onError: (err) => logger.log(`hubs: routes pass threw - ${messageOf(err)}`) });

  function readLoss() {
    const loss = safeCall(deps.getLossReplacement);
    if (!loss || typeof loss.regionLossTotals !== "function") return null;
    let r;
    try {
      r = loss.regionLossTotals({ sinceDays: R.riskWindowDays });
    } catch (_err) {
      bump("sourceFailed");
      return null;
    }
    if (r && r.ok === true && Array.isArray(r.rows)) {
      const out = new Map();
      for (const row of r.rows) {
        if (!row || !isRegion(row.regionId) || !(row.lostIsk > 0)) continue;
        out.set(row.regionId, (out.get(row.regionId) || 0) + row.lostIsk);
      }
      return out;
    }
    if (r && LOSS_OFF_REASONS.includes(r.reason)) return null;
    bump("sourceFailed");
    return null;
  }

  function readGanks() {
    const life = safeCall(deps.getHighsecLife);
    const feed = life && life.gankFeed;
    if (!feed || feed.available !== true || typeof feed.summarizeInTx !== "function" || !clock) return null;
    const store = safeCall(deps.getStore);
    if (!store || typeof store.transaction !== "function") return null;
    let r;
    try {
      const toAt = clock.now();
      const fromAt = Math.max(0, toAt - R.riskWindowDays * DAY_MS);
      r = store.transaction("hubs.gankRisk", (db) => feed.summarizeInTx(db, { fromAt, toAt,
        scanLimit: R.gankScanLimit }));
    } catch (_err) {
      bump("sourceFailed");
      return null;
    }
    const v = r && r.ok === true ? r.value : null;
    if (v && v.ok === true && Array.isArray(v.bySystem)) {
      return new Map(v.bySystem.filter((x) => x && isId(x.systemId) && x.kills > 0).map((x) => [x.systemId, x.kills]));
    }
    if (v && v.reason === GANK_NO_TABLE) return null;
    bump("sourceFailed");
    return null;
  }

  function priceReader() {
    const prices = safeCall(deps.getPrices);
    if (!prices || typeof prices.indexOf !== "function") return null;
    let broken = false;
    return (regionId, commodity) => {
      if (broken) return null;
      try {
        return prices.indexOf(regionId, commodity);
      } catch (_err) {
        broken = true;
        bump("sourceFailed");
        return null;
      }
    };
  }

  function runPass() {
    if (state !== STATE.READY || graph === null) return { ok: false, reason: REASON.ROUTES_NOT_READY };
    const t0 = nowMs();
    const g = graph;
    const next = { secClassOf: (id) => {
      const v = g.getSystem(id);
      return v ? v.secClass : null;
    }, regionLossIsk: readLoss(), gankKills: readGanks() };
    const indexOf = priceReader();
    const list = [];
    const bySystem = new Map();
    const systemFlow = new Map();
    const regionNet = new Map();
    const hubInflow = new Map();
    let flowTotal = 0;
    for (const route of routes) {
      const riskPermille = riskOf(route, next, R);
      const flow = flowsOf(route, riskPermille, indexOf, R);
      const idx = list.length;
      list.push(Object.freeze({ ...route, riskPermille, flowIsk: flow.flowIsk, items: flow.items }));
      flowTotal += flow.flowIsk;
      for (const id of new Set(route.systems)) {
        const at = bySystem.get(id);
        if (at) at.push(idx);
        else bySystem.set(id, [idx]);
        if (flow.flowIsk > 0) systemFlow.set(id, (systemFlow.get(id) || 0) + flow.flowIsk);
      }
      for (const item of flow.items) hubInflow.set(item.toward, (hubInflow.get(item.toward) || 0) + item.flowIsk);
      if (route.regionA === null || route.regionB === null || route.regionA === route.regionB) continue;
      for (const item of flow.items) {
        const into = item.toward === route.b ? route.regionB : route.regionA;
        const from = into === route.regionB ? route.regionA : route.regionB;
        const kIn = `${into}|${item.commodity}`;
        const kOut = `${from}|${item.commodity}`;
        regionNet.set(kIn, (regionNet.get(kIn) || 0) + item.flowIsk);
        regionNet.set(kOut, (regionNet.get(kOut) || 0) - item.flowIsk);
      }
    }
    for (const ids of bySystem.values()) Object.freeze(ids);
    snap = Object.freeze({ routes: Object.freeze(list), bySystem, systemFlow, regionNet, hubInflow, flowTotal });
    inputs = next;
    riskCache.clear();
    passes += 1;
    lastPassMs = Math.max(0, nowMs() - t0);
    if (lastPassMs > R.maxPassMs) bump("passOverBudget");
    tele((t) => typeof t.observe === "function" && t.observe("hubs.passMs", lastPassMs));
    tele((t) => typeof t.gauge === "function" && t.gauge("hubs.routes", list.length));
    tele((t) => typeof t.gauge === "function" && t.gauge("hubs.flowIskTotal", flowTotal));
    return { ok: true, routes: list.length, flowIsk: flowTotal };
  }

  async function build(g, registry) {
    if (state !== STATE.WAITING) return state;
    try {
      state = STATE.BUILDING;
      const t0 = nowMs();
      const plan = planRoutePairs(registry.hubs, g, R.maxRoutes);
      const built = [];
      let missed = plan.unreachable;
      for (let i = 0; i < plan.pairs.length; i += 1) {
        let r;
        try {
          r = routeOfPair(plan.pairs[i], g, registry.bySystem);
        } catch (err) {
          r = { ok: false, reason: messageOf(err) };
        }
        if (r.ok) built.push(r.route);
        else {
          missed += 1;
          bump("routeFailed");
        }
        if ((i + 1) % R.routesPerSlice === 0 && i + 1 < plan.pairs.length) {
          await yieldTurn("hubs");
          if (state !== STATE.BUILDING) return state;
        }
      }
      graph = g;
      routes = built;
      truncated = plan.truncated;
      unreachable = missed;
      buildMs = Math.max(0, nowMs() - t0);
      state = STATE.READY;
      tele((t) => typeof t.observe === "function" && t.observe("hubs.routesBuildMs", buildMs));
      logger.log(`hubs: routes ready routes=${built.length} unreachable=${missed} truncated=${truncated} `
        + `buildMs=${Math.round(buildMs)}`);
      runPass();
      const started = poller.start();
      if (!started.ok) logger.log(`hubs: routes poller not started - ${started.reason}`);
    } catch (err) {
      if (state === STATE.BUILDING) {
        state = STATE.FAILED;
        reason = messageOf(err);
        logger.log(`hubs: routes failed - ${reason}`);
      }
    }
    return state;
  }

  const notReady = () => ({ ok: false, reason: REASON.ROUTES_NOT_READY });
  const invalid = (detail) => ({ ok: false, reason: REASON.INVALID_INPUT, detail });
  const ready = () => state === STATE.READY && snap !== null;

  function routeRisk(from, to) {
    if (!ready()) return notReady();
    if (!isId(from)) return invalid("fromSystemId");
    if (!isId(to)) return invalid("toSystemId");
    const key = `${from}>${to}`;
    const hit = riskCache.get(key);
    if (hit !== undefined) {
      riskCache.delete(key);
      riskCache.set(key, hit);
      return hit;
    }
    let result;
    try {
      const found = findHubRoute(graph, from, to);
      if (!found || found.ok !== true || !Array.isArray(found.route)) {
        result = Object.freeze({ ok: false, reason: (found && found.reason) || "ROUTE_FAILED" });
      } else {
        const route = { systems: found.route, regions: regionsOfSystems(graph, found.route) };
        result = Object.freeze({ ok: true, riskPermille: riskOf(route, inputs, R), jumps: found.route.length - 1 });
      }
    } catch (err) {
      return { ok: false, reason: "ROUTE_FAILED", detail: messageOf(err) };
    }
    riskCache.set(key, result);
    if (riskCache.size > R.routeRiskCacheSize) riskCache.delete(riskCache.keys().next().value);
    return result;
  }

  function getStatus() {
    return Object.freeze({ state, reason, routes: routes.length, truncated, unreachable, buildMs, lastPassMs,
      passes, flowIskTotal: snap ? snap.flowTotal : 0, counters: Object.freeze({ ...counters }) });
  }

  function stop(why) {
    if (state === STATE.STOPPED) return;
    poller.stop();
    state = STATE.STOPPED;
    reason = String(why || "stopped");
    riskCache.clear();
  }

  return Object.freeze({
    build,
    runPass,
    getStatus,
    listRoutes: () => (ready() ? { ok: true, routes: snap.routes } : notReady()),
    routesAt(systemId) {
      if (!ready()) return notReady();
      if (!isId(systemId)) return invalid("systemId");
      return { ok: true, routes: (snap.bySystem.get(systemId) || []).map((i) => snap.routes[i]) };
    },
    systemFlowIsk(systemId) {
      if (!ready()) return notReady();
      if (!isId(systemId)) return invalid("systemId");
      return { ok: true, flowIsk: snap.systemFlow.get(systemId) || 0 };
    },
    hubInflowIsk(hubSystemId) {
      if (!ready()) return notReady();
      if (!isId(hubSystemId)) return invalid("hubSystemId");
      return { ok: true, flowIsk: snap.hubInflow.get(hubSystemId) || 0 };
    },
    routeRisk,
    regionNetFlow(regionId, commodity) {
      if (!ready()) return notReady();
      if (!isRegion(regionId)) return invalid("regionId");
      if (typeof commodity !== "string" || commodity === "") return invalid("commodity");
      return { ok: true, flowIsk: snap.regionNet.get(`${regionId}|${commodity}`) || 0 };
    },
    stop,
  });
}

module.exports = { ROUTE_COUNTER_NAMES: COUNTER_NAMES, createRouteService };
