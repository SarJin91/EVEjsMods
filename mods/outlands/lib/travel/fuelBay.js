"use strict";

const { quoteGateFuel } = require("./gateFuel");

const SHIP_CATEGORY_ID = 6;
const CENTS = 100;
const ROUNDING_SLACK = 1e-6;

function ceil2(value) {
  return Math.ceil(value * CENTS - ROUNDING_SLACK) / CENTS;
}

function fuelBayCapacityM3(ship, settings, unitVolumeM3) {
  if (!ship || Number(ship.categoryID) !== SHIP_CATEGORY_ID || ship.capsule === true) return 0;
  const volume = Number(unitVolumeM3);
  if (!Number.isFinite(volume) || volume <= 0) return 0;
  const quote = quoteGateFuel({ massKg: ship.massKg, groupID: ship.groupID, capsule: false },
    { ...settings, gateFuelFreeGroupIds: [] });
  if (!quote.ok || quote.units <= 0) return 0;
  const capacity = Math.max(settings.gateFuelBayMinM3, ceil2(quote.units * settings.gateFuelBayJumps * volume));
  const own = ship.ownCapacityM3 === null || ship.ownCapacityM3 === undefined ? 0 : Number(ship.ownCapacityM3);
  if (Number.isFinite(own) && own >= capacity) return 0;
  return capacity;
}

module.exports = { SHIP_CATEGORY_ID, fuelBayCapacityM3 };
