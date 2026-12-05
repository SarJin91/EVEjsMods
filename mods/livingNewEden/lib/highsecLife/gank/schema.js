"use strict";

const GANGS_TABLE = "hs_gank_gangs";
const EVENTS_TABLE = "hs_gank_events";
const VICTIM_CLASS_NAMES = Object.freeze(["INDUSTRIAL", "DST", "FREIGHTER"]);
const EVENT_OUTCOMES = Object.freeze(["VICTIM_KILLED", "VICTIM_SURVIVED"]);
const EVENT_MODES = Object.freeze(["VIRTUAL", "LIVE"]);
const MAX_NAME_LENGTH = 64;
const MAX_KEY_LENGTH = 64;

const DDL = `
CREATE TABLE hs_gank_gangs (
  gang_id            INTEGER PRIMARY KEY CHECK (gang_id > 0),
  name               TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  base_system_id     INTEGER NOT NULL CHECK (base_system_id > 0),
  empire_faction_id  INTEGER NOT NULL CHECK (empire_faction_id > 0),
  sec_milli          INTEGER NOT NULL CHECK (sec_milli BETWEEN -10000 AND 5000),
  sec_at             INTEGER NOT NULL CHECK (sec_at >= 0),
  standing_milli     INTEGER NOT NULL CHECK (standing_milli BETWEEN -10000 AND 10000),
  ganks              INTEGER NOT NULL CHECK (ganks >= 0),
  kills              INTEGER NOT NULL CHECK (kills >= 0),
  state              TEXT    NOT NULL CHECK (state IN ('ACTIVE','RETIRED')),
  created_at         INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at         INTEGER NOT NULL CHECK (updated_at >= 0),
  retired_at         INTEGER CHECK (retired_at IS NULL OR retired_at >= 0),
  version            INTEGER NOT NULL CHECK (version >= 1)
);
CREATE INDEX hs_gank_gangs_by_base ON hs_gank_gangs(state, base_system_id, gang_id);

CREATE TABLE hs_gank_events (
  gank_key            TEXT    PRIMARY KEY CHECK (length(gank_key) BETWEEN 1 AND 64),
  system_id           INTEGER NOT NULL CHECK (system_id > 0),
  bucket              INTEGER NOT NULL CHECK (bucket >= 0),
  at                  INTEGER NOT NULL CHECK (at >= 0),
  gang_id             INTEGER NOT NULL CHECK (gang_id > 0),
  victim_pilot_id     INTEGER NOT NULL CHECK (victim_pilot_id > 0),
  victim_identity_key INTEGER NOT NULL CHECK (victim_identity_key >= 0),
  victim_type_id      INTEGER NOT NULL CHECK (victim_type_id > 0),
  victim_class        TEXT    NOT NULL CHECK (victim_class IN ('INDUSTRIAL','DST','FREIGHTER')),
  escorts             INTEGER NOT NULL CHECK (escorts >= 0),
  gankers             INTEGER NOT NULL CHECK (gankers >= 1),
  value_isk           INTEGER NOT NULL CHECK (value_isk >= 0),
  damage              INTEGER NOT NULL CHECK (damage >= 0),
  effective_ehp       INTEGER NOT NULL CHECK (effective_ehp >= 1),
  outcome             TEXT    NOT NULL CHECK (outcome IN ('VICTIM_KILLED','VICTIM_SURVIVED')),
  mode                TEXT    NOT NULL CHECK (mode IN ('VIRTUAL','LIVE')),
  field_id            TEXT    CHECK (field_id IS NULL OR length(field_id) BETWEEN 1 AND 64)
) WITHOUT ROWID;
CREATE INDEX hs_gank_events_at ON hs_gank_events(at, gank_key);
`;

function upHighsecGank(db) {
  db.exec(DDL);
}

const LIVE_TABLE = "hs_gank_live";
const LIVE_STATE = Object.freeze({ OPEN: "OPEN", SETTLED: "SETTLED", ABORTED: "ABORTED" });
const LIVE_OUTCOMES = Object.freeze(["VICTIM_KILLED", "VICTIM_SURVIVED", "VICTIM_ESCAPED"]);
const LIVE_VICTIM_KINDS = Object.freeze(["PILOT", "PLAYER"]);
const LIVE_AGGREGATE = "hs_gank";
const LIVE_EVENT = "GANK_LIVE_SETTLED";
const MAX_END_REASON_LENGTH = 32;
const MAX_CORP_SLOT = 64;

