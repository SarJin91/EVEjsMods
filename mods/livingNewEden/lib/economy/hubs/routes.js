"use strict";

const { TIER } = require("./schema");
const { nearestHubs } = require("./registry");

const HIGHSEC = "highsec";
const AVOID_OUTSIDE_HIGHSEC = Object.freeze(["lowsec", "nullsec"]);
const FALLBACK_REASONS = Object.freeze(["UNREACHABLE", "TOO_FAR"]);

const routeIdOf = (x, y) => `tr:${Math.min(x, y)}:${Math.max(x, y)}`;

function planRoutePairs(hubs, graph, maxRoutes) {
  const primary = hubs.filter((h) => h.tier === TIER.PRIMARY);
  const regional = hubs.filter((h) => h.tier === TIER.REGIONAL);
  const pairs = [];
  const seen = new Set();
  let unreachable = 0;
  const push = (x, y, tier) => {
    const routeId = routeIdOf(x, y);
    if (x === y || seen.has(routeId)) return;
    seen.add(routeId);
    pairs.push(Object.freeze({ routeId, a: Math.min(x, y), b: Math.max(x, y), tier }));
  };
  for (let i = 0; i < primary.length; i += 1) {
    for (let j = i + 1; j < primary.length; j += 1) push(primary[i].systemId, primary[j].systemId, TIER.PRIMARY);
  }
  if (regional.length > 0 && primary.length > 0) {
    const ids = typeof graph.getSystemIds === "function" ? graph.getSystemIds() : null;
    const depth = Array.isArray(ids) && ids.length > 0 ? ids.length : Number.MAX_SAFE_INTEGER;
    const near = nearestHubs(graph, primary.map((h) => h.systemId), depth);
    for (const h of regional) {
      const n = near.ok ? near.nearest.get(h.systemId) : null;
      if (!n) unreachable += 1;
      else push(h.systemId, n.hubSystemId, TIER.REGIONAL);
    }
  }
  return { pairs: pairs.slice(0, maxRoutes), truncated: pairs.length > maxRoutes, unreachable };
}

function findHubRoute(graph, from, to) {
  const secOf = (id) => {
    const v = graph.getSystem(id);
    return v ? v.secClass : null;
  };
  if (secOf(from) === HIGHSEC && secOf(to) === HIGHSEC) {
    const safe = graph.findRoute(from, to, { avoidSecClasses: [...AVOID_OUTSIDE_HIGHSEC], wormholes: false });
    if (safe && safe.ok === true) return safe;
    if (!safe || !FALLBACK_REASONS.includes(safe.reason)) return safe || { ok: false, reason: "ROUTE_FAILED" };
  }
  const r = graph.findRoute(from, to, { wormholes: false });
  return r || { ok: false, reason: "ROUTE_FAILED" };
}

function routeOfPair(pair, graph, hubBySystem) {
  const found = findHubRoute(graph, pair.a, pair.b);
  if (!found.ok || !Array.isArray(found.route) || found.route.length === 0) {
    return { ok: false, reason: found.reason || "ROUTE_FAILED" };
  }
  const regions = [];
  const seen = new Set();
  for (const id of found.route) {
    const v = graph.getSystem(id);
    const regionId = v ? v.regionId : null;
    if (Number.isSafeInteger(regionId) && !seen.has(regionId)) {
      seen.add(regionId);
      regions.push(regionId);
    }
  }
  const regionOf = (id) => {
    const v = graph.getSystem(id);
    return v && Number.isSafeInteger(v.regionId) ? v.regionId : null;
  };
  const isPrimary = (id) => {
    const h = hubBySystem.get(id);
    return Boolean(h && h.tier === TIER.PRIMARY);
  };
  return { ok: true, route: Object.freeze({ routeId: pair.routeId, a: pair.a, b: pair.b, tier: pair.tier,
    jumps: found.route.length - 1, systems: Object.freeze([...found.route]), regions: Object.freeze(regions),
    regionA: regionOf(pair.a), regionB: regionOf(pair.b), aPrimary: isPrimary(pair.a), bPrimary: isPrimary(pair.b) }) };
}

function buildRoutes(registry, graph, P) {
  const plan = planRoutePairs(registry.hubs, graph, P.maxRoutes);
  const routes = [];
  let unreachable = plan.unreachable;
  for (const pair of plan.pairs) {
    const r = routeOfPair(pair, graph, registry.bySystem);
    if (r.ok) routes.push(r.route);
    else unreachable += 1;
  }
  return { ok: true, routes, truncated: plan.truncated, unreachable };
}

module.exports = { routeIdOf, planRoutePairs, findHubRoute, routeOfPair, buildRoutes };
