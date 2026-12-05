"use strict";

const INDEX_TABLE = "world_price_index";
const DAYS_TABLE = "world_price_index_days";
const DAY_MS = 86400000;
const MAX_PERMILLE = 100000;

function upPrices(db) {
  db.exec(`
    CREATE TABLE ${INDEX_TABLE} (
      region_id        INTEGER NOT NULL CHECK (region_id >= 0),
      commodity        TEXT    NOT NULL CHECK (length(commodity) BETWEEN 1 AND 32),
      index_permille   INTEGER NOT NULL CHECK (index_permille BETWEEN 1 AND 100000),
      target_permille  INTEGER NOT NULL CHECK (target_permille BETWEEN 1 AND 100000),
      supply_permille  INTEGER NOT NULL,
      demand_permille  INTEGER NOT NULL CHECK (demand_permille >= 0),
      war_permille     INTEGER NOT NULL CHECK (war_permille >= 0),
      pass_bucket      INTEGER NOT NULL CHECK (pass_bucket >= 0),
      updated_at       INTEGER NOT NULL CHECK (updated_at >= 0),
      version          INTEGER NOT NULL CHECK (version >= 1),
      PRIMARY KEY (region_id, commodity)
    ) STRICT, WITHOUT ROWID;

    CREATE TABLE ${DAYS_TABLE} (
      day             INTEGER NOT NULL CHECK (day >= 0),
      region_id       INTEGER NOT NULL CHECK (region_id >= 0),
      commodity       TEXT    NOT NULL CHECK (length(commodity) BETWEEN 1 AND 32),
      open_permille   INTEGER NOT NULL CHECK (open_permille BETWEEN 1 AND 100000),
      close_permille  INTEGER NOT NULL CHECK (close_permille BETWEEN 1 AND 100000),
      low_permille    INTEGER NOT NULL CHECK (low_permille BETWEEN 1 AND 100000),
      high_permille   INTEGER NOT NULL CHECK (high_permille BETWEEN 1 AND 100000),
      updated_at      INTEGER NOT NULL CHECK (updated_at >= 0),
      version         INTEGER NOT NULL CHECK (version >= 1),
      PRIMARY KEY (day, region_id, commodity)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX ${DAYS_TABLE}_series ON ${DAYS_TABLE} (region_id, commodity, day);
  `);
}

module.exports = { INDEX_TABLE, DAYS_TABLE, DAY_MS, MAX_PERMILLE, upPrices };
