"use strict";

const { SYSTEM_ID_SPACES } = require("../adapter/staticMapData");

const END_REASON = "HOME_OUTSIDE_MAP";
const { known } = SYSTEM_ID_SPACES;

/** Wormhole systems are on every map, so only known space can be outside of it. */
function isOutside(systemId, isOnMap) {
  return systemId !== null && systemId >= known.min && systemId <= known.max && isOnMap(systemId) !== true;
}

function listCorpsOutsideMap(db, isOnMap) {
  return db.prepare("SELECT c.corp_id, c.state, c.home_system_id, c.ceo_character_id, c.ceo_source_corporation_id, "
    + "h.staging_system_id FROM world_free_corps c LEFT JOIN world_free_corp_wh_homes h ON h.corp_id = c.corp_id "
    + "AND h.open = 1 WHERE c.open = 1 ORDER BY c.corp_id").all()
    .filter((r) => [r.home_system_id, r.staging_system_id].some((id) => isOutside(id === null ? null : Number(id),
      isOnMap)))
    .map((r) => ({ corpId: Number(r.corp_id), founding: r.state === "FOUNDING",
      ceoCharacterId: r.ceo_character_id === null ? null : Number(r.ceo_character_id),
      ceoSourceCorporationId: r.ceo_source_corporation_id === null ? null : Number(r.ceo_source_corporation_id) }));
}

/** The rows stay closed instead of deleted: a corporation id and its identity in the game are never used again. */
function closeCorps(db, corps, now) {
  if (corps.length === 0) return 0;
  const close = db.prepare("UPDATE world_free_corps SET state = ?, open = 0, ended_at = ?, end_reason = ?, "
    + "updated_at = ?, version = version + 1 WHERE corp_id = ? AND open = 1");
  const closeWhHome = db.prepare("UPDATE world_free_corp_wh_homes SET open = 0, ended_at = ?, end_reason = ?, "
    + "cargo_loot_isk = 0, cargo_gas_isk = 0, cargo_venture_seq = NULL, updated_at = ?, version = version + 1 "
    + "WHERE corp_id = ? AND open = 1");
  const freeMembers = db.prepare("UPDATE world_free_corp_members SET corp_id = NULL, state = 'FREE', joined_at = NULL, "
    + "moves = moves + 1, left_at = ?, updated_at = ?, version = version + 1 WHERE corp_id = ?");
  const returnCeo = db.prepare("INSERT OR IGNORE INTO world_free_corp_members (character_id, origin_corp_id, corp_id, "
    + "state, vendor_corporation_id, moves, joined_at, left_at, updated_at, version) "
    + "VALUES (?, ?, NULL, 'FREE', ?, 1, NULL, ?, ?, 1)");
  let closed = 0;
  for (const c of corps) {
    closed += close.run(c.founding ? "REFUSED" : "DISSOLVED", now, END_REASON, now, c.corpId).changes;
    closeWhHome.run(now, END_REASON, now, c.corpId);
    freeMembers.run(now, now, c.corpId);
    if (c.founding && c.ceoCharacterId !== null && c.ceoSourceCorporationId !== null) {
      returnCeo.run(c.ceoCharacterId, c.corpId, c.ceoSourceCorporationId, now, now);
    }
  }
  return closed;
}

module.exports = { END_REASON, listCorpsOutsideMap, closeCorps };
