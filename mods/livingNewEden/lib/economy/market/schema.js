"use strict";

const { upTreasuryMarket } = require("../treasury/schema");

const FLOW_TABLE = "world_market_flow_days";
const STATE_TABLE = "world_market_state";
const SEQ_KEY = "popSalesSeq";
const DAY_MS = 86400000;
const MAX_ISK = 1e15;
const MAX_COMMODITY_LENGTH = 32;

const dayOf = (at) => Math.floor(at / DAY_MS);
const treasuryKey = (seq, factionId) => `mkt:pop:${seq}:t:${factionId}`;
const stockKey = (seq, stationId) => `mkt:pop:${seq}:s:${stationId}`;
const buyStockKey = (seq, stationId) => `mkt:pop:${seq}:b:${stationId}`;
const BUY_COMMODITY = "min:mix";

function upMarket(db) {
  upTreasuryMarket(db);
  db.exec(`
    CREATE TABLE ${FLOW_TABLE} (
      day           INTEGER NOT NULL CHECK (day >= 0),
      region_id     INTEGER NOT NULL CHECK (region_id >= 0),
      faction_id    INTEGER NOT NULL CHECK (faction_id >= 0),
      commodity     TEXT    NOT NULL CHECK (length(commodity) BETWEEN 1 AND ${MAX_COMMODITY_LENGTH}),
      sold_units    INTEGER NOT NULL DEFAULT 0 CHECK (sold_units >= 0),
      sold_isk      INTEGER NOT NULL DEFAULT 0 CHECK (sold_isk >= 0),
      tax_isk       INTEGER NOT NULL DEFAULT 0 CHECK (tax_isk >= 0),
      short_units   INTEGER NOT NULL DEFAULT 0 CHECK (short_units >= 0),
      import_isk    INTEGER NOT NULL DEFAULT 0 CHECK (import_isk >= 0),
      bought_units  INTEGER NOT NULL DEFAULT 0 CHECK (bought_units >= 0),
      bought_isk    INTEGER NOT NULL DEFAULT 0 CHECK (bought_isk >= 0),
      fee_isk       INTEGER NOT NULL DEFAULT 0 CHECK (fee_isk >= 0),
      updated_at    INTEGER NOT NULL CHECK (updated_at >= 0),
      version       INTEGER NOT NULL CHECK (version >= 1),
      PRIMARY KEY (day, region_id, faction_id, commodity)
    ) STRICT, WITHOUT ROWID;

    CREATE TABLE ${STATE_TABLE} (
      key         TEXT    PRIMARY KEY NOT NULL CHECK (length(key) BETWEEN 1 AND 64),
      value       INTEGER NOT NULL CHECK (value >= 0),
      updated_at  INTEGER NOT NULL CHECK (updated_at >= 0)
    ) STRICT;
  `);
}

module.exports = { FLOW_TABLE, STATE_TABLE, SEQ_KEY, DAY_MS, MAX_ISK, MAX_COMMODITY_LENGTH, dayOf, treasuryKey,
  stockKey, buyStockKey, BUY_COMMODITY, upMarket };
