"use strict";

const C = require("../civil/schema");

const UPWELL_KIND = "upwell";
const T = C.TABLE_NAME;
const LIVE_SQL = `state IN ('${C.ANCHORING}','${C.ONLINE}')`;
const LOST_NATIVE = "LOST_NATIVE";
const NATIVE = Object.freeze({ DESTROYED: "DESTROYED", DUPLICATE: "DUPLICATE", STALE: "STALE_DESTRUCTION" });
const MAX_PROJECTED_CAP = 1000;
const MAX_CIVIL_ID_LENGTH = 64;
const BAND_RANK_SQL = `CASE band ${C.BANDS.map((b, i) => `WHEN '${b}' THEN ${i}`).join(" ")} ELSE ${C.BANDS.length} END`;
const COLUMNS = "civil_id, owner_faction_id, owner_corporation_id, system_id, band, type_id, name, state, "
  + "state_until_at, evejs_item_id, created_at, version, role";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCivilId = (v) => typeof v === "string" && v !== "" && v.length <= MAX_CIVIL_ID_LENGTH;
const numOrNull = (v) => (v === null || v === undefined ? null : Number(v));
const invalid = (detail) => ({ ok: false, reason: "INVALID_INPUT", detail });
const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const txMissing = (db) => !db || typeof db.prepare !== "function";
const detailOf = (err) => String((err && err.message) || err).slice(0, 120);

const SQL = Object.freeze({
  projected: `SELECT ${COLUMNS} FROM ${T} WHERE evejs_item_id IS NOT NULL AND ${LIVE_SQL} ORDER BY civil_id LIMIT ?`,
  destroyed: `SELECT ${COLUMNS} FROM ${T} WHERE evejs_item_id IS NOT NULL AND state = '${C.DESTROYED}' `
    + "ORDER BY updated_at DESC, civil_id LIMIT ?",
  candidates: `SELECT ${COLUMNS} FROM ${T} WHERE evejs_item_id IS NULL AND ${LIVE_SQL} `
    + "AND system_id NOT IN (SELECT value FROM json_each(?)) "
    + "ORDER BY CASE WHEN system_id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END, "
    + `${BAND_RANK_SQL}, created_at, civil_id LIMIT ?`,
  one: `SELECT ${COLUMNS} FROM ${T} WHERE civil_id = ?`,
  byItem: `SELECT civil_id FROM ${T} WHERE evejs_item_id = ?`,
  record: `UPDATE ${T} SET evejs_item_id = ?, rigs_fitted_at = NULL, updated_at = ?, version = version + 1 `
    + "WHERE civil_id = ? AND version = ? "
    + `AND ${LIVE_SQL}`,
  lost: `UPDATE ${T} SET state = '${C.DESTROYED}', lost_reason = '${LOST_NATIVE}', state_until_at = NULL, `
    + `updated_at = ?, version = version + 1 WHERE civil_id = ? AND version = ? AND ${LIVE_SQL}`,
});

const cache = new WeakMap();
function stmt(db, sql) {
  let byText = cache.get(db);
  if (!byText) {
    byText = new Map();
    cache.set(db, byText);
  }
  let s = byText.get(sql);
  if (!s) {
    s = db.prepare(sql);
    byText.set(sql, s);
  }
  return s;
}

