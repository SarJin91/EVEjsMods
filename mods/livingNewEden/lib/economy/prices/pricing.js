"use strict";

const { BASE_PERMILLE } = require("./model");

const MAX_ISK = 1e15;

const isIndex = (v) => Number.isSafeInteger(v) && v > 0;

function scaleIsk(baseIsk, indexPermille) {
  if (!(Number.isFinite(baseIsk) && baseIsk > 0)) return 0;
  if (!isIndex(indexPermille) || indexPermille === BASE_PERMILLE) return Math.min(MAX_ISK, baseIsk);
  return Math.min(MAX_ISK, Math.round((baseIsk * indexPermille) / BASE_PERMILLE));
}

function scaleCosts(costs, indexOfClass) {
  const list = Array.isArray(costs) ? costs : [];
  const out = new Array(list.length);
  for (let k = 0; k < list.length; k += 1) {
    const idx = typeof indexOfClass === "function" ? indexOfClass(k) : BASE_PERMILLE;
    out[k] = list[k] > 0 ? scaleIsk(list[k], idx) : list[k];
  }
  return Object.freeze(out);
}

function basketIndexOf(indexOf, regionId, commodities) {
  const list = Array.isArray(commodities) ? commodities : [];
  if (list.length === 0 || typeof indexOf !== "function") return BASE_PERMILLE;
  let sum = 0;
  for (const c of list) {
    const v = indexOf(regionId, c);
    sum += isIndex(v) ? v : BASE_PERMILLE;
  }
  return Math.round(sum / list.length);
}

module.exports = { MAX_ISK, scaleIsk, scaleCosts, basketIndexOf };
