"use strict";

const STATION_FREE = "free";
const STATION_RESTRICTED = "restricted";

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function idSet(values) {
  const set = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const id = positiveInt(value);
    if (id) set.add(id);
  }
  return set;
}

function createMarketPolicy(rules, world) {
  const freeFactions = idSet(rules && rules.freeFactionIds);
  const allowedCategories = idSet(rules && rules.allowedCategoryIds);
  const allowedGroups = idSet(rules && rules.allowedGroupIds);
  const exemptTypes = idSet(rules && rules.exemptTypeIds);
  const structureKind = rules && rules.restrictStructures === true ? STATION_RESTRICTED : STATION_FREE;
  const factionOfCorporation = world && typeof world.factionOfCorporation === "function"
    ? world.factionOfCorporation : () => null;
  const typeInfo = world && typeof world.typeInfo === "function" ? world.typeInfo : () => null;

  const factionByCorporation = new Map();
  const kindByStation = new Map();
  const freeSystems = new Set();
  const freeRegions = new Set();
  const counts = { free: 0, restricted: 0 };
  const typeAllowed = new Map();
  let unknownTypes = 0;

  function factionOf(corporationID) {
    if (factionByCorporation.has(corporationID)) return factionByCorporation.get(corporationID);
    const factionID = corporationID ? positiveInt(factionOfCorporation(corporationID)) : 0;
    factionByCorporation.set(corporationID, factionID);
    return factionID;
  }

  for (const station of Array.isArray(world && world.stations) ? world.stations : []) {
    const stationID = positiveInt(station && station.stationID);
    if (!stationID || kindByStation.has(stationID)) continue;
    const factionID = factionOf(positiveInt(station.corporationID));
    const kind = factionID && freeFactions.has(factionID) ? STATION_FREE : STATION_RESTRICTED;
    kindByStation.set(stationID, kind);
    counts[kind] += 1;
    if (kind !== STATION_FREE) continue;
    const systemID = positiveInt(station.solarSystemID);
    const regionID = positiveInt(station.regionID);
    if (systemID) freeSystems.add(systemID);
    if (regionID) freeRegions.add(regionID);
  }

  function stationKind(stationID) {
    return kindByStation.get(positiveInt(stationID)) || structureKind;
  }

  function isTypeAllowed(typeID) {
    const id = positiveInt(typeID);
    if (typeAllowed.has(id)) return typeAllowed.get(id);
    let allowed = true;
    if (id && !exemptTypes.has(id)) {
      const info = typeInfo(id);
      if (!info) {
        unknownTypes += 1;
      } else {
        allowed = allowedCategories.has(positiveInt(info.categoryID)) || allowedGroups.has(positiveInt(info.groupID));
      }
    }
    typeAllowed.set(id, allowed);
    return allowed;
  }

  function isRowBlocked(row) {
    if (!row || typeof row !== "object") return false;
    return !isTypeAllowed(row.type_id) && stationKind(row.station_id) === STATION_RESTRICTED;
  }

  return Object.freeze({
    stationKind,
    isTypeAllowed,
    isRowBlocked,
    systemHasFree: (solarSystemID) => freeSystems.has(positiveInt(solarSystemID)),
    regionHasFree: (regionID) => freeRegions.has(positiveInt(regionID)),
    unknownTypeCount: () => unknownTypes,
    counts: Object.freeze({ ...counts }),
  });
}

module.exports = { STATION_FREE, STATION_RESTRICTED, createMarketPolicy };