function idList(values) {
  const out = [];
  for (const v of values || []) {
    const n = Number(v);
    if (isId(n)) out.push(n);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function createCivilProjectionSource(deps) {
  const { store, settings } = deps;
  const txName = typeof deps.txName === "string" && deps.txName !== "" ? deps.txName : "civilStructures.projection";
  const excluded = JSON.stringify(idList(settings.excludeSystemIds));
  const kindOf = typeof deps.kindOfFaction === "function" ? deps.kindOfFaction : () => null;
  const getPlayerSystemIds = typeof deps.getPlayerSystemIds === "function" ? deps.getPlayerSystemIds : () => [];

  function dockingOf(row) {
    let kind = null;
    try {
      kind = kindOf(Number(row.owner_faction_id));
    } catch (_err) {
      kind = null;
    }
    const pirate = kind === null ? row.band === C.PIRATE_BAND : kind === C.PIRATE_KIND;
    return pirate ? settings.dockingPirate : settings.dockingEmpire;
  }

  function toRecord(row) {
    return Object.freeze({
      stationId: row.civil_id,
      kind: UPWELL_KIND,
      factionId: Number(row.owner_faction_id),
      ownerCorporationId: Number(row.owner_corporation_id),
      systemId: Number(row.system_id),
      band: row.band,
      role: row.role,
      typeId: Number(row.type_id),
      name: typeof row.name === "string" && row.name !== "" ? row.name : null,
      state: row.state,
      stateUntilAt: numOrNull(row.state_until_at),
      evejsItemId: numOrNull(row.evejs_item_id),
      position: null,
      docking: dockingOf(row),
      createdAt: Number(row.created_at),
      version: Number(row.version),
    });
  }

  function playerSystems() {
    try {
      return JSON.stringify(idList(getPlayerSystemIds()));
    } catch (_err) {
      return "[]";
    }
  }

  function listLiveStations(db) {
    if (txMissing(db)) return TX_REQUIRED;
    const projected = stmt(db, SQL.projected).all(MAX_PROJECTED_CAP + 1);
    const truncated = projected.length > MAX_PROJECTED_CAP;
    const kept = projected.slice(0, MAX_PROJECTED_CAP);
    const destroyed = settings.maxProjected > 0 ? stmt(db, SQL.destroyed).all(settings.maxProjected) : [];
    const slots = Math.max(0, settings.maxProjected - kept.length);
    const candidates = slots > 0 ? stmt(db, SQL.candidates).all(excluded, playerSystems(), slots) : [];
    return { ok: true, records: [...kept, ...destroyed, ...candidates].map(toRecord), truncated };
  }

  function getStation(db, civilId) {
    if (txMissing(db)) return TX_REQUIRED;
    if (!isCivilId(civilId)) return invalid("stationId");
    const row = stmt(db, SQL.one).get(civilId);
    return { ok: true, record: row ? toRecord(row) : null };
  }

  function recordProjection(db, projection) {
    if (txMissing(db)) return TX_REQUIRED;
    const p = projection || {};
    if (!isCivilId(p.stationId)) return invalid("projection.stationId");
    if (!isId(p.evejsItemId)) return invalid("projection.evejsItemId");
    if (!isTime(p.at)) return invalid("projection.at");
    const holder = stmt(db, SQL.byItem).get(p.evejsItemId);
    if (holder && holder.civil_id !== p.stationId) return { ok: false, reason: "ITEM_TAKEN" };
    const row = stmt(db, SQL.one).get(p.stationId);
    if (!row) return { ok: false, reason: "ROW_NOT_FOUND" };
    if (numOrNull(row.evejs_item_id) === p.evejsItemId) return { ok: true, duplicate: true };
    if (row.state === C.DESTROYED) return { ok: false, reason: "DESTROYED" };
    const info = stmt(db, SQL.record).run(p.evejsItemId, p.at, p.stationId, Number(row.version));
    return Number(info.changes) === 1 ? { ok: true } : { ok: false, reason: "VERSION_CONFLICT" };
  }

  function applyNativeDestruction(input) {
    const i = input || {};
    if (!isCivilId(i.stationId) || !isId(i.structureId) || !isTime(i.at)) return invalid("nativeDestruction");
    let tx;
    try {
      tx = store.transaction(`${txName}.native`, (db) => {
        const row = stmt(db, SQL.one).get(i.stationId);
        if (!row) return { ok: true, outcome: NATIVE.STALE };
        if (row.state === C.DESTROYED) return { ok: true, outcome: NATIVE.DUPLICATE };
        if (numOrNull(row.evejs_item_id) !== i.structureId) return { ok: true, outcome: NATIVE.STALE };
        const info = stmt(db, SQL.lost).run(i.at, i.stationId, Number(row.version));
        return Number(info.changes) === 1 ? { ok: true, outcome: NATIVE.DESTROYED }
          : { ok: false, reason: "VERSION_CONFLICT" };
      });
    } catch (err) {
      return { ok: false, reason: "TX_FAILED", detail: detailOf(err) };
    }
    if (!tx || !tx.ok) return { ok: false, reason: String((tx && tx.reason) || "TX_FAILED") };
    return tx.value;
  }

  return Object.freeze({ listLiveStations, getStation, recordProjection, applyNativeDestruction });
}

module.exports = { createCivilProjectionSource, LOST_NATIVE, NATIVE, MAX_PROJECTED_CAP };
