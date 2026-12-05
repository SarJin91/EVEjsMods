"use strict";

const REFERENCE_VERSION = 1;
const FIELD_COUNT = 13;
const CENTS = 100;
const PERMILLE = 1000;
const INVALID = "REAL_FIT_REFERENCE_INVALID";
const STALE = "REAL_FIT_REFERENCE_STALE";

const F = Object.freeze({ dpsEm: 0, dpsTh: 1, dpsKi: 2, dpsEx: 3, alpha: 4, skillSet: 5, hpShield: 6, hpArmor: 7,
  hpHull: 8, resShield: 9, resArmor: 10, resHull: 11, flags: 12 });

const fail = (reason, detail) => ({ ok: false, reason, detail });
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function loadDefaultData() {
  try {
    return { ok: true, data: require("./data/fitReference") };
  } catch (err) {
    return fail(INVALID, `reference data file unreadable: ${err && err.message}`);
  }
}

function validSkillSet(set) {
  if (!Array.isArray(set) || set.length === 0) return false;
  for (let i = 0; i < set.length; i += 1) {
    if (!Number.isSafeInteger(set[i]) || set[i] <= 0) return false;
    if (i > 0 && set[i] <= set[i - 1]) return false;
  }
  return true;
}

function view(row, skillSets) {
  const dps = Object.freeze({ em: row[F.dpsEm] / CENTS, thermal: row[F.dpsTh] / CENTS, kinetic: row[F.dpsKi] / CENTS,
    explosive: row[F.dpsEx] / CENTS,
    total: (row[F.dpsEm] + row[F.dpsTh] + row[F.dpsKi] + row[F.dpsEx]) / CENTS });
  return Object.freeze({
    dps,
    alpha: row[F.alpha] / CENTS,
    skills: skillSets[row[F.skillSet]],
    skillSetIndex: row[F.skillSet],
    hp: Object.freeze({ shield: row[F.hpShield], armor: row[F.hpArmor], hull: row[F.hpHull] }),
    res: Object.freeze({ shield: row[F.resShield], armor: row[F.resArmor], hull: row[F.resHull] }),
    flags: row[F.flags],
  });
}

/**
 * @param {{catalog:{get(fitKey:string):object|null, fingerprint():string}, data?:object}} input
 *   data default require("./data/fitReference")
 * @returns {{ok:true, reference:{header:object, size:number, get(fitKey:string):object|null}}
 *   | {ok:false, reason:"REAL_FIT_REFERENCE_INVALID"|"REAL_FIT_REFERENCE_STALE", detail:string}}
 */
function createFitReference(input) {
  const catalog = input && input.catalog;
  if (!catalog || typeof catalog.get !== "function" || typeof catalog.fingerprint !== "function") {
    return fail(INVALID, "catalog accessor missing");
  }
  let source = input.data;
  if (source === undefined) {
    const loaded = loadDefaultData();
    if (!loaded.ok) return loaded;
    source = loaded.data;
  }
  if (!source || typeof source !== "object") return fail(INVALID, "reference data is not an object");
  const { HEADER, SKILL_SETS, REFS } = source;
  if (!HEADER || HEADER.referenceVersion !== REFERENCE_VERSION) return fail(INVALID, "referenceVersion is not 1");
  if (!Array.isArray(SKILL_SETS) || !REFS || typeof REFS !== "object") {
    return fail(INVALID, "SKILL_SETS or REFS missing");
  }
  if (HEADER.catalogFingerprint !== catalog.fingerprint()) {
    return fail(STALE, "catalogFingerprint does not match the loaded fit catalog");
  }
  for (let i = 0; i < SKILL_SETS.length; i += 1) {
    if (!validSkillSet(SKILL_SETS[i])) return fail(INVALID, `skill set ${i} empty, unsorted or malformed`);
  }
  const frozenSets = SKILL_SETS.map((set) => Object.freeze([...set]));
  const byKey = new Map();
  for (const [fitKey, row] of Object.entries(REFS)) {
    if (!catalog.get(fitKey)) return fail(INVALID, `fit ${fitKey} missing in the fit catalog`);
    if (!Array.isArray(row) || row.length !== FIELD_COUNT || !row.every(isCount)) {
      return fail(INVALID, `fit ${fitKey}: row is not ${FIELD_COUNT} non-negative integers`);
    }
    if (row[F.skillSet] >= frozenSets.length) return fail(INVALID, `fit ${fitKey}: skill set index out of range`);
    byKey.set(fitKey, view(row, frozenSets));
  }
  const reference = Object.freeze({
    header: HEADER,
    size: byKey.size,
    get: (fitKey) => byKey.get(fitKey) || null,
  });
  return { ok: true, reference };
}

/**
 * @param {number} measured
 * @param {number} expected
 * @param {number} tolerancePermille
 * @returns {{ok:boolean, ratioPermille:number}}
 */
function withinTolerance(measured, expected, tolerancePermille) {
  if (![measured, expected, tolerancePermille].every(Number.isFinite)) return { ok: false, ratioPermille: 0 };
  if (expected === 0) return { ok: measured === 0, ratioPermille: measured === 0 ? PERMILLE : 0 };
  return {
    ok: Math.abs(measured - expected) <= (Math.abs(expected) * tolerancePermille) / PERMILLE,
    ratioPermille: Math.round((measured / expected) * PERMILLE),
  };
}

module.exports = {
  FIELD_INDEX: F,
  REAL_FIT_REFERENCE_INVALID: INVALID,
  REAL_FIT_REFERENCE_STALE: STALE,
  REFERENCE_VERSION,
  createFitReference,
  withinTolerance,
};
