"use strict";

const { GROUPS } = require("../../economy/data/hullRecipes");
const { REF_PRICE_MILLI } = require("../../economy/data/mineralRefPrices");

const MINERAL_KEYS = Object.freeze(["type:34", "type:35", "type:36", "type:37", "type:38", "type:39", "type:40"]);
const BASKET_GROUPS = Object.freeze(["frigate", "destroyer", "cruiser", "battlecruiser", "battleship"]);
const PERMILLE = 1000;
const MILLI_PER_ISK = 1000n;

function largestRemainder(total, weights, weightSum) {
  const out = {};
  const rest = [];
  let given = 0;
  for (let i = 0; i < MINERAL_KEYS.length; i += 1) {
    const k = MINERAL_KEYS[i];
    const scaled = total * weights[i];
    const base = Math.floor(scaled / weightSum);
    out[k] = base;
    given += base;
    rest.push({ i, r: scaled - base * weightSum });
  }
  rest.sort((a, b) => b.r - a.r || a.i - b.i);
  for (let j = 0; given < total; j += 1) {
    out[MINERAL_KEYS[rest[j % rest.length].i]] += 1;
    given += 1;
  }
  return out;
}

function buildBasket() {
  const sums = MINERAL_KEYS.map((k) => BASKET_GROUPS.reduce((s, g) => s + (GROUPS[g].minerals[k] || 0), 0));
  const total = sums.reduce((s, n) => s + n, 0);
  return Object.freeze(largestRemainder(PERMILLE, sums, total));
}

const BASKET = buildBasket();
const BASKET_WEIGHTS = Object.freeze(MINERAL_KEYS.map((k) => BASKET[k]));

function basketPermille() {
  return BASKET;
}

function splitBasket(qty) {
  const n = Number.isSafeInteger(qty) && qty > 0 ? qty : 0;
  return largestRemainder(n, BASKET_WEIGHTS, PERMILLE);
}

function basketCostIsk(qty, markupPermille) {
  const split = splitBasket(qty);
  let milli = 0n;
  for (const k of MINERAL_KEYS) milli += BigInt(split[k]) * BigInt(REF_PRICE_MILLI[k]);
  const scaled = milli * BigInt(markupPermille);
  const div = MILLI_PER_ISK * BigInt(PERMILLE);
  return Number((scaled + div - 1n) / div);
}

module.exports = { MINERAL_KEYS, BASKET_GROUPS, basketPermille, splitBasket, basketCostIsk };
