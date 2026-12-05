"use strict";

const ore = (typeId, weight) => Object.freeze({ typeId, weight });

const WRECK_ORE_BY_BAND = Object.freeze({
  highsec: Object.freeze([ore(1230, 5), ore(1228, 4), ore(1224, 3), ore(18, 3), ore(1227, 2), ore(20, 1)]),
  lowsec: Object.freeze([ore(20, 4), ore(1227, 3), ore(1226, 3), ore(1231, 2), ore(21, 2)]),
  nullsec: Object.freeze([ore(19, 4), ore(1229, 3), ore(1232, 3), ore(1225, 3), ore(1223, 2), ore(22, 2)]),
});

module.exports = { WRECK_ORE_BY_BAND };
