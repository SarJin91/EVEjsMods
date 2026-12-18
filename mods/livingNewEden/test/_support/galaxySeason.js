"use strict";

const { CONTRACT_KEY } = require("../../lib/adapter/galaxyContract");
const DATA = require("./galaxySeason.json");

const CONSTELLATION_OFFSET = 10000000;
const OUTSIDE = Object.freeze([30100000, 30999001, 30999002]);
const WORMHOLE = 31000001;

const ZARZAKH_GATE = 50016566;
const ZARZAKH_SYSTEM_GATE = 50099999;

function buildSeason(contentHash = "hash-a", { zarzakh = false } = {}) {
  const first = DATA.systems[0][0];
  return {
    schemaVersion: 1,
    contentHash,
    systems: DATA.systems.map(([id, x, y, z, , zone, factionId, security, tier, distCapital]) => ({ id, x, y, z, zone,
      factionId, security, tier, distCapital })),
    pochven: DATA.pochven.map(([id, x, y, z]) => ({ id, x, y, z })),
    factions: DATA.factions.map(([factionId, capitalId]) => ({ factionId, capitalId })),
    links: DATA.links.map(([a, b, gateA, gateB]) => ({ a, b, gateA, gateB })),
    ...(zarzakh ? { zarzakh: { id: OUTSIDE[0], x: 0, y: 0, z: 9e17,
      links: [{ gate: ZARZAKH_GATE, system: first, systemGate: ZARZAKH_SYSTEM_GATE }] } } : {}),
  };
}

function globalWith(season) {
  const ids = new Set(season.systems.map((s) => s.id));
  return { [CONTRACT_KEY]: Object.freeze({ apiVersion: 1, season: () => season, isInGalaxy: (id) => ids.has(id) }) };
}

function systemRow(id, regionID, position, security, factionID) {
  return { regionID, constellationID: regionID + CONSTELLATION_OFFSET, solarSystemID: id, solarSystemName: `S${id}`,
    position, security, factionID };
}

function buildWorldData() {
  const first = DATA.systems[0][0];
  const solarSystems = [
    ...DATA.systems.map(([id, x, y, z, region, , factionId, security]) => systemRow(id, region, { x, y, z }, security,
      factionId)),
    ...DATA.pochven.map(([id, x, y, z, region]) => systemRow(id, region, { x, y, z }, -1, 500026)),
    ...OUTSIDE.map((id, i) => systemRow(id, 10001000, { x: i, y: 0, z: 9e17 }, -0.5, 500006)),
    systemRow(WORMHOLE, 11000001, { x: 0, y: 0, z: 0 }, -0.99, 0),
  ];
  const stargates = [];
  const link = (a, b) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      stargates.push({ itemID: 50000001 + stargates.length, solarSystemID: from, destinationSolarSystemID: to });
    }
  };
  for (const [a, b] of DATA.links) link(a, b);
  link(first, OUTSIDE[0]);
  link(OUTSIDE[1], OUTSIDE[2]);
  return { ensureLoaded: () => ({ solarSystems, stargates, stations: [] }) };
}

module.exports = { buildSeason, globalWith, buildWorldData, OUTSIDE, WORMHOLE };
