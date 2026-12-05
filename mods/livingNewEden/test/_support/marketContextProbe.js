"use strict";

const marketRulesPath = process.argv[2];
const stationId = Number(process.argv[3]);
const typeOf = (v) => (v === null ? "null" : typeof v);

try {
  const rules = require(marketRulesPath);
  const ctx = rules.getMarketContext({ characterID: 90000001, stationID: stationId, session: null });
  const shape = {
    exported: typeof rules.getMarketContext,
    keys: Object.keys(ctx),
    characterID: typeOf(ctx.characterID),
    stationOwnerID: typeOf(ctx.station && ctx.station.ownerID),
    isStation: typeOf(ctx.isStation),
    acc: typeOf(ctx.limits && ctx.limits.acc),
    brokerCommissionRate: typeOf(ctx.brokerCommissionRate),
  };
  process.stdout.write(`\nLNE_SHAPE:${JSON.stringify(shape)}\n`);
} catch (err) {
  process.stdout.write(`\nLNE_SHAPE_ERROR:${String((err && err.message) || err)}\n`);
}
process.exit(0);
