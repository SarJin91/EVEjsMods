"use strict";

const { FIELD_INDEX, REFERENCE_VERSION } = require("../../lib/realFits/reference");
const { SKILL_LEVEL } = require("./reference");

const METHOD = "allv-v1";
const CENTS = 100;
const REJECT_REASONS = Object.freeze(["REF_AMBIGUOUS_CHARGE", "REF_GRAPH_ERROR", "REF_NO_SKILLS", "REF_NO_WEAPON",
  "REF_SKILL_SUBSET_MISMATCH"]);
const FIELDS = Object.freeze(Object.keys(FIELD_INDEX).sort((a, b) => FIELD_INDEX[a] - FIELD_INDEX[b]));

const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @param {{fitKeys:string[], results:Map<string,{ok:boolean, reason?:string, ref?:object}>, sdeBuild:number,
 *   evejsVersion:string, graphSha256:string, catalogFingerprint:string}} input
 * @returns {{HEADER:object, SKILL_SETS:number[][], REFS:Record<string,number[]>}}
 */
function buildReferenceData({ fitKeys, results, sdeBuild, evejsVersion, graphSha256, catalogFingerprint }) {
  const rejected = Object.fromEntries(REJECT_REASONS.map((reason) => [reason, 0]));
  const skillSets = [];
  const setIndex = new Map();
  const refs = {};
  for (const fitKey of [...fitKeys].sort(byKey)) {
    const result = results.get(fitKey);
    if (!result || !result.ok) {
      const reason = result ? result.reason : "REF_GRAPH_ERROR";
      rejected[reason] = (rejected[reason] || 0) + 1;
      continue;
    }
    const ref = result.ref;
    const setKey = ref.skills.join(",");
    if (!setIndex.has(setKey)) {
      setIndex.set(setKey, skillSets.length);
      skillSets.push([...ref.skills]);
    }
    const row = new Array(FIELDS.length).fill(0);
    ref.dps.forEach((v, t) => { row[FIELD_INDEX.dpsEm + t] = Math.round(v * CENTS); });
    row[FIELD_INDEX.alpha] = Math.round(ref.alpha * CENTS);
    row[FIELD_INDEX.skillSet] = setIndex.get(setKey);
    ref.hp.forEach((v, l) => { row[FIELD_INDEX.hpShield + l] = Math.round(v); });
    ref.res.forEach((v, l) => { row[FIELD_INDEX.resShield + l] = v; });
    row[FIELD_INDEX.flags] = ref.flags;
    refs[fitKey] = row;
  }
  const sortedRejected = Object.fromEntries(Object.keys(rejected).sort(byKey).map((k) => [k, rejected[k]]));
  const HEADER = {
    referenceVersion: REFERENCE_VERSION,
    method: METHOD,
    sdeBuild,
    evejsVersion,
    graphSha256,
    catalogFingerprint,
    skillLevel: SKILL_LEVEL,
    counts: { fits: fitKeys.length, refs: Object.keys(refs).length, skillSets: skillSets.length },
    rejected: sortedRejected,
    fields: [...FIELDS],
  };
  return { HEADER, SKILL_SETS: skillSets, REFS: refs };
}

function serializeReference({ HEADER, SKILL_SETS, REFS }) {
  const out = [];
  out.push("\"use strict\";");
  out.push("");
  out.push("function deepFreeze(value) {");
  out.push("  if (value && typeof value === \"object\" && !Object.isFrozen(value)) {");
  out.push("    for (const key of Object.keys(value)) deepFreeze(value[key]);");
  out.push("    Object.freeze(value);");
  out.push("  }");
  out.push("  return value;");
  out.push("}");
  out.push("");
  out.push(`const HEADER = ${JSON.stringify(HEADER, null, 2)};`);
  out.push("");
  out.push("const SKILL_SETS = [");
  for (const set of SKILL_SETS) out.push(`${JSON.stringify(set)},`);
  out.push("];");
  out.push("");
  out.push("const REFS = {");
  for (const key of Object.keys(REFS).sort(byKey)) out.push(`${JSON.stringify(key)}:${JSON.stringify(REFS[key])},`);
  out.push("};");
  out.push("");
  out.push("module.exports = deepFreeze({ HEADER, SKILL_SETS, REFS });");
  out.push("");
  return out.join("\n");
}

module.exports = { METHOD, REJECT_REASONS, buildReferenceData, serializeReference };
