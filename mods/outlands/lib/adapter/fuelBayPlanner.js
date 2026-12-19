"use strict";

const { fuelBayCapacityM3 } = require("../travel/fuelBay");

const MODULES = Object.freeze({
  liveFitting: "services/fitting/liveFittingState",
  types: "services/inventory/itemTypeRegistry",
  items: "services/inventory/itemStore",
});
const FUEL_BAY_ATTRIBUTE_NAME = "specialFuelBayCapacity";

function loadFuelBaySeams(requireGame) {
  const seams = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const loaded = typeof requireGame === "function" ? requireGame(relPath) : null;
    if (!loaded || loaded.ok !== true || !loaded.exports) {
      const why = (loaded && loaded.reason) || "not_loaded";
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${why}` };
    }
    seams[key] = loaded.exports;
  }
  return { ok: true, seams };
}

function fuelUnitVolume(types, typeIds) {
  let largest = 0;
  for (const typeID of typeIds) {
    const type = types.resolveItemByTypeID(typeID);
    const volume = Number(type && type.volume);
    if (Number.isFinite(volume) && volume > largest) largest = volume;
  }
  return largest;
}

function createFuelBayPlanner({ types, liveFitting, items, settings }) {
  const unitVolumeM3 = fuelUnitVolume(types, settings.gateFuelTypeIds);
  if (unitVolumeM3 <= 0) return { ok: false, reason: "NO_FUEL_VOLUME", capacityFor: () => 0 };
  const cache = new Map();

  function compute(typeID) {
    const capsule = items.isCapsuleTypeID(typeID) === true;
    const type = types.resolveItemByTypeID(typeID);
    if (!type) return 0;
    const ship = { massKg: type.mass, groupID: type.groupID, categoryID: type.categoryID, capsule,
      ownCapacityM3: null };
    const roughCapacity = fuelBayCapacityM3(ship, settings, unitVolumeM3);
    if (roughCapacity <= 0) return 0;
    ship.ownCapacityM3 = liveFitting.getShipBaseAttributeValue(typeID, FUEL_BAY_ATTRIBUTE_NAME);
    return fuelBayCapacityM3(ship, settings, unitVolumeM3);
  }

  function capacityFor(typeID) {
    const id = Number(typeID);
    if (!Number.isSafeInteger(id) || id <= 0) return 0;
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    try {
      const capacity = compute(id);
      cache.set(id, capacity);
      return capacity;
    } catch (err) {
      cache.set(id, 0);
      throw err;
    }
  }

  return { ok: true, unitVolumeM3, capacityFor, size: () => cache.size };
}

module.exports = { MODULES, loadFuelBaySeams, createFuelBayPlanner };
