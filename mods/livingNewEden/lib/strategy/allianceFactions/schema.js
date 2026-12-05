"use strict";

const { STRUCTURE_TYPE_IDS } = require("../../stations/data/structureTypes");
const { DESTROYED_STATION_STATE } = require("../../stations/schema");

const BINDINGS_TABLE = "world_alliance_factions";

const STATE = Object.freeze({ FREE: 0, ACTIVE: 1, DEACTIVATING: 2, RETIRED: 3 });
const STATE_NAMES = Object.freeze(["FREE", "ACTIVE", "DEACTIVATING", "RETIRED"]);
const REASON = Object.freeze({ NONE: 0, LOW: 1, DISSOLVED: 2, MISSING: 3 });
const REASON_NAMES = Object.freeze(["none", "low", "dissolved", "missing"]);
const REFUND = Object.freeze({ NONE: 0, PENDING: 1, DONE: 2 });
const ISK_MAX = 1000000000000000;

const DDL = `
CREATE TABLE world_alliance_factions (
  faction_id      INTEGER PRIMARY KEY CHECK (faction_id BETWEEN 590001 AND 590008),
  gen             INTEGER NOT NULL CHECK (gen >= 0),
  state           INTEGER NOT NULL CHECK (state BETWEEN 0 AND 3),
  alliance_id     INTEGER NOT NULL DEFAULT 0 CHECK (alliance_id >= 0),
  home_system_id  INTEGER NOT NULL DEFAULT 0 CHECK (home_system_id >= 0),
  region_id       INTEGER NOT NULL DEFAULT 0 CHECK (region_id >= 0),
  reason          INTEGER NOT NULL DEFAULT 0 CHECK (reason BETWEEN 0 AND 3),
  activated_at    INTEGER NOT NULL DEFAULT 0 CHECK (activated_at >= 0),
  state_since     INTEGER NOT NULL DEFAULT 0 CHECK (state_since >= 0),
  low_since       INTEGER NOT NULL DEFAULT 0 CHECK (low_since >= 0),
  swept_isk       INTEGER NOT NULL DEFAULT 0 CHECK (swept_isk BETWEEN 0 AND 1000000000000000),
  refund_isk      INTEGER NOT NULL DEFAULT 0 CHECK (refund_isk BETWEEN 0 AND 1000000000000000),
  refund_state    INTEGER NOT NULL DEFAULT 0 CHECK (refund_state BETWEEN 0 AND 2),
  version         INTEGER NOT NULL CHECK (version >= 1)
) STRICT;
CREATE UNIQUE INDEX world_alliance_factions_alliance ON world_alliance_factions (alliance_id) WHERE state IN (1, 2);
ALTER TABLE world_npc_alliances ADD COLUMN faction_id   INTEGER NOT NULL DEFAULT 0 CHECK (faction_id >= 0);
ALTER TABLE world_npc_alliances ADD COLUMN faction_gen  INTEGER NOT NULL DEFAULT 0 CHECK (faction_gen >= 0);
ALTER TABLE world_npc_alliances ADD COLUMN escrow_isk   INTEGER NOT NULL DEFAULT 0 CHECK (escrow_isk >= 0);
ALTER TABLE world_npc_alliances ADD COLUMN escrow_hulls TEXT    NOT NULL DEFAULT '0,0,0,0,0';
ALTER TABLE world_npc_alliances ADD COLUMN escrow_seq   INTEGER NOT NULL DEFAULT 0 CHECK (escrow_seq >= 0);
ALTER TABLE world_npc_alliances ADD COLUMN refund_gen   INTEGER NOT NULL DEFAULT 0 CHECK (refund_gen >= 0);
`;

function upAllianceFactions(db) {
  db.exec(DDL);
}

function upAllianceStationTypes(db) {
  db.prepare(`UPDATE world_stations SET type_id = ?, version = version + 1
    WHERE origin = 'alliance' AND type_id IS NULL AND state <> ?`).run(STRUCTURE_TYPE_IDS.astrahus,
    DESTROYED_STATION_STATE);
}

function upAllianceEscrowMinerals(db) {
  db.exec("ALTER TABLE world_npc_alliances ADD COLUMN escrow_minerals INTEGER NOT NULL DEFAULT 0 "
    + "CHECK (escrow_minerals >= 0);");
}

const KEY = Object.freeze({
  slot: (slot) => `allyfac:slot:${slot}`,
  faction: (slot) => `allyfac:faction:${slot}`,
  activate: (slot, gen) => `allyfac:activate:${slot}:${gen}`,
  low: (slot, gen, lowSince) => `allyfac:low:${slot}:${gen}:${lowSince}`,
  deact: (slot, gen) => `allyfac:deact:${slot}:${gen}`,
  fleet: (slot, gen, fleetId) => `allyfac:fleet:${slot}:${gen}:${fleetId}`,
  release: (slot, gen, systemId) => `allyfac:release:${slot}:${gen}:${systemId}`,
  hq: (slot, gen) => `allyfac:hq:${slot}:${gen}:down`,
  hqCorp: (slot, gen, corp, version) => `allyfac:hq:${slot}:${gen}:corp:${corp}:v${version}`,
  station: (slot, gen, stationId) => `allyfac:station:${slot}:${gen}:${stationId}:down`,
  stationCorp: (slot, gen, stationId, corp, version) =>
    `allyfac:station:${slot}:${gen}:${stationId}:corp:${corp}:v${version}`,
  cap: (slot, gen, limit, stateSince) => `allyfac:cap:${slot}:${gen}:${limit}:${stateSince}`,
  settle: (slot, gen) => `allyfac:settle:${slot}:${gen}`,
  retire: (slot, gen) => `allyfac:retire:${slot}:${gen}`,
  sweep: (allianceId, seq) => `allyfac:sweep:${allianceId}:${seq}`,
  refund: (slot, gen) => `allyfac:refund:${slot}:${gen}`,
  buy: (slot, gen, bucket) => `allyfac:buy:${slot}:${gen}:${bucket}`,
  doctrine: (slot, gen, doctrineId) => `allyfac:doctrine:${slot}:${gen}:${doctrineId}`,
});

const hqStationId = (slot, systemId, gen) => `upw-${slot}-${systemId}-g${gen}`;

module.exports = { BINDINGS_TABLE, STATE, STATE_NAMES, REASON, REASON_NAMES, REFUND, ISK_MAX, KEY, hqStationId,
  upAllianceFactions, upAllianceStationTypes, upAllianceEscrowMinerals };
