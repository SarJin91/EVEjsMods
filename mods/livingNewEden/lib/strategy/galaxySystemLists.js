"use strict";

const HIGHSEC_ZONE = "high";
const DEFAULT_SOURCE = "default";

const KEYS = Object.freeze({
  hubs: Object.freeze([["highsecLife", "hubSystemIds"], ["hubs", "primarySystemIds"], ["population", "hubSystemIds"],
    ["freeCorps", "whCorps", "haul", "hubSystemIds"]]),
  gankPipes: Object.freeze([["highsecLife", "gank", "systemIds"]]),
  rookies: Object.freeze([["population", "lifecycle", "rookieSystemIds"]]),
});

function neighboursOf(season) {
  const next = new Map(season.systems.map((s) => [s.id, []]));
  for (const { a, b } of season.links || []) {
    if (!next.has(a) || !next.has(b)) continue;
    next.get(a).push(b);
    next.get(b).push(a);
  }
  for (const ids of next.values()) ids.sort((a, b) => a - b);
  return next;
}

function searchFrom(start, next, allowed) {
  const cameFrom = new Map([[start, null]]);
  const jumps = new Map([[start, 0]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i += 1) {
    for (const id of next.get(queue[i])) {
      if (cameFrom.has(id) || !allowed(id)) continue;
      cameFrom.set(id, queue[i]);
      jumps.set(id, jumps.get(queue[i]) + 1);
      queue.push(id);
    }
  }
  return { cameFrom, jumps };
}

function routeTo(target, cameFrom) {
  const route = [];
  for (let id = target; id !== null && id !== undefined; id = cameFrom.get(id)) route.push(id);
  return route;
}

function firstBy(rows, ...keys) {
  return [...rows].sort((a, b) => {
    for (const key of keys) if (key(a) !== key(b)) return key(a) - key(b);
    return a.id - b.id;
  });
}

function factionHubs(season, highsec, stationsIn) {
  const hubs = [];
  for (const { factionId } of season.factions) {
    const own = highsec.filter((s) => s.factionId === factionId && stationsIn.has(s.id));
    const [hub] = firstBy(own, (s) => s.distCapital, (s) => -stationsIn.get(s.id));
    if (hub) hubs.push(hub);
  }
  return hubs;
}

/** Hubs are ordered by the jumps to all other hubs, so the first one is the best connected. */
function rankHubs(hubs, next, unreachable) {
  const total = new Map(hubs.map((hub) => {
    const { jumps } = searchFrom(hub.id, next, () => true);
    return [hub.id, hubs.reduce((sum, other) => sum + (jumps.has(other.id) ? jumps.get(other.id) : unreachable), 0)];
  }));
  return firstBy(hubs, (h) => total.get(h.id), (h) => -next.get(h.id).length);
}

/** Haulers keep to highsec; only hubs without a highsec route between them are joined by the shortest one. */
function systemsBetween(hubIds, next, isHighsec) {
  const between = new Set();
  hubIds.forEach((from, i) => {
    const safe = searchFrom(from, next, isHighsec);
    const any = searchFrom(from, next, () => true);
    for (const to of hubIds.slice(i + 1)) {
      const { cameFrom } = safe.cameFrom.has(to) ? safe : any;
      if (cameFrom.has(to)) for (const id of routeTo(to, cameFrom)) between.add(id);
    }
  });
  return [...between].filter((id) => isHighsec(id) && !hubIds.includes(id));
}

/**
 * Trade hubs, gank pipes and starter systems of a galaxy season. Pure: the same input gives the same lists.
 * @param {object} season
 * @param {number[][]} stations NPC stations as [stationId, systemId, corporationId]
 * @param {{maxHubs:number, maxGankSystems:number, maxRookieSystems:number}} limits
 * @returns {{hubs:number[], gankPipes:number[], rookies:number[]}} the main hub is the first one
 */
function systemListsOf(season, stations, { maxHubs, maxGankSystems, maxRookieSystems }) {
  const systems = new Map(season.systems.map((s) => [s.id, s]));
  const highsec = season.systems.filter((s) => s.zone === HIGHSEC_ZONE);
  const highsecIds = new Set(highsec.map((s) => s.id));
  const stationsIn = new Map();
  for (const [, systemId] of stations) stationsIn.set(systemId, (stationsIn.get(systemId) || 0) + 1);
  const next = neighboursOf(season);
  const ranked = rankHubs(factionHubs(season, highsec, stationsIn), next, season.systems.length);
  const hubs = ranked.slice(0, maxHubs).map((h) => h.id);
  const between = systemsBetween(hubs, next, (id) => highsecIds.has(id)).map((id) => systems.get(id));
  const capitals = new Map(season.factions.map((f) => [f.factionId, f.capitalId]));
  const rookies = ranked.map((hub) => {
    const capitalId = capitals.get(hub.factionId);
    return stationsIn.has(capitalId) ? capitalId : hub.id;
  });
  return {
    hubs,
    gankPipes: firstBy(between, (s) => s.security).slice(0, maxGankSystems).map((s) => s.id),
    rookies: rookies.slice(0, maxRookieSystems),
  };
}

function replaceAt(node, [key, ...rest], value) {
  return Object.freeze({ ...node, [key]: rest.length === 0 ? value : replaceAt(node[key], rest, value) });
}

/**
 * A config in which every list nobody has set comes from the galaxy.
 * @param {object} config
 * @param {Record<string,string>} sources the config layer of each key
 * @param {{hubs:number[], gankPipes:number[], rookies:number[]}} lists
 */
function withSystemLists(config, sources, lists) {
  let result = config;
  for (const [name, paths] of Object.entries(KEYS)) {
    if (lists[name].length === 0) continue;
    for (const path of paths) {
      if (sources[path.join(".")] === DEFAULT_SOURCE) result = replaceAt(result, path, lists[name].join(","));
    }
  }
  return result;
}

module.exports = { systemListsOf, withSystemLists };
