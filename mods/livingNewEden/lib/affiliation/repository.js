"use strict";

const { ORGS_TABLE, PILOTS_TABLE } = require("./schema");

const ORG_COLUMNS = "org_key, kind, origin, name, name_key, ticker, alliance_org_id, faction_id, relation, "
  + "home_region_id, home_system_id, evejs_id, durable, state, created_at, updated_at, version";
const PILOT_COLUMNS = "identity_key, origin, name, name_key, org_id, faction_id, relation, home_region_id, "
  + "evejs_character_id, durable, state, created_at, updated_at, version";

const SQL = Object.freeze({
  loadOrgs: `SELECT org_id, ${ORG_COLUMNS} FROM ${ORGS_TABLE} ORDER BY org_id LIMIT ?`,
  loadPilots: `SELECT pilot_id, ${PILOT_COLUMNS} FROM ${PILOTS_TABLE} ORDER BY pilot_id LIMIT ?`,
  insertOrg: `INSERT INTO ${ORGS_TABLE} (${ORG_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertPilot: `INSERT INTO ${PILOTS_TABLE} (${PILOT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  updatePilotOrg: `UPDATE ${PILOTS_TABLE} SET org_id = ?, updated_at = ?, version = version + 1 `
    + "WHERE pilot_id = ? AND version = ?",
  updateOrgAlliance: `UPDATE ${ORGS_TABLE} SET alliance_org_id = ?, updated_at = ?, version = version + 1 `
    + "WHERE org_id = ? AND version = ?",
  bindEveOrg: `UPDATE ${ORGS_TABLE} SET evejs_id = ?, updated_at = ?, version = version + 1 `
    + "WHERE org_id = ? AND version = ? AND evejs_id IS NULL",
  bindEvePilot: `UPDATE ${PILOTS_TABLE} SET evejs_character_id = ?, updated_at = ?, version = version + 1 `
    + "WHERE pilot_id = ? AND version = ? AND evejs_character_id IS NULL",
  updateOrgSync: `UPDATE ${ORGS_TABLE} SET name = ?, name_key = ?, ticker = ?, alliance_org_id = ?, faction_id = ?, `
    + "relation = ?, home_region_id = ?, home_system_id = ?, evejs_id = ?, state = ?, updated_at = ?, "
    + "version = version + 1 WHERE org_id = ? AND version = ?",
  updatePilotSync: `UPDATE ${PILOTS_TABLE} SET name = ?, name_key = ?, org_id = ?, faction_id = ?, relation = ?, `
    + "home_region_id = ?, evejs_character_id = ?, state = ?, updated_at = ?, version = version + 1 "
    + "WHERE pilot_id = ? AND version = ?",
  closeOrg: `UPDATE ${ORGS_TABLE} SET state = 'CLOSED', updated_at = ?, version = version + 1 `
    + "WHERE org_id = ? AND version = ? AND state = 'ACTIVE'",
  retirePilot: `UPDATE ${PILOTS_TABLE} SET state = 'RETIRED', updated_at = ?, version = version + 1 `
    + "WHERE pilot_id = ? AND version = ? AND state = 'ACTIVE'",
  deletePilot: `DELETE FROM ${PILOTS_TABLE} WHERE pilot_id = ? AND version = ?`,
  deleteOrg: `DELETE FROM ${ORGS_TABLE} WHERE org_id = ? AND version = ?`,
});

const statements = new WeakMap();

function stmt(tx, sql) {
  let byDb = statements.get(tx);
  if (byDb === undefined) {
    byDb = new Map();
    statements.set(tx, byDb);
  }
  let s = byDb.get(sql);
  if (s === undefined) {
    s = tx.prepare(sql);
    byDb.set(sql, s);
  }
  return s;
}

const num = (v) => (v === null || v === undefined ? 0 : Number(v));
const orNull = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);

function orgOf(r) {
  return Object.freeze({ orgId: num(r.org_id), orgKey: String(r.org_key), kind: String(r.kind),
    origin: String(r.origin), name: String(r.name), nameKey: r.name_key === null ? null : String(r.name_key),
    ticker: r.ticker === null ? null : String(r.ticker), allianceOrgId: num(r.alliance_org_id),
    factionId: num(r.faction_id), relation: String(r.relation), homeRegionId: num(r.home_region_id),
    homeSystemId: num(r.home_system_id), evejsId: num(r.evejs_id), durable: num(r.durable) === 1,
    state: String(r.state), createdAt: num(r.created_at), updatedAt: num(r.updated_at), version: num(r.version) });
}

function pilotOf(r) {
  return Object.freeze({ pilotId: num(r.pilot_id), identityKey: String(r.identity_key), origin: String(r.origin),
    name: String(r.name), nameKey: r.name_key === null ? null : String(r.name_key), orgId: num(r.org_id),
    factionId: num(r.faction_id), relation: String(r.relation), homeRegionId: num(r.home_region_id),
    evejsCharacterId: num(r.evejs_character_id), durable: num(r.durable) === 1, state: String(r.state),
    createdAt: num(r.created_at), updatedAt: num(r.updated_at), version: num(r.version) });
}

function loadAll(tx, orgLimit, pilotLimit) {
  const lim = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 1);
  return { orgs: stmt(tx, SQL.loadOrgs).all(lim(orgLimit)).map(orgOf),
    pilots: stmt(tx, SQL.loadPilots).all(lim(pilotLimit)).map(pilotOf) };
}

