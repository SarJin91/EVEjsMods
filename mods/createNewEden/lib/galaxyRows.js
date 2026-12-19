"use strict";

const { relinkGates } = require("./adapter/gateRows");
const { METERS_PER_LIGHT_YEAR } = require("./generator");
const { ZONE_CLASS } = require("./generator/skins");

const TABLES = Object.freeze(["solarSystems", "stations", "stargates", "explorationAuthority",
  "characterCreationSchools"]);
const EMPIRE_OF_RACE = Object.freeze({ 1: 500001, 2: 500002, 4: 500003, 8: 500004 });
const WORMHOLE_CLASSES = Object.freeze({ high: "7", low: "8", null: "9" });

const byId = (list) => new Map(list.map((item) => [item.id, item]));

function rowsOf(payload, table) {
  if (!payload || !Array.isArray(payload[table])) throw new Error(`${table} has no rows`);
  return payload[table];
}

/** Ship jumps, cynos and bridges use only the distance, so everything outside must stay out of their range. */
function gapBetween(inside, outside, minimum) {
  let nearest = Infinity;
  for (const a of inside) {
    for (const b of outside) nearest = Math.min(nearest, (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
  }
  const gap = Math.floor(Math.sqrt(nearest) / METERS_PER_LIGHT_YEAR);
  if (!(gap >= minimum)) throw new Error(`systems outside the galaxy are only ${gap} light years away, set outsideShiftLy higher`);
  return gap;
}

function changeSystems(payload, season, settings) {
  const rows = rowsOf(payload, "solarSystems");
  const build = payload.source && payload.source.buildNumber;
  if (build !== season.sdeBuild) throw new Error(`the galaxy is for game data ${season.sdeBuild}, the server has ${build}`);
  const galaxy = byId(season.systems);
  const pochven = byId(season.pochven);
  const { zarzakh } = season;
  const shift = settings.outsideShiftLy * METERS_PER_LIGHT_YEAR;
  const inside = [];
  const outside = [];
  const solarSystems = rows.map((row) => {
    const system = galaxy.get(row.solarSystemID);
    const place = system || pochven.get(row.solarSystemID) || (zarzakh && zarzakh.id === row.solarSystemID ? zarzakh : null);
    const position = place ? { ...row.position, x: place.x, y: place.y, z: place.z }
      : { ...row.position, x: row.position.x + shift };
    (place ? inside : outside).push(position);
    return { ...row, position, ...(system ? { security: system.security, factionID: system.factionId } : {}) };
  });
  if (inside.length !== galaxy.size + pochven.size + (zarzakh ? 1 : 0)) throw new Error("the server does not have all systems of the galaxy");
  return { payload: { ...payload, solarSystems }, gapLy: gapBetween(inside, outside, settings.outsideMinGapLy) };
}

function changeStations(payload, season) {
  const galaxy = byId(season.systems);
  return { ...payload, stations: rowsOf(payload, "stations").map((row) => {
    const system = galaxy.get(row.solarSystemID);
    return system ? { ...row, security: system.security } : row;
  }) };
}

function changeGates(payload, season, solarSystems) {
  const galaxy = byId(season.systems);
  const names = new Map(solarSystems.map((row) => [row.solarSystemID, String(row.solarSystemName)]));
  const { zarzakh } = season;
  const zarzakhLinks = zarzakh ? zarzakh.links : [];
  const systemOfGate = new Map(season.links.flatMap(({ a, b, gateA, gateB }) => [[gateA, a], [gateB, b]])
    .concat(zarzakhLinks.flatMap(({ gate, system, systemGate }) => [[gate, zarzakh.id], [systemGate, system]])));
  const pairs = season.links.map(({ gateA, gateB }) => [gateA, gateB])
    .concat(zarzakhLinks.map(({ gate, systemGate }) => [gate, systemGate]));
  const kept = rowsOf(payload, "stargates").filter((row) => systemOfGate.has(row.itemID)
    || (!galaxy.has(row.solarSystemID) && !(zarzakh && row.destinationSolarSystemID === zarzakh.id)));
  const misplaced = kept.find((row) => systemOfGate.has(row.itemID) && systemOfGate.get(row.itemID) !== row.solarSystemID);
  if (misplaced) throw new Error(`gate ${misplaced.itemID} is in another system`);
  const stargates = relinkGates(kept, pairs, (id) => names.get(id));
  return { ...payload, stargates, ...(Object.hasOwn(payload, "count") ? { count: stargates.length } : {}) };
}

function changeWormholes(payload, season, settings) {
  const authority = payload && payload.wormholeAuthority;
  const lists = authority && authority.systemsByClass;
  if (!lists || Object.values(WORMHOLE_CLASSES).some((key) => !Array.isArray(lists[key]))) {
    throw new Error("explorationAuthority has no wormhole classes");
  }
  const open = season.systems.filter((system) => !(settings.wormholeSkipCapitals && system.capital));
  const changed = Object.fromEntries(Object.entries(WORMHOLE_CLASSES).map(([kind, key]) => [key,
    open.filter((system) => ZONE_CLASS[system.zone] === kind).map((system) => system.id).sort((a, b) => a - b)]));
  return { ...payload, wormholeAuthority: { ...authority, systemsByClass: { ...lists, ...changed } } };
}

const firstStationIn = (stations, systemId) => stations.filter((row) => row.solarSystemID === systemId)
  .sort((a, b) => a.stationID - b.stationID)[0];

/** The home station can always be set to the school, so every school moves to the capital of its empire. */
function changeSchools(payload, season, stations, start) {
  const schools = payload && payload.schools;
  if (schools === null || typeof schools !== "object") throw new Error("characterCreationSchools has no rows");
  const capitals = new Map(season.factions.map((faction) => [faction.factionId, faction.capitalId]));
  const move = (school) => {
    const station = firstStationIn(stations, capitals.get(EMPIRE_OF_RACE[school.raceID])) || start;
    const { stationID, solarSystemID } = station;
    return { ...school, stationID, homeStationID: stationID, solarSystemID, starterSystemID: solarSystemID,
      ...(Array.isArray(school.startingStations) ? { startingStations: [stationID] } : {}) };
  };
  return { ...payload, schools: Array.isArray(schools) ? schools.map(move)
    : Object.fromEntries(Object.entries(schools).map(([key, school]) => [key, move(school)])) };
}

function findStart(season, stations, solarSystems) {
  const { capitalId } = season.factions.find((faction) => faction.group === "empire");
  const station = firstStationIn(stations, capitalId);
  if (!station) throw new Error(`the capital ${capitalId} has no station`);
  return Object.freeze({ stationID: station.stationID, solarSystemID: capitalId, stationName: station.stationName,
    solarSystemName: solarSystems.find((row) => row.solarSystemID === capitalId).solarSystemName });
}

/** Makes changed copies of the static tables. Throws when the server data does not fit the galaxy. */
function changeTables(tables, season, settings) {
  const systems = changeSystems(tables.solarSystems, season, settings);
  const { solarSystems } = systems.payload;
  const stations = changeStations(tables.stations, season);
  const start = findStart(season, stations.stations, solarSystems);
  return {
    tables: { solarSystems: systems.payload, stations, stargates: changeGates(tables.stargates, season, solarSystems),
      explorationAuthority: changeWormholes(tables.explorationAuthority, season, settings),
      characterCreationSchools: changeSchools(tables.characterCreationSchools, season, stations.stations, start) },
    gapLy: systems.gapLy,
    start,
  };
}

module.exports = { TABLES, changeTables };
