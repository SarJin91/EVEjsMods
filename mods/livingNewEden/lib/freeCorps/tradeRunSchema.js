"use strict";

const RUN_TABLE = "world_free_trade_runs";
const RUN_STATES = Object.freeze(["BOUGHT", "DELIVERED", "LOST", "REFUNDED"]);
const RUN_OPEN_STATE = "BOUGHT";
const RUN_KILLED_REASON = "KILLED";
const MAX_RUN_ID_LENGTH = 96;
const MAX_ITEM_KIND_LENGTH = 16;
const MAX_ITEM_KEY_LENGTH = 48;
const MAX_END_REASON_LENGTH = 32;

const BUY_REASON = "FREE_TRADE_BUY";
const SELL_REASON = "FREE_TRADE_SELL";
const REFUND_REASON = "FREE_TRADE_REFUND";
const RUN_ARCHETYPES = Object.freeze(["hauler", "industrialist"]);

const runIdOf = (ventureId) => `frun.${ventureId}`;
const buyKeyOf = (ventureId) => `frun:${ventureId}:buy`;
const buyTreasuryKeyOf = (ventureId) => `frun:${ventureId}:buy:t`;
const sellKeyOf = (ventureId) => `frun:${ventureId}:sell`;
const sellTreasuryKeyOf = (ventureId) => `frun:${ventureId}:sell:t`;
const refundKeyOf = (ventureId) => `frun:${ventureId}:refund`;

const sqlList = (list) => list.map((s) => `'${s}'`).join(", ");

function upFreeTradeRuns(db) {
  db.exec(`
    CREATE TABLE ${RUN_TABLE} (
      run_id          TEXT    PRIMARY KEY CHECK (length(run_id) BETWEEN 1 AND ${MAX_RUN_ID_LENGTH}),
      venture_id      TEXT    NOT NULL UNIQUE CHECK (length(venture_id) BETWEEN 1 AND ${MAX_RUN_ID_LENGTH}),
      corp_id         INTEGER NOT NULL CHECK (corp_id > 0),
      item_kind       TEXT    NOT NULL CHECK (length(item_kind) BETWEEN 1 AND ${MAX_ITEM_KIND_LENGTH}),
      item_key        TEXT    NOT NULL CHECK (length(item_key) BETWEEN 1 AND ${MAX_ITEM_KEY_LENGTH}),
      quantity        INTEGER NOT NULL CHECK (quantity > 0),
      buy_station_id  TEXT    NOT NULL CHECK (length(buy_station_id) BETWEEN 1 AND ${MAX_RUN_ID_LENGTH}),
      buy_faction_id  INTEGER NOT NULL CHECK (buy_faction_id > 0),
      sell_station_id TEXT    NOT NULL CHECK (length(sell_station_id) BETWEEN 1 AND ${MAX_RUN_ID_LENGTH}),
      sell_faction_id INTEGER NOT NULL CHECK (sell_faction_id > 0 AND sell_faction_id <> buy_faction_id),
      buy_isk         INTEGER NOT NULL CHECK (buy_isk >= 0),
      sell_isk_quote  INTEGER NOT NULL CHECK (sell_isk_quote >= 0),
      state           TEXT    NOT NULL CHECK (state IN (${sqlList(RUN_STATES)})),
      created_at      INTEGER NOT NULL CHECK (created_at >= 0),
      ended_at        INTEGER,
      end_reason      TEXT    CHECK (end_reason IS NULL OR length(end_reason) BETWEEN 1 AND ${MAX_END_REASON_LENGTH}),
      version         INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    CREATE INDEX ${RUN_TABLE}_state ON ${RUN_TABLE} (state, sell_faction_id);
  `);
}

function upFreeTradeRunEnded(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS ${RUN_TABLE}_ended ON ${RUN_TABLE} (ended_at) `
    + `WHERE state <> '${RUN_OPEN_STATE}'`);
}

module.exports = { RUN_TABLE, RUN_STATES, RUN_OPEN_STATE, RUN_KILLED_REASON, MAX_END_REASON_LENGTH, BUY_REASON,
  SELL_REASON, REFUND_REASON, RUN_ARCHETYPES, runIdOf, buyKeyOf, buyTreasuryKeyOf, sellKeyOf, sellTreasuryKeyOf,
  refundKeyOf, upFreeTradeRuns, upFreeTradeRunEnded };
