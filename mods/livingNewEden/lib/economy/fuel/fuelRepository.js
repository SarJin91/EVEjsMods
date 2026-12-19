"use strict";

const { defineTable, updateWithVersion, toBind } = require("../../persistence/repository");
const S = require("./schema");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const TABLE = defineTable({ name: S.RESERVES_TABLE, idColumn: "faction_id",
  columns: ["units", "spent_total", "bought_total", "shortfall_total", "updated_at"] });
const TANKS = defineTable({ name: S.FLEET_TANKS_TABLE, idColumn: "fleet_id",
  columns: ["units", "capacity_units", "updated_at"] });
const MAX_FLEET_ID = 64;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isFleetId = (v) => typeof v === "string" && v !== "" && v.length <= MAX_FLEET_ID;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isUnits = (v) => Number.isSafeInteger(v) && v >= 0 && v <= S.MAX_UNITS;
const isKey = (v) => typeof v === "string" && v !== "";
const invalid = (detail) => ({ ok: false, reason: "FUEL_INVALID_INPUT", detail });
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const addTotal = (total, n) => Math.min(Number.MAX_SAFE_INTEGER, total + n);

function toReserve(row) {
  return Object.freeze({ factionId: Number(row.faction_id), units: Number(row.units),
    seededUnits: Number(row.seeded_units), spentTotal: Number(row.spent_total), boughtTotal: Number(row.bought_total),
    shortfallTotal: Number(row.shortfall_total), updatedAt: Number(row.updated_at), version: Number(row.version) });
}

function toTank(row) {
  return Object.freeze({ fleetId: row.fleet_id, units: Number(row.units), capacity: Number(row.capacity_units),
    updatedAt: Number(row.updated_at), version: Number(row.version) });
}

