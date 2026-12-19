"use strict";

const text = (en, pl) => Object.freeze({ en, pl });

const PARAM_SPEC = Object.freeze({
  arms: { type: "integer", def: 4, min: 2, max: 6, label: text("Spiral arms", "Ramiona spirali"),
    description: text("How many arms the galaxy has.", "Ile ramion ma galaktyka.") },
  systemsPerFaction: { type: "integer", def: 80, min: 30, max: 120,
    label: text("Systems per faction", "Systemy na frakcję"),
    description: text("How many star systems each faction gets.", "Ile systemów dostaje każda frakcja.") },
  laneLightYears: { type: "number", def: 2.5, min: 0.5, max: 8,
    label: text("Distance between systems", "Odległość między systemami"),
    description: text("Typical length of a stargate connection, in light years. Decides how far jump drives reach.",
      "Typowa długość połączenia bramą w latach świetlnych. Decyduje, jak daleko sięga napęd skokowy.") },
  innerLowShare: { type: "number", def: 0.3, min: 0.1, max: 0.6,
    label: text("Inner low-sec", "Wewnętrzny low-sec"),
    description: text("Part of the empire space that is low-sec, on the side of the core.",
      "Część przestrzeni imperiów, która jest low-sec, od strony rdzenia.") },
  outerLowShare: { type: "number", def: 0.4, min: 0.1, max: 0.8,
    label: text("Outer low-sec", "Zewnętrzny low-sec"),
    description: text("Part of the pirate space that is low-sec, on the side of high-sec.",
      "Część przestrzeni piratów, która jest low-sec, od strony high-sec.") },
  pitchDeg: { type: "number", def: 19, min: 10, max: 35, label: text("Arm angle", "Kąt ramion"),
    description: text("Small = tightly wound arms, large = open arms.",
      "Mały = ciasno zwinięte ramiona, duży = otwarte ramiona.") },
  armWidth: { type: "number", def: 0.13, min: 0.06, max: 0.3, label: text("Arm width", "Szerokość ramion"),
    description: text("Width of an arm as a part of the distance between two arms.",
      "Szerokość ramienia jako część odległości między dwoma ramionami.") },
  interarmDensity: { type: "number", def: 0.025, min: 0.005, max: 0.5,
    label: text("Systems between arms", "Systemy między ramionami"),
    description: text("Density of systems between the arms, compared with the middle of an arm.",
      "Gęstość systemów między ramionami w porównaniu ze środkiem ramienia.") },
  targetDegree: { type: "number", def: 2.7, min: 2.2, max: 3.4, label: text("Gates per system", "Bramy na system"),
    description: text("Average number of stargates in a system.", "Średnia liczba bram w systemie.") },
  coreRadius: { type: "number", def: 0.17, min: 0.08, max: 0.3, advanced: true },
  barLength: { type: "number", def: 1.45, min: 1, max: 2.5, advanced: true },
  coreDensity: { type: "number", def: 1.3, min: 0.5, max: 6, advanced: true },
  diskFalloff: { type: "number", def: 1.8, min: 0.3, max: 5, advanced: true },
  spacingContrast: { type: "number", def: 0.36, min: 0, max: 0.6, advanced: true },
  clumpiness: { type: "number", def: 0.45, min: 0, max: 0.9, advanced: true },
  thickness: { type: "number", def: 0.35, min: 0, max: 2, advanced: true },
  pochvenDepthLy: { type: "number", def: 12, min: 11, max: 100, advanced: true },
  candidates: { type: "integer", def: 16000, min: 6000, max: 60000, advanced: true },
  packingStep: { type: "number", def: 0.96, min: 0.8, max: 0.99, advanced: true },
  maxDegree: { type: "integer", def: 5, min: 4, max: 6, advanced: true },
  bordersSameFaction: { type: "integer", def: 3, min: 1, max: 10, advanced: true },
  bordersOtherFaction: { type: "integer", def: 2, min: 1, max: 10, advanced: true },
  borderSpread: { type: "number", def: 3, min: 0, max: 10, advanced: true },
  tiers: { type: "integer", def: 5, min: 2, max: 10, advanced: true },
  ownFactionBonusLy: { type: "number", def: 4, min: 0, max: 50, advanced: true },
  stationBonusLy: { type: "number", def: 3, min: 0, max: 50, advanced: true },
  securityHigh: { type: "range", def: [0.5, 1], min: 0.5, max: 1, advanced: true },
  securityLow: { type: "range", def: [0.1, 0.4], min: 0.1, max: 0.4, advanced: true },
  securityNull: { type: "range", def: [-0.1, -1], min: -1, max: 0, advanced: true },
  coreFactionIds: { type: "ids", def: [500019], advanced: true },
  empireFactionIds: { type: "ids", def: [500001, 500002, 500003, 500004], advanced: true },
  pirateFactionIds: { type: "ids", def: [500010, 500011, 500012, 500020, 500025], advanced: true },
});

function problemOf(spec, value) {
  if (spec.type === "ids") {
    const ok = Array.isArray(value) && value.length > 0 && value.every((id) => Number.isSafeInteger(id) && id > 0)
      && new Set(value).size === value.length;
    return ok ? null : "must be a list of different faction IDs";
  }
  const inRange = (number) => Number.isFinite(number) && number >= spec.min && number <= spec.max;
  if (spec.type === "range") {
    const ok = Array.isArray(value) && value.length === 2 && value.every(inRange);
    return ok ? null : `must be two numbers from ${spec.min} to ${spec.max}`;
  }
  const whole = spec.type !== "integer" || Number.isSafeInteger(value);
  return whole && inRange(value) ? null
    : `must be a ${spec.type === "integer" ? "whole " : ""}number from ${spec.min} to ${spec.max}`;
}

/** @returns {{ok:true, params:object}|{ok:false, detail:string}} */
function resolveParams(given = {}) {
  const params = {};
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(PARAM_SPEC, key)) return { ok: false, detail: `${key} is not a setting` };
  }
  for (const [key, spec] of Object.entries(PARAM_SPEC)) {
    const value = Object.hasOwn(given, key) ? given[key] : spec.def;
    const problem = problemOf(spec, value);
    if (problem) return { ok: false, detail: `${key} ${problem}` };
    params[key] = Array.isArray(value) ? [...value] : value;
  }
  const all = [...params.coreFactionIds, ...params.empireFactionIds, ...params.pirateFactionIds];
  if (new Set(all).size !== all.length) return { ok: false, detail: "a faction can be in one group only" };
  if (params.coreFactionIds.length !== 1) return { ok: false, detail: "coreFactionIds must have one faction" };
  return { ok: true, params };
}

module.exports = { PARAM_SPEC, resolveParams };
