"use strict";

const STATION_TYPES = Object.freeze({
  341700: Object.freeze({ size: "mini", structureSize: "STRUCTURE_SIZE_MEDIUM", name: "Outlands Shelter",
    sourceTypeID: 35832 }),
  341702: Object.freeze({ size: "standard", structureSize: "STRUCTURE_SIZE_LARGE", name: "Outlands Station",
    sourceTypeID: 35833 }),
  341704: Object.freeze({ size: "huge", structureSize: "STRUCTURE_SIZE_EXTRA_LARGE", name: "Outlands Citadel",
    sourceTypeID: 35834 }),
});

const SIZE_SETTINGS = Object.freeze({
  mini: Object.freeze({ perPilot: "stationMiniPerPilot" }),
  standard: Object.freeze({ perPilot: "stationStandardPerPilot" }),
  huge: Object.freeze({ perPilot: "stationHugePerPilot" }),
});

const STATION_TYPE_IDS = Object.freeze(Object.keys(STATION_TYPES).map(Number));
const STATION_FAMILY = "citadel";
const STATION_SERVICES = Object.freeze([1, 2, 8, 9]);

function isStationType(typeID) {
  return Object.prototype.hasOwnProperty.call(STATION_TYPES, String(Number(typeID)));
}

function sizeOfType(typeID) {
  return isStationType(typeID) ? STATION_TYPES[String(Number(typeID))].size : null;
}

function sourceTypeOf(typeID) {
  return isStationType(typeID) ? STATION_TYPES[String(Number(typeID))].sourceTypeID : 0;
}

function nameOfSize(size) {
  const typeID = STATION_TYPE_IDS.find((id) => STATION_TYPES[id].size === size);
  return typeID === undefined ? String(size) : STATION_TYPES[typeID].name;
}

module.exports = { STATION_TYPES, STATION_TYPE_IDS, STATION_FAMILY, STATION_SERVICES, SIZE_SETTINGS, isStationType,
  sizeOfType, sourceTypeOf, nameOfSize };
