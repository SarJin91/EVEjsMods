"use strict";

const { adjacencyOf, componentsOf } = require("./graph");

function countBy(list, keyOf) {
  const out = {};
  for (const item of list) out[keyOf(item)] = (out[keyOf(item)] || 0) + 1;
  return out;
}

function measureGalaxy(galaxy, universe) {
  const { systems, links } = galaxy;
  const indexOf = new Map(systems.map((system, index) => [system.id, index]));
  const adjacency = adjacencyOf(systems.length, links.map((link) => ({ a: indexOf.get(link.a), b: indexOf.get(link.b) })));
  const withStations = new Set(universe.systems.filter((system) => system.stations > 0).map((system) => system.id));
  const rim = systems.filter((system) => system.zone === "outerNull").map((system) => system.distCenter)
    .sort((a, b) => a - b);
  return {
    systems: systems.length,
    links: links.length,
    averageGates: Number(((2 * links.length) / systems.length).toFixed(2)),
    gates: countBy(adjacency, (neighbors) => neighbors.size),
    zones: countBy(systems, (system) => system.zone),
    factions: countBy(systems, (system) => system.factionId),
    factionPieces: Object.fromEntries(galaxy.factions.map(({ factionId }) => [factionId, componentsOf(adjacency,
      systems.flatMap((system, index) => (system.factionId === factionId ? [index] : []))).length])),
    stationSystems: systems.filter((system) => withStations.has(system.id)).length,
    jumpsToRim: { median: rim[Math.floor(rim.length / 2)] ?? 0, max: rim.at(-1) ?? 0 },
  };
}

module.exports = { measureGalaxy };