function createFuelRepository(deps) {
  const journal = deps && deps.journal;
  if (!journal || typeof journal.applyOnce !== "function") throw new TypeError("fuelRepository: journal");
  const cache = new WeakMap();

  function stmts(db) {
    let s = cache.get(db);
    if (s) return s;
    const T = S.RESERVES_TABLE;
    s = {
      byId: db.prepare(`SELECT * FROM ${T} WHERE faction_id = ?`),
      insert: db.prepare(`INSERT INTO ${T} (faction_id, units, seeded_units, spent_total, bought_total, shortfall_total,
        updated_at, version) VALUES (?, ?, ?, 0, 0, 0, ?, 1)`),
      factions: db.prepare(`SELECT faction_id FROM ${T} ORDER BY faction_id`),
      tankById: db.prepare(`SELECT * FROM ${S.FLEET_TANKS_TABLE} WHERE fleet_id = ?`),
      insertTank: db.prepare(`INSERT INTO ${S.FLEET_TANKS_TABLE} (fleet_id, units, capacity_units, updated_at, version)
        VALUES (?, ?, ?, ?, 1)`),
      deleteTank: db.prepare(`DELETE FROM ${S.FLEET_TANKS_TABLE} WHERE fleet_id = ?`),
      tanksAfter: db.prepare(`SELECT fleet_id FROM ${S.FLEET_TANKS_TABLE} WHERE fleet_id > ? ORDER BY fleet_id
        LIMIT ?`),
    };
    cache.set(db, s);
    return s;
  }

  const unwrap = (r) => (r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r);

  function read(db, factionId) {
    const row = stmts(db).byId.get(toBind(factionId));
    return row ? toReserve(row) : null;
  }

  function getInTx(tx, factionId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(factionId)) return invalid("factionId");
    return { ok: true, reserve: read(tx, factionId) };
  }

  function listFactionIdsInTx(tx) {
    if (txMissing(tx)) return TX_REQUIRED;
    return { ok: true, factionIds: stmts(tx).factions.all().map((r) => Number(r.faction_id)) };
  }

  function seedIfMissingInTx(tx, spec, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!isId(s0.factionId) || !isUnits(s0.units) || !isTime(s0.at) || !isKey(key)) return invalid("seed");
    const prior = read(tx, s0.factionId);
    if (prior) return { ok: true, seeded: false, reserve: prior };
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.AGGREGATE, id: s0.factionId }, eventType: S.EVENT_SEED,
      payload: { factionId: s0.factionId } }, (db) => {
      stmts(db).insert.run(toBind(s0.factionId), toBind(s0.units), toBind(s0.units), toBind(s0.at));
      return { ok: true };
    });
    if (!r.ok) return unwrap(r);
    const reserve = read(tx, s0.factionId);
    if (!reserve) return { ok: false, reason: "FUEL_RESERVE_MISSING", detail: key };
    return { ok: true, seeded: r.duplicate !== true, reserve };
  }

  function debitInTx(tx, spec) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!isId(s0.factionId) || !isUnits(s0.units) || typeof s0.partial !== "boolean" || !isTime(s0.at)) {
      return invalid("debit");
    }
    const row = read(tx, s0.factionId);
    if (!row) return { ok: false, reason: "FUEL_RESERVE_MISSING", detail: String(s0.factionId) };
    if (row.units < s0.units && !s0.partial) {
      return { ok: false, reason: S.GATE_FUEL_SHORT, need: s0.units, have: row.units };
    }
    const paid = Math.min(row.units, s0.units);
    const short = s0.units - paid;
    if (s0.units === 0) return { ok: true, paid: 0, short: 0, units: row.units };
    const u = updateWithVersion(tx, TABLE, s0.factionId, row.version, { units: row.units - paid,
      spent_total: addTotal(row.spentTotal, paid), shortfall_total: addTotal(row.shortfallTotal, short),
      updated_at: Math.max(row.updatedAt, s0.at) });
    if (!u.ok) return u;
    return { ok: true, paid, short, units: row.units - paid };
  }

  function creditInTx(tx, spec, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!isId(s0.factionId) || !isUnits(s0.units) || s0.units < 1 || !isTime(s0.at) || !isKey(key)
      || !isUnits(s0.cap) || s0.cap < 1) {
      return invalid("credit");
    }
    let added = 0;
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.AGGREGATE, id: s0.factionId },
      eventType: S.EVENT_CREDIT, payload: { factionId: s0.factionId, units: s0.units } }, (db) => {
      const row = read(db, s0.factionId);
      if (!row) return { ok: false, reason: "FUEL_RESERVE_MISSING", detail: String(s0.factionId) };
      added = Math.max(0, Math.min(s0.units, s0.cap - row.units));
      if (added === 0) return { ok: true };
      return updateWithVersion(db, TABLE, s0.factionId, row.version, { units: row.units + added,
        bought_total: addTotal(row.boughtTotal, added), updated_at: Math.max(row.updatedAt, s0.at) });
    });
    if (!r.ok) return unwrap(r);
    return { ok: true, duplicate: r.duplicate === true, added, reserve: read(tx, s0.factionId) };
  }

  function readTank(db, fleetId) {
    const row = stmts(db).tankById.get(fleetId);
    return row ? toTank(row) : null;
  }

  function getTankInTx(tx, fleetId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isFleetId(fleetId)) return invalid("fleetId");
    return { ok: true, tank: readTank(tx, fleetId) };
  }

  function writeTankInTx(tx, spec) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!isFleetId(s0.fleetId) || !isUnits(s0.capacity) || s0.capacity < 1 || !isUnits(s0.units)
      || s0.units > s0.capacity || !isTime(s0.at)) return invalid("tank");
    const row = readTank(tx, s0.fleetId);
    if (!row) {
      stmts(tx).insertTank.run(s0.fleetId, toBind(s0.units), toBind(s0.capacity), toBind(s0.at));
      return { ok: true, units: s0.units, capacity: s0.capacity };
    }
    const u = updateWithVersion(tx, TANKS, s0.fleetId, row.version, { units: s0.units, capacity_units: s0.capacity,
      updated_at: Math.max(row.updatedAt, s0.at) });
    if (!u.ok) return u;
    return { ok: true, units: s0.units, capacity: s0.capacity };
  }

  function creditTankInTx(tx, spec, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!isFleetId(s0.fleetId) || !isUnits(s0.units) || s0.units < 1 || !isTime(s0.at) || !isKey(key)) {
      return invalid("tankCredit");
    }
    let added = 0;
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.TANK_AGGREGATE, id: s0.fleetId },
      eventType: S.EVENT_TANK_CREDIT, payload: { fleetId: s0.fleetId, units: s0.units } }, (db) => {
      const row = readTank(db, s0.fleetId);
      if (!row) return { ok: true };
      added = Math.max(0, Math.min(s0.units, row.capacity - row.units));
      if (added === 0) return { ok: true };
      return updateWithVersion(db, TANKS, s0.fleetId, row.version, { units: row.units + added,
        updated_at: Math.max(row.updatedAt, s0.at) });
    });
    if (!r.ok) return unwrap(r);
    return { ok: true, duplicate: r.duplicate === true, added, tank: readTank(tx, s0.fleetId) };
  }

  function deleteTankInTx(tx, fleetId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isFleetId(fleetId)) return invalid("fleetId");
    return { ok: true, deleted: stmts(tx).deleteTank.run(fleetId).changes };
  }

  function listTankIdsAfterInTx(tx, after, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (typeof after !== "string" || !Number.isSafeInteger(limit) || limit < 1) return invalid("listTankIdsAfter");
    const rows = stmts(tx).tanksAfter.all(after, toBind(limit + 1));
    return { ok: true, fleetIds: rows.slice(0, limit).map((r) => String(r.fleet_id)), truncated: rows.length > limit };
  }

  return Object.freeze({ getInTx, listFactionIdsInTx, seedIfMissingInTx, debitInTx, creditInTx, getTankInTx,
    writeTankInTx, creditTankInTx, deleteTankInTx, listTankIdsAfterInTx });
}

const totalsCache = new WeakMap();

function reserveTotalsInTx(tx) {
  if (txMissing(tx)) return TX_REQUIRED;
  let stmt = totalsCache.get(tx);
  if (!stmt) {
    stmt = tx.prepare(`SELECT COUNT(*) AS factions, COALESCE(SUM(units), 0) AS units,
      COALESCE(SUM(spent_total), 0) AS spent, COALESCE(SUM(bought_total), 0) AS bought,
      COALESCE(SUM(shortfall_total), 0) AS shortfall FROM ${S.RESERVES_TABLE}`);
    totalsCache.set(tx, stmt);
  }
  const row = stmt.get();
  return { ok: true, totals: Object.freeze({ factions: Number(row.factions), units: Number(row.units),
    spent: Number(row.spent), bought: Number(row.bought), shortfall: Number(row.shortfall) }) };
}

module.exports = { createFuelRepository, toReserve, reserveTotalsInTx };
