"use strict";

const NATIVE_STORE_MODULE = "space/npc/nativeNpcStore";
const TYPES_MODULE = "services/inventory/itemTypeRegistry";
const GRAPHIC_FIELD = "graphicID";

function createNpcAccess(adapter) {
  const categories = new Map();

  function pick(relPath, name) {
    const loaded = adapter.requireGame(relPath);
    if (!loaded || !loaded.ok) throw new Error(`${relPath}: ${(loaded && loaded.reason) || "load_failed"}`);
    const fn = loaded.exports && loaded.exports[name];
    if (typeof fn !== "function") throw new Error(`${relPath}.${name} missing`);
    return fn;
  }

  function getNativeLoadoutId(entityId) {
    const record = pick(NATIVE_STORE_MODULE, "getNativeEntity")(entityId);
    const loadoutId = record && record.loadoutID;
    return typeof loadoutId === "string" && loadoutId !== "" ? loadoutId : null;
  }

  function getItemCategoryId(typeId) {
    if (categories.has(typeId)) return categories.get(typeId);
    const itemType = pick(TYPES_MODULE, "resolveItemByTypeID")(typeId);
    const categoryId = Number(itemType && itemType.categoryID) || 0;
    categories.set(typeId, categoryId);
    return categoryId;
  }

  function getTypeGraphic(typeId) {
    const itemType = pick(TYPES_MODULE, "resolveItemByTypeID")(typeId);
    if (!itemType) return { ok: true, graphicId: 0, published: false };
    if (!Object.prototype.hasOwnProperty.call(itemType, GRAPHIC_FIELD)) {
      return { ok: false, reason: "GRAPHIC_FIELD_MISSING" };
    }
    const graphicId = Number(itemType[GRAPHIC_FIELD]);
    return { ok: true, graphicId: Number.isSafeInteger(graphicId) && graphicId > 0 ? graphicId : 0,
      published: itemType.published !== false };
  }

  return Object.freeze({ getNativeLoadoutId, getItemCategoryId, getTypeGraphic });
}

module.exports = { NATIVE_STORE_MODULE, GRAPHIC_FIELD, createNpcAccess };
