"use strict";

const { HAULER_CARGO } = require("../data/haulerCargo");

const GANK_HULLS = Object.freeze({
  500001: Object.freeze({ freighter: 20185, industrial: 648 }),
  500002: Object.freeze({ freighter: 20189, industrial: 653 }),
  500003: Object.freeze({ freighter: 20183, industrial: 1944 }),
  500004: Object.freeze({ freighter: 20187, industrial: 657 }),
});

const FALLBACK_EMPIRE = 500003;

const GANKER = Object.freeze({ typeId: 16240, hullGroup: "destroyer" });

const VICTIM_HULL_GROUPS = Object.freeze({ freighter: "freighter", industrial: "industrial" });

const TRADE_GOODS_PROFILE = "lne_civ_impel";

function tradeGoodsOf(rows) {
  const row = rows.find((r) => r.profileId === TRADE_GOODS_PROFILE);
  return row ? row.goods : Object.freeze([]);
}

const TRADE_GOODS = tradeGoodsOf(HAULER_CARGO);

const FREIGHTER_HOLD = Object.freeze([
  Object.freeze({ typeId: 20185, holdM3: 435000, goods: TRADE_GOODS }),
  Object.freeze({ typeId: 20187, holdM3: 440000, goods: TRADE_GOODS }),
]);

const VICTIM_CLASSES = Object.freeze({ INDUSTRIAL: "industrial", DST: "industrial", FREIGHTER: "freighter" });

const GANG_NAME_PARTS = Object.freeze([
  Object.freeze(["Crimson", "Silent", "Iron", "Hollow", "Rusted", "Black", "Grim", "Feral", "Ashen", "Sunken",
    "Bitter", "Cold"]),
  Object.freeze(["Reavers", "Wolves", "Syndicate", "Collective", "Knives", "Jackals", "Wreckers", "Vultures",
    "Brotherhood", "Lancers", "Raiders", "Hounds"]),
]);

const VICTIM_HULL_LABELS = Object.freeze({
  648: "Badger",
  652: "Mammoth",
  653: "Wreathe",
  657: "Iteron Mark V",
  1944: "Bestower",
  12731: "Bustard",
  12745: "Occator",
  12747: "Mastodon",
  12753: "Impel",
  20183: "Providence",
  20185: "Charon",
  20187: "Obelisk",
  20189: "Fenrir",
});

function victimHullLabelOf(typeId) {
  return Number.isSafeInteger(typeId) && Object.prototype.hasOwnProperty.call(VICTIM_HULL_LABELS, typeId)
    ? VICTIM_HULL_LABELS[typeId] : null;
}

module.exports = { GANK_HULLS, FALLBACK_EMPIRE, GANKER, VICTIM_HULL_GROUPS, TRADE_GOODS, FREIGHTER_HOLD,
  VICTIM_CLASSES, GANG_NAME_PARTS, VICTIM_HULL_LABELS, victimHullLabelOf };
