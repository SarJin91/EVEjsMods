"use strict";

const ZONES = Object.freeze(["EU", "US", "AU"]);
const KIND = Object.freeze({ FACTION: "FACTION", CORP: "CORP", REGION: "REGION", CAPSULEER: "CAPSULEER" });
const KINDS = Object.freeze(Object.values(KIND));

const isZone = (value) => ZONES.includes(value);
const isKind = (value) => KINDS.includes(value);
const isEntityId = (value) => Number.isSafeInteger(value) && value > 0;

function splitPairs(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed === "") return [];
  const out = [];
  for (const part of trimmed.split(",")) {
    const pieces = part.split(":").map((p) => p.trim());
    if (pieces.length !== 2 || pieces[0] === "" || pieces[1] === "") return null;
    out.push(pieces);
  }
  return out;
}

function parseZoneMap(text, min, max) {
  const pairs = splitPairs(text);
  if (!pairs || pairs.length !== ZONES.length) return null;
  const out = {};
  for (const [zone, raw] of pairs) {
    if (!isZone(zone) || Object.prototype.hasOwnProperty.call(out, zone) || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max) return null;
    out[zone] = n;
  }
  return Object.freeze(out);
}

function parseEntityZones(text) {
  const pairs = splitPairs(text);
  if (!pairs) return null;
  const out = new Map();
  for (const [raw, zone] of pairs) {
    if (!/^\d+$/.test(raw) || !isZone(zone)) return null;
    const id = Number(raw);
    if (!isEntityId(id) || out.has(id)) return null;
    out.set(id, zone);
  }
  return out;
}

function weightSum(weights) {
  return ZONES.reduce((sum, zone) => sum + weights[zone], 0);
}

function pickZone(seed32, weights) {
  const total = weightSum(weights);
  if (!(total > 0) || !Number.isSafeInteger(seed32) || seed32 < 0) return null;
  let r = seed32 % total;
  for (const zone of ZONES) {
    if (r < weights[zone]) return zone;
    r -= weights[zone];
  }
  return null;
}

module.exports = { ZONES, KIND, KINDS, isZone, isKind, isEntityId, parseZoneMap, parseEntityZones, weightSum, pickZone };
