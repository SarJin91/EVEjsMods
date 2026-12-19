"use strict";

const { SITE_KINDS, VERIFY_PERMILLE, DEFAULT_PRESET, PRESETS, deepFreeze } = require("./presets");

const DEMAND_VERSION = 1;
const DEMAND_SOURCE = "outlands";
const PAIR = /^(\d+):(\d+)$/;

function standInPairsOf(list) {
  const pairs = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const match = PAIR.exec(String(item).trim());
    if (!match) continue;
    const from = Number(match[1]);
    const to = Number(match[2]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from <= 0 || to <= 0 || from === to
      || seen.has(from)) continue;
    seen.add(from);
    pairs.push([from, to]);
  }
  return pairs;
}

function siteKindsOf(list) {
  const wanted = new Set(Array.isArray(list) ? list : []);
  return SITE_KINDS.filter((kind) => wanted.has(kind));
}

/**
 * @param {{fittedNpcsDifficulty:"light"|"hard"|"brutal", fittedNpcsSiteKinds:string[],
 *   fittedNpcsIncursions:boolean, fittedNpcsStandInFactions:string[]}} settings
 * @returns {{version:1, source:"outlands", native:object, ambient:object, verifyPermille:number}}
 */
function buildDemand(settings) {
  const opts = settings || {};
  const preset = Object.prototype.hasOwnProperty.call(PRESETS, opts.fittedNpcsDifficulty)
    ? PRESETS[opts.fittedNpcsDifficulty] : PRESETS[DEFAULT_PRESET];
  return deepFreeze({
    version: DEMAND_VERSION,
    source: DEMAND_SOURCE,
    native: {
      replacePermille: { ...preset.replacePermille },
      maxPerGroup: preset.maxPerGroup,
      siteKinds: siteKindsOf(opts.fittedNpcsSiteKinds),
      incursions: opts.fittedNpcsIncursions === true,
      bandAs: { ...preset.bandAs },
      standInFactions: standInPairsOf(opts.fittedNpcsStandInFactions),
    },
    ambient: { sharePermille: { ...preset.ambientSharePermille } },
    verifyPermille: VERIFY_PERMILLE,
  });
}

module.exports = { DEMAND_VERSION, DEMAND_SOURCE, buildDemand, standInPairsOf };
