"use strict";

const { REJECT_REASONS, SIZE_CLASS_BY_HULL_GROUP, stableJson, validateFit } = require("./validate");
const { serialize } = require("./serialize");

const CATALOG_VERSION = 1;
const METHOD = "realfits-v1";
const FIELDS = Object.freeze(["fitKey", "shipTypeId", "tier", "prop", "modules", "charges", "cargo"]);

const byNumericKey = (a, b) => Number(a) - Number(b);

function sortedCounts(counts, keys) {
  const out = {};
  for (const key of [...new Set([...keys, ...Object.keys(counts)])].sort()) out[key] = counts[key] || 0;
  return out;
}

function pickUnique(fits, rejected) {
  const byKey = new Map();
  for (const fit of fits) {
    const earlier = byKey.get(fit.fitKey);
    if (!earlier) {
      byKey.set(fit.fitKey, fit);
      continue;
    }
    rejected.DUPLICATE += 1;
    if (stableJson(fit.cargo) < stableJson(earlier.cargo)) byKey.set(fit.fitKey, fit);
  }
  return [...byKey.values()].sort((a, b) => (a.fitKey < b.fitKey ? -1 : a.fitKey > b.fitKey ? 1 : 0));
}

function limitPerHull(fits, maxPerHull, rejected) {
  const perHull = new Map();
  const out = [];
  for (const fit of fits) {
    const n = perHull.get(fit.shipTypeId) || 0;
    if (n >= maxPerHull) {
      rejected.HULL_LIMIT += 1;
      continue;
    }
    perHull.set(fit.shipTypeId, n + 1);
    out.push(fit);
  }
  return out;
}

/**
 * @param {{library:object, sde:object, hullGroups:object, defaults:object[], evejsVersion:string}} inputs
 * @param {{maxPerHull:number, maxCargoUnits:number, keepOfficer?:boolean}} opts
 * @returns {{ok:true, catalog:{HEADER:object, HULLS:object, META:object, FITS:Array}, source:string}}
 */
function buildFitCatalog(inputs, opts) {
  const { library, sde, hullGroups, defaults, evejsVersion } = inputs;
  const rejected = Object.fromEntries(REJECT_REASONS.map((r) => [r, 0]));
  rejected.RECORD_INVALID = library.stats.invalid;
  let droppedEntries = 0;
  const accepted = [];
  for (const record of library.records) {
    const result = validateFit(record, sde, { hullGroups, defaults, maxCargoUnits: opts.maxCargoUnits,
      keepOfficer: opts.keepOfficer === true });
    if (!result.ok) {
      rejected[result.reason] = (rejected[result.reason] || 0) + 1;
      continue;
    }
    droppedEntries += result.dropped;
    accepted.push(result.fit);
  }
  const fits = limitPerHull(pickUnique(accepted, rejected), opts.maxPerHull, rejected);

  const hulls = {};
  const meta = {};
  const byHullGroup = {};
  const byTier = {};
  for (const fit of fits) {
    const hull = sde.types.get(fit.shipTypeId);
    hulls[fit.shipTypeId] = [hull.name, hull.raceId || 0, hull.factionId || 0, fit.hullGroup,
      SIZE_CLASS_BY_HULL_GROUP[fit.hullGroup]];
    for (const [typeId] of [...fit.modules, ...fit.cargo]) {
      const type = sde.types.get(typeId);
      meta[typeId] = type && type.metaGroupId !== null ? type.metaGroupId : 1;
    }
    byHullGroup[fit.hullGroup] = (byHullGroup[fit.hullGroup] || 0) + 1;
    byTier[fit.tier] = (byTier[fit.tier] || 0) + 1;
  }
  const HULLS = {};
  for (const key of Object.keys(hulls).sort(byNumericKey)) HULLS[key] = hulls[key];
  const META = {};
  for (const key of Object.keys(meta).sort(byNumericKey)) META[key] = meta[key];

  const HEADER = {
    catalogVersion: CATALOG_VERSION,
    method: METHOD,
    sdeBuild: sde.build,
    sdeReleaseDate: sde.releaseDate,
    evejsVersion,
    source: { tool: library.header.tool, generatedAt: library.header.generatedAt, sha256: library.sha256,
      records: library.stats.records, ok: library.stats.ok },
    counts: { fits: fits.length, hulls: Object.keys(HULLS).length, byHullGroup: sortedCounts(byHullGroup, []),
      byTier: sortedCounts(byTier, []) },
    rejected: sortedCounts(rejected, REJECT_REASONS),
    droppedEntries,
    fields: [...FIELDS],
  };
  const FITS = fits.map((f) => [f.fitKey, f.shipTypeId, f.tier, f.prop, f.modules.flat(), f.charges.flat(),
    f.cargo.flat()]);
  const catalog = { HEADER, HULLS, META, FITS };
  return { ok: true, catalog, source: serialize(catalog) };
}

module.exports = { CATALOG_VERSION, METHOD, buildFitCatalog };
