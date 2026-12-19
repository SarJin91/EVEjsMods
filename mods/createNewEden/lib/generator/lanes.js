"use strict";

const { adjacencyOf, connectedWithin } = require("./graph");

const HIGH_ZONE = 2;

function createNetwork(count, links) {
  const adjacency = adjacencyOf(count, links);
  const alive = new Set(links);
  return {
    adjacency,
    alive,
    cut(link) {
      alive.delete(link);
      adjacency[link.a].delete(link.b);
      adjacency[link.b].delete(link.a);
    },
    restore(link) {
      alive.add(link);
      adjacency[link.a].add(link.b);
      adjacency[link.b].add(link.a);
    },
  };
}

function staysWhole({ adjacency }, { zones, owners }, link) {
  if (!connectedWithin(adjacency, link.a, link.b, () => true)) return false;
  const faction = owners[link.a];
  if (faction === owners[link.b]
    && !connectedWithin(adjacency, link.a, link.b, (node) => owners[node] === faction)) return false;
  return zones[link.a] !== HIGH_ZONE || zones[link.b] !== HIGH_ZONE
    || connectedWithin(adjacency, link.a, link.b, (node) => zones[node] === HIGH_ZONE);
}

function tryCut(network, territory, link) {
  network.cut(link);
  if (!staysWhole(network, territory, link)) network.restore(link);
}

function removeZoneSkips(network, territory) {
  const { zones } = territory;
  const skips = [...network.alive].filter((link) => Math.abs(zones[link.a] - zones[link.b]) > 1)
    .sort((a, b) => b.length - a.length || a.a - b.a || a.b - b.b);
  for (const link of skips) tryCut(network, territory, link);
}

function limitBorders(points, network, territory, params, laneLength) {
  const { zones, owners } = territory;
  const borders = new Map();
  for (const link of network.alive) {
    const sides = [link.a, link.b].map((node) => `${owners[node]}|${zones[node]}`).sort();
    if (sides[0] === sides[1]) continue;
    const key = sides.join("~");
    if (!borders.has(key)) borders.set(key, []);
    borders.get(key).push(link);
  }
  const spread = params.borderSpread * laneLength;
  for (const list of borders.values()) {
    const limit = owners[list[0].a] === owners[list[0].b] ? params.bordersSameFaction : params.bordersOtherFaction;
    const kept = [];
    for (const link of list.sort((a, b) => a.length - b.length || a.a - b.a || a.b - b.b)) {
      const middle = { x: (points[link.a].x + points[link.b].x) / 2, y: (points[link.a].y + points[link.b].y) / 2 };
      const apart = kept.every((other) => Math.hypot(other.x - middle.x, other.y - middle.y) >= spread);
      if (kept.length < limit && apart) kept.push(middle);
      else tryCut(network, territory, link);
    }
  }
}

function thinOut(network, territory, params, random) {
  const { zones, owners } = territory;
  const { adjacency, alive } = network;
  const order = [...alive].map((link) => ({ link, weight: link.length * (0.6 + 0.8 * random.next()) }))
    .sort((a, b) => b.weight - a.weight || a.link.a - b.link.a || a.link.b - b.link.b).map(({ link }) => link);
  for (const link of order) {
    if (Math.max(adjacency[link.a].size, adjacency[link.b].size) > params.maxDegree) tryCut(network, territory, link);
  }
  for (const link of order) {
    if ((2 * alive.size) / adjacency.length <= params.targetDegree) break;
    const inside = owners[link.a] === owners[link.b] && zones[link.a] === zones[link.b];
    if (inside && alive.has(link)) tryCut(network, territory, link);
  }
}

/** @returns {{links:Array<{a:number,b:number,length:number}>, adjacency:Array<Set<number>>}} */
function carveLanes(points, links, territory, params, random, laneLength) {
  const network = createNetwork(points.length, links);
  removeZoneSkips(network, territory);
  limitBorders(points, network, territory, params, laneLength);
  thinOut(network, territory, params, random);
  return { links: links.filter((link) => network.alive.has(link)), adjacency: network.adjacency };
}

module.exports = { carveLanes };
