"use strict";

const { createRng, deriveSeed } = require("../util/rng");

const BANDS = Object.freeze(["highsec", "lowsec", "nullsec", "wormhole"]);
const SIZE_CLASSES = 3;
const PERMILLE = 1000;
const RNG_STREAM = "realFits";

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * @param {string} value comma list of non-negative integers, one per size class (small, medium, large)
 * @returns {number[]|null}
 */
function parseDpsBySize(value) {
  if (typeof value !== "string") return null;
  const parts = value.split(",").map((p) => p.trim());
  if (parts.length !== SIZE_CLASSES || !parts.every((p) => /^\d+$/.test(p))) return null;
  const out = parts.map(Number);
  return out.every(isCount) ? out : null;
}

/**
 * @param {string} value comma list of hull groups, empty = none
 * @returns {string[]|null}
 */
function parseHullGroups(value) {
  if (typeof value !== "string") return null;
  if (value.trim() === "") return [];
  const parts = value.split(",").map((p) => p.trim());
  if (!parts.every((p) => /^[a-z_]+$/.test(p)) || new Set(parts).size !== parts.length) return null;
  return parts;
}

/**
 * @param {object} raw config `realFits.band`
 * @returns {{ok:true, bands:object}|{ok:false, reason:"INVALID_INPUT", detail:string}}
 */
function parseBands(raw) {
  if (!isObject(raw)) return { ok: false, reason: "INVALID_INPUT", detail: "band settings missing" };
  const bands = {};
  for (const band of BANDS) {
    const b = raw[band];
    if (!isObject(b)) return { ok: false, reason: "INVALID_INPUT", detail: `band ${band} missing` };
    const hullGroups = parseHullGroups(b.hullGroups);
    const maxDpsBySize = parseDpsBySize(b.maxDpsBySize);
    if (hullGroups === null || maxDpsBySize === null || !isPositiveInt(b.maxTier)
      || !isCount(b.factionHullPermille) || b.factionHullPermille > PERMILLE) {
      return { ok: false, reason: "INVALID_INPUT", detail: `band ${band} malformed` };
    }
    bands[band] = Object.freeze({ hullGroups: Object.freeze(hullGroups), maxTier: b.maxTier,
      factionHullPermille: b.factionHullPermille, maxDpsBySize: Object.freeze(maxDpsBySize) });
  }
  return { ok: true, bands: Object.freeze(bands) };
}

function validQuery(q) {
  return isObject(q) && isPositiveInt(q.factionId) && typeof q.hullGroup === "string" && q.hullGroup !== ""
    && (q.typeId === undefined || q.typeId === null || isPositiveInt(q.typeId))
    && typeof q.band === "string" && typeof q.seedKey === "string" && q.seedKey !== ""
    && Number.isInteger(q.worldSeed);
}

function pickWeighted(rng, entries) {
  const total = entries.reduce((sum, e) => sum + e.weight, 0);
  if (total <= 0) return entries[Math.floor(rng.nextFloat() * entries.length)];
  let roll = rng.nextFloat() * total;
  for (const e of entries) {
    roll -= e.weight;
    if (roll < 0) return e;
  }
  return entries[entries.length - 1];
}

/**
 * @param {{index:Map<string,string[]>, catalog:{get(fitKey:string):object|null}, doctrines:object,
 *   bands:object, reference?:{get(fitKey:string):object|null}|null}} deps
 * @returns {(q:{factionId:number, hullGroup:string, typeId?:number|null, band:string, seedKey:string,
 *   worldSeed:number}) => {ok:true, profileId:string, fitKey:string, prop:number, sizeClass:number}
 *   | {ok:false, reason:"NO_FIT"|"BAND_EXCLUDED"|"INVALID_INPUT"}}
 */
function createFitSelector(deps) {
  const { index, catalog, doctrines, bands } = deps || {};
  const reference = deps && deps.reference && typeof deps.reference.get === "function" ? deps.reference : null;
  const ready = index instanceof Map && Boolean(catalog) && typeof catalog.get === "function"
    && isObject(doctrines) && typeof doctrines.PROFILE_PREFIX === "string" && isObject(doctrines.FACTIONS)
    && isObject(bands);

  const underDpsLimit = (fit, band) => {
    const limit = band.maxDpsBySize[fit.sizeClass - 1];
    if (!(limit > 0) || reference === null) return true;
    const ref = reference.get(fit.fitKey);
    return Boolean(ref) && ref.dps.total <= limit;
  };

  return function selectFit(q) {
    if (!ready || !validQuery(q) || !hasOwn(bands, q.band)) return { ok: false, reason: "INVALID_INPUT" };
    const band = bands[q.band];
    if (!band.hullGroups.includes(q.hullGroup)) return { ok: false, reason: "BAND_EXCLUDED" };
    const ids = index.get(`${q.factionId}:${q.hullGroup}`);
    if (!Array.isArray(ids) || ids.length === 0) return { ok: false, reason: "NO_FIT" };
    const prefix = `${doctrines.PROFILE_PREFIX}${q.factionId}_`;
    const all = [];
    for (const profileId of ids) {
      if (typeof profileId !== "string" || !profileId.startsWith(prefix)) continue;
      const fit = catalog.get(profileId.slice(prefix.length));
      if (fit) all.push({ profileId, fit });
    }
    if (all.length === 0) return { ok: false, reason: "NO_FIT" };
    let candidates = all.filter((c) => c.fit.tier <= band.maxTier && underDpsLimit(c.fit, band));
    if (band.factionHullPermille === 0) candidates = candidates.filter((c) => c.fit.factionId !== q.factionId);
    if (candidates.length === 0) return { ok: false, reason: "BAND_EXCLUDED" };
    if (isPositiveInt(q.typeId)) {
      const sameHull = candidates.filter((c) => c.fit.shipTypeId === q.typeId);
      if (sameHull.length > 0) candidates = sameHull;
    }
    const rng = createRng(deriveSeed(q.worldSeed, RNG_STREAM, q.seedKey));
    const factional = candidates.filter((c) => c.fit.factionId === q.factionId);
    const others = candidates.filter((c) => c.fit.factionId !== q.factionId);
    let pool;
    if (factional.length === 0) pool = others;
    else if (others.length === 0) pool = factional;
    else pool = rng.nextFloat() * PERMILLE < band.factionHullPermille ? factional : others;
    let chosen;
    if (pool === factional) {
      chosen = pool[Math.floor(rng.nextFloat() * pool.length)];
    } else {
      const faction = hasOwn(doctrines.FACTIONS, String(q.factionId)) ? doctrines.FACTIONS[String(q.factionId)] : null;
      const races = faction && isObject(faction.races) ? faction.races : {};
      const byRace = new Map();
      for (const c of pool) {
        if (!byRace.has(c.fit.raceId)) byRace.set(c.fit.raceId, []);
        byRace.get(c.fit.raceId).push(c);
      }
      const entries = [...byRace.keys()].sort((a, b) => a - b).map((raceId) => ({ raceId,
        weight: hasOwn(races, String(raceId)) && isCount(races[String(raceId)]) ? races[String(raceId)] : 0 }));
      const race = pickWeighted(rng, entries);
      const list = byRace.get(race.raceId);
      chosen = list[Math.floor(rng.nextFloat() * list.length)];
    }
    return { ok: true, profileId: chosen.profileId, fitKey: chosen.fit.fitKey, prop: chosen.fit.prop,
      sizeClass: chosen.fit.sizeClass };
  };
}

module.exports = { BANDS, createFitSelector, parseBands, parseDpsBySize, parseHullGroups };
