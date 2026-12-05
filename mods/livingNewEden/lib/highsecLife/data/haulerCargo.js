"use strict";

const HAULER_CARGO_STAGES = Object.freeze({
  INBOUND: Object.freeze({ minPermille: 600, maxPermille: 950 }),
  TRANSIT: Object.freeze({ minPermille: 300, maxPermille: 800 }),
  OUTBOUND: Object.freeze({ minPermille: 100, maxPermille: 500 }),
});

function goods(list) {
  return Object.freeze(list.map(([typeId, weight]) => Object.freeze({ typeId, weight })));
}

const MINERAL_GOODS = goods([[34, 3], [35, 2], [36, 1]]);
const ORE_GOODS = goods([[1230, 3], [1228, 2], [1224, 1]]);
const TRADE_GOODS = goods([[3645, 2], [3683, 2], [3689, 1], [9836, 1]]);

function row(profileId, holdM3, list) {
  return Object.freeze({ profileId, holdM3, goods: Object.freeze([...list]) });
}

function freighterRow(profileId, holdM3, list) {
  return Object.freeze({ profileId, holdM3, goods: Object.freeze([...list]), freighter: true });
}

const HAULER_CARGO = Object.freeze([
  row("lne_civ_bestower", 4800, [...TRADE_GOODS, ...MINERAL_GOODS]),
  row("lne_civ_badger", 3900, [...TRADE_GOODS, ...MINERAL_GOODS]),
  row("lne_civ_mammoth", 5500, [...TRADE_GOODS, ...MINERAL_GOODS]),
  row("lne_civ_bustard", 5000, TRADE_GOODS),
  row("lne_civ_impel", 3600, TRADE_GOODS),
  row("lne_civ_mastodon", 3600, TRADE_GOODS),
  row("lne_civ_occator", 3600, TRADE_GOODS),
  row("ore_mining_bestower_hauler", 4800, [...ORE_GOODS, ...MINERAL_GOODS]),
  row("ore_mining_badger_hauler", 3900, [...ORE_GOODS, ...MINERAL_GOODS]),
  row("ore_mining_mammoth_hauler", 5500, [...ORE_GOODS, ...MINERAL_GOODS]),
  row("ore_mining_bustard_hauler", 5000, [...ORE_GOODS, ...MINERAL_GOODS]),
  freighterRow("lne_civ_charon", 435000, TRADE_GOODS),
  freighterRow("lne_civ_obelisk", 440000, TRADE_GOODS),
]);

module.exports = { HAULER_CARGO_STAGES, HAULER_CARGO };
