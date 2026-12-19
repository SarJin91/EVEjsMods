"use strict";

const crypto = require("node:crypto");

const WORMHOLE_REGION_MIN = 11000000;
const HASH_BYTES = 6;
const HASH_SPAN = 2 ** 48;
const AUTHORITY_KEY_PREFIX = "outlands-ice:";
const AUTHORITY_SCOPE = "outlands_density";
const ROW_SOURCE = "outlands";

function toInt(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : fallback;
}

function unitHash(seed, key) {
  const digest = crypto.createHash("sha256").update(`${seed}:${key}`).digest();
  return digest.readUIntBE(0, HASH_BYTES) / HASH_SPAN;
}

function securityOf(system) {
  const raw = system.securityStatus != null ? system.securityStatus : system.security;
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? numeric : 0;
}

function pushTo(map, key, row) {
  const list = map.get(key);
  if (list) list.push(row);
  else map.set(key, [row]);
}

function indexDonors(vendorRows) {
  const sorted = vendorRows.filter((row) => row && toInt(row.solarSystemID) > 0)
    .sort((left, right) => left.solarSystemID - right.solarSystemID);
  const byBand = new Map();
  const byBandRegion = new Map();
  const byBandFaction = new Map();
  for (const row of sorted) {
    pushTo(byBand, row.securityBand, row);
    pushTo(byBandRegion, `${row.securityBand}:${toInt(row.regionID)}`, row);
    if (toInt(row.factionID) > 0) pushTo(byBandFaction, `${row.securityBand}:${toInt(row.factionID)}`, row);
  }
  return { byBand, byBandRegion, byBandFaction };
}

function donorPool(index, band, regionID, factionID) {
  return index.byBandRegion.get(`${band}:${regionID}`)
    || (factionID > 0 ? index.byBandFaction.get(`${band}:${factionID}`) : undefined)
    || index.byBand.get(band)
    || null;
}

function validate(input) {
  if (!input || typeof input !== "object") return "INPUT_INVALID";
  if (!Array.isArray(input.systems)) return "SYSTEMS_INVALID";
  if (!Array.isArray(input.vendorRows)) return "VENDOR_ROWS_INVALID";
  if (typeof input.bandOf !== "function") return "BAND_OF_INVALID";
  const density = input.density;
  if (typeof density !== "number" || !Number.isFinite(density) || density < 0 || density > 1) return "DENSITY_INVALID";
  if (!Number.isSafeInteger(input.slotsPerSystem) || input.slotsPerSystem < 1) return "SLOTS_INVALID";
  if (typeof input.seed !== "string") return "SEED_INVALID";
  return null;
}

function buildDerivedIceRows(input) {
  const invalid = validate(input);
  if (invalid !== null) return { ok: false, reason: invalid };
  const { systems, vendorRows, bandOf, density, seed, slotsPerSystem } = input;
  const taken = new Set(vendorRows.map((row) => toInt(row && row.solarSystemID)));
  const index = indexDonors(vendorRows);
  const rows = [];
  let skippedNoDonor = 0;
  for (const system of systems) {
    if (!system || typeof system !== "object") continue;
    const solarSystemID = toInt(system.solarSystemID);
    const regionID = toInt(system.regionID);
    if (solarSystemID <= 0 || regionID <= 0 || regionID >= WORMHOLE_REGION_MIN || taken.has(solarSystemID)) continue;
    if (!(unitHash(seed, `system:${solarSystemID}`) < density)) continue;
    taken.add(solarSystemID);
    const securityBand = bandOf(system);
    const factionID = toInt(system.factionID) || null;
    const pool = donorPool(index, securityBand, regionID, factionID || 0);
    if (!pool) {
      skippedNoDonor += 1;
      continue;
    }
    const donor = pool[Math.floor(unitHash(seed, `donor:${solarSystemID}`) * pool.length)];
    rows.push(Object.freeze({
      ...donor,
      authorityKey: `${AUTHORITY_KEY_PREFIX}${solarSystemID}`,
      authorityScope: AUTHORITY_SCOPE,
      source: ROW_SOURCE,
      solarSystemID,
      solarSystemName: String(system.solarSystemName == null ? "" : system.solarSystemName),
      regionID,
      constellationID: toInt(system.constellationID),
      factionID,
      security: securityOf(system),
      securityClass: typeof system.securityClass === "string" && system.securityClass !== ""
        ? system.securityClass : null,
      securityBand,
      slotCount: slotsPerSystem,
      syntheticAuthority: true,
    }));
  }
  rows.sort((left, right) => left.solarSystemID - right.solarSystemID);
  return { ok: true, rows: Object.freeze(rows), skippedNoDonor };
}

module.exports = { WORMHOLE_REGION_MIN, AUTHORITY_KEY_PREFIX, unitHash, buildDerivedIceRows };
