"use strict";

const { TIER, REASON } = require("./schema");
const { buildHubRegistry, nearestHubs } = require("./registry");

const COUNTER_NAMES = Object.freeze(["stationsReadFailed", "dropped"]);

const defaultYield = () => new Promise((resolve) => setImmediate(resolve));
const messageOf = (err) => String((err && err.message) || err).slice(0, 160);
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function safeCall(fn) {
  try {
    return typeof fn === "function" ? fn() : null;
  } catch (_err) {
    return null;
  }
}

function createHubsService(deps) {
  const S = deps.settings;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const telemetry = deps.telemetry || null;
  const yieldTurn = typeof deps.yieldTurn === "function" ? deps.yieldTurn : defaultYield;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let state = "loading";
  let reason = null;
  let stopped = false;
  let graph = null;
  let registry = null;
  let nearest = null;
  let truncated = false;
  let bootMs = null;

  const tele = (fn) => {
    if (!telemetry) return;
    try {
      fn(telemetry);
    } catch (_err) {
    }
  };

  function fail(why, detail) {
    if (stopped) return;
    state = "failed";
    reason = detail ? `${why}: ${detail}` : why;
    logger.log(`hubs: failed - ${reason}`);
  }

  function stationCount(systemId) {
    let r = null;
    try {
      r = deps.listStations(systemId);
    } catch (_err) {
      r = null;
    }
    if (r && r.ok === true && Array.isArray(r.stations)) return r.stations.length;
    counters.stationsReadFailed += 1;
    tele((t) => typeof t.count === "function" && t.count("hubs.stationsReadFailed", 1));
    return 0;
  }

  function systemOf(id, stations) {
    const v = graph.getSystem(id);
    if (!v) return null;
    return { systemId: v.id, regionId: v.regionId, secClass: v.secClass, stations };
  }

  async function bootSteps() {
    const t0 = nowMs();
    const facade = safeCall(deps.getGraph);
    const g = facade && typeof facade.whenReady === "function" ? await facade.whenReady() : null;
    if (stopped) return;
    if (!g || g.ok !== true || !g.graph || typeof g.graph.getNeighbors !== "function"
      || typeof g.graph.getSystemsBySecClass !== "function" || typeof g.graph.getSystem !== "function") {
      fail("GRAPH_UNAVAILABLE");
      return;
    }
    graph = g.graph;
    const ids = [];
    for (const band of S.bands) for (const id of graph.getSystemsBySecClass(band) || []) ids.push(id);
    const systems = [];
    const seen = new Set();
    for (let i = 0; i < ids.length; i += 1) {
      const s = systemOf(ids[i], stationCount(ids[i]));
      if (s) {
        systems.push(s);
        seen.add(s.systemId);
      }
      if ((i + 1) % S.bootSystemsPerSlice === 0 && i + 1 < ids.length) {
        await yieldTurn("hubs");
        if (stopped) return;
      }
    }
    for (const id of [...S.primarySystemIds, ...S.regionalSystemIds]) {
      if (seen.has(id)) continue;
      const s = systemOf(id, 0);
      if (s) {
        systems.push(s);
        seen.add(id);
      }
    }
    const failedReads = counters.stationsReadFailed;
    if (failedReads > 0) {
      logger.log(`hubs: stations read failed in ${failedReads} of ${ids.length} systems (counted as 0)`);
      if (failedReads >= ids.length || failedReads * 100 > ids.length * S.stationsMaxFailedPercent) {
        fail(REASON.STATIONS_UNAVAILABLE, `${failedReads}/${ids.length} reads failed`);
        return;
      }
    }
    const built = buildHubRegistry({ primaryIds: S.primarySystemIds, overrideIds: S.regionalSystemIds,
      regionalMode: S.regionalMode, minStations: S.regionalMinStations, bands: S.bands, systems });
    if (!built.ok) {
      fail(built.reason, built.detail);
      return;
    }
    const near = nearestHubs(graph, built.hubs.map((h) => h.systemId), S.maxHubJumps);
    if (!near.ok) {
      fail(near.reason);
      return;
    }
    if (stopped) return;
    registry = built;
    nearest = near.nearest;
    truncated = near.truncated;
    counters.dropped = built.dropped.length;
    bootMs = Math.max(0, nowMs() - t0);
    state = "ready";
    tele((t) => typeof t.observe === "function" && t.observe("hubs.bootMs", bootMs));
    tele((t) => typeof t.gauge === "function" && t.gauge("hubs.count", built.hubs.length));
    if (built.dropped.length > 0) tele((t) => typeof t.count === "function" && t.count("hubs.dropped", built.dropped.length));
    const primary = built.hubs.filter((h) => h.tier === TIER.PRIMARY).length;
    logger.log(`hubs: ready hubs=${built.hubs.length} primary=${primary} regional=${built.hubs.length - primary} `
      + `dropped=${built.dropped.length} systems=${nearest.size} bootMs=${Math.round(bootMs)}`);
    for (const d of built.dropped) logger.log(`hubs: system ${d.systemId} dropped - ${d.reason}`);
    if (typeof deps.onReady === "function") await deps.onReady(graph, built);
  }

  async function boot() {
    try {
      await bootSteps();
    } catch (err) {
      fail(REASON.START_FAILED, messageOf(err));
    }
    return state;
  }

  const ready = () => state === "ready" && registry !== null;
  const notReady = () => ({ ok: false, reason: REASON.NOT_READY });
  const invalid = (detail) => ({ ok: false, reason: REASON.INVALID_INPUT, detail });

  function getStatus() {
    const hubs = registry ? registry.hubs : [];
    const primary = hubs.filter((h) => h.tier === TIER.PRIMARY).length;
    return Object.freeze({ state, reason, hubs: hubs.length, primary, regional: hubs.length - primary,
      dropped: registry ? registry.dropped.length : 0, systems: nearest ? nearest.size : 0, truncated, bootMs,
      counters: Object.freeze({ ...counters }) });
  }

  function hubOf(systemId) {
    if (!ready()) return notReady();
    if (!isId(systemId)) return invalid("systemId");
    const n = nearest.get(systemId);
    if (!n) return { ok: false, reason: REASON.NO_HUB };
    const hub = registry.bySystem.get(n.hubSystemId);
    return { ok: true, hubSystemId: n.hubSystemId, tier: hub ? hub.tier : null, jumps: n.jumps };
  }

  function marketEligible(systemId, maxJumps) {
    if (!ready()) return notReady();
    if (!isId(systemId)) return invalid("systemId");
    if (!isCount(maxJumps)) return invalid("maxJumps");
    const n = nearest.get(systemId);
    if (!n) return { ok: true, eligible: false, hubSystemId: null, jumps: -1 };
    return { ok: true, eligible: n.jumps <= maxJumps, hubSystemId: n.hubSystemId, jumps: n.jumps };
  }

  function stop(why) {
    if (stopped) return;
    stopped = true;
    state = "stopped";
    reason = String(why || "stopped");
  }

  return Object.freeze({
    boot,
    getStatus,
    isReady: ready,
    isHub: (systemId) => ready() && registry.bySystem.has(systemId),
    hubOf,
    listHubs: () => (ready() ? { ok: true, hubs: registry.hubs } : notReady()),
    marketEligible,
    dropped: () => (registry ? registry.dropped : []),
    graph: () => graph,
    stop,
  });
}

module.exports = { COUNTER_NAMES, createHubsService };
