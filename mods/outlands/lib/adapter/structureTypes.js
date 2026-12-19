"use strict";

const { STATION_TYPES, STATION_TYPE_IDS, STATION_FAMILY, STATION_SERVICES } = require("../stations/types");

const STATE_MODULE = "services/structure/structureState";
const STORE_MODULE = "gameStore/index";
const TABLE = "structureTypes";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function messageOf(err) {
  return String((err && err.message) || err);
}

function desiredRow(typeID) {
  return {
    structureFamily: STATION_FAMILY,
    structureSize: STATION_TYPES[typeID].structureSize,
    allowedServices: [...STATION_SERVICES],
    defaultQuantumCoreTypeID: null,
  };
}

function sameServices(current, wanted) {
  return Array.isArray(current) && current.length === wanted.length
    && current.every((serviceID, index) => Number(serviceID) === wanted[index]);
}

function rowMatches(row, wanted) {
  return row.structureFamily === wanted.structureFamily
    && row.structureSize === wanted.structureSize
    && sameServices(row.allowedServices, wanted.allowedServices)
    && (row.defaultQuantumCoreTypeID === undefined ? null : row.defaultQuantumCoreTypeID) === null;
}

function upsertStationRows(rows) {
  const next = rows.slice();
  const added = [];
  const updated = [];
  for (const typeID of STATION_TYPE_IDS) {
    const wanted = desiredRow(typeID);
    const index = next.findIndex((row) => isPlainObject(row) && Number(row.typeID) === typeID);
    if (index < 0) {
      next.push({ typeID, ...wanted });
      added.push(typeID);
    } else if (!rowMatches(next[index], wanted)) {
      next[index] = { ...next[index], ...wanted };
      updated.push(typeID);
    }
  }
  next.sort((left, right) => Number(left && left.typeID) - Number(right && right.typeID));
  return { rows: next, added, updated };
}

function loadSeams(adapter) {
  const state = adapter.requireGame(STATE_MODULE);
  if (!state.ok) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${STATE_MODULE}: ${state.reason}` };
  const store = adapter.requireGame(STORE_MODULE);
  if (!store.ok) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${STORE_MODULE}: ${store.reason}` };
  return { ok: true, state: state.exports, store: store.exports };
}

function verifyRows(state) {
  for (const typeID of STATION_TYPE_IDS) {
    const record = state.getStructureTypeByID(typeID);
    const wanted = STATION_TYPES[typeID].structureSize;
    if (!record) return { ok: false, reason: "VERIFY_FAILED", detail: `${typeID} missing` };
    if (record.structureFamily !== STATION_FAMILY || record.structureSize !== wanted) {
      return { ok: false, reason: "VERIFY_FAILED",
        detail: `${typeID} is ${record.structureFamily}/${record.structureSize}` };
    }
  }
  return { ok: true };
}

function registerStationTypes(adapter) {
  const seams = loadSeams(adapter);
  if (!seams.ok) return seams;
  const { state, store } = seams;
  try {
    state.getStructureTypes();
  } catch (err) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `getStructureTypes: ${messageOf(err)}` };
  }
  if (store.mayMutateTable(TABLE) !== true) return { ok: false, reason: "READ_ONLY_PROCESS" };
  const read = store.read(TABLE, "/");
  if (!read || read.success !== true || !isPlainObject(read.data)) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `read ${TABLE}: ${(read && read.errorMsg) || "no data"}` };
  }
  const payload = structuredClone(read.data);
  const current = Array.isArray(payload.structureTypes) ? payload.structureTypes : [];
  if (!current.some((row) => isPlainObject(row) && !STATION_TYPE_IDS.includes(Number(row.typeID)))) {
    return { ok: false, reason: "VENDOR_NOT_SEEDED" };
  }
  const plan = upsertStationRows(current);
  const changed = [...plan.added, ...plan.updated].sort((left, right) => left - right);
  if (changed.length > 0) {
    let written;
    try {
      written = store.write(TABLE, "/", { ...payload, structureTypes: plan.rows });
    } catch (err) {
      return { ok: false, reason: "WRITE_FAILED", detail: messageOf(err) };
    }
    if (!written || written.success !== true) {
      return { ok: false, reason: "WRITE_FAILED", detail: (written && written.errorMsg) || "no result" };
    }
  }
  try {
    state.clearStructureCaches();
    const verified = verifyRows(state);
    if (!verified.ok) return verified;
  } catch (err) {
    return { ok: false, reason: "VERIFY_FAILED", detail: messageOf(err) };
  }
  const action = plan.added.length > 0 ? "added" : plan.updated.length > 0 ? "updated" : "unchanged";
  return { ok: true, action, typeIds: changed, added: plan.added.length, updated: plan.updated.length };
}

function describeStationTypes(result) {
  if (!result.ok) {
    return `stations: types not registered - ${result.reason}${result.detail ? `: ${result.detail}` : ""}; `
      + "outlands stations off";
  }
  if (result.action === "unchanged") return "stations: types unchanged";
  const parts = [];
  if (result.added > 0) parts.push(`added ${result.added}`);
  if (result.updated > 0) parts.push(`updated ${result.updated}`);
  return `stations: types ${parts.join(", ")}`;
}

module.exports = { STATE_MODULE, STORE_MODULE, TABLE, upsertStationRows, registerStationTypes, describeStationTypes };
