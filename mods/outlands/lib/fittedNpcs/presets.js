"use strict";

const SITE_KINDS = Object.freeze(["anomaly", "signature", "escalation", "mission"]);
const VERIFY_PERMILLE = 100;
const DEFAULT_PRESET = "hard";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const PRESETS = deepFreeze({
  light: {
    replacePermille: { highsec: 500, lowsec: 1000, nullsec: 1000, wormhole: 1000 },
    maxPerGroup: 6,
    bandAs: {},
    ambientSharePermille: { highsec: 250, lowsec: 500, nullsec: 1000 },
  },
  hard: {
    replacePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000, wormhole: 1000 },
    maxPerGroup: 12,
    bandAs: { highsec: "lowsec" },
    ambientSharePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000 },
  },
  brutal: {
    replacePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000, wormhole: 1000 },
    maxPerGroup: 24,
    bandAs: { highsec: "nullsec", lowsec: "nullsec" },
    ambientSharePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000 },
  },
});

const PRESET_NAMES = Object.freeze(Object.keys(PRESETS));

module.exports = { SITE_KINDS, VERIFY_PERMILLE, DEFAULT_PRESET, PRESETS, PRESET_NAMES, deepFreeze };
