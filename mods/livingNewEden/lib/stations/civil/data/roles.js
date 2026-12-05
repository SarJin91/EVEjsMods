"use strict";

const ROLES_DATA_VERSION = 2;

const SERVICE_IDS = Object.freeze({
  REPROCESSING: 4,
  MANUFACTURING: 21,
  MANUFACTURING_BASIC: 22,
  LABORATORY_RESEARCH_TIME: 31,
  LABORATORY_RESEARCH_MATERIAL: 32,
});

const CIVIL_ROLES = Object.freeze([
  Object.freeze({ role: "industry", family: "raitaru",
    weights: Object.freeze({ highsec: 400, lowsec: 200, nullsec: 200 }),
    services: Object.freeze([SERVICE_IDS.MANUFACTURING, SERVICE_IDS.MANUFACTURING_BASIC]) }),
  Object.freeze({ role: "refinery", family: "athanor",
    weights: Object.freeze({ highsec: 300, lowsec: 400, nullsec: 300 }),
    services: Object.freeze([SERVICE_IDS.REPROCESSING]) }),
  Object.freeze({ role: "research", family: "raitaru",
    weights: Object.freeze({ highsec: 150, lowsec: 0, nullsec: 0 }),
    services: Object.freeze([SERVICE_IDS.LABORATORY_RESEARCH_TIME, SERVICE_IDS.LABORATORY_RESEARCH_MATERIAL]) }),
  Object.freeze({ role: "citadel", family: "astrahus",
    weights: Object.freeze({ highsec: 150, lowsec: 400, nullsec: 500 }),
    services: Object.freeze([]) }),
]);

const LARGE_FAMILY = Object.freeze({ astrahus: "fortizar", raitaru: "azbel", athanor: "tatara" });

module.exports = { ROLES_DATA_VERSION, SERVICE_IDS, CIVIL_ROLES, LARGE_FAMILY };
