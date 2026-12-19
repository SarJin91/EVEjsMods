"use strict";

const DEPOTS_TABLE = "world_fuel_depots";
const SALES_TABLE = "world_fuel_depot_sales";
const DEPOT_AGGREGATE = "fuel_depot";
const SALE_AGGREGATE = "fuel_depot_sale";

const EVENT_OPENED = "FUEL_DEPOT_OPENED";
const EVENT_PRICE = "FUEL_DEPOT_PRICE";
const EVENT_STATE = "FUEL_DEPOT_STATE";
const EVENT_SALE = "FUEL_DEPOT_SALE";

const KIND_PLAYER = "player";
const KIND_FACTION = "faction";
const KINDS = Object.freeze([KIND_PLAYER, KIND_FACTION]);
const ANCHOR_KINDS = Object.freeze(["mobile_depot", "faction_pos"]);
const BUYER_KINDS = Object.freeze(["player", "faction", "freeCorp", "capsuleer", "popCorp"]);

const OPEN = "OPEN";
const PAUSED = "PAUSED";
const CLOSED = "CLOSED";
const DEPOT_STATES = Object.freeze([OPEN, PAUSED, CLOSED]);
const DEPOT_TRANSITIONS = Object.freeze({
  [OPEN]: Object.freeze([PAUSED, CLOSED]),
  [PAUSED]: Object.freeze([OPEN, CLOSED]),
  [CLOSED]: Object.freeze([]),
});

const RESERVED = "RESERVED";
const CHARGED = "CHARGED";
const DELIVERED = "DELIVERED";
const DONE = "DONE";
const REFUNDING = "REFUNDING";
const CANCELLED = "CANCELLED";
const SALE_STATES = Object.freeze([RESERVED, CHARGED, DELIVERED, DONE, REFUNDING, CANCELLED]);
const SALE_TRANSITIONS = Object.freeze({
  [RESERVED]: Object.freeze([RESERVED, CHARGED, CANCELLED, REFUNDING]),
  [CHARGED]: Object.freeze([CHARGED, DELIVERED, REFUNDING]),
  [DELIVERED]: Object.freeze([DELIVERED, DONE]),
  [REFUNDING]: Object.freeze([REFUNDING, CANCELLED]),
  [DONE]: Object.freeze([]),
  [CANCELLED]: Object.freeze([]),
});

const MAX_SALE_ID_LENGTH = 64;
const MAX_REASON_LENGTH = 64;

const FLAG_CARGO_HOLD = 5;
const FLAG_FUEL_BAY = 133;
const PLAN_FLAGS = Object.freeze([FLAG_FUEL_BAY, FLAG_CARGO_HOLD]);

const SALE_EVENT_TYPE = "FUEL_DEPOT_SALE";
const SWEEP_EVENT_TYPE = "FUEL_DEPOT_SWEEP";
const SWEEP_AGGREGATE_ID = "sweep";

const priceKey = (depotId, version) => `fdep:price:${depotId}:${version}`;
const stateKey = (depotId, version) => `fdep:state:${depotId}:${version}`;
const openKey = (anchorKind, anchorId, at) => `fdep:open:${anchorKind}:${anchorId}:${at}`;
const saleInsertKey = (saleId) => `fdep:sale:${saleId}:new`;
const saleTransitionKey = (saleId, from, version) => `fdep:sale:${saleId}:${from}:${version}:step`;
const saleEventKey = (saleId, state, version) => `fdep:sale:${saleId}:${state}:${version}`;
const saleReviveKey = (saleId, state, version) => `fdep:sale:${saleId}:${state}:${version}:revive`;
const saleExpireKey = (saleId, version) => `fdep:sale:${saleId}:${RESERVED}:${version}:expire`;
const saleKeyRange = (saleId) => ({ fromKey: `fdep:sale:${saleId}:`, toKey: `fdep:sale:${saleId};` });
const sweepKey = (dueAt) => `fdep:sweep:${dueAt}`;
const playerSaleId = (characterId, code) => `p:${characterId}:${code}`;
const FLEET_SALE_PREFIX = "fs:";
const fleetSaleId = (factionId, fleetId, legSeq) => `${FLEET_SALE_PREFIX}${factionId}:${fleetId}:${legSeq}`;

const RESERVE_SALE_PREFIX = "f:";
const reserveSalePrefix = (factionId) => `${RESERVE_SALE_PREFIX}${factionId}:`;
const reserveSaleId = (factionId, dueAt, depotId) => `${reserveSalePrefix(factionId)}${dueAt}:${depotId}`;
const PENDING_RESERVE_STATES = Object.freeze([RESERVED, CHARGED]);
const isReserveSale = (saleId) => typeof saleId === "string" && saleId.startsWith(RESERVE_SALE_PREFIX);

