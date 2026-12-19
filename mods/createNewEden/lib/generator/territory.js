"use strict";

const { adjacencyOf, componentsOf, distancesFrom } = require("./graph");

const ZONES = Object.freeze(["coreNull", "innerLow", "high", "outerLow", "outerNull"]);
const CAPITAL_ZONES = Object.freeze({ core: "coreNull", empire: "high", pirate: "outerNull" });
const CORE = 0;
const INNER_LOW = 1;
const HIGH = 2;
const EMPIRE_ZONES = Object.freeze([1, 2]);
const PIRATE_ZONES = Object.freeze([3, 4]);
const FRAGMENT_COST = 8;
const MAX_REPAIRS = 60;

function assignZones(points, params) {
  const size = params.systemsPerFaction;
  const empire = params.empireFactionIds.length * size;
  const pirate = params.pirateFactionIds.length * size;
  const ends = [size, size + Math.round(empire * params.innerLowShare), size + empire,
    size + empire + Math.round(pirate * params.outerLowShare), size + empire + pirate];
  return points.map((_point, index) => ends.findIndex((end) => index < end));
}

/** Splits a band into equal sectors. Tries every turn of the cut, straight and along the arms, and keeps the cleanest. */
function splitBand(points, members, links, count) {
  const size = Math.ceil(members.length / count);
  const inBand = new Set(members);
  const bandLinks = links.filter((link) => inBand.has(link.a) && inBand.has(link.b));
  const adjacency = adjacencyOf(points.length, bandLinks);
  let best = null;
  for (const key of ["unwound", "angle"]) {
    const sorted = [...members].sort((a, b) => points[a][key] - points[b][key] || a - b);
    for (let turn = 0; turn < size; turn += 1) {
      const turned = [...sorted.slice(turn), ...sorted.slice(0, turn)];
      const sectorOf = new Map(turned.map((node, position) => [node, Math.floor(position / size)]));
      let cost = bandLinks.filter((link) => sectorOf.get(link.a) !== sectorOf.get(link.b)).length;
      if (best && cost >= best.cost) continue;
      for (let sector = 0; sector < count; sector += 1) {
        const pieces = componentsOf(adjacency, turned.filter((node) => sectorOf.get(node) === sector));
        cost += (pieces.length - 1) * FRAGMENT_COST;
      }
      if (!best || cost < best.cost) best = { cost, sectorOf };
    }
  }
  return best.sectorOf;
}

function strongestNeighbor(piece, faction, zones, owners, adjacency, groupOf) {
  const votes = new Map();
  for (const node of piece) {
    for (const next of adjacency[node]) {
      if (owners[next] === faction) continue;
      const vote = votes.get(owners[next]) || { owner: owners[next], zone: zones[next], weight: 0 };
      vote.weight += groupOf(owners[next]) === groupOf(faction) ? 100 : 1;
      votes.set(owners[next], vote);
    }
  }
  return [...votes.values()].sort((a, b) => b.weight - a.weight || a.owner - b.owner)[0];
}

/** Gives every cut-off piece of a faction to the neighbor with the most connections. */
function joinFragments(zones, owners, adjacency, groupOf) {
  for (let pass = 0; pass < MAX_REPAIRS; pass += 1) {
    let changed = false;
    for (const faction of new Set(owners)) {
      const members = owners.flatMap((owner, node) => (owner === faction ? [node] : []));
      for (const piece of componentsOf(adjacency, members).slice(1)) {
        const winner = strongestNeighbor(piece, faction, zones, owners, adjacency, groupOf);
        for (const node of piece) {
          if (groupOf(winner.owner) !== groupOf(faction)) zones[node] = winner.zone;
          owners[node] = winner.owner;
        }
        changed = true;
      }
    }
    if (!changed) return;
  }
}

/** Joins the pieces of high-sec: the shortest way between them through inner low-sec becomes high-sec too. */
function joinHighSec(zones, adjacency) {
  const passable = (node) => zones[node] === HIGH
    || (zones[node] === INNER_LOW && ![...adjacency[node]].some((next) => zones[next] === CORE));
  for (let pass = 0; pass < MAX_REPAIRS; pass += 1) {
    const [main, ...others] = componentsOf(adjacency, zones.flatMap((zone, node) => (zone === HIGH ? [node] : [])));
    if (others.length === 0) return;
    const inMain = new Set(main);
    const ways = others.flatMap((piece) => {
      const distance = distancesFrom(adjacency, piece[0], passable);
      const end = [...distance.keys()].find((node) => inMain.has(node));
      return end === undefined ? [] : [{ distance, end }];
    });
    if (ways.length === 0) return;
    const [{ distance, end }] = ways;
    for (let node = end; distance.get(node) > 0;) {
      node = [...adjacency[node]].find((next) => distance.get(next) === distance.get(node) - 1);
      zones[node] = HIGH;
    }
  }
}

/** @returns {{zones:number[], owners:number[], groupOf:(factionId:number)=>string}} */
function divideGalaxy(points, links, params, random) {
  const zones = assignZones(points, params);
  const owners = new Array(points.length).fill(params.coreFactionIds[0]);
  const groups = new Map([...params.coreFactionIds.map((id) => [id, "core"]),
    ...params.empireFactionIds.map((id) => [id, "empire"]), ...params.pirateFactionIds.map((id) => [id, "pirate"])]);
  const groupOf = (faction) => groups.get(faction);
  for (const [factionIds, band] of [[params.empireFactionIds, EMPIRE_ZONES], [params.pirateFactionIds, PIRATE_ZONES]]) {
    const members = zones.flatMap((zone, node) => (band.includes(zone) ? [node] : []));
    const order = random.shuffle(factionIds);
    for (const [node, sector] of splitBand(points, members, links, order.length)) owners[node] = order[sector];
  }
  const adjacency = adjacencyOf(points.length, links);
  joinFragments(zones, owners, adjacency, groupOf);
  joinHighSec(zones, adjacency);
  return { zones, owners, groupOf };
}

module.exports = { CAPITAL_ZONES, ZONES, divideGalaxy };
