"use strict";

const BASE_MOD = "customTypes";
const SEARCH_SEPARATOR = "\n";

function searchTextOf(type) {
  const names = type.names && typeof type.names === "object" ? Object.values(type.names) : [];
  const parts = [type.name, ...names].filter((value) => typeof value === "string" && value !== "");
  return [...new Set(parts.map((value) => value.toLowerCase())), String(type.typeID)].join(SEARCH_SEPARATOR);
}

function compareLabels(a, b) {
  const byLabel = a.label.toLowerCase() < b.label.toLowerCase() ? -1
    : a.label.toLowerCase() > b.label.toLowerCase() ? 1 : 0;
  if (byLabel !== 0) return byLabel;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function buildIndex(catalogResult, owners, modInfo, kindOf, options = {}) {
  const ownerMap = owners instanceof Map ? owners : new Map();
  const info = modInfo instanceof Map ? modInfo : new Map();
  const types = Array.isArray(catalogResult && catalogResult.types) ? catalogResult.types : [];
  const maxTypes = Number.isSafeInteger(options.maxTypes) && options.maxTypes > 0 ? options.maxTypes : types.length;
  const truncated = types.length > maxTypes;
  const isActive = (id) => id === BASE_MOD || (info.has(id) && info.get(id).active === true);

  const rows = [];
  const byTypeID = new Map();
  const modIds = new Set();
  for (const type of types.slice(0, maxTypes)) {
    if (!type || !Number.isSafeInteger(type.typeID) || byTypeID.has(type.typeID)) continue;
    const mods = ownerMap.has(type.packID) ? [...ownerMap.get(type.packID)] : [BASE_MOD];
    const row = Object.freeze({
      ...type,
      mods: Object.freeze(mods),
      kind: kindOf(type.categoryID),
      active: mods.some(isActive),
      search: searchTextOf(type),
    });
    for (const id of mods) modIds.add(id);
    byTypeID.set(row.typeID, row);
    rows.push(row);
  }

  const mods = [...modIds].map((id) => Object.freeze({
    id, label: info.has(id) ? info.get(id).label : id, active: isActive(id),
  })).sort(compareLabels);

  const packs = Array.isArray(catalogResult && catalogResult.packs) ? catalogResult.packs : [];
  const packIDs = new Set([...packs.map((pack) => pack && pack.packID), ...rows.map((row) => row.packID)]
    .filter((id) => typeof id === "string" && id !== ""));
  const unownedPacks = [...packIDs].filter((id) => !ownerMap.has(id)).sort();

  return {
    rows,
    byTypeID,
    mods,
    modById: new Map(mods.map((mod) => [mod.id, mod])),
    unownedPacks,
    code: catalogResult && typeof catalogResult.code === "string" ? catalogResult.code : null,
    packs,
    rejected: Array.isArray(catalogResult && catalogResult.rejected) ? catalogResult.rejected : [],
    truncated,
    sourceCount: types.length,
    orderByLang: new Map(),
  };
}

module.exports = { BASE_MOD, buildIndex, searchTextOf };
