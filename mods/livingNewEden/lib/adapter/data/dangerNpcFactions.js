"use strict";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const PROFILE_PREFIX = "lne_danger_";

const EMPIRE_FACTIONS = {
  "500001": { label: "Caldari Navy", corporationId: 1000035, race: 1 },
  "500002": { label: "Republic Fleet", corporationId: 1000051, race: 2 },
  "500003": { label: "Amarr Navy", corporationId: 1000084, race: 4 },
  "500004": { label: "Federation Navy", corporationId: 1000120, race: 8 },
};

const EMPIRE_SECURITY_STATUS = 0;

const SIZE_TIER_BY_CLASS = { frigate: 1, destroyer: 1, cruiser: 2, battlecruiser: 2, battleship: 3 };

const ROLE_BY_HULL_GROUP = { logistics: "logistics", tackle: "tackle", ewar: "neut" };

const ROLE_LABELS = { dps: "Assault", logistics: "Logistics", tackle: "Tackler", neut: "Neutralizer" };

module.exports = deepFreeze({
  PROFILE_PREFIX, EMPIRE_FACTIONS, EMPIRE_SECURITY_STATUS, SIZE_TIER_BY_CLASS, ROLE_BY_HULL_GROUP, ROLE_LABELS,
});
