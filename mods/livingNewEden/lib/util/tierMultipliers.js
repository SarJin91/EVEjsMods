"use strict";

const TIER_COUNT = 5;
const MAX_MULTIPLIER = 8;
const NUMBER_RE = /^\d+(\.\d+)?$/;

/** @returns {number[]|null} one multiplier per tier, tier 1 first */
function parseTierMultipliers(text) {
  const parts = String(text === undefined || text === null ? "" : text).split(",").map((p) => p.trim());
  if (parts.length !== TIER_COUNT || !parts.every((p) => NUMBER_RE.test(p))) return null;
  const list = parts.map(Number);
  return list.every((n) => n >= 1 && n <= MAX_MULTIPLIER) ? list : null;
}

module.exports = { parseTierMultipliers, TIER_COUNT, MAX_MULTIPLIER };
