"use strict";

const { fingerprint } = require("../../lib/util/fingerprint");
const { FIT_STRENGTH_METHOD } = require("./strengthMethod");

const OVERLAY_VERSION = 1;
const PERMILLE = 1000;
const SCALE_DIGITS = 6;
const LAYERS = Object.freeze(["shield", "armor", "hull"]);

const fail = (reason, detail) => ({ ok: false, reason, detail });
const round = (value, digits) => Number(value.toFixed(digits));
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function checkInputs(inputs, method) {
  if (!isObject(inputs)) return "inputs missing";
  const { fitCatalog, reference, base, referenceData } = inputs;
  if (!fitCatalog || typeof fitCatalog.list !== "function" || typeof fitCatalog.fingerprint !== "function") {
    return "fit catalog accessor missing";
  }
  if (!reference || typeof reference.get !== "function") return "fit reference accessor missing";
  if (!isObject(base) || !isObject(base.HEADER) || !isObject(base.TYPES)) return "strength catalog needs HEADER, TYPES";
  if (typeof base.HEADER.sourceHash !== "string") return "strength catalog HEADER.sourceHash missing";
  if (base.HEADER.methodVersion !== method.baseMethodVersion) {
    return `strength catalog method ${base.HEADER.methodVersion}, expected ${method.baseMethodVersion}`;
  }
  if (!isObject(referenceData) || !isObject(referenceData.HEADER) || !isObject(referenceData.REFS)) {
    return "fit reference data needs HEADER, REFS";
  }
  if (!Number.isSafeInteger(method.minFits) || method.minFits < 1) return `minFits ${method.minFits} below 1`;
  if (!isCount(method.dpsFloorPermille)) return `dpsFloorPermille ${method.dpsFloorPermille} not a count`;
  if (!Array.isArray(method.fields) || !isObject(method.roundDigits)
    || !method.fields.every((field) => isCount(method.roundDigits[field]))) {
    return "method fields or roundDigits malformed";
  }
  return null;
}

function fitValues(ref) {
  let ehp = 0;
  for (const layer of LAYERS) {
    if (!(ref.res[layer] > 0)) return null;
    ehp += (ref.hp[layer] * PERMILLE) / ref.res[layer];
  }
  return { dps: ref.dps.total, alpha: ref.alpha, ehp };
}

function collectRaw(inputs, method, counts) {
  const { fitCatalog, reference, base } = inputs;
  const raw = new Map();
  const typeIds = Object.keys(base.TYPES).map(Number).sort((a, b) => a - b);
  for (const typeId of typeIds) {
    const row = base.TYPES[String(typeId)];
    const values = [];
    for (const fit of fitCatalog.list(row.hullGroup)) {
      if (fit.shipTypeId !== typeId) continue;
      const ref = reference.get(fit.fitKey);
      if (!ref) {
        counts.fitsNoReference += 1;
        continue;
      }
      const value = fitValues(ref);
      if (!value) {
        counts.fitsInvalid += 1;
        continue;
      }
      values.push(value);
    }
    if (values.length === 0) continue;
    if (values.length < method.minFits) {
      counts.typesBelowMinFits += 1;
      continue;
    }
    const medians = { fits: values.length };
    for (const field of method.fields) medians[field] = median(values.map((value) => value[field]));
    raw.set(typeId, medians);
  }
  return raw;
}

function scalesOf(raw, base, method) {
  if (raw.size === 0) return { scale: null };
  const scale = {};
  for (const field of method.fields) {
    const numerator = median([...raw.keys()].map((typeId) => base.TYPES[String(typeId)][field]));
    const denominator = median([...raw.values()].map((value) => value[field]));
    if (!(denominator > 0)) return { error: `median ${field} of the fits is ${denominator}` };
    scale[field] = round(numerator / denominator, SCALE_DIGITS);
  }
  return { scale };
}

const medianFields = (rows) => ({ dps: median(rows.map((r) => r.dps)), alpha: median(rows.map((r) => r.alpha)),
  ehp: median(rows.map((r) => r.ehp)) });

function summarize(types, base) {
  const byHullGroup = {};
  const groups = new Map();
  for (const row of Object.values(types)) {
    if (!groups.has(row.hullGroup)) groups.set(row.hullGroup, []);
    groups.get(row.hullGroup).push(row);
  }
  for (const name of [...groups.keys()].sort()) {
    const rows = groups.get(name);
    const v2 = rows.map((row) => base.TYPES[String(row.typeId)]);
    byHullGroup[name] = {
      types: rows.length,
      fits: rows.reduce((sum, row) => sum + row.fits, 0),
      v2: medianFields(v2),
      fits1: medianFields(rows),
    };
  }
  const dpsChange = Object.values(types).filter((row) => row.dpsFromFits === 1)
    .map((row) => ({ typeId: row.typeId, hullGroup: row.hullGroup, v2: base.TYPES[String(row.typeId)].dps,
      fits: row.dps }));
  return { byHullGroup, dpsChange };
}

