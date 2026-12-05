"use strict";

const { createPoller } = require("../presence/poller");
const killObservation = require("../adapter/killObservation");
const S = require("./schema");
const { createSiteReinforcements } = require("./service");

const MAX_DETAIL = 120;

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function createUnavailableSiteReinforcements(reason) {
  const why = String(reason || S.STUB_STOPPED);
  return Object.freeze({
    onNpcKill: () => ({ ok: false, reason: why }),
    sweep: () => ({ ok: true, swept: 0 }),
    getStatus: () => Object.freeze({ state: "unavailable", reason: why, counters: Object.freeze({}), live: 0 }),
    stop() {},
  });
}

function startSiteReinforcements(deps) {
  const raw = deps && deps.config && deps.config.siteReinforcements;
  if (!raw || raw.enabled !== true) return { ok: false, reason: S.STUB_DISABLED };
  const parsed = S.settingsOf(raw);
  if (!parsed.ok) return parsed;
  const persistence = deps.persistence;
  if (!persistence || !persistence.store || typeof persistence.store.transaction !== "function"
    || !persistence.journal || !Number.isSafeInteger(persistence.worldSeed)) {
    return { ok: false, reason: S.DEPENDENCY_UNAVAILABLE, detail: "persistence" };
  }
  const clock = deps.clock && typeof deps.clock.now === "function" ? deps.clock : null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  try {
    const service = createSiteReinforcements({ store: persistence.store, journal: persistence.journal,
      worldSeed: persistence.worldSeed, settings: parsed.settings, getSeam: deps.getSeam,
      readStanding: deps.readStanding, getGraph: deps.getGraph, getPresence: deps.getPresence,
      telemetry: deps.telemetry || null, logger });
    let poller = null;
    if (clock) {
      poller = createPoller({ label: "siteReinforcements:sweep", runPass: () => {
        service.sweep(clock.now());
      }, intervalMs: parsed.settings.sweepEveryMs, now: () => clock.now(), setTimer: deps.setTimer,
      onError: (err) => logger.log(`siteReinforcements: sweep pass threw - ${messageOf(err)}`) });
      const started = poller.start();
      if (!started.ok) return { ok: false, reason: S.START_FAILED, detail: `sweep poller ${started.reason}` };
    }
    const listener = Object.freeze({ onNpcKill: (k) => service.onNpcKill(k) });
    if (deps.attachKills !== false) killObservation.setSiteReinforcements(listener);
    const kills = killObservation.killWrapMounted() === true ? "on" : "no_wrap";
    logger.log(`siteReinforcements: running kills=${kills}`);
    let stopped = false;
    const siteReinforcements = Object.freeze({
      onNpcKill: (k) => service.onNpcKill(k),
      sweep: (nowMs) => service.sweep(nowMs),
      getStatus: () => Object.freeze({ ...service.getStatus(), kills }),
      stop() {
        if (stopped) return;
        stopped = true;
        if (killObservation.getSiteReinforcements() === listener) killObservation.setSiteReinforcements(null);
        if (poller) poller.stop();
      },
    });
    return { ok: true, siteReinforcements, settings: parsed.settings };
  } catch (err) {
    return { ok: false, reason: S.START_FAILED, detail: messageOf(err) };
  }
}

module.exports = { startSiteReinforcements, createUnavailableSiteReinforcements };
