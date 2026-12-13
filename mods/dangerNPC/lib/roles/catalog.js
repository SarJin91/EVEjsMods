"use strict";

const { ROLE_FITS, ROLES, SIZE_CLASSES, RACES, TANKS, FAMILIES } = require("./data/fits");

const LOADOUT_PREFIX = "dangernpc_";
const HARDWARE_FAMILY = "sdeEntityNpc";
const RACE_IDS = Object.freeze(Object.values(RACES));
const ROLE_SWITCH = Object.freeze({ tackle: "tackle", neut: "neut", logistics: "logistics" });
const REQUIRED_FAMILIES = Object.freeze({
  logistics: Object.freeze([Object.freeze(["remoteArmor", "remoteShield"])]),
  tackle: Object.freeze([Object.freeze(["warpScrambler"]), Object.freeze(["stasisWebifier"])]),
  neut: Object.freeze([Object.freeze(["energyNeutralizer", "energyNosferatu"])]),
});
const DPS_WITH_DRAIN = Object.freeze(["battlecruiser", "battleship"]);

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const npcPresentation = (fit) => isPositiveInt(fit.presentationTypeId) && fit.presentationTypeId !== fit.hullTypeId;
const byFitId = (a, b) => (a.fitId < b.fitId ? -1 : a.fitId > b.fitId ? 1 : 0);

const SORTED_FITS = Object.freeze([...ROLE_FITS].sort(byFitId));
const FIT_BY_ID = new Map(SORTED_FITS.map((entry) => [entry.fitId, entry]));

function listFits(fits = SORTED_FITS) {
  return fits === SORTED_FITS ? SORTED_FITS : Object.freeze([...fits].sort(byFitId));
}

function fitById(fitId, fits = SORTED_FITS) {
  if (fits === SORTED_FITS) return FIT_BY_ID.get(fitId) || null;
  return fits.find((entry) => entry.fitId === fitId) || null;
}

function loadoutIdOf(fitId) {
  return LOADOUT_PREFIX + fitId;
}

function roleEnabled(role, opts) {
  if (role === "dps") return opts.dpsEnabled === true;
  const roles = opts.roles || {};
  const name = ROLE_SWITCH[role];
  return roles[name] !== false;
}

/**
 * Order: exact race, then same tank, then any race; ties by fitId ascending.
 * @param {{role:string, sizeClass:string, race?:number, tank?:"armor"|"shield"}} q
 * @param {{dpsEnabled?:boolean, roles?:object, fits?:Array<object>, ignoreSwitches?:boolean}} [opts]
 */
function fitFor(q, opts = {}) {
  if (!q || typeof q !== "object") return { ok: false, reason: "BAD_INPUT" };
  if (!ROLES.includes(q.role) || !SIZE_CLASSES.includes(q.sizeClass)) return { ok: false, reason: "BAD_INPUT" };
  if (q.race !== undefined && q.race !== null && !Number.isSafeInteger(q.race)) return { ok: false, reason: "BAD_INPUT" };
  if (q.tank !== undefined && q.tank !== null && !TANKS.includes(q.tank)) return { ok: false, reason: "BAD_INPUT" };
  if (opts.ignoreSwitches !== true && !roleEnabled(q.role, opts)) return { ok: false, reason: "ROLE_DISABLED" };
  const candidates = listFits(opts.fits || SORTED_FITS).filter((entry) => entry.role === q.role && entry.sizeClass === q.sizeClass);
  if (candidates.length === 0) return { ok: false, reason: "NO_FIT" };
  const sameRace = candidates.filter((entry) => q.race != null && entry.race === q.race);
  const sameTank = (list) => list.filter((entry) => q.tank != null && entry.tank === q.tank);
  const chosen = (sameRace.length > 0 ? (sameTank(sameRace)[0] || sameRace[0]) : null)
    || sameTank(candidates)[0]
    || candidates[0];
  return { ok: true, fit: chosen, loadoutId: loadoutIdOf(chosen.fitId) };
}

/** @returns {object} npcLoadouts row */
function loadoutRowOf(fit) {
  return Object.freeze({
    loadoutID: loadoutIdOf(fit.fitId),
    name: `Dangerous NPC ${fit.fitId}`,
    description: `Dangerous NPC ${fit.role} fit ${fit.fitId} (${fit.sizeClass}, ${fit.tank}).`,
    modules: Object.freeze(fit.modules.map((m) => Object.freeze({ typeID: m.typeId, flagID: m.flagId, quantity: 1 }))),
    charges: Object.freeze(fit.charges.map((c) => Object.freeze({ typeID: c.typeId, quantityPerModule: c.quantityPerModule }))),
    cargo: Object.freeze([]),
  });
}

const IDENTITY_STRINGS = Object.freeze(["profileId", "label", "behaviorProfileId", "lootTableId", "preferredTargetMode",
  "entityType"]);

function identityValid(identity) {
  if (!identity || typeof identity !== "object") return false;
  for (const key of IDENTITY_STRINGS) {
    if (typeof identity[key] !== "string" || identity[key].trim() === "") return false;
  }
  if (!Number.isSafeInteger(identity.factionId) || identity.factionId < 0) return false;
  if (!isPositiveInt(identity.corporationId)) return false;
  if (!Number.isFinite(identity.securityStatus)) return false;
  if (!Number.isFinite(identity.bounty) || identity.bounty < 0) return false;
  if (!Number.isFinite(identity.spawnDistanceMeters) || identity.spawnDistanceMeters <= 0) return false;
  return true;
}

