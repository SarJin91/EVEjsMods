"use strict";

const PILLARS = Object.freeze({ CORE: "core" });

const sym = (name, kind, flags = {}) => Object.freeze({ name, kind, ...flags });

const GAME_MODULES = Object.freeze([
  Object.freeze({ path: "../bootstrap", pillar: PILLARS.CORE,
    symbols: Object.freeze([sym("bootWorld", "export", { firstLoad: true, wrap: true })]) }),
  Object.freeze({ path: "services/baseService", pillar: PILLARS.CORE,
    symbols: Object.freeze([sym("BaseService", "moduleClass")]) }),
]);

module.exports = { PILLARS, GAME_MODULES };