function insertOrg(tx, o) {
  const info = stmt(tx, SQL.insertOrg).run(o.orgKey, o.kind, o.origin, o.name, o.nameKey, o.ticker,
    orNull(o.allianceOrgId), o.factionId, o.relation, o.homeRegionId, o.homeSystemId, orNull(o.evejsId),
    o.durable ? 1 : 0, o.state, o.createdAt, o.updatedAt, o.version);
  return Number(info.lastInsertRowid);
}

function insertPilot(tx, p) {
  const info = stmt(tx, SQL.insertPilot).run(p.identityKey, p.origin, p.name, p.nameKey, orNull(p.orgId),
    p.factionId, p.relation, p.homeRegionId, orNull(p.evejsCharacterId), p.durable ? 1 : 0, p.state, p.createdAt,
    p.updatedAt, p.version);
  return Number(info.lastInsertRowid);
}

const changed = (info) => Number(info.changes) === 1;

function updatePilotOrg(tx, pilotId, orgId, expectedVersion, now) {
  return changed(stmt(tx, SQL.updatePilotOrg).run(orNull(orgId), now, pilotId, expectedVersion));
}

function updateOrgAlliance(tx, orgId, allianceOrgId, expectedVersion, now) {
  return changed(stmt(tx, SQL.updateOrgAlliance).run(orNull(allianceOrgId), now, orgId, expectedVersion));
}

function bindEveOrg(tx, orgId, evejsId, expectedVersion, now) {
  return changed(stmt(tx, SQL.bindEveOrg).run(evejsId, now, orgId, expectedVersion));
}

function bindEvePilot(tx, pilotId, evejsCharacterId, expectedVersion, now) {
  return changed(stmt(tx, SQL.bindEvePilot).run(evejsCharacterId, now, pilotId, expectedVersion));
}

function updateOrgSync(tx, o, expectedVersion) {
  return changed(stmt(tx, SQL.updateOrgSync).run(o.name, o.nameKey, o.ticker, orNull(o.allianceOrgId), o.factionId,
    o.relation, o.homeRegionId, o.homeSystemId, orNull(o.evejsId), o.state, o.updatedAt, o.orgId, expectedVersion));
}

function updatePilotSync(tx, p, expectedVersion) {
  return changed(stmt(tx, SQL.updatePilotSync).run(p.name, p.nameKey, orNull(p.orgId), p.factionId, p.relation,
    p.homeRegionId, orNull(p.evejsCharacterId), p.state, p.updatedAt, p.pilotId, expectedVersion));
}

function closeOrg(tx, orgId, expectedVersion, now) {
  return changed(stmt(tx, SQL.closeOrg).run(now, orgId, expectedVersion));
}

function retirePilot(tx, pilotId, expectedVersion, now) {
  return changed(stmt(tx, SQL.retirePilot).run(now, pilotId, expectedVersion));
}

function deletePilot(tx, pilotId, expectedVersion) {
  return changed(stmt(tx, SQL.deletePilot).run(pilotId, expectedVersion));
}

function deleteOrg(tx, orgId, expectedVersion) {
  return changed(stmt(tx, SQL.deleteOrg).run(orgId, expectedVersion));
}

module.exports = { loadAll, insertOrg, insertPilot, updatePilotOrg, updateOrgAlliance, bindEveOrg, bindEvePilot,
  updateOrgSync, updatePilotSync, closeOrg, retirePilot, deletePilot, deleteOrg, orgOf, pilotOf };
