"use strict";

const crypto = require("node:crypto");

const CATALOG_VERSION = 1;
const INVALID = "REAL_FIT_CATALOG_INVALID";
const FIT_KEY_RE = /^(\d+)-[0-9a-f]{10}$/;
const SLOT_FLAG_RANGES = Object.freeze([[11, 34], [92, 99]]);
const MAX_SIZE_CLASS = 3;
const MAX_TIER = 3;
const MAX_PROP = 2;
const EMPTY = Object.freeze([]);

const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;
const fail = (detail) => ({ ok: false, reason: INVALID, detail });

function loadDefaultData() {
  try {
    return { ok: true, data: require("./data/fitCatalog") };
  } catch (err) {
    return fail(`catalog data file unreadable: ${err && err.message}`);
  }
}

function pairs(list, check) {
  if (!Array.isArray(list) || list.length % 2 !== 0) return null;
  const out = [];
  for (let i = 0; i < list.length; i += 2) {
    const a = list[i];
    const b = list[i + 1];
    if (!isPositiveInt(a) || !isPositiveInt(b) || (check && !check(a, b))) return null;
    out.push([a, b]);
  }
  return out;
}

const isSlotFlag = (flagId) => SLOT_FLAG_RANGES.some(([from, to]) => flagId >= from && flagId <= to);

function buildHull(typeId, row) {
  if (!Array.isArray(row) || row.length !== 5) return null;
  const [name, raceId, factionId, hullGroup, sizeClass] = row;
  if (typeof name !== "string" || typeof hullGroup !== "string" || hullGroup === "") return null;
  if (!Number.isSafeInteger(raceId) || raceId < 0 || !Number.isSafeInteger(factionId) || factionId < 0) return null;
  if (!Number.isSafeInteger(sizeClass) || sizeClass < 1 || sizeClass > MAX_SIZE_CLASS) return null;
  return Object.freeze({ typeId, name, raceId, factionId, hullGroup, sizeClass });
}

function buildFit(row, hulls) {
  if (!Array.isArray(row) || row.length !== 7) return { error: "fit row is not a 7 element array" };
  const [fitKey, shipTypeId, tier, prop, moduleList, chargeList, cargoList] = row;
  const keyMatch = typeof fitKey === "string" ? FIT_KEY_RE.exec(fitKey) : null;
  if (!keyMatch || Number(keyMatch[1]) !== shipTypeId) return { error: `fitKey ${fitKey} does not match its ship` };
  const hull = hulls.get(shipTypeId);
  if (!hull) return { error: `fit ${fitKey}: ship ${shipTypeId} missing in HULLS` };
  if (!Number.isSafeInteger(tier) || tier < 1 || tier > MAX_TIER) return { error: `fit ${fitKey}: tier ${tier}` };
  if (!Number.isSafeInteger(prop) || prop < 0 || prop > MAX_PROP) return { error: `fit ${fitKey}: prop ${prop}` };
  const modules = pairs(moduleList, (_typeId, flagId) => isSlotFlag(flagId));
  const charges = pairs(chargeList);
  const cargo = pairs(cargoList);
  if (!modules || !charges || !cargo) return { error: `fit ${fitKey}: malformed modules, charges or cargo` };
  return {
    fit: Object.freeze({
      fitKey, shipTypeId, hullGroup: hull.hullGroup, raceId: hull.raceId, factionId: hull.factionId,
      sizeClass: hull.sizeClass, tier, prop,
      modules: Object.freeze(modules.map(([typeId, flagId]) => Object.freeze({ typeId, flagId }))),
      charges: Object.freeze(charges.map(([typeId, cap]) => Object.freeze({ typeId, cap }))),
      cargo: Object.freeze(cargo.map(([typeId, qty]) => Object.freeze({ typeId, qty }))),
    }),
  };
}

/**
 * @param {object} [data] default require("./data/fitCatalog")
 * @returns {{ok:true, catalog:{header:object, get(fitKey:string):object|null, list(hullGroup:string):object[],
 *   hullGroups():string[], hull(typeId:number):object|null, metaOf(typeId:number):number, size:number,
 *   fingerprint():string}}
 *   | {ok:false, reason:"REAL_FIT_CATALOG_INVALID", detail:string}}
 */
function createFitCatalog(data) {
  let source = data;
  if (source === undefined) {
    const loaded = loadDefaultData();
    if (!loaded.ok) return loaded;
    source = loaded.data;
  }
  if (!source || typeof source !== "object") return fail("catalog data is not an object");
  const { HEADER, HULLS, META, FITS } = source;
  if (!HEADER || HEADER.catalogVersion !== CATALOG_VERSION) return fail("catalogVersion is not 1");
  if (!HULLS || typeof HULLS !== "object" || !META || typeof META !== "object" || !Array.isArray(FITS)) {
    return fail("HULLS, META or FITS missing");
  }
  const hulls = new Map();
  for (const [key, row] of Object.entries(HULLS)) {
    const typeId = Number(key);
    const hull = isPositiveInt(typeId) ? buildHull(typeId, row) : null;
    if (!hull) return fail(`hull ${key} malformed`);
    hulls.set(typeId, hull);
  }
  const meta = new Map();
  for (const [key, value] of Object.entries(META)) {
    if (!isPositiveInt(Number(key)) || !isPositiveInt(value)) return fail(`meta ${key} malformed`);
    meta.set(Number(key), value);
  }
  const byKey = new Map();
  const byHullGroup = new Map();
  for (const row of FITS) {
    const built = buildFit(row, hulls);
    if (built.error) return fail(built.error);
    const fit = built.fit;
    if (byKey.has(fit.fitKey)) return fail(`fitKey ${fit.fitKey} duplicated`);
    byKey.set(fit.fitKey, fit);
    if (!byHullGroup.has(fit.hullGroup)) byHullGroup.set(fit.hullGroup, []);
    byHullGroup.get(fit.hullGroup).push(fit);
  }
  for (const [group, list] of byHullGroup) byHullGroup.set(group, Object.freeze(list));
  let fingerprint = null;
  const catalog = Object.freeze({
    fingerprint: () => {
      if (fingerprint === null) fingerprint = crypto.createHash("sha256").update(JSON.stringify(FITS)).digest("hex");
      return fingerprint;
    },
    header: HEADER,
    size: byKey.size,
    get: (fitKey) => byKey.get(fitKey) || null,
    list: (hullGroup) => byHullGroup.get(hullGroup) || EMPTY,
    hullGroups: () => [...byHullGroup.keys()].sort(),
    hull: (typeId) => hulls.get(typeId) || null,
    metaOf: (typeId) => meta.get(typeId) || 0,
  });
  return { ok: true, catalog };
}

module.exports = { createFitCatalog, REAL_FIT_CATALOG_INVALID: INVALID };
