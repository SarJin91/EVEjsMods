"use strict";

const TYPES_MODULE = "services/inventory/itemTypeRegistry";
const REWARD_STATE_MODULE = "services/inventory/blueprintRewardState";
const BLUEPRINT_DROPS_API = Symbol.for("evejs.blueprintDrops.api");

function salvageFixActive(globalObj = globalThis) {
  try {
    const api = globalObj[BLUEPRINT_DROPS_API];
    return Boolean(api) && typeof api.isSalvageCopyFixActive === "function" && api.isSalvageCopyFixActive() === true;
  } catch (_err) {
    return false;
  }
}

function createBlueprintItems(adapter, globalObj = globalThis) {
  function pick(relPath, name) {
    const loaded = adapter.requireGame(relPath);
    if (!loaded || !loaded.ok) throw new Error(`${relPath}: ${(loaded && loaded.reason) || "load_failed"}`);
    const fn = loaded.exports && loaded.exports[name];
    if (typeof fn !== "function") throw new Error(`${relPath}.${name} missing`);
    return fn;
  }

  function itemTypeOf(blueprintTypeId) {
    const itemType = pick(TYPES_MODULE, "resolveItemByTypeID")(blueprintTypeId);
    if (!itemType || Number(itemType.typeID) !== blueprintTypeId) throw new Error(`type ${blueprintTypeId} not found`);
    return itemType;
  }

  function buildBpcEntry(blueprintTypeId, runs) {
    const itemType = itemTypeOf(blueprintTypeId);
    const blueprintState = pick(REWARD_STATE_MODULE, "buildBlueprintCopyState")({ runsRemaining: runs,
      materialEfficiency: 0, timeEfficiency: 0 });
    return { itemType, typeID: blueprintTypeId, name: itemType.name, quantity: 1, singleton: 2, blueprintState };
  }

  function buildBpoEntry(blueprintTypeId) {
    const itemType = itemTypeOf(blueprintTypeId);
    return { itemType, typeID: blueprintTypeId, name: itemType.name, quantity: 1, singleton: true };
  }

  return Object.freeze({ buildBpcEntry, buildBpoEntry, salvageFixActive: () => salvageFixActive(globalObj) });
}

module.exports = { BLUEPRINT_DROPS_API, salvageFixActive, createBlueprintItems };