const ROUTE_PLAYER = "player";
const ROUTE_TANK = "tank";
const ROUTE_RESERVE = "reserve";
const ROUTE_NONE = "none";
const SALE_ROUTES = Object.freeze([
  Object.freeze({ prefix: "p:", route: ROUTE_PLAYER }),
  Object.freeze({ prefix: FLEET_SALE_PREFIX, route: ROUTE_TANK }),
  Object.freeze({ prefix: RESERVE_SALE_PREFIX, route: ROUTE_RESERVE }),
  Object.freeze({ prefix: "c:", route: ROUTE_NONE }),
  Object.freeze({ prefix: "pc:", route: ROUTE_NONE }),
]);

function saleRouteOf(saleId) {
  if (typeof saleId !== "string") return null;
  const hit = SALE_ROUTES.find((r) => saleId.startsWith(r.prefix));
  return hit ? hit.route : null;
}

function fleetIdOfSale(saleId) {
  if (typeof saleId !== "string" || !saleId.startsWith(FLEET_SALE_PREFIX)) return null;
  const rest = saleId.slice(FLEET_SALE_PREFIX.length);
  const head = rest.indexOf(":");
  const tail = rest.lastIndexOf(":");
  if (head < 1 || tail <= head + 1) return null;
  return rest.slice(head + 1, tail);
}

function upFuelDepots(db) {
  db.exec(`CREATE TABLE ${DEPOTS_TABLE} (
    depot_id            INTEGER PRIMARY KEY,
    kind                TEXT NOT NULL CHECK (kind IN ('player','faction')),
    anchor_kind         TEXT NOT NULL CHECK (anchor_kind IN ('mobile_depot','faction_pos')),
    anchor_id           INTEGER NOT NULL CHECK (anchor_id > 0),
    system_id           INTEGER NOT NULL CHECK (system_id > 0),
    owner_character_id  INTEGER NULL CHECK (owner_character_id > 0),
    faction_id          INTEGER NULL CHECK (faction_id > 0),
    unit_price_isk      INTEGER NOT NULL CHECK (unit_price_isk >= 1),
    state               TEXT NOT NULL CHECK (state IN ('OPEN','PAUSED','CLOSED')),
    close_reason        TEXT NULL,
    stock_units         INTEGER NULL CHECK (stock_units >= 0),
    reserved_units      INTEGER NOT NULL DEFAULT 0 CHECK (reserved_units >= 0),
    sold_units_total    INTEGER NOT NULL DEFAULT 0,
    sold_isk_total      INTEGER NOT NULL DEFAULT 0,
    opened_at           INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    version             INTEGER NOT NULL CHECK (version >= 1),
    CHECK ((kind = 'player' AND owner_character_id IS NOT NULL AND faction_id IS NULL AND stock_units IS NULL)
        OR (kind = 'faction' AND faction_id IS NOT NULL AND owner_character_id IS NULL AND stock_units IS NOT NULL))
  ) STRICT;
  CREATE UNIQUE INDEX ${DEPOTS_TABLE}_anchor ON ${DEPOTS_TABLE} (anchor_kind, anchor_id) WHERE state <> 'CLOSED';
  CREATE INDEX ${DEPOTS_TABLE}_system ON ${DEPOTS_TABLE} (system_id, state);
  CREATE INDEX ${DEPOTS_TABLE}_owner ON ${DEPOTS_TABLE} (owner_character_id, state);
  CREATE INDEX ${DEPOTS_TABLE}_faction ON ${DEPOTS_TABLE} (faction_id, state);
  CREATE TABLE ${SALES_TABLE} (
    sale_id         TEXT PRIMARY KEY,
    depot_id        INTEGER NOT NULL,
    buyer_kind      TEXT NOT NULL CHECK (buyer_kind IN ('player','faction','freeCorp')),
    buyer_id        INTEGER NOT NULL CHECK (buyer_id > 0),
    buyer_ship_id   INTEGER NULL,
    type_id         INTEGER NOT NULL CHECK (type_id > 0),
    units           INTEGER NOT NULL CHECK (units >= 1),
    unit_price_isk  INTEGER NOT NULL CHECK (unit_price_isk >= 1),
    isk_total       INTEGER NOT NULL CHECK (isk_total >= 1),
    state           TEXT NOT NULL CHECK (state IN ('RESERVED','CHARGED','DELIVERED','DONE','REFUNDING','CANCELLED')),
    fail_reason     TEXT NULL,
    delivery_plan   TEXT NULL,
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_step_at    INTEGER NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    version         INTEGER NOT NULL CHECK (version >= 1)
  ) STRICT;
  CREATE INDEX ${SALES_TABLE}_open ON ${SALES_TABLE} (next_step_at) WHERE state NOT IN ('DONE','CANCELLED');
  CREATE INDEX ${SALES_TABLE}_depot ON ${SALES_TABLE} (depot_id, state);
  CREATE INDEX ${SALES_TABLE}_closed ON ${SALES_TABLE} (updated_at) WHERE state IN ('DONE','CANCELLED');`);
}

