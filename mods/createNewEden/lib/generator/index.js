"use strict";

const { createRandom } = require("./random");
const { resolveParams } = require("./params");
const { placeSystems } = require("./placement");
const { distancesFrom, gabrielLinks } = require("./graph");
const { CAPITAL_ZONES, ZONES, divideGalaxy } = require("./territory");
const { carveLanes } = require("./lanes");
const { ZONE_CLASS, assignGates, assignSystems, capitalGateLimit } = require("./skins");
const { placePochven } = require("./pochven");
const { linkZarzakh, placeZarzakh } = require("./zarzakh");
const { measureGalaxy } = require("./metrics");
const { SCHEMA_VERSION } = require("./validate");
const { METERS_PER_LIGHT_YEAR } = require("./units");

const GENERATOR_VERSION = 3;
const SECURITY_KEYS = Object.freeze({ coreNull: "securityNull", innerLow: "securityLow", high: "securityHigh",
  outerLow: "securityLow", outerNull: "securityNull" });

const round = (value, digits) => Number(value.toFixed(digits));

function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

/**
 * The capital is the system with the shortest way to the rest of its faction.
 * It has at most maxDegree connections when it can, so a real system with a station of the faction fits it.
 */
function findCapital(members, zone, adjacency, points, maxDegree) {
  const own = new Set(members.map((node) => node.index));
  const preferred = members.filter((node) => node.zone === zone);
  const fitting = preferred.filter((node) => node.degree <= maxDegree);
  let best = null;
  for (const { index } of [fitting, preferred, members].find((list) => list.length > 0)) {
    const distance = distancesFrom(adjacency, index, (next) => own.has(next));
    const farthest = Math.max(...distance.values());
    if (!best || farthest < best.farthest
      || (farthest === best.farthest && points[index].radius < points[best.index].radius)) best = { index, distance, farthest };
  }
  return best;
}

function describeNodes(points, territory, adjacency, params, universe) {
  const { zones, owners, groupOf } = territory;
  const nodes = points.map((_point, index) => ({ index, zone: ZONES[zones[index]], factionId: owners[index],
    degree: adjacency[index].size, capital: false }));
  let center = 0;
  for (const factionId of new Set(owners)) {
    const group = groupOf(factionId);
    const zone = CAPITAL_ZONES[group];
    const members = nodes.filter((node) => node.factionId === factionId);
    const capital = findCapital(members, zone, adjacency, points,
      capitalGateLimit(universe, factionId, ZONE_CLASS[zone]));
    if (group === "core") center = capital.index;
    nodes[capital.index].capital = true;
    for (const node of members) {
      node.distCapital = capital.distance.get(node.index) ?? capital.farthest;
      node.strength = round(1 - node.distCapital / (capital.farthest + 1), 3);
      node.tier = 1 + Math.min(params.tiers - 1, Math.floor(node.strength * params.tiers));
      const [edge, middle] = params[SECURITY_KEYS[node.zone]];
      node.security = round(edge + (middle - edge) * node.strength, 2);
    }
  }
  const distance = distancesFrom(adjacency, center);
  for (const node of nodes) node.distCenter = distance.get(node.index);
  return nodes;
}

/**
 * Pure: no files, no clock, no server.
 * @param {{seed:string, params?:object, universe:object}} input
 * @returns {{ok:true, galaxy:object}|{ok:false, reason:"PARAM_RANGE"|"PLACEMENT_FAILED"|"NOT_ENOUGH_SYSTEMS", detail:string}}
 */
function generateGalaxy({ seed, params: given, universe }) {
  const resolved = resolveParams(given);
  if (!resolved.ok) return { ok: false, reason: "PARAM_RANGE", detail: resolved.detail };
  const { params } = resolved;
  const random = createRandom(seed);
  const factionIds = [...params.coreFactionIds, ...params.empireFactionIds, ...params.pirateFactionIds];
  const unknown = factionIds.find((id) => !universe.factions.some((faction) => faction.id === id));
  if (unknown) return { ok: false, reason: "PARAM_RANGE", detail: `faction ${unknown} does not exist` };
  const total = factionIds.length * params.systemsPerFaction;
  const { points, shape } = placeSystems(params, total, random);
  if (points.length < total) {
    return { ok: false, reason: "PLACEMENT_FAILED", detail: `only ${points.length} of ${total} systems fit` };
  }
  const allLinks = gabrielLinks(points);
  const laneLength = median(allLinks.map((link) => link.length));
  const territory = divideGalaxy(points, allLinks, params, random);
  const lanes = carveLanes(points, allLinks, territory, params, random, laneLength);
  const nodes = describeNodes(points, territory, lanes.adjacency, params, universe);
  const skins = assignSystems(nodes, universe, params);
  if (!skins.ok) return { ok: false, reason: "NOT_ENOUGH_SYSTEMS", detail: skins.detail };

  const laneMeters = params.laneLightYears * METERS_PER_LIGHT_YEAR;
  const radius = laneMeters / laneLength;
  const place = (x, y, level) => ({ x: Math.round(x * radius), y: Math.round(level * params.thickness * laneMeters),
    z: Math.round(y * radius) });
  const idOf = (node) => skins.chosen.get(node.index).id;
  const heights = points.map((point) => place(0, 0, point.height).y);
  const pochvenLevel = Math.round(Math.min(...heights) - params.pochvenDepthLy * METERS_PER_LIGHT_YEAR);
  const galaxy = {
    schemaVersion: SCHEMA_VERSION,
    generatorVersion: GENERATOR_VERSION,
    sdeBuild: universe.sdeBuild,
    seed: String(seed),
    params,
    factions: factionIds.map((factionId) => {
      const capital = nodes.find((node) => node.capital && node.factionId === factionId);
      return { factionId, group: territory.groupOf(factionId), capitalId: capital ? idOf(capital) : 0 };
    }),
    systems: nodes.map((node) => ({ id: idOf(node), ...place(points[node.index].x, points[node.index].y,
      points[node.index].height), zone: node.zone, factionId: node.factionId, security: node.security,
    strength: node.strength, tier: node.tier, distCenter: node.distCenter, distCapital: node.distCapital,
    capital: node.capital })),
    links: assignGates(lanes.links, skins.chosen),
    pochven: placePochven(universe).map(({ id, x, y }) => ({ id, ...place(x, y, 0), y: pochvenLevel })),
    shape: { ...shape, radius: Math.round(radius) },
  };
  if (universe.zarzakh) {
    const real = new Map(universe.systems.map((system) => [system.id, system]));
    const linked = linkZarzakh({ seed: galaxy.seed, systems: galaxy.systems, links: galaxy.links,
      realOf: (id) => real.get(id), zarzakh: universe.zarzakh });
    if (!linked.ok) return { ok: false, reason: "NOT_ENOUGH_SYSTEMS", detail: linked.detail };
    const point = placeZarzakh();
    galaxy.zarzakh = { id: universe.zarzakh.id, ...place(point.x, point.y, 0), y: pochvenLevel, links: linked.links };
  }
  return { ok: true, galaxy: { ...galaxy, metrics: measureGalaxy(galaxy, universe) } };
}

module.exports = { GENERATOR_VERSION, METERS_PER_LIGHT_YEAR, generateGalaxy };
