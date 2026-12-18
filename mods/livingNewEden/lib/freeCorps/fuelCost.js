"use strict";

const { hullsOf } = require("./data/killmailHulls");

const KIND_HULLS = Object.freeze({ EXPLORE_WH: "EXPLORE", WH_HAUL: "HAUL", WH_RAID: "HUNT", WH_HOME: "EXPLORE",
  BUILD: "HAUL" });

function ventureShipTypeOf(kind) {
  const key = Object.prototype.hasOwnProperty.call(KIND_HULLS, kind) ? KIND_HULLS[kind] : kind;
  return hullsOf(key)[0];
}

/**
 * ISK for the isotopes of `gateJumps` stargate jumps of one ship; 0 when the survival rules have no gate fuel or no price.
 * @param {object|null} survival
 * @param {number} gateJumps
 * @param {number} shipTypeId
 * @returns {number}
 */
function fuelIskFor(survival, gateJumps, shipTypeId) {
  if (!survival || !Number.isSafeInteger(gateJumps) || gateJumps < 1) return 0;
  const units = survival.unitsPerJumpForType(shipTypeId);
  if (!(units > 0)) return 0;
  const unitIsk = survival.isotopeUnitIsk();
  if (!(unitIsk > 0)) return 0;
  return Math.ceil(gateJumps * units * unitIsk);
}

module.exports = { fuelIskFor, ventureShipTypeOf };
