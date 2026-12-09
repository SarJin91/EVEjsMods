"use strict";

const INVADER_ECONOMY_VERSION = 1;
const INVADER_ECONOMY_FACTIONS = Object.freeze({ 500026: "triglavian", 500029: "deathless" });
const INVADER_HOME_POOL_KEYS = Object.freeze(["homeFleetsMax", "homeMobilizationsPerReview"]);
const INVADER_CONDUIT_KEYS = Object.freeze(["conduitChancePermille", "conduitMaxActive", "conduitMaxSpawnsPerDay",
  "conduitIskPerSpawn", "conduitReserveIsk", "conduitPoolFleetsPerSpawn", "conduitBonusFleetsMax",
  "conduitIskPerBonusFleet", "conduitWithdrawAfterMs"]);
const INVADER_RAID_KEYS = Object.freeze(["maxActiveFronts", "maxRaidFronts"]);
const INVADER_UNIT_ONLY_FACTIONS = Object.freeze({ 500021: "sleepers" });

const t = (hullGroup, count) => Object.freeze({ hullGroup, count });
const HUNTER_WING = Object.freeze([t("tackle", 2), t("frigate", 2)]);
const INVADER_EMPOWERED_OVERLAYS = Object.freeze({
  500029: Object.freeze({ operationTypesAdd: Object.freeze(["raid", "defense"]), fieldsHunters: true,
    hunterTemplate: HUNTER_WING, hunterComposition: HUNTER_WING, raidsBeyondTheatre: true, huntFromHome: true,
    raidFromHome: true }) });

module.exports = { INVADER_ECONOMY_VERSION, INVADER_ECONOMY_FACTIONS, INVADER_HOME_POOL_KEYS, INVADER_CONDUIT_KEYS,
  INVADER_RAID_KEYS, INVADER_UNIT_ONLY_FACTIONS, INVADER_EMPOWERED_OVERLAYS };
