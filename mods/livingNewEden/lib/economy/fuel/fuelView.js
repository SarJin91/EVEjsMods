"use strict";

/**
 * @param {{units:number, spentTotal:number, boughtTotal:number, shortfallTotal:number}} reserve
 * @param {number} perJump isotope units one gate jump of every live fleet of the faction costs; 0 when fuel is off
 * @param {number} refused GATE_FUEL_SHORT refusals since the start
 */
function fuelCardOf(reserve, perJump, refused) {
  return Object.freeze({ units: reserve.units, jumpsLeft: perJump > 0 ? Math.floor(reserve.units / perJump) : null,
    spentTotal: reserve.spentTotal, boughtTotal: reserve.boughtTotal, shortfallTotal: reserve.shortfallTotal,
    refused });
}

module.exports = { fuelCardOf };
