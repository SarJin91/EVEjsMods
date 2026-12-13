"use strict";

const TOWERS_TABLE = "world_faction_towers";
const MODULES_TABLE = "world_faction_tower_modules";
const COOLDOWNS_TABLE = "world_faction_tower_cooldowns";
const AGGREGATE = "world_faction_tower";
const EVENT_STATE = "FPOS_STATE";
const EVENT_END = "FPOS_END";
const DEPLOY_EVENT_TYPE = "FPOS_DEPLOY";
const MAX_REQUEST_KEY_LENGTH = 200;
const MAX_REASON_LENGTH = 32;

const PENDING_DEPLOY = "PENDING_DEPLOY";
const ONLINE = "ONLINE";
const REINFORCED = "REINFORCED";
const OFFLINE = "OFFLINE";
const CANCELLED = "CANCELLED";
const RETIRED = "RETIRED";
const DESTROYED = "DESTROYED";
const STATES = Object.freeze([PENDING_DEPLOY, ONLINE, REINFORCED, OFFLINE, CANCELLED, RETIRED, DESTROYED]);
const ACTIVE_STATES = Object.freeze([PENDING_DEPLOY, ONLINE, REINFORCED, OFFLINE]);
const STANDING_STATES = Object.freeze([ONLINE, REINFORCED, OFFLINE]);
const END_STATES = Object.freeze([CANCELLED, RETIRED, DESTROYED]);

const TRANSITIONS = Object.freeze({
  PENDING_DEPLOY: Object.freeze([ONLINE, CANCELLED]),
  ONLINE: Object.freeze([REINFORCED, OFFLINE, DESTROYED]),
  REINFORCED: Object.freeze([ONLINE, DESTROYED]),
  OFFLINE: Object.freeze([ONLINE, RETIRED, DESTROYED]),
  CANCELLED: Object.freeze([]),
  RETIRED: Object.freeze([]),
  DESTROYED: Object.freeze([]),
});

const ANCHOR_KINDS = Object.freeze(["moon", "gate", "station"]);
const SIZES = Object.freeze(["S", "M", "L"]);
const END_REASONS = Object.freeze(["DEPLOY_FAILED", "VANISHED", "LIVE_KILL", "BATTLE", "RETIRED"]);

const quoted = (list) => list.map((s) => `'${s}'`).join(", ");

const stateKey = (towerId, version) => `fpos:${towerId}:v${version}`;
const endKey = (towerId) => `fpos:end:${towerId}`;
const deployKey = (towerId) => `fpos:deploy:${towerId}`;
const feeKey = (requestKey) => `${requestKey}:fpos:fee`;
const refundKey = (towerId) => `fpos:refund:${towerId}`;

function upFactionPos(db) {
  db.exec(`CREATE TABLE ${TOWERS_TABLE} (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    request_key      TEXT    NOT NULL UNIQUE CHECK (length(request_key) BETWEEN 1 AND ${MAX_REQUEST_KEY_LENGTH}),
    faction_id       INTEGER NOT NULL CHECK (faction_id > 0),
    owner_corp_id    INTEGER NOT NULL CHECK (owner_corp_id > 0),
    system_id        INTEGER NOT NULL CHECK (system_id > 0),
    anchor_kind      TEXT    NOT NULL CHECK (anchor_kind IN (${quoted(ANCHOR_KINDS)})),
    anchor_id        INTEGER NOT NULL CHECK (anchor_id > 0),
    pos_x            REAL    NOT NULL,
    pos_y            REAL    NOT NULL,
    pos_z            REAL    NOT NULL,
    tower_type_id    INTEGER NOT NULL CHECK (tower_type_id > 0),
    size             TEXT    NOT NULL CHECK (size IN (${quoted(SIZES)})),
    elite            INTEGER NOT NULL DEFAULT 0 CHECK (elite IN (0, 1)),
    item_id          INTEGER CHECK (item_id IS NULL OR item_id > 0),
    state            TEXT    NOT NULL CHECK (state IN (${quoted(STATES)})),
    reinforced_until INTEGER CHECK (reinforced_until IS NULL OR reinforced_until >= 0),
    supplied_until   INTEGER CHECK (supplied_until IS NULL OR supplied_until >= 0),
    cost_isk         INTEGER NOT NULL DEFAULT 0 CHECK (cost_isk >= 0),
    end_reason       TEXT    CHECK (end_reason IS NULL OR length(end_reason) BETWEEN 1 AND ${MAX_REASON_LENGTH}),
    ended_at         INTEGER CHECK (ended_at IS NULL OR ended_at >= 0),
    loot_key         TEXT    CHECK (loot_key IS NULL OR length(loot_key) BETWEEN 1 AND 64),
    created_at       INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at       INTEGER NOT NULL CHECK (updated_at >= 0),
    version          INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (item_id IS NOT NULL OR state IN ('${PENDING_DEPLOY}', '${CANCELLED}'))
  ) STRICT;
  CREATE UNIQUE INDEX ${TOWERS_TABLE}_item ON ${TOWERS_TABLE} (item_id) WHERE item_id IS NOT NULL;
  CREATE INDEX ${TOWERS_TABLE}_system ON ${TOWERS_TABLE} (system_id, state);
  CREATE INDEX ${TOWERS_TABLE}_faction ON ${TOWERS_TABLE} (faction_id, state);
  CREATE UNIQUE INDEX ${TOWERS_TABLE}_anchor ON ${TOWERS_TABLE} (system_id, anchor_kind, anchor_id)
    WHERE state IN (${quoted(ACTIVE_STATES)});
  CREATE TABLE ${MODULES_TABLE} (
    tower_id     INTEGER NOT NULL CHECK (tower_id > 0),
    slot         INTEGER NOT NULL CHECK (slot >= 0),
    type_id      INTEGER NOT NULL CHECK (type_id > 0),
    item_id      INTEGER CHECK (item_id IS NULL OR item_id > 0),
    ammo_type_id INTEGER CHECK (ammo_type_id IS NULL OR ammo_type_id > 0),
    PRIMARY KEY (tower_id, slot)
  ) STRICT;
  CREATE UNIQUE INDEX ${MODULES_TABLE}_item ON ${MODULES_TABLE} (item_id) WHERE item_id IS NOT NULL;
  CREATE TABLE ${COOLDOWNS_TABLE} (
    system_id  INTEGER PRIMARY KEY NOT NULL CHECK (system_id > 0),
    faction_id INTEGER NOT NULL CHECK (faction_id > 0),
    until_ms   INTEGER NOT NULL CHECK (until_ms >= 0)
  ) STRICT;`);
}

module.exports = {
  TOWERS_TABLE,
  MODULES_TABLE,
  COOLDOWNS_TABLE,
  AGGREGATE,
  EVENT_STATE,
  EVENT_END,
  DEPLOY_EVENT_TYPE,
  MAX_REQUEST_KEY_LENGTH,
  MAX_REASON_LENGTH,
  PENDING_DEPLOY,
  ONLINE,
  REINFORCED,
  OFFLINE,
  CANCELLED,
  RETIRED,
  DESTROYED,
  STATES,
  ACTIVE_STATES,
  STANDING_STATES,
  END_STATES,
  TRANSITIONS,
  ANCHOR_KINDS,
  SIZES,
  END_REASONS,
  stateKey,
  endKey,
  deployKey,
  feeKey,
  refundKey,
  upFactionPos,
};
