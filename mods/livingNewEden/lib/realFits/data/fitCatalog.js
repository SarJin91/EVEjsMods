"use strict";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const HEADER = {
  "catalogVersion": 1,
  "method": "realfits-v1",
  "sdeBuild": 0,
  "sdeReleaseDate": "",
  "evejsVersion": "",
  "source": {
    "tool": "",
    "generatedAt": "",
    "sha256": "",
    "records": 0,
    "ok": 0
  },
  "counts": {
    "fits": 0,
    "hulls": 0,
    "byHullGroup": {},
    "byTier": {}
  },
  "rejected": {
    "DUPLICATE": 0,
    "HULL_EXCLUDED": 0,
    "HULL_LIMIT": 0,
    "HULL_UNKNOWN": 0,
    "META_EXCLUDED": 0,
    "META_NO_DOWNGRADE": 0,
    "NO_CHARGE": 0,
    "NO_WEAPON": 0,
    "RECORD_INVALID": 0,
    "SLOT_INVALID": 0,
    "TIER_EXCLUDED": 0,
    "TYPE_UNKNOWN": 0
  },
  "droppedEntries": 0,
  "fields": [
    "fitKey",
    "shipTypeId",
    "tier",
    "prop",
    "modules",
    "charges",
    "cargo"
  ]
};

const HULLS = {
};

const META = {
};

const FITS = [
];

module.exports = deepFreeze({ HEADER, HULLS, META, FITS });
