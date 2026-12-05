"use strict";

const LOSS_DAYS_TABLE = "world_loss_days";
const POOLS_TABLE = "world_insurance_pools";
const POLICIES_TABLE = "world_insurance_policies";

const ACTOR = Object.freeze({ FACTION: "faction", CAPSULEERS: "capsuleers", POPULATION: "population" });
const POOL = Object.freeze({ CAPSULEERS: "capsuleers", POPULATION: "population" });
const POLICY_STATE = Object.freeze({ ACTIVE: "ACTIVE", CLOSED: "CLOSED" });

const LEDGER_FIELDS = Object.freeze([
  Object.freeze(["lost", "lost"]),
  Object.freeze(["lostIsk", "lost_isk"]),
  Object.freeze(["replaced", "replaced"]),
  Object.freeze(["downgraded", "downgraded"]),
  Object.freeze(["fromStock", "from_stock"]),
  Object.freeze(["rookie", "rookie"]),
  Object.freeze(["unpaid", "unpaid"]),
  Object.freeze(["spentIsk", "spent_isk"]),
  Object.freeze(["premiums", "premiums"]),
  Object.freeze(["payouts", "payouts"]),
  Object.freeze(["bankrupt", "bankrupt"]),
]);

const DAY_MS = 86400000;
const MAX_ISK = 1e15;
const ALL_HULLS = "ALL";
const MAX_ACTOR_LENGTH = 16;
const MAX_HULL_LENGTH = 32;
const MAX_POOL_LENGTH = 16;

function upLossReplacement(db) {
  db.exec(`
    CREATE TABLE ${LOSS_DAYS_TABLE} (
      day         INTEGER NOT NULL CHECK (day >= 0),
      actor       TEXT    NOT NULL CHECK (length(actor) BETWEEN 1 AND 16),
      region_id   INTEGER NOT NULL CHECK (region_id >= 0),
      hull        TEXT    NOT NULL CHECK (length(hull) BETWEEN 1 AND 32),
      lost        INTEGER NOT NULL DEFAULT 0 CHECK (lost >= 0),
      lost_isk    INTEGER NOT NULL DEFAULT 0 CHECK (lost_isk >= 0),
      replaced    INTEGER NOT NULL DEFAULT 0 CHECK (replaced >= 0),
      downgraded  INTEGER NOT NULL DEFAULT 0 CHECK (downgraded >= 0),
      from_stock  INTEGER NOT NULL DEFAULT 0 CHECK (from_stock >= 0),
      rookie      INTEGER NOT NULL DEFAULT 0 CHECK (rookie >= 0),
      unpaid      INTEGER NOT NULL DEFAULT 0 CHECK (unpaid >= 0),
      spent_isk   INTEGER NOT NULL DEFAULT 0 CHECK (spent_isk >= 0),
      premiums    INTEGER NOT NULL DEFAULT 0 CHECK (premiums >= 0),
      payouts     INTEGER NOT NULL DEFAULT 0 CHECK (payouts >= 0),
      bankrupt    INTEGER NOT NULL DEFAULT 0 CHECK (bankrupt >= 0),
      updated_at  INTEGER NOT NULL CHECK (updated_at >= 0),
      version     INTEGER NOT NULL CHECK (version >= 1),
      PRIMARY KEY (day, actor, region_id, hull)
    ) STRICT;
    CREATE INDEX ${LOSS_DAYS_TABLE}_region ON ${LOSS_DAYS_TABLE} (region_id, day);

    CREATE TABLE ${POOLS_TABLE} (
      pool            TEXT    PRIMARY KEY CHECK (length(pool) BETWEEN 1 AND 16),
      balance         INTEGER NOT NULL CHECK (balance >= 0),
      premiums_total  INTEGER NOT NULL CHECK (premiums_total >= 0),
      burned_total    INTEGER NOT NULL CHECK (burned_total >= 0),
      payouts_total   INTEGER NOT NULL CHECK (payouts_total >= 0),
      unpaid_total    INTEGER NOT NULL CHECK (unpaid_total >= 0),
      updated_at      INTEGER NOT NULL CHECK (updated_at >= 0),
      version         INTEGER NOT NULL CHECK (version >= 1),
      CHECK (balance = premiums_total - burned_total - payouts_total)
    ) STRICT;

    CREATE TABLE ${POLICIES_TABLE} (
      fleet_id     TEXT    PRIMARY KEY CHECK (length(fleet_id) BETWEEN 1 AND 64),
      pool         TEXT    NOT NULL CHECK (length(pool) BETWEEN 1 AND 16),
      holder_id    INTEGER NOT NULL CHECK (holder_id > 0),
      ships        INTEGER NOT NULL CHECK (ships > 0),
      cover_isk    INTEGER NOT NULL CHECK (cover_isk >= 0),
      premium_isk  INTEGER NOT NULL CHECK (premium_isk >= 0),
      paid_isk     INTEGER NOT NULL CHECK (paid_isk >= 0 AND paid_isk <= cover_isk),
      state        TEXT    NOT NULL CHECK (length(state) BETWEEN 1 AND 16),
      created_at   INTEGER NOT NULL CHECK (created_at >= 0),
      closed_at    INTEGER NOT NULL DEFAULT 0 CHECK (closed_at >= 0),
      updated_at   INTEGER NOT NULL CHECK (updated_at >= 0),
      version      INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    CREATE INDEX ${POLICIES_TABLE}_closed ON ${POLICIES_TABLE} (closed_at) WHERE state = 'CLOSED';
  `);
}

module.exports = { LOSS_DAYS_TABLE, POOLS_TABLE, POLICIES_TABLE, ACTOR, POOL, POLICY_STATE, LEDGER_FIELDS, DAY_MS,
  MAX_ISK, ALL_HULLS, MAX_ACTOR_LENGTH, MAX_HULL_LENGTH, MAX_POOL_LENGTH, upLossReplacement };
