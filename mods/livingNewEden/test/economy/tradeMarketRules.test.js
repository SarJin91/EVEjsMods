"use strict";

const assert = require("node:assert");
const { chooseChannel } = require("../../lib/economy/trade/marketRules");
const S = require("../../lib/economy/trade/schema");
const { createSurvivalRules } = require("../../lib/survival");

const NPC = Object.freeze({ kind: "npc", npcStationId: 60003760 });
const UPWELL = Object.freeze({ kind: "upwell", npcStationId: null });
const flags = (over) => ({ contractsEnabled: true, buyOrdersEnabled: true, marketReady: true, marketDown: false,
  sellOrdersEnabled: true, hullBuyOrdersEnabled: true, commodityBuyOrdersEnabled: true, ...over });
const sellMineral = { side: S.SIDE_SELL, itemKind: S.ITEM_KIND_MINERAL, typeId: 34, unitPriceMilli: 5000 };
const sellPi = { side: S.SIDE_SELL, itemKind: S.ITEM_KIND_PI, typeId: 2393, unitPriceMilli: 5000 };
const buyHull = { side: S.SIDE_BUY, itemKind: S.ITEM_KIND_HULL, typeId: 587, unitPriceMilli: 5000000 };
const buyMineral = { side: S.SIDE_BUY, itemKind: S.ITEM_KIND_MINERAL, typeId: 34, unitPriceMilli: 5000 };

const CASES = [
  ["mineral sell npc", sellMineral, NPC, S.CHANNEL_MARKET],
  ["pi sell npc", sellPi, NPC, S.CHANNEL_MARKET],
  ["hull buy npc", buyHull, NPC, S.CHANNEL_MARKET],
  ["mineral buy npc", buyMineral, NPC, S.CHANNEL_MARKET],
  ["mineral sell upwell", sellMineral, UPWELL, S.CHANNEL_CONTRACT],
  ["hull buy upwell", buyHull, UPWELL, S.CHANNEL_CONTRACT],
];

module.exports = ({ test }) => {
  test("empire-market channel: without marketVisible or with survival off the channel matrix is unchanged", () => {
    const off = createSurvivalRules({ config: { survival: { enabled: false, market: { enabled: true } } },
      clock: { now: () => 0 }, read: () => ({ ok: false, reason: "ABSENT" }) });
    for (const [name, offer, station, expected] of CASES) {
      assert.strictEqual(chooseChannel(offer, station, flags()), expected, name);
      assert.strictEqual(chooseChannel(offer, station, flags({ marketVisible: undefined })), expected, name);
      assert.strictEqual(chooseChannel(offer, station, flags({ marketVisible: off.marketVisibleAt })), expected,
        `${name} survival off`);
    }
  });

  test("empire-market channel: a type hidden at the station moves mineral sell and hull buy to contracts", () => {
    const calls = [];
    const hidden = (stationId, typeId) => { calls.push([stationId, typeId]); return false; };
    assert.strictEqual(chooseChannel(sellMineral, NPC, flags({ marketVisible: hidden })), S.CHANNEL_CONTRACT);
    assert.deepStrictEqual(calls[0], [60003760, 34]);
    assert.strictEqual(chooseChannel(buyHull, NPC, flags({ marketVisible: hidden })), S.CHANNEL_CONTRACT);
    assert.strictEqual(chooseChannel(sellMineral, NPC, flags({ marketVisible: hidden, contractsEnabled: false })),
      null);
  });

  test("empire-market channel: a visible type stays on the market", () => {
    const visible = (_stationId, typeId) => typeId === 34 || typeId === 587;
    assert.strictEqual(chooseChannel(sellMineral, NPC, flags({ marketVisible: visible })), S.CHANNEL_MARKET);
    assert.strictEqual(chooseChannel(buyHull, NPC, flags({ marketVisible: visible })), S.CHANNEL_MARKET);
    assert.strictEqual(chooseChannel(sellPi, NPC, flags({ marketVisible: visible })), S.CHANNEL_CONTRACT);
  });

  test("empire-market channel: a throwing marketVisible fails open to the market", () => {
    const boom = () => { throw new Error("rules broke"); };
    assert.strictEqual(chooseChannel(sellMineral, NPC, flags({ marketVisible: boom })), S.CHANNEL_MARKET);
    assert.strictEqual(chooseChannel(buyHull, NPC, flags({ marketVisible: boom })), S.CHANNEL_MARKET);
  });
};
