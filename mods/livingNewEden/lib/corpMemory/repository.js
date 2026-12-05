"use strict";

const { TABLE } = require("./schema");

const COLUMNS = "owner_id, character_id, owner_kind, faction_id, heat, heat_at, kills, thefts, helps, first_at, "
  + "last_kill_at, last_victim_id, last_theft_at, last_theft_key, favor, favor_at, last_help_at, last_help_key, "
  + "last_system_id, last_kind, version";

const SQL = Object.freeze({
  loadAll: `SELECT ${COLUMNS} FROM ${TABLE} ORDER BY owner_id, character_id LIMIT ?`,
  get: `SELECT ${COLUMNS} FROM ${TABLE} WHERE owner_id = ? AND character_id = ?`,
  insert: `INSERT INTO ${TABLE} (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) `
    + "ON CONFLICT (owner_id, character_id) DO NOTHING",
  update: `UPDATE ${TABLE} SET owner_kind = ?, faction_id = ?, heat = ?, heat_at = ?, kills = ?, thefts = ?, `
    + "helps = ?, last_kill_at = ?, last_victim_id = ?, last_theft_at = ?, last_theft_key = ?, favor = ?, "
    + "favor_at = ?, last_help_at = ?, last_help_key = ?, last_system_id = ?, last_kind = ?, version = ? "
    + "WHERE owner_id = ? AND character_id = ? AND version = ?",
  delete: `DELETE FROM ${TABLE} WHERE owner_id = ? AND character_id = ? AND version = ?`,
  scanAll: `SELECT ${COLUMNS} FROM ${TABLE} ORDER BY owner_id, character_id`,
  scanAfter: `SELECT ${COLUMNS} FROM ${TABLE} WHERE owner_id > ? OR (owner_id = ? AND character_id > ?) `
    + "ORDER BY owner_id, character_id",
  scanUpTo: `SELECT ${COLUMNS} FROM ${TABLE} WHERE owner_id < ? OR (owner_id = ? AND character_id <= ?) `
    + "ORDER BY owner_id, character_id",
});

const num = (v) => Number(v);

function rowOf(r) {
  if (!r) return null;
  return Object.freeze({ ownerId: num(r.owner_id), characterId: num(r.character_id), ownerKind: String(r.owner_kind),
    factionId: num(r.faction_id), heat: num(r.heat), heatAt: num(r.heat_at), kills: num(r.kills),
    thefts: num(r.thefts), helps: num(r.helps), firstAt: num(r.first_at), lastKillAt: num(r.last_kill_at),
    lastVictimId: num(r.last_victim_id), lastTheftAt: num(r.last_theft_at), lastTheftKey: String(r.last_theft_key),
    favor: num(r.favor), favorAt: num(r.favor_at), lastHelpAt: num(r.last_help_at),
    lastHelpKey: String(r.last_help_key), lastSystemId: num(r.last_system_id), lastKind: String(r.last_kind),
    version: num(r.version) });
}

function loadAll(db, limit) {
  const n = Number.isSafeInteger(limit) && limit > 0 ? limit : 1;
  return db.prepare(SQL.loadAll).all(n).map(rowOf);
}

function getInTx(tx, ownerId, characterId) {
  return rowOf(tx.prepare(SQL.get).get(ownerId, characterId));
}

function insertInTx(tx, row) {
  const info = tx.prepare(SQL.insert).run(row.ownerId, row.characterId, row.ownerKind, row.factionId, row.heat,
    row.heatAt, row.kills, row.thefts, row.helps, row.firstAt, row.lastKillAt, row.lastVictimId, row.lastTheftAt,
    row.lastTheftKey, row.favor, row.favorAt, row.lastHelpAt, row.lastHelpKey, row.lastSystemId, row.lastKind,
    row.version);
  return Number(info.changes) === 1 ? { ok: true } : { ok: false, reason: "CAS_CONFLICT" };
}

function updateInTx(tx, row, expectedVersion) {
  const info = tx.prepare(SQL.update).run(row.ownerKind, row.factionId, row.heat, row.heatAt, row.kills,
    row.thefts, row.helps, row.lastKillAt, row.lastVictimId, row.lastTheftAt, row.lastTheftKey, row.favor,
    row.favorAt, row.lastHelpAt, row.lastHelpKey, row.lastSystemId, row.lastKind, row.version, row.ownerId,
    row.characterId, expectedVersion);
  return Number(info.changes) === 1 ? { ok: true } : { ok: false, reason: "CAS_CONFLICT" };
}

function deleteInTx(tx, row) {
  const info = tx.prepare(SQL.delete).run(row.ownerId, row.characterId, row.version);
  return Number(info.changes) === 1 ? { ok: true } : { ok: false, reason: "CAS_CONFLICT" };
}

function scanInTx(tx, cursor, limit, isVictim) {
  const victims = [];
  let examined = 0;
  let last = cursor;
  const passes = cursor
    ? [() => tx.prepare(SQL.scanAfter).iterate(cursor.ownerId, cursor.ownerId, cursor.characterId),
      () => tx.prepare(SQL.scanUpTo).iterate(cursor.ownerId, cursor.ownerId, cursor.characterId)]
    : [() => tx.prepare(SQL.scanAll).iterate()];
  for (const pass of passes) {
    if (victims.length >= limit) break;
    for (const raw of pass()) {
      const row = rowOf(raw);
      examined += 1;
      last = { ownerId: row.ownerId, characterId: row.characterId };
      if (isVictim(row)) victims.push(row);
      if (victims.length >= limit) break;
    }
  }
  return { victims, examined, cursor: last };
}

module.exports = { loadAll, getInTx, insertInTx, updateInTx, deleteInTx, scanInTx, rowOf };
