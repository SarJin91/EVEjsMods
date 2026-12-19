"use strict";

const API_VERSION = 1;
const CONTRACT_KEY = Symbol.for("evejs.createNewEden.galaxy.v1");

/** The galaxy for other mods. It exists only while the server of this process plays on the galaxy. */
function createContract(season, status) {
  const systems = new Map(season.systems.map((system) => [system.id, system]));
  return Object.freeze({
    apiVersion: API_VERSION,
    status: () => status,
    season: () => season,
    isInGalaxy: (id) => systems.has(id),
    getSystem: (id) => systems.get(id) || null,
    links: () => season.links,
  });
}

module.exports = { API_VERSION, CONTRACT_KEY, createContract };
