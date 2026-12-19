"use strict";

const { STATION_RESTRICTED } = require("./policy");

function checkListing(policy, entry) {
  const typeID = entry && entry.typeID;
  const stationID = entry && entry.stationID;
  if (policy.isTypeAllowed(typeID) || policy.stationKind(stationID) !== STATION_RESTRICTED) return { refuse: false };
  return { refuse: true, typeID, stationID };
}

module.exports = { checkListing };
