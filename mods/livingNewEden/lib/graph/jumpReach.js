"use strict";

const GRAPH_INVALID = Object.freeze({ ok: false, reason: "GRAPH_INVALID" });
const NONE = Object.freeze({ ok: true, systemId: 0, jumps: -1 });

function limitsOf(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  return { maxJumps: Number.isSafeInteger(o.maxJumps) && o.maxJumps >= 0 ? o.maxJumps : 0,
    maxSystems: Number.isSafeInteger(o.maxSystems) && o.maxSystems > 0 ? o.maxSystems : Infinity };
}

const validGraph = (graph) => Boolean(graph) && typeof graph.getNeighbors === "function";

function walkRings(graph, sources, limits, onRing) {
  const seen = new Set();
  let ring = [];
  for (const id of sources || []) {
    if (!Number.isSafeInteger(id) || seen.has(id)) continue;
    if (seen.size >= limits.maxSystems) {
      onRing(ring, 0, false);
      return { visited: seen.size, truncated: true };
    }
    seen.add(id);
    ring.push(id);
  }
  for (let d = 0; ring.length > 0; d += 1) {
    if (onRing(ring, d, true) === true || d >= limits.maxJumps) break;
    const next = [];
    for (const id of ring) {
      for (const n of graph.getNeighbors(id) || []) {
        if (seen.has(n)) continue;
        if (seen.size >= limits.maxSystems) {
          onRing(next, d + 1, false);
          return { visited: seen.size, truncated: true };
        }
        seen.add(n);
        next.push(n);
      }
    }
    ring = next;
  }
  return { visited: seen.size, truncated: false };
}

function distancesFrom(graph, sources, opts) {
  if (!validGraph(graph)) return GRAPH_INVALID;
  const accept = opts && typeof opts.accept === "function" ? opts.accept : null;
  const dist = new Map();
  const walked = walkRings(graph, sources, limitsOf(opts), (ring, d) => {
    for (const id of ring) if (accept === null || accept(id)) dist.set(id, d);
    return false;
  });
  return { ok: true, dist, visited: walked.visited, truncated: walked.truncated };
}

function nearestWhere(graph, sourceId, accept, opts) {
  if (!validGraph(graph)) return GRAPH_INVALID;
  if (typeof accept !== "function") return NONE;
  let best = 0;
  let jumps = -1;
  walkRings(graph, [sourceId], limitsOf(opts), (ring, d, complete) => {
    if (!complete) return true;
    for (const id of ring) if (accept(id) && (best === 0 || id < best)) best = id;
    if (best === 0) return false;
    jumps = d;
    return true;
  });
  return best > 0 ? { ok: true, systemId: best, jumps } : NONE;
}

module.exports = { distancesFrom, nearestWhere };
