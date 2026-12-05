"use strict";

const CUSTOMS_SYSTEM_OWNERS_TABLE = "customs_system_owners";
const CUSTOMS_SYSTEM_OWNERS_MIGRATION = "customs-system-owners";
const NO_OWNER_ID = 0;
const NO_OWNER_TEXT = "none";

const CUSTOMS_SYSTEM_OWNERS_DDL = `CREATE TABLE customs_system_owners (
  system_id               INTEGER PRIMARY KEY CHECK (system_id > 0),
  shown_corporation_id    INTEGER NOT NULL CHECK (shown_corporation_id >= 0),
  shown_faction_id        INTEGER NOT NULL CHECK (shown_faction_id >= 0),
  shown_alliance_id       INTEGER NOT NULL DEFAULT 0 CHECK (shown_alliance_id >= 0),
  shown_kind              TEXT    NOT NULL,
  shown_source            TEXT    NOT NULL,
  pending_corporation_id  INTEGER CHECK (pending_corporation_id IS NULL OR pending_corporation_id >= 0),
  pending_faction_id      INTEGER,
  pending_alliance_id     INTEGER,
  pending_kind            TEXT,
  pending_source          TEXT,
  pending_since           INTEGER,
  switch_at               INTEGER,
  version                 INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at              INTEGER NOT NULL,
  CHECK ((pending_corporation_id IS NULL) = (switch_at IS NULL))
) STRICT;`;

const CUSTOMS_OFFICE_STATE_TABLE = "customs_office_state";
const CUSTOMS_OFFICE_STATE_MIGRATION = "customs-office-state";

const CUSTOMS_OFFICE_STATE_DDL = `CREATE TABLE customs_office_state (
  office_id             INTEGER PRIMARY KEY CHECK (office_id > 0),
  planet_id             INTEGER NOT NULL UNIQUE CHECK (planet_id > 0),
  system_id             INTEGER NOT NULL CHECK (system_id > 0),
  owner_corporation_id  INTEGER NOT NULL CHECK (owner_corporation_id > 0),
  owner_faction_id      INTEGER NOT NULL CHECK (owner_faction_id > 0),
  phase                 TEXT    NOT NULL CHECK (phase IN ('REINFORCED', 'VULNERABLE', 'LOST')),
  phase_started_at      INTEGER NOT NULL,
  phase_ends_at         INTEGER,
  last_damage_at        INTEGER,
  held_condition_json   TEXT,
  cycle                 INTEGER NOT NULL DEFAULT 1 CHECK (cycle >= 1),
  version               INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at            INTEGER NOT NULL
);
CREATE INDEX customs_office_state_system ON customs_office_state (system_id);`;

function upCustomsSystemOwners(db) {
  db.exec(CUSTOMS_SYSTEM_OWNERS_DDL);
}

function upCustomsOfficeState(db) {
  db.exec(CUSTOMS_OFFICE_STATE_DDL);
}

module.exports = { CUSTOMS_SYSTEM_OWNERS_TABLE, CUSTOMS_SYSTEM_OWNERS_MIGRATION, CUSTOMS_SYSTEM_OWNERS_DDL,
  NO_OWNER_ID, NO_OWNER_TEXT, upCustomsSystemOwners, CUSTOMS_OFFICE_STATE_TABLE, CUSTOMS_OFFICE_STATE_MIGRATION,
  CUSTOMS_OFFICE_STATE_DDL, upCustomsOfficeState };
