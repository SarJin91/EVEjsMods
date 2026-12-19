"use strict";

function makeRepairPrice(original, multiplier) {
  if (multiplier === 1) return original;
  return function outlandsRepairPrice() {
    const price = original.apply(this, arguments);
    const numeric = Number(price);
    return Number.isFinite(numeric) && numeric > 0 ? numeric * multiplier : price;
  };
}

module.exports = { makeRepairPrice };
