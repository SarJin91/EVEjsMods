"use strict";

const { STATE_TABLE_NAME } = require("./schema");
const { FACTIONS_TABLE_NAME } = require("../strategy/schema");
const { listCorpsOutsideMap } = require("../freeCorps/mapScope");

const MARKER_KEY = "world:galaxy:v1";
const MARKER_EVENT = "WORLD_GALAXY";
const MARKER_AGGREGATE = Object.freeze({ type: "world_seed", id: "galaxy" });

const REASON = Object.freeze({
  WITHOUT: "WORLD_SEEDED_WITHOUT_GALAXY",
  WITH: "WORLD_SEEDED_WITH_GALAXY",
  OTHER: "WORLD_SEEDED_WITH_OTHER_GALAXY",
  CHECK_FAILED: "GALAXY_WORLD_CHECK_FAILED",
});

const MAP_TABLES = Object.freeze([STATE_TABLE_NAME, FACTIONS_TABLE_NAME, "virtual_fleets", "world_npc_pilots",
  "world_npc_corps"]);
const CORPS_DETAIL = "free corporations live outside this galaxy, run resetWorld.js with --galaxy";

function mapTablesEmptyInTx(tx) {
  return MAP_TABLES.every((table) => tx.prepare(`SELECT 1 AS n FROM ${table} LIMIT 1`).get() === undefined);
}

function seededRefusal(tx, isOnMap) {
  if (!mapTablesEmptyInTx(tx)) return { ok: false, reason: REASON.WITHOUT };
  return listCorpsOutsideMap(tx, isOnMap).length > 0 ? { ok: false, reason: REASON.WITHOUT, detail: CORPS_DETAIL } : null;
}

function checkInTx(tx, journal, galaxyHash, isOnMap) {
  const found = journal.findByKey(tx, MARKER_KEY);
  if (!found.ok) return found;
  if (galaxyHash === null) return found.found ? { ok: false, reason: REASON.WITH } : { ok: true };
  if (found.found) {
    const payload = found.entry.payload || {};
    return payload.galaxy === galaxyHash ? { ok: true } : { ok: false, reason: REASON.OTHER };
  }
  const refusal = seededRefusal(tx, isOnMap);
  if (refusal !== null) return refusal;
  return journal.applyOnce(tx, { key: MARKER_KEY, aggregate: MARKER_AGGREGATE, eventType: MARKER_EVENT,
    payload: { galaxy: galaxyHash } }, () => ({ ok: true }));
}

/**
 * Compares the galaxy of this start with the galaxy the world was seeded on. A new world gets the galaxy recorded.
 * A reset keeps the free corporations, so those with a home on the map do not make the world an old one.
 * @param {{store:object, journal:object, galaxyHash:string|null, isOnMap?:Function}} input
 * @returns {{ok:true}|{ok:false, reason:string, detail?:string}}
 */
function checkGalaxyWorld({ store, journal, galaxyHash, isOnMap }) {
  const r = store.transaction("world.galaxy.check", (tx) => checkInTx(tx, journal, galaxyHash, isOnMap));
  const value = r.ok ? r.value : r;
  if (value.ok === true) return { ok: true };
  if (Object.values(REASON).includes(value.reason)) {
    return { ok: false, reason: value.reason, ...(value.detail ? { detail: value.detail } : {}) };
  }
  return galaxyHash === null ? { ok: true }
    : { ok: false, reason: REASON.CHECK_FAILED, detail: String(value.reason) };
}

module.exports = { checkGalaxyWorld, mapTablesEmptyInTx, MARKER_KEY, REASON };
