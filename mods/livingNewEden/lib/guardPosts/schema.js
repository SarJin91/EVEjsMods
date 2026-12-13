"use strict";

const POSTS_TABLE = "world_guard_posts";
const AGGREGATE = "world_guard_post";
const EVENT_STATE = "GPOST_STATE";
const MAX_FLEET_ID_LENGTH = 64;
const MAX_SPEC_BYTES = 4096;

const FORMING = "FORMING";
const HELD = "HELD";
const UNDERSTRENGTH = "UNDERSTRENGTH";
const CLOSED = "CLOSED";
const STATES = Object.freeze([FORMING, HELD, UNDERSTRENGTH, CLOSED]);
const OPEN_STATES = Object.freeze([FORMING, HELD, UNDERSTRENGTH]);

const TRANSITIONS = Object.freeze({
  FORMING: Object.freeze([FORMING, HELD, UNDERSTRENGTH, CLOSED]),
  HELD: Object.freeze([UNDERSTRENGTH, CLOSED]),
  UNDERSTRENGTH: Object.freeze([UNDERSTRENGTH, HELD, CLOSED]),
  CLOSED: Object.freeze([]),
});

const TOWER = "tower";
const STATION = "station";
const ANCHOR_KINDS = Object.freeze([TOWER, STATION]);

const SPEC_UNREADABLE = "GPOST_SPEC_UNREADABLE";

const quoted =(list) => list.map((s) => `'${s}'`).join(", ");

const stateKey = (postId, version) => `gpost:${postId}:v${version}`;
const creditKey = (requestKey) => `${requestKey}:gpost:credit`;
const buyKey = (requestKey) => `${requestKey}:gpost:buy`;

function upGuardPosts(db) {
  db.exec(`CREATE TABLE ${POSTS_TABLE} (
    post_id      INTEGER PRIMARY KEY,
    anchor_kind  TEXT    NOT NULL CHECK (anchor_kind IN (${quoted(ANCHOR_KINDS)})),
    anchor_ref   INTEGER NOT NULL CHECK (anchor_ref > 0),
    faction_id   INTEGER NOT NULL CHECK (faction_id > 0),
    system_id    INTEGER NOT NULL CHECK (system_id > 0),
    fleet_id     TEXT    CHECK (fleet_id IS NULL OR length(fleet_id) BETWEEN 1 AND ${MAX_FLEET_ID_LENGTH}),
    state        TEXT    NOT NULL CHECK (state IN (${quoted(STATES)})),
    spec_json    TEXT    NOT NULL CHECK (length(spec_json) BETWEEN 2 AND ${MAX_SPEC_BYTES}),
    refill_after INTEGER CHECK (refill_after IS NULL OR refill_after >= 0),
    created_at   INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at   INTEGER NOT NULL CHECK (updated_at >= 0),
    version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
  ) STRICT;
  CREATE UNIQUE INDEX ${POSTS_TABLE}_anchor ON ${POSTS_TABLE} (anchor_kind, anchor_ref)
    WHERE state <> '${CLOSED}';
  CREATE UNIQUE INDEX ${POSTS_TABLE}_fleet ON ${POSTS_TABLE} (fleet_id)
    WHERE state <> '${CLOSED}' AND fleet_id IS NOT NULL;
  CREATE INDEX ${POSTS_TABLE}_system ON ${POSTS_TABLE} (system_id);`);
}

module.exports = {
  POSTS_TABLE,
  AGGREGATE,
  EVENT_STATE,
  MAX_FLEET_ID_LENGTH,
  MAX_SPEC_BYTES,
  FORMING,
  HELD,
  UNDERSTRENGTH,
  CLOSED,
  STATES,
  OPEN_STATES,
  TRANSITIONS,
  TOWER,
  STATION,
  ANCHOR_KINDS,
  SPEC_UNREADABLE,
  stateKey,
  creditKey,
  buyKey,
  upGuardPosts,
};
