"use strict";

const E = require("../schema");
const X = require("../extraction/schema");
const T = require("../trade/schema");
const { SALE_REASON, BUY_REASON } = require("../market/populationSales");
const { DELIVERY_REASON: SALVAGE_REASON } = require("../salvageScheduler");
const { SURPLUS_REASON: BUILD_SURPLUS_REASON } = require("../../stations/construction/schema");
const FR = require("../../freeCorps/tradeRunSchema");
const { UPKEEP_DRAW_REASON } = require("./upkeepDraw");

const FLOW_CLASS = Object.freeze({
  MINED: "MINED",
  EXTRACTED: "EXTRACTED",
  TRANSFER: "TRANSFER",
  CONSUMED_BUILD: "CONSUMED_BUILD",
  BUILT: "BUILT",
  TRADE: "TRADE",
  SALVAGE: "SALVAGE",
  FLEET: "FLEET",
  SWAP: "SWAP",
  EVENT: "EVENT",
  OTHER: "OTHER",
});

const STRATEGY_EVENT_REASONS = Object.freeze([
  ["MOBILIZE", FLOW_CLASS.FLEET],
  ["REPLENISH", FLOW_CLASS.FLEET],
  ["FLEET_UPGRADE", FLOW_CLASS.FLEET],
  ["DISBAND", FLOW_CLASS.FLEET],
  ["GUARD_POST", FLOW_CLASS.FLEET],
  [UPKEEP_DRAW_REASON, FLOW_CLASS.FLEET],
  ["MINERAL_SWAP", FLOW_CLASS.SWAP],
  ["ALLIANCE_MINERAL_BUY", FLOW_CLASS.TRADE],
  ["ALLIANCE_LEVY", FLOW_CLASS.TRANSFER],
  ["STATION_LOST", FLOW_CLASS.EVENT],
  ["heavy_event_fund", FLOW_CLASS.EVENT],
  ["heavy_event_return", FLOW_CLASS.EVENT],
  ["heavy_event_drain", FLOW_CLASS.EVENT],
]);

const REASON_CLASS = new Map([
  [E.DELIVERY_REASON, FLOW_CLASS.MINED],
  [X.DELIVERY_REASON, FLOW_CLASS.EXTRACTED],
  [X.FUEL_REASON, FLOW_CLASS.EXTRACTED],
  [X.CONVERSION_REASON, FLOW_CLASS.EXTRACTED],
  [X.TRANSFER_REASON, FLOW_CLASS.TRANSFER],
  [E.CONVOY_LOAD_REASON, FLOW_CLASS.TRANSFER],
  [E.CONVOY_DELIVERY_REASON, FLOW_CLASS.TRANSFER],
  [BUILD_SURPLUS_REASON, FLOW_CLASS.TRANSFER],
  [E.PRODUCTION_REASON, FLOW_CLASS.CONSUMED_BUILD],
  [E.PRODUCTION_DELIVERY_REASON, FLOW_CLASS.BUILT],
  [BUY_REASON, FLOW_CLASS.TRADE],
  [SALE_REASON, FLOW_CLASS.TRADE],
  [T.STOCK_REASON_SELL_OUT, FLOW_CLASS.TRADE],
  [T.STOCK_REASON_SELL_BACK, FLOW_CLASS.TRADE],
  [T.STOCK_REASON_BUY_IN, FLOW_CLASS.TRADE],
  [FR.BUY_REASON, FLOW_CLASS.TRADE],
  [FR.SELL_REASON, FLOW_CLASS.TRADE],
  [FR.REFUND_REASON, FLOW_CLASS.TRADE],
  [SALVAGE_REASON, FLOW_CLASS.SALVAGE],
  ...STRATEGY_EVENT_REASONS,
]);

function classOfReason(reason) {
  const cls = typeof reason === "string" ? REASON_CLASS.get(reason) : undefined;
  return cls === undefined ? { flowClass: FLOW_CLASS.OTHER, known: false } : { flowClass: cls, known: true };
}

const knownReasons = () => [...REASON_CLASS.keys()];

module.exports = { FLOW_CLASS, classOfReason, knownReasons };