/**
 * @param {{fitCatalog:object, reference:object, base:{HEADER:object, TYPES:object},
 *   referenceData:{HEADER:object, REFS:object}}} inputs
 * @param {object} [method] default FIT_STRENGTH_METHOD
 * @returns {{ok:true, data:{HEADER:object, TYPES:object}, summary:{byHullGroup:object, dpsChange:object[]}}
 *   | {ok:false, reason:"FIT_STRENGTH_SCALE_ZERO"|"FIT_STRENGTH_ROW_INVALID"|"FIT_STRENGTH_INPUT_INVALID",
 *     detail:string}}
 */
function buildFitStrength(inputs, method = FIT_STRENGTH_METHOD) {
  const inputError = checkInputs(inputs, method);
  if (inputError) return fail("FIT_STRENGTH_INPUT_INVALID", inputError);
  const { fitCatalog, base, referenceData } = inputs;
  const counts = { types: 0, fits: 0, fitsNoReference: 0, fitsInvalid: 0, typesBelowMinFits: 0, dpsKeptV2: 0 };
  const raw = collectRaw(inputs, method, counts);
  const scaled = scalesOf(raw, base, method);
  if (scaled.error) return fail("FIT_STRENGTH_SCALE_ZERO", scaled.error);
  const { scale } = scaled;
  const digits = method.roundDigits;

  const types = {};
  for (const [typeId, medians] of raw) {
    const v2 = base.TYPES[String(typeId)];
    const row = { typeId, hullGroup: v2.hullGroup, fits: medians.fits, dpsFromFits: 1 };
    for (const field of method.fields) row[field] = round(medians[field] * scale[field], digits[field]);
    if (v2.dps !== 0 && row.dps * PERMILLE < method.dpsFloorPermille * v2.dps) {
      row.dps = v2.dps;
      row.alpha = v2.alpha;
      row.dpsFromFits = 0;
      counts.dpsKeptV2 += 1;
    }
    if (!(Number.isFinite(row.ehp) && row.ehp > 0)) {
      return fail("FIT_STRENGTH_ROW_INVALID", `type ${typeId} ehp ${row.ehp}`);
    }
    for (const field of ["dps", "alpha"]) {
      if (!(Number.isFinite(row[field]) && row[field] >= 0)) {
        return fail("FIT_STRENGTH_ROW_INVALID", `type ${typeId} ${field} ${row[field]}`);
      }
    }
    types[String(typeId)] = row;
    counts.types += 1;
    counts.fits += medians.fits;
  }

  const catalogFingerprint = fitCatalog.fingerprint();
  const refHeader = referenceData.HEADER;
  const HEADER = {
    overlayVersion: OVERLAY_VERSION,
    methodVersion: method.methodVersion,
    baseMethodVersion: method.baseMethodVersion,
    strengthSourceHash: base.HEADER.sourceHash,
    catalogFingerprint,
    referenceMethod: refHeader.method,
    referenceGraphSha256: refHeader.graphSha256,
    sdeBuild: refHeader.sdeBuild,
    sourceHash: fingerprint({ method, strengthSourceHash: base.HEADER.sourceHash, catalogFingerprint,
      refs: referenceData.REFS }),
    fields: [...method.fields],
    minFits: method.minFits,
    dpsFloorPermille: method.dpsFloorPermille,
    scale,
    counts,
  };
  return { ok: true, data: { HEADER, TYPES: types }, summary: summarize(types, base) };
}

/** @param {{HEADER:object, TYPES:object}} data @returns {string} */
function serializeFitStrength({ HEADER, TYPES }) {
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
  out.push("const TYPES = {");
  for (const key of Object.keys(TYPES).sort((a, b) => Number(a) - Number(b))) {
    out.push(`  ${JSON.stringify(key)}: ${JSON.stringify(TYPES[key])},`);
  }
  out.push("};");
  out.push("");
  out.push("module.exports = deepFreeze({ HEADER, TYPES });");
  out.push("");
  return out.join("\n");
}

module.exports = { OVERLAY_VERSION, buildFitStrength, serializeFitStrength };
