"use strict";

const ZONE_CLASS = Object.freeze({ coreNull: "null", innerLow: "low", high: "high", outerLow: "low", outerNull: "null" });

function securityClass(security) {
  if (security >= 0.45) return "high";
  return security > 0 ? "low" : "null";
}

const ownsStation = (system, factionId) => Array.isArray(system.stationFactions)
  && system.stationFactions.includes(factionId);

/** The security classes in which the faction owns a station. Empty when the game data has no owners of stations. */
function factionStationBands(universe, factionId) {
  return new Set(universe.systems.filter((system) => ownsStation(system, factionId))
    .map((system) => securityClass(system.security)));
}

/** The most stargates of a system in that class with a station of the faction, or Infinity when it has none there. */
function capitalGateLimit(universe, factionId, kind) {
  const gates = universe.systems.filter((system) => securityClass(system.security) === kind
    && ownsStation(system, factionId)).map((system) => system.gates.length);
  return gates.length > 0 ? Math.max(...gates) : Infinity;
}

/** The headquarters, unless the faction owns stations in the class of its capital only elsewhere. */
function homeOf(universe, factionId, kind) {
  const faction = universe.factions.find((row) => row.id === factionId);
  const headquarters = faction && universe.systems.find((system) => system.id === faction.headquartersId);
  const bases = universe.systems.filter((system) => securityClass(system.security) === kind
    && ownsStation(system, factionId));
  if (headquarters && (bases.length === 0 || bases.includes(headquarters))) return headquarters;
  if (bases.length > 0) {
    return bases.reduce((best, system) => (system.stations > best.stations
      || (system.stations === best.stations && system.id < best.id) ? system : best));
  }
  const own = universe.systems.filter((system) => system.factionId === factionId);
  const mean = (axis) => own.reduce((sum, system) => sum + system[axis], 0) / Math.max(1, own.length);
  return { x: mean("x"), y: mean("y"), z: mean("z") };
}

/** Capitals first, then the systems with the most stargates, in turns between the factions. */
function pickingOrder(nodes) {
  const queues = new Map();
  for (const node of nodes) {
    if (!queues.has(node.factionId)) queues.set(node.factionId, []);
    queues.get(node.factionId).push(node);
  }
  const important = (a, b) => Number(b.capital) - Number(a.capital) || b.degree - a.degree;
  const order = [];
  for (const queue of queues.values()) {
    queue.sort((a, b) => important(a, b) || a.distCapital - b.distCapital || a.index - b.index);
    queue.forEach((node, turn) => order.push({ node, turn }));
  }
  return order.sort((a, b) => important(a.node, b.node) || a.turn - b.turn || a.node.index - b.node.index)
    .map(({ node }) => node);
}

/** Finds a real star system with enough real stargates for every generated one. */
function assignSystems(nodes, universe, params) {
  const pools = { high: new Set(), low: new Set(), null: new Set() };
  for (const system of universe.systems) pools[securityClass(system.security)].add(system);
  const capitalKinds = new Map(nodes.filter((node) => node.capital).map((node) => [node.factionId, ZONE_CLASS[node.zone]]));
  const factionIds = [...new Set(nodes.map((node) => node.factionId))];
  const homes = new Map(factionIds.map((id) => [id, homeOf(universe, id, capitalKinds.get(id))]));
  const bands = new Map(factionIds.map((id) => [id, factionStationBands(universe, id)]));
  const chosen = new Map();
  for (const node of pickingOrder(nodes)) {
    const kind = ZONE_CLASS[node.zone];
    const home = homes.get(node.factionId);
    const ownStation = node.capital && bands.get(node.factionId).has(kind);
    let best = null;
    for (const system of pools[kind]) {
      if (system.gates.length < node.degree || (node.capital && system.stations === 0)
        || (ownStation && !ownsStation(system, node.factionId))) continue;
      let score = Math.hypot(system.x - home.x, system.y - home.y, system.z - home.z);
      if (system.factionId === node.factionId) score -= params.ownFactionBonusLy;
      if (system.stations > 0) score -= params.stationBonusLy * node.strength;
      if (node.capital && system === home) score = -Infinity;
      if (!best || score < best.score) best = { system, score };
    }
    if (!best && ownStation) return { ok: false, detail: `no free ${kind}-sec system with a station of faction `
      + `${node.factionId} and ${node.degree} stargates is left for its capital; try another seed` };
    if (!best) return { ok: false, detail: `no free ${kind}-sec system with ${node.degree} stargates is left; `
      + `lower systemsPerFaction or targetDegree${kind === "low" ? ", or use less low-sec" : ""}` };
    pools[kind].delete(best.system);
    chosen.set(node.index, best.system);
  }
  return { ok: true, chosen };
}

/** Every connection gets one free real stargate on each side. */
function assignGates(links, chosen) {
  const free = new Map([...chosen].map(([index, system]) => [index, [...system.gates]]));
  return links.map(({ a, b }) => ({ a: chosen.get(a).id, b: chosen.get(b).id, gateA: free.get(a).shift(),
    gateB: free.get(b).shift() }));
}

module.exports = { ZONE_CLASS, assignGates, assignSystems, capitalGateLimit, factionStationBands, ownsStation,
  securityClass };
