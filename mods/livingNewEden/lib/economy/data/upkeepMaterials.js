"use strict";

const UPKEEP_MATERIALS = Object.freeze([
  Object.freeze({ name: "tritanium", itemKey: "type:34", perShipPerPeriod: 100 }),
  Object.freeze({ name: "pyerite", itemKey: "type:35", perShipPerPeriod: 30 }),
  Object.freeze({ name: "mexallon", itemKey: "type:36", perShipPerPeriod: 10 }),
]);

const UPKEEP_MATERIAL_DEFAULTS = Object.freeze(Object.fromEntries(UPKEEP_MATERIALS
  .map((m) => [m.name, m.perShipPerPeriod])));

module.exports = { UPKEEP_MATERIALS, UPKEEP_MATERIAL_DEFAULTS };
