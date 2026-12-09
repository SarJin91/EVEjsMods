"use strict";

const { createPoller } = require("../presence/poller");
const { buildHubWeights } = require("./context");

const POLL_MS = 1000;

const messageOf = (err) => String((err && err.message) || err).slice(0, 160);

function createHubSource(deps) {
  const H = deps.settings;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const metric = typeof deps.metric === "function" ? deps.metric : () => {};
  const now = () => deps.clock.now();
  let source = "waiting";
  let hubIds = null;
  let tiers = new Map();
  let weights = null;
  let weightsAt = -Infinity;
  let rebuilds = 0;
  let waiter = null;
  let finish = null;
  let stopped = false;

  const hubsOf = () => {
    try {
      return deps.getHubs() || null;
    } catch (_err) {
      return null;
    }
  };

  const readyHubs = () => {
    const h = hubsOf();
    try {
      return h && typeof h.isReady === "function" && h.isReady() === true ? h : null;
    } catch (_err) {
      return null;
    }
  };

  const hubsOff = () => {
    const h = hubsOf();
    try {
      const s = h && typeof h.getStatus === "function" ? h.getStatus() : null;
      return Boolean(s && (s.state === "off" || s.state === "failed" || s.state === "stopped"));
    } catch (_err) {
      return false;
    }
  };

  function waitReady() {
    const first = readyHubs();
    const polls = Math.ceil(H.waitMs / POLL_MS);
    if (first || polls <= 0 || stopped || hubsOff()) return Promise.resolve(first);
    return new Promise((resolve) => {
      let left = polls;
      const done = (h) => {
        if (waiter) waiter.stop();
        waiter = null;
        finish = null;
        resolve(h);
      };
      finish = done;
      waiter = createPoller({ label: "population:hubsWait", intervalMs: POLL_MS, now, setTimer: deps.setTimer,
        runPass: () => {
          left -= 1;
          const h = stopped ? null : readyHubs();
          if (h || left <= 0 || stopped || hubsOff()) done(h);
        },
        onError: (err) => logger.log(`population: hubs wait threw - ${messageOf(err)}`) });
      const started = waiter.start();
      if (!started.ok) done(null);
    });
  }

  function fallback(why) {
    source = "fallback";
    metric("count", "population.hubsFallback", 1);
    logger.log(`population: hub registry not used (${why}) - population.hubSystemIds kept`);
    return null;
  }

  async function resolve() {
    const h = await waitReady();
    if (stopped) return null;
    if (!h) return fallback(hubsOff() ? "hubs off" : `not ready after ${H.waitMs} ms`);
    let listed;
    try {
      listed = h.listHubs();
    } catch (err) {
      return fallback(messageOf(err));
    }
    if (!listed || listed.ok !== true || !Array.isArray(listed.hubs) || listed.hubs.length === 0) {
      return fallback((listed && listed.reason) || "no hubs");
    }
    tiers = new Map(listed.hubs.map((x) => [x.systemId, x.tier]));
    hubIds = Object.freeze([...tiers.keys()]);
    source = "registry";
    const jumpsOf = (systemId) => {
      try {
        const r = h.hubOf(systemId);
        return r && r.ok === true ? r.jumps : -1;
      } catch (_err) {
        return -1;
      }
    };
    return { hubIds, jumpsOf };
  }

  function rebuild(at, tableHubIds) {
    const h = hubsOf();
    const inflowOf = (id) => {
      try {
        const r = h && typeof h.hubInflowIsk === "function" ? h.hubInflowIsk(id) : null;
        return r && r.ok === true ? r.flowIsk : 0;
      } catch (_err) {
        return 0;
      }
    };
    weights = buildHubWeights(tableHubIds, (id) => tiers.get(id) || null, inflowOf, H);
    weightsAt = at;
    rebuilds += 1;
  }

  function refresh(at, tableHubIds) {
    if (source !== "registry" || at - weightsAt < H.weightsRefreshMs) return false;
    rebuild(at, tableHubIds);
    return true;
  }

  return Object.freeze({
    resolve,
    refresh,
    weights: () => weights,
    status: () => Object.freeze({ source, hubs: hubIds ? hubIds.length : 0, weighted: weights ? weights.ids.length : 0,
      weightTotal: weights ? weights.total : 0, rebuilds }),
    stop() {
      stopped = true;
      if (finish) finish(null);
    },
  });
}

module.exports = { createHubSource };
