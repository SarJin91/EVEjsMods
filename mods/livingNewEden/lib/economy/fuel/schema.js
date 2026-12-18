"use strict";

const RESERVES_TABLE = "world_fuel_reserves";
const AGGREGATE = "fuel_reserve";
const EVENT_SEED = "FUEL_SEED";
const EVENT_CREDIT = "FUEL_CREDIT";
const EVENT_BUY = "FUEL_BUY";
const PURCHASE_EVENT = "FUEL_PURCHASE";
const MAX_UNITS = 1000000000000;
const GATE_FUEL_SHORT = "GATE_FUEL_SHORT";

const seedKey = (factionId) => `fuel-seed:${factionId}`;
const buyKey = (factionId, dueAt) => `fuel-buy:${factionId}:${dueAt}`;
const purchaseEventKey = (factionId, dueAt) => `fuel:purchase:${factionId}:${dueAt}`;
const offerKey = (factionId, dueAt, stationId) => `fuel-offer:${factionId}:${dueAt}:${stationId}`;

function upFuelReserves(db) {
  db.exec(`CREATE TABLE ${RESERVES_TABLE} (
    faction_id       INTEGER PRIMARY KEY CHECK (faction_id > 0),
    units            INTEGER NOT NULL CHECK (units BETWEEN 0 AND ${MAX_UNITS}),
    seeded_units     INTEGER NOT NULL CHECK (seeded_units >= 0),
    spent_total      INTEGER NOT NULL DEFAULT 0 CHECK (spent_total >= 0),
    bought_total     INTEGER NOT NULL DEFAULT 0 CHECK (bought_total >= 0),
    shortfall_total  INTEGER NOT NULL DEFAULT 0 CHECK (shortfall_total >= 0),
    updated_at       INTEGER NOT NULL CHECK (updated_at >= 0),
    version          INTEGER NOT NULL CHECK (version >= 1)
  ) STRICT;`);
}

module.exports = {
  RESERVES_TABLE,
  AGGREGATE,
  EVENT_SEED,
  EVENT_CREDIT,
  EVENT_BUY,
  PURCHASE_EVENT,
  MAX_UNITS,
  GATE_FUEL_SHORT,
  seedKey,
  buyKey,
  purchaseEventKey,
  offerKey,
  upFuelReserves,
};
