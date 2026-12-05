"use strict";

const CORPS_VIEW_ID = "population-corps";
const CORPS_VIEW_ORDER = 82;

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function buildCorpsPanel(deps) {
  const { service, settings: P, clock } = deps;
  const O = P.corps.observer;
  const keyOf = () => `pc${Math.floor(clock.now() / Math.max(1, O.refreshMs))}`;
  function getData() {
    const now = clock.now();
    const status = call(() => service.getStatus(), null);
    if (!status || status.state !== "running") {
      return { available: false, reason: status ? status.state : "unavailable", corps: null, alliances: null,
        claims: [], totals: null, generatedAt: now };
    }
    const r = call(() => service.corpsPanel(O.topN), null);
    if (!r || r.ok !== true) {
      return { available: false, reason: r ? r.reason : "unavailable", corps: null, alliances: null, claims: [],
        totals: null, generatedAt: now };
    }
    return { available: true, corps: r.corps, alliances: r.alliances, claims: r.claims, totals: r.totals,
      generatedAt: now };
  }
  return { title: "NPC corporations and alliances", order: CORPS_VIEW_ORDER, listed: true, cacheKey: keyOf,
    getData };
}

module.exports = { CORPS_VIEW_ID, CORPS_VIEW_ORDER, buildCorpsPanel };