/** Builds an npcProfiles row for a client-owned identity; the client injects it into its own generated rows. */
function profileRowOf(fit, identity) {
  if (!fit || typeof fit !== "object" || !isPositiveInt(fit.hullTypeId) || typeof fit.fitId !== "string"
    || !npcPresentation(fit)) {
    return { ok: false, reason: "BAD_INPUT" };
  }
  if (!identityValid(identity)) return { ok: false, reason: "BAD_INPUT" };
  return {
    ok: true,
    row: Object.freeze({
      profileID: identity.profileId,
      name: identity.label,
      description: `${identity.label} (Dangerous NPC ${fit.role}, fit ${fit.fitId}).`,
      aliases: Object.freeze([]),
      entityType: identity.entityType,
      shipTypeID: fit.hullTypeId,
      presentationTypeID: fit.presentationTypeId,
      presentationName: identity.label,
      corporationID: identity.corporationId,
      allianceID: 0,
      factionID: identity.factionId,
      behaviorProfileID: identity.behaviorProfileId,
      loadoutID: loadoutIdOf(fit.fitId),
      hardwareFamily: HARDWARE_FAMILY,
      lootTableID: identity.lootTableId,
      shipNameTemplate: identity.label,
      securityStatus: identity.securityStatus,
      bounty: identity.bounty,
      spawnDistanceMeters: identity.spawnDistanceMeters,
      preferredTargetMode: identity.preferredTargetMode,
    }),
  };
}

function shapeProblem(entry) {
  if (!entry || typeof entry !== "object") return "fit is not an object";
  const id = entry.fitId;
  if (typeof id !== "string" || id === "") return "fit without fitId";
  if (!ROLES.includes(entry.role)) return `${id}: unknown role ${entry.role}`;
  if (!SIZE_CLASSES.includes(entry.sizeClass)) return `${id}: unknown sizeClass ${entry.sizeClass}`;
  if (!RACE_IDS.includes(entry.race)) return `${id}: unknown race ${entry.race}`;
  if (!TANKS.includes(entry.tank)) return `${id}: unknown tank ${entry.tank}`;
  if (!isPositiveInt(entry.hullTypeId)) return `${id}: bad hullTypeId`;
  if (!npcPresentation(entry)) return `${id}: bad presentationTypeId`;
  if (!Array.isArray(entry.modules) || entry.modules.length === 0) return `${id}: no modules`;
  const flags = new Set();
  for (const module of entry.modules) {
    if (!module || !isPositiveInt(module.typeId) || !isPositiveInt(module.flagId)) return `${id}: bad module`;
    if (!FAMILIES.includes(module.family)) return `${id}: unknown family ${module.family}`;
    if (flags.has(module.flagId)) return `${id}: duplicate flagId ${module.flagId}`;
    flags.add(module.flagId);
  }
  for (const charge of entry.charges || []) {
    if (!charge || !isPositiveInt(charge.typeId) || !isPositiveInt(charge.quantityPerModule)) return `${id}: bad charge`;
  }
  if (!entry.figures || typeof entry.figures !== "object") return `${id}: no figures`;
  const families = new Set(entry.modules.map((module) => module.family));
  for (const anyOf of REQUIRED_FAMILIES[entry.role] || []) {
    if (!anyOf.some((family) => families.has(family))) return `${id}: role ${entry.role} needs ${anyOf.join("|")}`;
  }
  if (entry.role === "dps" && DPS_WITH_DRAIN.includes(entry.sizeClass)
    && !families.has("energyNeutralizer") && !families.has("energyNosferatu")) {
    return `${id}: dps ${entry.sizeClass} needs energyNeutralizer|energyNosferatu`;
  }
  return null;
}

function coverageProblem(fits) {
  const has = (predicate) => fits.some(predicate);
  const logi = fits.filter((entry) => entry.role === "logistics" && entry.sizeClass === "cruiser");
  for (const race of RACE_IDS) {
    if (!logi.some((entry) => entry.race === race)) return `no logistics cruiser for race ${race}`;
    if (!has((entry) => entry.role === "tackle" && entry.sizeClass === "frigate" && entry.race === race)) {
      return `no tackle frigate for race ${race}`;
    }
  }
  for (const tank of TANKS) {
    const races = new Set(logi.filter((entry) => entry.tank === tank).map((entry) => entry.race));
    if (races.size < 2) return `fewer than 2 ${tank} logistics cruisers`;
  }
  for (const sizeClass of ["frigate", "cruiser"]) {
    if (!has((entry) => entry.role === "neut" && entry.sizeClass === sizeClass)) return `no neut ${sizeClass}`;
  }
  for (const sizeClass of SIZE_CLASSES) {
    if (!has((entry) => entry.role === "dps" && entry.sizeClass === sizeClass)) return `no dps ${sizeClass}`;
  }
  return null;
}

/** @returns {{ok:true}|{ok:false, reason:"CATALOG_INVALID", detail:string}} */
function validateCatalog(fits) {
  if (!Array.isArray(fits)) return { ok: false, reason: "CATALOG_INVALID", detail: "fits is not an array" };
  const seen = new Set();
  for (const entry of fits) {
    const problem = shapeProblem(entry);
    if (problem) return { ok: false, reason: "CATALOG_INVALID", detail: problem };
    if (seen.has(entry.fitId)) return { ok: false, reason: "CATALOG_INVALID", detail: `duplicate fitId ${entry.fitId}` };
    seen.add(entry.fitId);
  }
  const coverage = coverageProblem(fits);
  if (coverage) return { ok: false, reason: "CATALOG_INVALID", detail: coverage };
  return { ok: true };
}

module.exports = {
  LOADOUT_PREFIX, HARDWARE_FAMILY, ROLE_FITS, ROLES,
  fitFor, fitById, listFits, loadoutIdOf, loadoutRowOf, profileRowOf, validateCatalog,
};
