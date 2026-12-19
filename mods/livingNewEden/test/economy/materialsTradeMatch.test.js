"use strict";

const assert = require("node:assert");

const { matchTrades, pickSellers, nearestFirst } = require("../../lib/economy/materials/tradeMatch");
const { planMaterialTrade } = require("../../lib/strategy/ai/materialTrade");
const { REF_PRICE_MILLI } = require("../../lib/economy/data/mineralRefPrices");

const BUYER = 500010;
const PARAMS = Object.freeze({ surplusDays: 14, windowDays: 7, minLotUnits: 10000, lotCapUnits: 6000000,
  maxOpenPerFaction: 2, maxJumps: 10, premiumMaxPermille: 300 });
const SHORT = Object.freeze([{ itemKey: "type:35", status: "SHORT", usePerDay: 9000, minedPerDay: 1000, inPerDay: 0,
  coverPermille: 500 }, { itemKey: "type:34", status: "CRITICAL", usePerDay: 20000, minedPerDay: 0, inPerDay: 0,
  coverPermille: 0 }]);
const seller = (o) => ({ factionId: 500001, itemKey: "type:34", status: "SURPLUS", stock: 2000000, usePerDay: 10000,
  stationId: "st-1", stationStock: 1000000, jumps: 4, hostile: false, ...o });
const input = (o) => ({ buyerId: BUYER, shortages: SHORT, destStationId: "st-buy", budgetIsk: 100000000,
  open: { buyerCount: 0, sellerCounts: {}, pairs: [] }, params: PARAMS, prices: REF_PRICE_MILLI, ...o });

