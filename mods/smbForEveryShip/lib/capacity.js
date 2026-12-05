"use strict";

// Pure logic: every ship gets a Ship Maintenance Bay of max(type SMB, floor(volume x ratioPermille / 1000)).
// The vendor is reached only through the functions the caller injects (resolveType and the original
// getShipBaseAttributeValue).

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

/**
 * @param {{ smb: object, resolveType:(typeID:number)=>object|null, log?:(message:string)=>void }} deps
 */
function createSmbOverlay(deps = {}) {
  const cfg = normalizeSmbConfig(deps.smb || {});
  const resolveType = typeof deps.resolveType === "function" ? deps.resolveType : () => null;
  const log = typeof deps.log === "function" ? deps.log : null;
  const memo = new Map();
  let vanilla = null;
  let disabledReason = null;

  /** @returns {boolean} true on the first call (the caller logs once), false when already disabled. */
  function disable(reason) {
    if (disabledReason !== null) return false;
    disabledReason = String(reason || "disabled");
    return true;
  }

  function capacityFor(typeID, original = vanilla) {
    if (disabledReason !== null) return null;
    const key = Number(typeID);
    if (!Number.isInteger(key) || key <= 0) return null;
    if (memo.has(key)) return memo.get(key);
    // Without the original function the type SMB cannot be read; do not memoize a guess.
    if (typeof original !== "function") return null;
    let typeRecord;
    try {
      typeRecord = resolveType(key);
    } catch (_error) {
      return null;
    }
    // Unknown type (or static data not loaded yet): vanilla now, no memo entry.
    if (!typeRecord) return null;
    const capacity = computeSmbCapacity(typeRecord, original(key, "shipMaintenanceBayCapacity"), cfg);
    memo.set(key, capacity);
    if (log && capacity != null) log(`smb type ${key}: ${capacity} m3`);
    return capacity;
  }

  function wrap(original) {
    if (typeof original !== "function") throw new TypeError("getShipBaseAttributeValue must be a function");
    vanilla = original;
    return function getShipBaseAttributeValue(shipTypeID, ...names) {
      if (disabledReason === null && names.length === 1 && SMB_ATTRIBUTE_NAMES.has(names[0])) {
        let capacity = null;
        try {
          capacity = capacityFor(shipTypeID, original);
        } catch (_error) {
          capacity = null;
        }
        if (capacity != null && capacity > 0) {
          return names[0] === "hasShipMaintenanceBay" ? 1 : capacity;
        }
      }
      return original.apply(this, arguments);
    };
  }

  // Copy of the vendor ejectRuntime isShipMaintenanceBaySource on the ORIGINAL attribute reader.
  // It decides the in-space refit provider, which must stay vanilla unless fittingService is on.
  function isVanillaSmbSource(item) {
    if (Math.trunc(toFiniteNumber(item && item.categoryID, 0)) !== CATEGORY_SHIP) return false;
    if (typeof vanilla !== "function") return false;
    const hasMaintenanceBay = toFiniteNumber(vanilla(item.typeID, "hasShipMaintenanceBay"), 0);
    const bayCapacity = toFiniteNumber(vanilla(item.typeID, "shipMaintenanceBayCapacity"), 0);
    return hasMaintenanceBay > 0 || bayCapacity > 0;
  }

  return Object.freeze({
    config: cfg,
    wrap,
    capacityFor,
    isVanillaSmbSource,
    disable,
    disabledReason: () => disabledReason,
    hasVanilla: () => typeof vanilla === "function",
    stats: () => ({ memoSize: memo.size }),
  });
}

module.exports = {
  ATTRIBUTE_HAS_SMB,
  ATTRIBUTE_SMB_CAPACITY,
  CATEGORY_SHIP,
  PERMILLE,
  SMB_ATTRIBUTE_NAMES,
  computeSmbCapacity,
  createSmbOverlay,
  normalizeSmbConfig,
};
