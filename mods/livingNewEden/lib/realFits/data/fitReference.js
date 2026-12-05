"use strict";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const HEADER = {
  "referenceVersion": 1,
  "method": "allv-v1",
  "sdeBuild": 0,
  "evejsVersion": "",
  "graphSha256": "",
  "catalogFingerprint": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "skillLevel": 5,
  "counts": {
    "fits": 0,
    "refs": 0,
    "skillSets": 0
  },
  "rejected": {
    "REF_AMBIGUOUS_CHARGE": 0,
    "REF_GRAPH_ERROR": 0,
    "REF_NO_SKILLS": 0,
    "REF_NO_WEAPON": 0,
    "REF_SKILL_SUBSET_MISMATCH": 0
  },
  "fields": [
    "dpsEm",
    "dpsTh",
    "dpsKi",
    "dpsEx",
    "alpha",
    "skillSet",
    "hpShield",
    "hpArmor",
    "hpHull",
    "resShield",
    "resArmor",
    "resHull",
    "flags"
  ]
};

const SKILL_SETS = [
];

const REFS = {
};

module.exports = deepFreeze({ HEADER, SKILL_SETS, REFS });
