"use strict";

function adjacencyOf(count, links) {
  const adjacency = Array.from({ length: count }, () => new Set());
  for (const link of links) {
    adjacency[link.a].add(link.b);
    adjacency[link.b].add(link.a);
  }
  return adjacency;
}

function distancesFrom(adjacency, start, allowed = () => true) {
  const distance = new Map([[start, 0]]);
  const queue = [start];
  for (const node of queue) {
    for (const next of adjacency[node]) {
      if (distance.has(next) || !allowed(next)) continue;
      distance.set(next, distance.get(node) + 1);
      queue.push(next);
    }
  }
  return distance;
}

function componentsOf(adjacency, members) {
  const open = new Set(members);
  const out = [];
  for (const start of members) {
    if (!open.has(start)) continue;
    const part = [...distancesFrom(adjacency, start, (node) => open.has(node)).keys()];
    for (const node of part) open.delete(node);
    out.push(part);
  }
  return out.sort((a, b) => b.length - a.length);
}

function connectedWithin(adjacency, from, to, allowed) {
  const seen = new Set([from]);
  const stack = [from];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === to) return true;
    for (const next of adjacency[node]) {
      if (seen.has(next) || !allowed(next)) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return false;
}

/** Links two points when no third one lies in the circle between them. Such links never cross and connect all points. */
function gabrielLinks(points) {
  const links = [];
  for (let a = 0; a < points.length; a += 1) {
    const order = points.map((point, index) => ({ index, distance: Math.hypot(point.x - points[a].x, point.y - points[a].y) }))
      .sort((left, right) => left.distance - right.distance || left.index - right.index);
    for (let i = 1; i < order.length; i += 1) {
      const b = order[i].index;
      if (b < a) continue;
      const x = (points[a].x + points[b].x) / 2;
      const y = (points[a].y + points[b].y) / 2;
      const limit = (order[i].distance / 2) ** 2;
      let free = true;
      for (let k = 1; k < i && free; k += 1) {
        const point = points[order[k].index];
        free = (point.x - x) ** 2 + (point.y - y) ** 2 >= limit;
      }
      if (free) links.push({ a, b, length: order[i].distance });
    }
  }
  return links;
}

module.exports = { adjacencyOf, componentsOf, connectedWithin, distancesFrom, gabrielLinks };
