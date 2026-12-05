"use strict";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const PROFILE_PREFIX = "lne_fit_";
const MAX_TIER = 3;
const NPC_ENTITY_TYPE = "npc";
const PREFERRED_TARGET_MODE = "invoker";
const HARDWARE_FAMILY = "sdeEntityNpc";
const SPAWN_DISTANCE_METERS = 5000;

const FACTIONS = {
  "500010": { label: "Guristas", corporationId: 1000127, races: { "1": 700, "8": 300 }, factionHullPermille: 50,
    securityStatus: -5 },
  "500011": { label: "Angel Cartel", corporationId: 1000138, races: { "2": 1000 }, factionHullPermille: 50,
    securityStatus: -5 },
  "500012": { label: "Blood Raiders", corporationId: 1000134, races: { "4": 1000 }, factionHullPermille: 50,
    securityStatus: -5 },
  "500019": { label: "Sansha's Nation", corporationId: 1000162, races: { "4": 600, "1": 400 },
    factionHullPermille: 50, securityStatus: -5 },
  "500020": { label: "Serpentis", corporationId: 1000135, races: { "8": 700, "2": 300 }, factionHullPermille: 50,
    securityStatus: -5 },
};

const BY_SIZE = {
  1: { behaviorProfileId: "retail_faction_warfare_entities_75361_federation_frigate",
    lootTableId: "loot_belt_normal_small", bounty: 12938 },
  2: { behaviorProfileId: "retail_faction_warfare_entities_75363_federation_cruiser",
    lootTableId: "loot_belt_normal_medium", bounty: 146250 },
  3: { behaviorProfileId: "retail_faction_warfare_entities_75365_federation_battleship",
    lootTableId: "loot_belt_normal_large", bounty: 1000000 },
};

const BEHAVIOR_BY_GROUP = {
  destroyer: "retail_faction_warfare_entities_75362_federation_destroyer",
  battlecruiser: "retail_faction_warfare_entities_75364_federation_battlecruiser",
};

const FALLBACK_LOOT_TABLE_ID = "parity_faction_warfare_entities_pending_loot";

module.exports = deepFreeze({
  PROFILE_PREFIX, MAX_TIER, NPC_ENTITY_TYPE, PREFERRED_TARGET_MODE, HARDWARE_FAMILY, SPAWN_DISTANCE_METERS,
  FACTIONS, BY_SIZE, BEHAVIOR_BY_GROUP, FALLBACK_LOOT_TABLE_ID,
});
