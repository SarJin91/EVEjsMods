"use strict";

const { METHOD, deepFreeze } = require("../strength/method");

const FIELDS = ["dps", "alpha", "ehp"];

const FIT_STRENGTH_METHOD = deepFreeze({
  methodVersion: "fits-v1",
  baseMethodVersion: METHOD.methodVersion,
  fields: [...FIELDS],
  minFits: 3,
  dpsFloorPermille: 500,
  roundDigits: Object.fromEntries(FIELDS.map((field) => [field, METHOD.roundDigits[field]])),
});

module.exports = { FIT_STRENGTH_METHOD };
