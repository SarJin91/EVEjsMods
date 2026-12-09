"use strict";

// Pure logic: a Ship Maintenance Bay of max(type SMB, floor(volume x ratioPermille / 1000)); the caller picks the ratio.

const ATTRIBUTE_HAS_SMB = 907;
const ATTRIBUTE_SMB_CAPACITY = 908;
const CATEGORY_SHIP = 6;
const SMB_ATTRIBUTE_NAMES = Object.freeze(new Set(["hasShipMaintenanceBay", "shipMaintenanceBayCapacity"]));
const PERMILLE = 1000;

function toFiniteNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

/** { ratioPermille, excludedGroupIds, maxCapacityM3 } -> the shape computeSmbCapacity reads. */
function normalizeSmbConfig(source = {}) {
  const excluded = source.excludedGroupIds;
  return Object.freeze({
    ratioPermille: toFiniteNumber(source.ratioPermille, 0),
    excludedGroupIds: excluded instanceof Set ? excluded : new Set((excluded || []).map(Number)),
    maxCapacityM3: Math.max(0, toFiniteNumber(source.maxCapacityM3, 0)),
  });
}

/**
 * @returns {number|null} null = not applicable (not a ship, excluded group, no volume): the caller
 *   keeps the vanilla value.
 */
function computeSmbCapacity(typeRecord, baseCapacity, cfg) {
  if (!typeRecord || typeof typeRecord !== "object" || !cfg) return null;
  if (Number(typeRecord.categoryID) !== CATEGORY_SHIP) return null;
  if (cfg.excludedGroupIds.has(Number(typeRecord.groupID))) return null;
  const volume = typeRecord.volume == null ? NaN : Number(typeRecord.volume);
  if (!Number.isFinite(volume) || volume <= 0) return null;
  const ratio = Number(cfg.ratioPermille);
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  const baseNumeric = baseCapacity == null ? 0 : Number(baseCapacity);
  const base = Number.isFinite(baseNumeric) && baseNumeric > 0 ? baseNumeric : 0;
  const extended = Math.floor((volume * ratio) / PERMILLE);
  let capacity = Math.max(base, extended);
  // The limit never cuts a bay the type data already has.
  if (cfg.maxCapacityM3 > 0) capacity = Math.max(base, Math.min(capacity, cfg.maxCapacityM3));
  return capacity;
}

module.exports = {
  ATTRIBUTE_HAS_SMB,
  ATTRIBUTE_SMB_CAPACITY,
  CATEGORY_SHIP,
  PERMILLE,
  SMB_ATTRIBUTE_NAMES,
  computeSmbCapacity,
  normalizeSmbConfig,
};
