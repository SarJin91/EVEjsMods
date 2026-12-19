"use strict";

const { validateReport, KEY_PATTERN } = require("../core/probeReport");

const PROBE_VIEW = "probe";

function characterOf(session) {
  const id = Number(session && (session.characterID || session.charid));
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function createClientCounters() {
  return { delivered: 0, deliveryRefused: 0, reports: 0, reportsRejected: 0 };
}

function clientLoaded(delivery, session) {
  if (!delivery || delivery.isReady() !== true) return false;
  const clientId = Number(session && (session.clientID || session.clientId));
  return Number.isSafeInteger(clientId) && clientId > 0 && delivery.hasClient(clientId);
}

function createProbeService(deps) {
  const cfg = deps.cfg;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const log = deps.log;
  const counters = deps.counters || createClientCounters();
  const delivery = deps.delivery || null;
  const sendOpen = deps.sendOpen;
  const lastReportAt = new Map();
  const limits = Object.freeze({ maxPairs: cfg.reportMaxPairs, maxValueChars: cfg.reportMaxValueChars,
    keyPattern: KEY_PATTERN });

  function refuse(reason, extra) {
    counters.reportsRejected += 1;
    return { ok: false, reason, ...extra };
  }

  function report(session, pairs) {
    if (cfg.clientProbeEnabled !== true) return refuse("PROBE_OFF");
    const characterId = characterOf(session);
    if (!characterId) return refuse("NO_CHARACTER");
    const checked = validateReport(pairs, limits);
    if (!checked.ok) return refuse(checked.reason);
    const at = now();
    const last = lastReportAt.get(characterId);
    if (last !== undefined && at - last < cfg.reportMinIntervalMs) {
      return refuse("RATE_LIMITED", { retryMs: cfg.reportMinIntervalMs - (at - last) });
    }
    lastReportAt.set(characterId, at);
    counters.reports += 1;
    for (const [key, value] of checked.pairs) log.log(`probe ${key}=${value}`);
    return { ok: true };
  }

  function open(session) {
    if (cfg.clientProbeEnabled !== true) return { ok: false, reason: "PROBE_OFF" };
    if (!characterOf(session)) return { ok: false, reason: "NO_CHARACTER" };
    if (!clientLoaded(delivery, session)) return { ok: false, reason: "CLIENT_NOT_LOADED" };
    return sendOpen(session, { view: PROBE_VIEW });
  }

  return Object.freeze({ report, open, counters });
}

module.exports = { PROBE_VIEW, characterOf, clientLoaded, createClientCounters, createProbeService };
