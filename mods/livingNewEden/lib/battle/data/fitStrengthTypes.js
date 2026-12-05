"use strict";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const HEADER = {
  "overlayVersion": 1,
  "methodVersion": "fits-v1",
  "baseMethodVersion": "strength-v2",
  "strengthSourceHash": "1f00ac0700d790f8ef02a482c5beeeef11aa04f80f209f634ee643ad161832b7",
  "catalogFingerprint": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "referenceMethod": "allv-v1",
  "referenceGraphSha256": "",
  "sdeBuild": 0,
  "sourceHash": "4a123f0f718d5789053449d2ddeccb649db9d25ff5f5d8e02f67c5938ba067b1",
  "fields": [
    "dps",
    "alpha",
    "ehp"
  ],
  "minFits": 3,
  "dpsFloorPermille": 500,
  "scale": null,
  "counts": {
    "types": 0,
    "fits": 0,
    "fitsNoReference": 0,
    "fitsInvalid": 0,
    "typesBelowMinFits": 0,
    "dpsKeptV2": 0
  }
};

const TYPES = {
};

module.exports = deepFreeze({ HEADER, TYPES });