const LIVE_DDL = `
ALTER TABLE hs_gank_gangs ADD COLUMN corp_slot INTEGER CHECK (corp_slot IS NULL OR corp_slot BETWEEN 1 AND 64);
CREATE INDEX hs_gank_gangs_by_slot ON hs_gank_gangs(state, corp_slot);

CREATE TABLE hs_gank_live (
  gank_key            TEXT    PRIMARY KEY CHECK (length(gank_key) BETWEEN 1 AND 64),
  system_id           INTEGER NOT NULL CHECK (system_id > 0),
  bucket              INTEGER NOT NULL CHECK (bucket >= 0),
  at                  INTEGER NOT NULL CHECK (at >= 0),
  gang_id             INTEGER NOT NULL CHECK (gang_id > 0),
  victim_kind         TEXT    NOT NULL CHECK (victim_kind IN ('PILOT','PLAYER')),
  victim_pilot_id     INTEGER CHECK (victim_pilot_id IS NULL OR victim_pilot_id > 0),
  victim_identity_key INTEGER CHECK (victim_identity_key IS NULL OR victim_identity_key >= 0),
  victim_character_id INTEGER CHECK (victim_character_id IS NULL OR victim_character_id > 0),
  victim_type_id      INTEGER NOT NULL CHECK (victim_type_id > 0),
  victim_class        TEXT    NOT NULL CHECK (victim_class IN ('INDUSTRIAL','DST','FREIGHTER')),
  escorts             INTEGER NOT NULL CHECK (escorts >= 0),
  gankers             INTEGER NOT NULL CHECK (gankers >= 1),
  value_isk           INTEGER NOT NULL CHECK (value_isk >= 0),
  state               TEXT    NOT NULL CHECK (state IN ('OPEN','SETTLED','ABORTED')),
  outcome             TEXT    CHECK (outcome IS NULL OR outcome IN ('VICTIM_KILLED','VICTIM_SURVIVED','VICTIM_ESCAPED')),
  end_reason          TEXT    CHECK (end_reason IS NULL OR length(end_reason) BETWEEN 1 AND 32),
  opened_at           INTEGER NOT NULL CHECK (opened_at >= 0),
  deadline_at         INTEGER NOT NULL CHECK (deadline_at >= opened_at),
  ended_at            INTEGER CHECK (ended_at IS NULL OR ended_at >= opened_at),
  version             INTEGER NOT NULL CHECK (version >= 1),
  CHECK ((victim_kind = 'PILOT' AND victim_pilot_id IS NOT NULL AND victim_identity_key IS NOT NULL
          AND victim_character_id IS NULL)
      OR (victim_kind = 'PLAYER' AND victim_character_id IS NOT NULL AND victim_pilot_id IS NULL
          AND victim_identity_key IS NULL)),
  CHECK ((state = 'OPEN' AND outcome IS NULL AND ended_at IS NULL)
      OR (state = 'SETTLED' AND outcome IS NOT NULL AND ended_at IS NOT NULL)
      OR (state = 'ABORTED' AND outcome IS NULL AND ended_at IS NOT NULL AND end_reason IS NOT NULL)),
  CHECK (victim_kind = 'PLAYER' OR outcome IS NULL OR outcome <> 'VICTIM_ESCAPED')
) WITHOUT ROWID;
CREATE INDEX hs_gank_live_state ON hs_gank_live(state, opened_at, gank_key);
CREATE INDEX hs_gank_live_player ON hs_gank_live(victim_character_id, opened_at);
`;

function upHighsecGankLive(db) {
  db.exec(LIVE_DDL);
}

const positiveInt = (v) => Number.isSafeInteger(v) && v > 0;
const nonNegativeIntOrZero = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);

function gankRetentionMinAgeOf(config) {
  const g = config && config.highsecLife && config.highsecLife.gank;
  if (!g || typeof g !== "object") return 0;
  if (!positiveInt(g.eventRetentionMs) || !positiveInt(g.bucketMs) || !positiveInt(g.fieldTtlMs)) return 0;
  const window = 2 * g.bucketMs + g.fieldTtlMs + nonNegativeIntOrZero(g.liveWaitMs)
    + 2 * nonNegativeIntOrZero(g.liveMaxMs);
  const ms = Math.max(g.eventRetentionMs, window);
  return Number.isSafeInteger(ms) ? ms : 0;
}

const keepKey = (key) => key;

const GANK_RETENTION_CLASSES = Object.freeze([
  Object.freeze({ id: "journal-hsgank", table: "journal", prefix: "hsgank:",
    pattern: /^hsgank:\d+:\d+(?::field|:evict:(?:system|global))?$/, family: "T", guard: keepKey,
    minAgeOf: gankRetentionMinAgeOf }),
  Object.freeze({ id: "journal-hsgank2", table: "journal", prefix: "hsgank2:",
    pattern: /^hsgank2:\d+:\d+(?::field|:evict:(?:system|global))?$/, family: "T", guard: keepKey,
    minAgeOf: gankRetentionMinAgeOf }),
  Object.freeze({ id: "journal-hsgank2-live", table: "journal", prefix: "hsgank2l:",
    pattern: /^hsgank2l:\d+:\d+$/, family: "T", guard: keepKey, minAgeOf: gankRetentionMinAgeOf }),
]);

module.exports = { GANGS_TABLE, EVENTS_TABLE, VICTIM_CLASS_NAMES, EVENT_OUTCOMES, EVENT_MODES, MAX_NAME_LENGTH,
  MAX_KEY_LENGTH, DDL, upHighsecGank, LIVE_TABLE, LIVE_STATE, LIVE_OUTCOMES, LIVE_VICTIM_KINDS, LIVE_AGGREGATE,
  LIVE_EVENT, MAX_END_REASON_LENGTH, MAX_CORP_SLOT, LIVE_DDL, upHighsecGankLive, gankRetentionMinAgeOf,
  GANK_RETENTION_CLASSES };
