"use strict";

// Pure logic for the rig mode: a ship's Ship Maintenance Bay comes from the best SMB rig fitted to it.
// The vendor is reached only through the injected functions.

const { CATEGORY_SHIP, computeSmbCapacity, normalizeSmbConfig } = require("./capacity");

const RIG_FLAG_MIN = 92;
const RIG_FLAG_MAX = 99;
const SHIP_HANGAR_FLAG = 90;

// Size-major layout: Small, Medium, Large, Capital; each T1, T2, Elite.
const DEFAULT_RIG_RATIOS_PERMILLE = Object.freeze([
  [341650, 500], [341651, 750], [341652, 1000],
  [341653, 600], [341654, 900], [341655, 1200],
  [341656, 750], [341657, 1100], [341658, 1500],
  [341659, 400], [341660, 600], [341661, 800],
]);

function toFiniteNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function isRigFlag(flagID) {
  const flag = Math.trunc(toFiniteNumber(flagID, -1));
  return flag >= RIG_FLAG_MIN && flag <= RIG_FLAG_MAX;
}

/** Map or iterable of [typeID, permille] -> Map<number, number> with positive integer entries only. */
function normalizeRatios(source) {
  const entries = source instanceof Map ? source.entries() : (source || []);
  const ratios = new Map();
  for (const [typeID, permille] of entries) {
    const key = Math.trunc(toFiniteNumber(typeID, 0));
    const value = Math.trunc(toFiniteNumber(permille, 0));
    if (key > 0 && value > 0) ratios.set(key, value);
  }
  return ratios;
}

/**
 * @param {{
 *   ratiosByTypeId: Map<number, number>,                    rig typeID -> bay ratio in permille of hull volume
 *   smb: { excludedGroupIds?: number[]|Set<number>, maxCapacityM3?: number },
 *   resolveType: (typeID:number) => object|null,            static type record (categoryID, groupID, volume)
 *   listFittedRigs: (shipItemId:number) => Array<{ itemID?:number, typeID:number, flagID:number }>,
 *   itemVersion: () => number,                              global item mutation version
 *   typeBayCapacity?: (typeID:number) => number,            vanilla bay of the ship type (default 0)
 *   listBayItems?: (shipItemId:number) => Array<object>,    items stored in the ship's bay (flag 90)
 * }} deps
 * @returns {{
 *   capacityForShip(shipItem):number|null, hasRig(shipItem):boolean,
 *   capacityWithout(shipItem, rigItemId):number|null, typeCapacity(shipItem):number,
 *   usedVolume(shipItem):number, isSmbRigType(typeID):boolean, itemVersion():number
 * }} null capacity = vanilla
 */
function createRigCapacity(deps = {}) {
  const ratios = normalizeRatios(deps.ratiosByTypeId);
  const cfg = normalizeSmbConfig(deps.smb || {});
  const resolveType = typeof deps.resolveType === "function" ? deps.resolveType : () => null;
  const listFittedRigs = typeof deps.listFittedRigs === "function" ? deps.listFittedRigs : () => [];
  const itemVersion = typeof deps.itemVersion === "function" ? deps.itemVersion : () => 0;
  const typeBayCapacity = typeof deps.typeBayCapacity === "function" ? deps.typeBayCapacity : () => 0;
  const listBayItems = typeof deps.listBayItems === "function" ? deps.listBayItems : () => [];

  function shipIdOf(shipItem) {
    return Math.trunc(toFiniteNumber(shipItem && shipItem.itemID, 0));
  }

  function smbRigsOf(shipItem, excludedItemId = 0) {
    const shipId = shipIdOf(shipItem);
    if (shipId <= 0) return [];
    const rows = listFittedRigs(shipId) || [];
    return rows.filter((row) => row
      && isRigFlag(row.flagID)
      && ratios.has(Math.trunc(toFiniteNumber(row.typeID, 0)))
      && (excludedItemId <= 0 || Math.trunc(toFiniteNumber(row.itemID, 0)) !== excludedItemId));
  }

  function typeRecordOf(shipItem) {
    const typeID = Math.trunc(toFiniteNumber(shipItem && shipItem.typeID, 0));
    if (typeID <= 0) return null;
    const record = resolveType(typeID);
    if (!record || Number(record.categoryID) !== CATEGORY_SHIP) return null;
    return record;
  }

  function typeCapacity(shipItem) {
    const typeID = Math.trunc(toFiniteNumber(shipItem && shipItem.typeID, 0));
    if (typeID <= 0) return 0;
    return Math.max(0, toFiniteNumber(typeBayCapacity(typeID), 0));
  }

  function capacityFromRigs(shipItem, rigs) {
    if (rigs.length === 0) return null;
    const typeRecord = typeRecordOf(shipItem);
    if (!typeRecord) return null;
    let best = 0;
    for (const row of rigs) best = Math.max(best, ratios.get(Math.trunc(toFiniteNumber(row.typeID, 0))));
    return computeSmbCapacity(typeRecord, typeCapacity(shipItem), { ...cfg, ratioPermille: best });
  }

  function capacityForShip(shipItem) {
    return capacityFromRigs(shipItem, smbRigsOf(shipItem));
  }

  function capacityWithout(shipItem, rigItemId) {
    return capacityFromRigs(shipItem, smbRigsOf(shipItem, Math.trunc(toFiniteNumber(rigItemId, 0))));
  }

  function hasRig(shipItem) {
    return smbRigsOf(shipItem).length > 0;
  }

  function usedVolume(shipItem) {
    const shipId = shipIdOf(shipItem);
    if (shipId <= 0) return 0;
    let used = 0;
    for (const item of listBayItems(shipId) || []) {
      if (!item) continue;
      const metadata = resolveType(item.typeID) || {};
      const volume = Math.max(0, toFiniteNumber(item.volume, toFiniteNumber(metadata.volume, 0)));
      const stack = Math.trunc(toFiniteNumber(item.singleton, 0)) === 1
        ? 1
        : Math.max(1, Math.trunc(toFiniteNumber(item.stacksize ?? item.quantity, 1)));
      used += volume * stack;
    }
    return used;
  }

  return Object.freeze({
    capacityForShip,
    capacityWithout,
    hasRig,
    typeCapacity,
    usedVolume,
    isSmbRigType: (typeID) => ratios.has(Math.trunc(toFiniteNumber(typeID, 0))),
    itemVersion: () => itemVersion(),
    config: cfg,
    ratios,
  });
}

module.exports = {
  DEFAULT_RIG_RATIOS_PERMILLE,
  RIG_FLAG_MAX,
  RIG_FLAG_MIN,
  SHIP_HANGAR_FLAG,
  createRigCapacity,
  isRigFlag,
  normalizeRatios,
};
