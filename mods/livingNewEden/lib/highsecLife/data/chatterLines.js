"use strict";

const { textLines } = require("../../i18n/content");

function lines(prefix, key) {
  return textLines(`chatter.highsec.${key}`, (i) => `${prefix}${String(i + 1).padStart(2, "0")}`);
}

const BACKGROUND = Object.freeze({
  TRADE: lines("t", "background.TRADE"),
  GREETING: lines("g", "background.GREETING"),
  MISSION: lines("m", "background.MISSION"),
  ESCORT: lines("e", "background.ESCORT"),
});

const BACKGROUND_CATEGORIES = Object.freeze(["TRADE", "GREETING", "MISSION", "ESCORT"]);

const RUMOUR_PREFIX = Object.freeze({ ATTACK_STARTED: "ra", SYSTEM_CAPTURED: "rc", SYSTEM_RELEASED: "rr",
  ATTACK_REPELLED: "rp", SIEGE_STARTED: "rs", SIEGE_ENDED: "re", HEAVY_EVENT_STARTED: "rh", BATTLE: "rb", GANK: "rg",
  FC_LOST: "rl", FC_RICH: "rf", SIT_RESCUED: "rv", SIT_LOST: "rx" });

const RUMOURS = Object.freeze(Object.fromEntries(Object.entries(RUMOUR_PREFIX)
  .map(([kind, prefix]) => [kind, lines(prefix, `rumour.${kind}`)])));

const GANK_NAMED = lines("rn", "gankNamed");

const ITEMS = Object.freeze(["Tritanium", "Pyerite", "Mexallon", "Isogen", "Nocxium", "Zydrine", "Megacyte",
  "PLEX", "Large Skill Injector", "Nanite Repair Paste", "Drake", "Raven", "Megathron", "Apocalypse", "Tempest",
  "Retriever", "Covetor", "Venture", "Iteron Mark V", "Hammerhead II", "Warrior II", "Damage Control II",
  "Antimatter Charge M", "Scourge Heavy Missile", "Cap Booster 800", "Liquid Ozone", "Mobile Tractor Unit",
  "Exotic Dancers", "Spirits", "Quafe"]);

module.exports = { BACKGROUND, BACKGROUND_CATEGORIES, RUMOURS, GANK_NAMED, ITEMS };
