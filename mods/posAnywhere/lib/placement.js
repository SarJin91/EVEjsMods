"use strict";

const MOON_ERRORS = Object.freeze([
  "CONTROL_TOWER_MOON_REQUIRED",
  "CONTROL_TOWER_TOO_FAR_FROM_MOON",
  "CONTROL_TOWER_MOON_OCCUPIED",
]);
const MOON_OCCUPIED = "CONTROL_TOWER_MOON_OCCUPIED";
const SPACING_ERROR = "STARBASE_MODULE_TOO_CLOSE_TO_STRUCTURE";

function toInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function spaceStateOf(item) {
  return item && item.spaceState && typeof item.spaceState === "object" ? item.spaceState : null;
}

function finitePosition(item) {
  const state = spaceStateOf(item);
  const position = state && state.position;
  if (!position || typeof position !== "object") return null;
  const vector = { x: Number(position.x), y: Number(position.y), z: Number(position.z) };
  return Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z) ? vector : null;
}

function isAnchoredOrAnchoring(item) {
  const state = spaceStateOf(item);
  const anchorState = String((state && state.anchorState) || "").toLowerCase();
  return anchorState === "anchored" || anchorState === "anchoring";
}

function persistedMoonID(item) {
  const state = spaceStateOf(item);
  return toInt(state && state.moonID, 0);
}

function systemIDOf(tower) {
  const state = spaceStateOf(tower);
  return toInt(state && state.systemID, toInt(tower && tower.locationID, 0));
}

/**
 * @param {object} deps
 * @param {Function} deps.previous
 * @param {() => ({listSystemSpaceItems:Function}|null)} deps.itemStore
 * @param {{getDogmaAttribute:Function, vectorDistance:Function,
 *          ATTRIBUTE_SHIELD_RADIUS:number, CATEGORY_STARBASE:number, GROUP_CONTROL_TOWER:number}} deps.vendor
 * @param {{snapToMoon:boolean, allowFieldOverlap:boolean, minFieldGapMeters:number}} deps.config
 * @param {(event:object) => void} [deps.onEvent]
 * @returns {(tower:object, options?:object) => {success:boolean, errorMsg?:string, data?:object}}
 */
function createPlacementWrap(deps) {
  const { previous, itemStore, vendor, config, onEvent } = deps;

  function emit(event) {
    if (typeof onEvent !== "function") return;
    try {
      onEvent(event);
    } catch (_error) {
      // A failing listener must not change the placement answer.
    }
  }

  function isControlTower(item) {
    return Boolean(item) &&
      toInt(item.categoryID, 0) === toInt(vendor.CATEGORY_STARBASE, -1) &&
      toInt(item.groupID, 0) === toInt(vendor.GROUP_CONTROL_TOWER, -1);
  }

  function otherTowers(tower, items) {
    const ownID = toInt(tower && tower.itemID, 0);
    return items.filter((candidate) => (
      isControlTower(candidate) &&
      toInt(candidate.itemID, 0) !== ownID &&
      isAnchoredOrAnchoring(candidate)
    ));
  }

  function systemItems(tower, options) {
    if (Array.isArray(options.systemItems)) return options.systemItems;
    const store = typeof itemStore === "function" ? itemStore() : null;
    if (!store || typeof store.listSystemSpaceItems !== "function") return null;
    const list = store.listSystemSpaceItems(systemIDOf(tower));
    return Array.isArray(list) ? list : null;
  }

  function shieldRadius(item) {
    const value = Number(vendor.getDogmaAttribute(item && item.typeID, vendor.ATTRIBUTE_SHIELD_RADIUS, 0));
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  function closestOverlap(tower, position, items) {
    const ownRadius = shieldRadius(tower);
    const gap = Math.max(0, Number(config.minFieldGapMeters) || 0);
    let hit = null;
    for (const other of otherTowers(tower, items)) {
      const minimum = ownRadius + shieldRadius(other) + gap;
      const distance = vendor.vectorDistance(position, spaceStateOf(other) && spaceStateOf(other).position);
      if (!(distance < minimum)) continue;
      const structureID = toInt(other.itemID, 0);
      if (!hit || distance < hit.distance || (distance === hit.distance && structureID < hit.structureID)) {
        hit = { structureID, distance, minimum };
      }
    }
    return hit;
  }

  function adjust(self, tower, options, result) {
    const eventBase = { towerID: toInt(tower && tower.itemID, 0), systemID: systemIDOf(tower) };
    const dropPosition = finitePosition(tower);
    let items;
    const listItems = () => {
      if (items === undefined) items = systemItems(tower, options);
      return items;
    };

    let accepted = result.success === true ? result : null;
    let kind = null;
    if (!accepted) {
      const occupiedMoonID = toInt(result.data && result.data.moonID, 0);
      if (result.errorMsg === MOON_OCCUPIED && occupiedMoonID > 0) {
        const all = listItems();
        const reclaimable = all !== null &&
          !otherTowers(tower, all).some((other) => persistedMoonID(other) === occupiedMoonID);
        if (reclaimable) {
          const filtered = all.filter((candidate) => !(isControlTower(candidate) && persistedMoonID(candidate) <= 0));
          const retry = previous.call(self, tower, { ...options, systemItems: filtered });
          if (retry && typeof retry === "object" && retry.success === true) {
            accepted = retry;
            kind = "moon-reclaimed";
          }
        }
      }
      if (!accepted) {
        if (!dropPosition) return result;
        accepted = { success: true, data: { moonID: null, anchorPosition: { ...dropPosition } } };
        kind = "moonless";
      }
    }

    const data = accepted.data && typeof accepted.data === "object" ? accepted.data : {};
    const moonID = toInt(data.moonID, 0);
    const snapped = Boolean(config.snapToMoon) && moonID > 0;
    const anchorPosition = snapped || !dropPosition ? data.anchorPosition : { ...dropPosition };
    if (!kind && moonID > 0 && !snapped && dropPosition) kind = "kept-drop-position";

    if (!config.allowFieldOverlap) {
      const hit = closestOverlap(tower, anchorPosition, listItems() || []);
      if (hit) {
        emit({ kind: "spacing-refused", ...eventBase, structureID: hit.structureID });
        return { success: false, errorMsg: SPACING_ERROR, data: hit };
      }
    }

    if (kind) emit({ kind, ...eventBase, moonID: moonID > 0 ? moonID : null });
    return { ...accepted, data: { ...data, anchorPosition } };
  }

  return function validateControlTowerPlacement(tower, options = {}) {
    const result = previous.call(this, tower, options);
    if (result === null || typeof result !== "object") {
      emit({ kind: "passthrough-shape", towerID: toInt(tower && tower.itemID, 0), systemID: systemIDOf(tower) });
      return result;
    }
    if (result.success !== true && !MOON_ERRORS.includes(result.errorMsg)) return result;
    try {
      const safeOptions = options && typeof options === "object" ? options : {};
      return adjust(this, tower, safeOptions, result);
    } catch (error) {
      emit({ kind: "error", towerID: toInt(tower && tower.itemID, 0), systemID: systemIDOf(tower), error });
      return result;
    }
  };
}

module.exports = {
  MOON_ERRORS,
  SPACING_ERROR,
  createPlacementWrap,
};
