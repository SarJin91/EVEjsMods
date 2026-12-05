"use strict";

const PREFIX = "lne_fit_";

/**
 * @param {*} loadoutId
 * @returns {{ok:true, fitKey:string} | {ok:false, reason:"NOT_REAL_FIT"}}
 */
function fitKeyOfLoadout(loadoutId) {
  if (typeof loadoutId !== "string" || !loadoutId.startsWith(PREFIX) || loadoutId.length === PREFIX.length) {
    return { ok: false, reason: "NOT_REAL_FIT" };
  }
  return { ok: true, fitKey: loadoutId.slice(PREFIX.length) };
}

/**
 * @param {{reference:{get(fitKey:string):object|null}, buildRecord:(typeId:number)=>object|null}} deps
 * @returns {{mapFor(fitKey:string): {ok:true, skillMap:Map<number,object>}
 *   | {ok:false, reason:"NO_REFERENCE"|"SKILL_TYPE_MISSING"}, stats():object}}
 */
function createSkillMaps(deps) {
  const reference = deps && deps.reference;
  const buildRecord = deps && deps.buildRecord;
  const bySet = new Map();
  const counters = { built: 0, hits: 0, noReference: 0, missingType: 0 };

  function buildSet(skills) {
    const map = new Map();
    for (const typeId of skills) {
      const record = buildRecord(typeId);
      if (!record || typeof record !== "object") return null;
      map.set(typeId, record);
    }
    return map;
  }

  function mapFor(fitKey) {
    const ref = reference && typeof reference.get === "function" ? reference.get(fitKey) : null;
    if (!ref || !Array.isArray(ref.skills) || typeof buildRecord !== "function") {
      counters.noReference += 1;
      return { ok: false, reason: "NO_REFERENCE" };
    }
    if (bySet.has(ref.skillSetIndex)) {
      const cached = bySet.get(ref.skillSetIndex);
      if (cached === null) {
        counters.missingType += 1;
        return { ok: false, reason: "SKILL_TYPE_MISSING" };
      }
      counters.hits += 1;
      return { ok: true, skillMap: cached };
    }
    const map = buildSet(ref.skills);
    bySet.set(ref.skillSetIndex, map);
    if (map === null) {
      counters.missingType += 1;
      return { ok: false, reason: "SKILL_TYPE_MISSING" };
    }
    counters.built += 1;
    return { ok: true, skillMap: map };
  }

  return { mapFor, stats: () => ({ ...counters, sets: bySet.size }) };
}

module.exports = { PREFIX, fitKeyOfLoadout, createSkillMaps };