function upFuelDepotDeliveredUnits(db) {
  db.exec(`ALTER TABLE ${SALES_TABLE} ADD COLUMN delivered_units INTEGER NULL
    CHECK (delivered_units IS NULL OR delivered_units >= 0);`);
}

const SALE_COLUMNS = "sale_id, depot_id, buyer_kind, buyer_id, buyer_ship_id, type_id, units, unit_price_isk, "
  + "isk_total, state, fail_reason, delivery_plan, attempts, next_step_at, created_at, updated_at, version, "
  + "delivered_units";
const NPC_DAY_INDEX_WHERE = "buyer_kind <> 'player'";

function upFuelDepotSalesBuyerKinds(db) {
  const rebuilt = `${SALES_TABLE}_v166`;
  const before = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${SALES_TABLE}`).get().n);
  db.exec(`CREATE TABLE ${rebuilt} (
    sale_id         TEXT PRIMARY KEY,
    depot_id        INTEGER NOT NULL,
    buyer_kind      TEXT NOT NULL CHECK (buyer_kind IN ('player','faction','freeCorp','capsuleer','popCorp')),
    buyer_id        INTEGER NOT NULL CHECK (buyer_id > 0),
    buyer_ship_id   INTEGER NULL,
    type_id         INTEGER NOT NULL CHECK (type_id > 0),
    units           INTEGER NOT NULL CHECK (units >= 1),
    unit_price_isk  INTEGER NOT NULL CHECK (unit_price_isk >= 1),
    isk_total       INTEGER NOT NULL CHECK (isk_total >= 1),
    state           TEXT NOT NULL CHECK (state IN ('RESERVED','CHARGED','DELIVERED','DONE','REFUNDING','CANCELLED')),
    fail_reason     TEXT NULL,
    delivery_plan   TEXT NULL,
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_step_at    INTEGER NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    version         INTEGER NOT NULL CHECK (version >= 1),
    delivered_units INTEGER NULL CHECK (delivered_units IS NULL OR delivered_units >= 0)
  ) STRICT;
  INSERT INTO ${rebuilt} (${SALE_COLUMNS}) SELECT ${SALE_COLUMNS} FROM ${SALES_TABLE};
  DROP TABLE ${SALES_TABLE};
  ALTER TABLE ${rebuilt} RENAME TO ${SALES_TABLE};
  CREATE INDEX ${SALES_TABLE}_open ON ${SALES_TABLE} (next_step_at) WHERE state NOT IN ('DONE','CANCELLED');
  CREATE INDEX ${SALES_TABLE}_depot ON ${SALES_TABLE} (depot_id, state);
  CREATE INDEX ${SALES_TABLE}_closed ON ${SALES_TABLE} (updated_at) WHERE state IN ('DONE','CANCELLED');
  CREATE INDEX ${SALES_TABLE}_npc_day ON ${SALES_TABLE} (created_at) WHERE ${NPC_DAY_INDEX_WHERE};`);
  const after = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${SALES_TABLE}`).get().n);
  if (after !== before) throw new Error(`fuel depot sales rebuild kept ${after} of ${before} rows`);
}

module.exports = {
  DEPOTS_TABLE,
  SALES_TABLE,
  DEPOT_AGGREGATE,
  SALE_AGGREGATE,
  EVENT_OPENED,
  EVENT_PRICE,
  EVENT_STATE,
  EVENT_SALE,
  KIND_PLAYER,
  KIND_FACTION,
  KINDS,
  ANCHOR_KINDS,
  BUYER_KINDS,
  OPEN,
  PAUSED,
  CLOSED,
  DEPOT_STATES,
  DEPOT_TRANSITIONS,
  RESERVED,
  CHARGED,
  DELIVERED,
  DONE,
  REFUNDING,
  CANCELLED,
  SALE_STATES,
  SALE_TRANSITIONS,
  MAX_SALE_ID_LENGTH,
  MAX_REASON_LENGTH,
  FLAG_CARGO_HOLD,
  FLAG_FUEL_BAY,
  PLAN_FLAGS,
  SALE_EVENT_TYPE,
  SWEEP_EVENT_TYPE,
  SWEEP_AGGREGATE_ID,
  priceKey,
  stateKey,
  openKey,
  saleInsertKey,
  saleTransitionKey,
  saleEventKey,
  saleReviveKey,
  saleExpireKey,
  saleKeyRange,
  sweepKey,
  playerSaleId,
  fleetSaleId,
  fleetIdOfSale,
  reserveSalePrefix,
  reserveSaleId,
  PENDING_RESERVE_STATES,
  isReserveSale,
  ROUTE_PLAYER,
  ROUTE_TANK,
  ROUTE_RESERVE,
  ROUTE_NONE,
  SALE_ROUTES,
  saleRouteOf,
  NPC_DAY_INDEX_WHERE,
  upFuelDepots,
  upFuelDepotDeliveredUnits,
  upFuelDepotSalesBuyerKinds,
};
