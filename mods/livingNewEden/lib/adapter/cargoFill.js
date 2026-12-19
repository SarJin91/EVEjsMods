"use strict";

const CARGO_PATHS = Object.freeze({
  store: "space/npc/nativeNpcStore",
  types: "services/inventory/itemTypeRegistry",
});
const CARGO_FUNCTIONS = Object.freeze({
  store: Object.freeze(["getNativeEntity", "listNativeCargoForEntity", "allocateCargoID", "upsertNativeCargo",
    "buildNativeCargoItems"]),
  types: Object.freeze(["resolveItemByTypeID"]),
});
const CLEAR_FUNCTIONS = Object.freeze({
  store: Object.freeze(["listNativeCargoForEntity", "removeNativeCargo", "buildNativeCargoItems"]),
});
const MAX_DETAIL = 120;

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function toCount(value) {
  const n = Math.trunc(Number(value));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function hasFunctions(mod, names) {
  return Boolean(mod) && names.every((name) => typeof mod[name] === "function");
}

function specOf(spec) {
  if (!spec || typeof spec !== "object" || !isPositiveInt(spec.typeId)) return null;
  if (!(Number.isFinite(spec.maxM3) && spec.maxM3 > 0)) return null;
  if (spec.maxIsk !== undefined && !(Number.isFinite(spec.maxIsk) && spec.maxIsk > 0)) return null;
  if (spec.maxUnits !== undefined && !isPositiveInt(spec.maxUnits)) return null;
  return { typeId: spec.typeId, maxM3: spec.maxM3, maxIsk: spec.maxIsk, maxUnits: spec.maxUnits };
}

function writeFailed(result, fallback) {
  const msg = result && result.errorMsg ? String(result.errorMsg).slice(0, MAX_DETAIL) : fallback;
  return { ok: false, reason: "WRITE_FAILED", detail: msg };
}

function refreshScan(seams, store, entityId) {
  try {
    const live = typeof seams.sceneEntity === "function" ? seams.sceneEntity(entityId) : null;
    if (!live || typeof live !== "object") return false;
    live.nativeCargoItems = store.buildNativeCargoItems(entityId);
    return true;
  } catch (_err) {
    return false;
  }
}

function fillCargoFrom(seams, entityId, spec) {
  const s = specOf(spec);
  if (!isPositiveInt(entityId) || s === null) return { ok: false, reason: "INVALID_INPUT" };
  const store = seams && seams.store;
  const types = seams && seams.types;
  if (!hasFunctions(store, CARGO_FUNCTIONS.store) || !hasFunctions(types, CARGO_FUNCTIONS.types)) {
    return { ok: false, reason: "SEAM_UNAVAILABLE" };
  }
  try {
    const entity = store.getNativeEntity(entityId);
    if (!entity || typeof entity !== "object") return { ok: false, reason: "NO_STORE_RECORD" };
    const type = types.resolveItemByTypeID(s.typeId);
    if (!type || typeof type !== "object") return { ok: false, reason: "UNKNOWN_TYPE", detail: String(s.typeId) };
    const volume = type.volume;
    if (!(typeof volume === "number" && Number.isFinite(volume) && volume > 0)) {
      return { ok: false, reason: "NO_VOLUME", detail: String(s.typeId) };
    }
    const price = typeof type.basePrice === "number" && Number.isFinite(type.basePrice) && type.basePrice > 0
      ? type.basePrice : null;
    if (s.maxIsk !== undefined && price === null) return { ok: false, reason: "NO_PRICE", detail: String(s.typeId) };
    let units = Math.floor(s.maxM3 / volume);
    if (s.maxIsk !== undefined) units = Math.min(units, Math.floor(s.maxIsk / price));
    if (s.maxUnits !== undefined) units = Math.min(units, s.maxUnits);
    units = Math.max(0, units);
    const listed = store.listNativeCargoForEntity(entityId);
    const rows = (Array.isArray(listed) ? listed : []).filter((r) => r && typeof r === "object"
      && toCount(r.moduleID) === 0 && Number(r.typeID) === s.typeId);
    const have = rows.reduce((sum, r) => sum + toCount(r.quantity), 0);
    const addedUnits = Math.max(0, units - have);
    if (addedUnits === 0) return { ok: true, typeId: s.typeId, units, addedUnits: 0, addedIsk: 0, scanned: false };
    let written = null;
    if (rows.length > 0) {
      const row = rows[0];
      written = store.upsertNativeCargo({ ...row, quantity: toCount(row.quantity) + addedUnits },
        { transient: row.transient === true });
    } else {
      const id = store.allocateCargoID({ transient: true });
      if (!id || id.success !== true || !isPositiveInt(id.data)) return writeFailed(id, "CARGO_ID_FAILED");
      written = store.upsertNativeCargo({ cargoID: id.data, entityID: entityId, ownerID: entity.ownerID, moduleID: 0,
        typeID: s.typeId, groupID: type.groupID, categoryID: type.categoryID, itemName: type.name,
        quantity: addedUnits, singleton: 0, transient: true }, { transient: true });
    }
    if (!written || written.success !== true) return writeFailed(written, "CARGO_WRITE_FAILED");
    const addedIsk = price === null ? 0 : Math.ceil(addedUnits * price);
    return { ok: true, typeId: s.typeId, units, addedUnits, addedIsk, scanned: refreshScan(seams, store, entityId) };
  } catch (err) {
    return { ok: false, reason: "WRITE_FAILED", detail: messageOf(err) };
  }
}

function clearCargoFrom(seams, entityId, typeId) {
  if (!isPositiveInt(entityId) || !isPositiveInt(typeId)) return { ok: false, reason: "INVALID_INPUT" };
  const store = seams && seams.store;
  if (!hasFunctions(store, CLEAR_FUNCTIONS.store)) return { ok: false, reason: "SEAM_UNAVAILABLE" };
  try {
    const listed = store.listNativeCargoForEntity(entityId);
    const rows = (Array.isArray(listed) ? listed : []).filter((r) => r && typeof r === "object"
      && toCount(r.moduleID) === 0 && Number(r.typeID) === typeId && isPositiveInt(Number(r.cargoID)));
    if (rows.length === 0) return { ok: true, removedUnits: 0, rows: 0, scanned: false };
    let removedUnits = 0;
    let removed = 0;
    for (const row of rows) {
      const r = store.removeNativeCargo(Number(row.cargoID));
      if (!r || r.success !== true) {
        if (removed > 0) refreshScan(seams, store, entityId);
        return writeFailed(r, "CARGO_REMOVE_FAILED");
      }
      removedUnits += toCount(row.quantity);
      removed += 1;
    }
    return { ok: true, removedUnits, rows: removed, scanned: refreshScan(seams, store, entityId) };
  } catch (err) {
    return { ok: false, reason: "WRITE_FAILED", detail: messageOf(err) };
  }
}

module.exports = { CARGO_PATHS, CARGO_FUNCTIONS, CLEAR_FUNCTIONS, fillCargoFrom, clearCargoFrom };