module.exports = ({ test }) => {
  test("matchTrades: worst shortage first, nearest non-hostile seller, ties by factionId, lot and premium price", () => {
    const sellers = [seller({ factionId: 500004, jumps: 3, hostile: true }), seller({ factionId: 500003, jumps: 6 }),
      seller({ factionId: 500002, jumps: 4 }), seller({ factionId: 500001, jumps: 4 }),
      seller({ factionId: 500005, jumps: 2, itemKey: "type:35" })];
    const r = matchTrades(input({ sellers }));
    assert.ok(r.ok && r.match, JSON.stringify(r));
    const m = r.match;
    const unit = Math.floor((REF_PRICE_MILLI["type:34"] * 1300) / 1000);
    assert.deepStrictEqual([m.itemKey, m.sellerFactionId, m.quantity, m.premiumPermille, m.unitPriceMilli, m.priceIsk,
      m.sourceStationId, m.destStationId], ["type:34", 500001, 7 * 20000, 300, unit,
      Math.floor((7 * 20000 * unit) / 1000), "st-1", "st-buy"]);
  });

  test("matchTrades: hostile or out-of-reach sellers, a small surplus, an open pair or no funds give no agreement", () => {
    const none = (o) => {
      const r = matchTrades(input(o));
      assert.ok(r.ok, JSON.stringify(r));
      return [r.match, r.reason];
    };
    const only34 = [SHORT[1]];
    assert.deepStrictEqual(none({ shortages: only34, sellers: [seller({ hostile: true })] }), [null, "NO_SELLER"]);
    assert.deepStrictEqual(none({ shortages: only34, sellers: [seller({ jumps: 11 })] }), [null, "NO_SELLER"]);
    assert.deepStrictEqual(none({ shortages: only34, sellers: [seller({ stock: 145000 })] }), [null, "NO_SELLER"]);
    assert.deepStrictEqual(none({ shortages: only34, sellers: [seller({})],
      open: { buyerCount: 1, sellerCounts: {}, pairs: [`${BUYER}:500001:type:34`] } }), [null, "NO_SELLER"]);
    assert.deepStrictEqual(none({ shortages: only34, sellers: [seller({})], budgetIsk: 1 }), [null, "BUDGET"]);
    assert.deepStrictEqual(none({ shortages: only34, sellers: [seller({})],
      open: { buyerCount: 2, sellerCounts: {}, pairs: [] } }), [null, "BUYER_LIMIT"]);
  });

  test("pickSellers: reach and the open limit apply before the seller cap; the destination is the nearest buyer station",
    () => {
      const dist = new Map([[100, 0], [101, 2], [102, 5]]);
      const far = Array.from({ length: 8 }, (_, i) => ({ factionId: 500001 + i, asSeller: 0,
        stations: [{ stationId: `far-${i}`, systemId: 900 + i }] }));
      const full = { factionId: 500020, asSeller: 2, stations: [{ stationId: "full", systemId: 101 }] };
      const near = { factionId: 500030, asSeller: 1, stations: [{ stationId: "n-b", systemId: 102 },
        { stationId: "n-a", systemId: 101 }, { stationId: "n-x", systemId: 999 }] };
      const P = { maxOpenPerFaction: 2, maxSellers: 8, maxSellerStations: 1 };
      const picked = pickSellers([...far, full, near], dist, P);
      assert.deepStrictEqual(picked.map((s) => [s.factionId, s.jumps, s.stations.map((x) => x.stationId)]),
        [[500030, 2, ["n-a"]]]);
      const sellers = picked.flatMap((s) => s.stations.map((x) => seller({ factionId: s.factionId,
        stationId: x.stationId, jumps: dist.get(x.systemId) })));
      const r = matchTrades(input({ shortages: [SHORT[1]], sellers }));
      assert.deepStrictEqual([r.match && r.match.sellerFactionId, r.match && r.match.sourceStationId],
        [500030, "n-a"]);
      const back = new Map([[300, 4], [301, 1]]);
      assert.deepStrictEqual(nearestFirst([{ stationId: "b-1", systemId: 300 }, { stationId: "b-2", systemId: 301 },
        { stationId: "b-0", systemId: 302 }], back).map((s) => s.stationId), ["b-2", "b-1"]);
    });

  test("planMaterialTrade: off params or no snapshot section give no intents; ready gives one cancel and one agree",
    () => {
      const snap = { materialTrade: { mode: "ready", bucket: 7, ship: [], cancel: [{ tradeId: "x", reason: "TTL" },
        { tradeId: "y", reason: "TTL" }], agree: { buyerFactionId: BUYER, sellerFactionId: 500001, itemKind: "mineral",
        itemKey: "type:34", quantity: 10000, unitPriceMilli: 1, premiumPermille: 0, priceIsk: 10,
        sourceStationId: "a", destStationId: "b" }, reason: null } };
      assert.deepStrictEqual(planMaterialTrade(snap, { materialTrade: null }), { intents: [], notes: [] });
      assert.deepStrictEqual(planMaterialTrade({}, { materialTrade: { maxAgreementsPerReview: 1 } }),
        { intents: [], notes: [] });
      const r = planMaterialTrade(snap, { materialTrade: { maxAgreementsPerReview: 1 } });
      assert.deepStrictEqual(r.intents.map((i) => [i.type, i.action, i.tradeId || i.bucket]),
        [["MATERIAL_TRADE", "CANCEL", "x"], ["MATERIAL_TRADE", "AGREE", 7]]);
      assert.deepStrictEqual(r.notes, ["MATERIAL_TRADE_CANCEL", "MATERIAL_TRADE_AGREE"]);
      const off = planMaterialTrade({ materialTrade: { mode: "ready", ship: [], cancel: [], settle: [{ tradeId: "h" }],
        agree: null, reason: "TRADE_OFF" } }, { materialTrade: { maxAgreementsPerReview: 1, trading: false } });
      assert.deepStrictEqual([off.intents, off.notes], [[{ type: "MATERIAL_TRADE", action: "SETTLE", tradeId: "h" }],
        ["MATERIAL_TRADE_SETTLE"]]);
    });
};
