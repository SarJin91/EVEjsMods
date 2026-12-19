"use strict";

const FLOW_TABLE = "world_material_flow_days";
const CURSOR_KEY = "materialsLedgerCursor";
const DAY_MS = 86400000;
const MAX_ITEM_KIND_LENGTH = 16;
const MAX_ITEM_KEY_LENGTH = 48;
const MAX_FLOW_CLASS_LENGTH = 16;

const dayOf = (at) => Math.floor(at / DAY_MS);

function upMaterialFlows(db) {
  db.exec(`
    CREATE TABLE ${FLOW_TABLE} (
      day         INTEGER NOT NULL CHECK (day >= 0),
      faction_id  INTEGER NOT NULL CHECK (faction_id >= 0),
      item_kind   TEXT    NOT NULL CHECK (length(item_kind) BETWEEN 1 AND ${MAX_ITEM_KIND_LENGTH}),
      item_key    TEXT    NOT NULL CHECK (length(item_key) BETWEEN 1 AND ${MAX_ITEM_KEY_LENGTH}),
      flow_class  TEXT    NOT NULL CHECK (length(flow_class) BETWEEN 1 AND ${MAX_FLOW_CLASS_LENGTH}),
      in_units    INTEGER NOT NULL DEFAULT 0 CHECK (in_units >= 0),
      out_units   INTEGER NOT NULL DEFAULT 0 CHECK (out_units >= 0),
      updated_at  INTEGER NOT NULL CHECK (updated_at >= 0),
      version     INTEGER NOT NULL CHECK (version >= 1),
      PRIMARY KEY (day, faction_id, item_kind, item_key, flow_class)
    ) STRICT, WITHOUT ROWID;
  `);
}

const TRADE_TABLE = "world_material_trades";
const TRADE_STATES = Object.freeze(["AGREED", "SHIPPING", "DELIVERED", "LOST", "CANCELLED"]);
const TRADE_OPEN_STATES = Object.freeze(["AGREED", "SHIPPING"]);
const MAX_TRADE_ID_LENGTH = 96;
const MAX_TRADE_KEY_LENGTH = 160;
const MAX_END_REASON_LENGTH = 32;

const TREASURY_SETTLE_ROWS = 3;
const TRADE_ROWS = Object.freeze({
  agree: 2 + TREASURY_SETTLE_ROWS,
  cancel: 2 + TREASURY_SETTLE_ROWS,
  ship: 2,
  end: 2 + 2 * TREASURY_SETTLE_ROWS,
});

const sqlList = (list) => list.map((s) => `'${s}'`).join(", ");

function upMaterialTrades(db) {
  db.exec(`
    CREATE TABLE ${TRADE_TABLE} (
      trade_id          TEXT    PRIMARY KEY CHECK (length(trade_id) BETWEEN 1 AND ${MAX_TRADE_ID_LENGTH}),
      idempotency_key   TEXT    NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND ${MAX_TRADE_KEY_LENGTH}),
      buyer_faction_id  INTEGER NOT NULL CHECK (buyer_faction_id > 0),
      seller_faction_id INTEGER NOT NULL CHECK (seller_faction_id > 0 AND seller_faction_id <> buyer_faction_id),
      item_kind         TEXT    NOT NULL CHECK (length(item_kind) BETWEEN 1 AND ${MAX_ITEM_KIND_LENGTH}),
      item_key          TEXT    NOT NULL CHECK (length(item_key) BETWEEN 1 AND ${MAX_ITEM_KEY_LENGTH}),
      quantity          INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_milli  INTEGER NOT NULL CHECK (unit_price_milli > 0),
      premium_permille  INTEGER NOT NULL CHECK (premium_permille >= 0),
      price_isk         INTEGER NOT NULL CHECK (price_isk >= 0),
      source_station_id TEXT    NOT NULL CHECK (length(source_station_id) BETWEEN 1 AND ${MAX_TRADE_ID_LENGTH}),
      dest_station_id   TEXT    NOT NULL CHECK (length(dest_station_id) BETWEEN 1 AND ${MAX_TRADE_ID_LENGTH}),
      convoy_id         TEXT    CHECK (convoy_id IS NULL OR length(convoy_id) BETWEEN 1 AND ${MAX_TRADE_ID_LENGTH}),
      state             TEXT    NOT NULL CHECK (state IN (${sqlList(TRADE_STATES)})),
      delivered_units   INTEGER NOT NULL DEFAULT 0 CHECK (delivered_units >= 0),
      settled_isk       INTEGER NOT NULL DEFAULT 0 CHECK (settled_isk >= 0),
      created_at        INTEGER NOT NULL CHECK (created_at >= 0),
      ended_at          INTEGER,
      end_reason        TEXT    CHECK (end_reason IS NULL OR length(end_reason) BETWEEN 1 AND ${MAX_END_REASON_LENGTH}),
      version           INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    CREATE INDEX ${TRADE_TABLE}_buyer ON ${TRADE_TABLE} (buyer_faction_id, state);
    CREATE INDEX ${TRADE_TABLE}_seller ON ${TRADE_TABLE} (seller_faction_id, state);
    CREATE INDEX ${TRADE_TABLE}_convoy ON ${TRADE_TABLE} (convoy_id) WHERE convoy_id IS NOT NULL;
    CREATE UNIQUE INDEX ${TRADE_TABLE}_open_pair ON ${TRADE_TABLE} (buyer_faction_id, seller_faction_id, item_key)
      WHERE state IN (${sqlList(TRADE_OPEN_STATES)});
  `);
}

module.exports = { FLOW_TABLE, CURSOR_KEY, DAY_MS, MAX_ITEM_KIND_LENGTH, MAX_ITEM_KEY_LENGTH, dayOf,
  upMaterialFlows, TRADE_TABLE, TRADE_STATES, TRADE_OPEN_STATES, TRADE_ROWS, upMaterialTrades };
