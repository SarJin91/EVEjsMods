"use strict";

const MAX_HOPS = 4;

function validRegion(regionId) {
  return Number.isSafeInteger(regionId) && regionId > 0;
}

function buildRegionAdjacency(graph) {
  if (!graph || typeof graph.getSystemIds !== "function" || typeof graph.getSystem !== "function"
    || typeof graph.getNeighbors !== "function") {
    return { ok: false, reason: "GRAPH_INVALID" };
  }
  const ids = graph.getSystemIds();
  if (!ids || typeof ids[Symbol.iterator] !== "function") return { ok: false, reason: "GRAPH_INVALID" };
  const regionOf = new Map();
  for (const id of ids) {
    const v = graph.getSystem(id);
    const regionId = v ? Number(v.regionId) : 0;
    if (validRegion(regionId)) regionOf.set(Number(id), regionId);
  }
  const sets = new Map();
  for (const [id, from] of regionOf) {
    const list = graph.getNeighbors(id);
    if (!list) continue;
    for (const n of list) {
      const to = regionOf.get(Number(n));
      if (to === undefined || to === from) continue;
      let set = sets.get(from);
      if (!set) {
        set = new Set();
        sets.set(from, set);
      }
      set.add(to);
    }
  }
  const neighbors = new Map();
  let links = 0;
  for (const [regionId, set] of sets) {
    const arr = Int32Array.from(set).sort();
    neighbors.set(regionId, arr);
    links += arr.length;
  }
  return { ok: true, neighbors, regions: neighbors.size, links };
}

function regionsWithin(neighbors, regionId, hops) {
  const limit = Number.isSafeInteger(hops) ? Math.max(0, Math.min(MAX_HOPS, hops)) : 0;
  const out = [regionId];
  if (limit === 0 || !(neighbors instanceof Map)) return Int32Array.from(out);
  const seen = new Set(out);
  let frontier = [regionId];
  for (let hop = 0; hop < limit && frontier.length > 0; hop += 1) {
    const ring = [];
    for (const r of frontier) {
      const list = neighbors.get(r);
      if (!list) continue;
      for (const n of list) {
        if (seen.has(n)) continue;
        seen.add(n);
        ring.push(n);
      }
    }
    ring.sort((a, b) => a - b);
    for (const n of ring) out.push(n);
    frontier = ring;
  }
  return Int32Array.from(out);
}

module.exports = { MAX_HOPS, buildRegionAdjacency, regionsWithin };
