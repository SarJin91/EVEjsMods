"use strict";

const MAX_TYPES = 64;
const MAX_MATERIALS = 32;
const MAX_DETAIL_LENGTH = 200;

const DRIFT = "TYPE_MATERIALS_DRIFT";
const FAILED = "TYPE_MATERIALS_FAILED";
const SYM_MATERIALS = "reprocessingStaticData.getTypeMaterials";

function refuse(reason, detail) {
  return { ok: false, reason, detail: String(detail).slice(0, MAX_DETAIL_LENGTH) };
}

function readTypeMaterialsFrom(staticData, typeIds) {
  const getTypeMaterials = staticData && typeof staticData.getTypeMaterials === "function"
    ? staticData.getTypeMaterials
    : null;
  if (!getTypeMaterials) return refuse(DRIFT, SYM_MATERIALS);
  const ids = [...new Set((Array.isArray(typeIds) ? typeIds : [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))].slice(0, MAX_TYPES);
  const materials = new Map();
  try {
    for (const typeId of ids) {
      const rows = getTypeMaterials(typeId);
      const list = [];
      for (const row of Array.isArray(rows) ? rows.slice(0, MAX_MATERIALS) : []) {
        const materialTypeId = Number(row && row.materialTypeID);
        const quantity = Math.floor(Number(row && row.quantity));
        if (Number.isInteger(materialTypeId) && materialTypeId > 0 && Number.isFinite(quantity) && quantity > 0) {
          list.push({ typeId: materialTypeId, quantity });
        }
      }
      materials.set(typeId, list);
    }
  } catch (error) {
    return refuse(FAILED, error && error.message ? error.message : error);
  }
  return { ok: true, materials };
}

module.exports = { readTypeMaterialsFrom, TYPE_MATERIALS_DRIFT: DRIFT, TYPE_MATERIALS_FAILED: FAILED };
