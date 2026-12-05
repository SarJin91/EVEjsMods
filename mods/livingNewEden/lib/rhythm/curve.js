"use strict";

const { ZONES } = require("./zones");

const HOURS_PER_DAY = 24;
const MS_PER_HOUR = 3600000;
const PERMILLE = 1000;
const MAX_ALIGN_STEPS = HOURS_PER_DAY;

function parseBaseCurve(text) {
  if (typeof text !== "string") return null;
  const parts = text.split(",").map((p) => p.trim());
  if (parts.length !== HOURS_PER_DAY) return null;
  const out = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isSafeInteger(n) || n > PERMILLE) return null;
    out.push(n);
  }
  return Object.freeze(out);
}

function hourUtc(atMs) {
  return new Date(Number.isFinite(atMs) ? atMs : 0).getUTCHours();
}

function zoneCurvePermille(base, shifts, zone, atMs) {
  const shift = shifts[zone];
  if (!Number.isSafeInteger(shift)) return 0;
  return base[(hourUtc(atMs) - shift + HOURS_PER_DAY) % HOURS_PER_DAY];
}

function mixPermille(base, shifts, weights, atMs) {
  let num = 0;
  let den = 0;
  for (const zone of ZONES) {
    const w = weights[zone];
    num += w * zoneCurvePermille(base, shifts, zone, atMs);
    den += w;
  }
  return den > 0 ? Math.round(num / den) : 0;
}

function isPrimeAt(base, shifts, zone, threshold, atMs) {
  return zoneCurvePermille(base, shifts, zone, atMs) >= threshold;
}

function alignToPrime(primeAt, atMs, maxShiftMs) {
  if (!Number.isFinite(atMs) || primeAt(atMs)) return atMs;
  const limit = Number.isFinite(maxShiftMs) && maxShiftMs > 0 ? maxShiftMs : 0;
  const hourStart = Math.floor(atMs / MS_PER_HOUR);
  for (let k = 1; k <= MAX_ALIGN_STEPS; k += 1) {
    const candidate = (hourStart + k) * MS_PER_HOUR;
    if (candidate - atMs > limit) break;
    if (primeAt(candidate)) return candidate;
  }
  return atMs;
}

function scaledThreshold(base, permille, weightPermille) {
  if (!Number.isSafeInteger(base) || base <= 0) return base;
  const p = Number.isSafeInteger(permille) ? Math.min(PERMILLE, Math.max(0, permille)) : PERMILLE;
  const w = Number.isSafeInteger(weightPermille) ? Math.min(PERMILLE, Math.max(0, weightPermille)) : PERMILLE;
  return base - Math.floor((base * (PERMILLE - p) * w) / (PERMILLE * PERMILLE));
}

module.exports = {
  HOURS_PER_DAY, MS_PER_HOUR, PERMILLE,
  parseBaseCurve, hourUtc, zoneCurvePermille, mixPermille, isPrimeAt, alignToPrime, scaledThreshold,
};
