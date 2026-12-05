"use strict";

const { CAPSULEER_LIVE_PROFILES } = require("./capsuleerLiveProfiles");

const ALLIANCE_SLOT_FACTION_IDS = Object.freeze([590001, 590002, 590003, 590004, 590005, 590006, 590007, 590008]);

const ALLIANCE_LIVE_PROFILES = Object.freeze(Object.fromEntries(
  ALLIANCE_SLOT_FACTION_IDS.map((id) => [id, CAPSULEER_LIVE_PROFILES[500018]])));

module.exports = { ALLIANCE_LIVE_PROFILES, ALLIANCE_SLOT_FACTION_IDS };
