"use strict";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const HEADER = {
  "yieldVersion": 1,
  "sdeBuild": 3724492,
  "sdeReleaseDate": "2026-11-19T11:07:08Z",
  "sourceHash": "e6927a63dfd63c15fe18a767002a2f0dbdd4e9679467907fc3efa7d25299e1fe",
  "minerals": [
    34,
    35,
    36,
    37,
    38,
    39,
    40
  ],
  "baseCount": 24
};

const ORE_YIELD = {
  "18": {"family":"Plagioclase","mineralsPerMillionM3":{"type:34":5000000,"type:35":0,"type:36":2000000,"type:37":0,"type:38":0,"type:39":0,"type:40":0}},
  "19": {"family":"Spodumain","mineralsPerMillionM3":{"type:34":30000000,"type:35":0,"type:36":0,"type:37":625000,"type:38":100000,"type:39":50000,"type:40":25000}},
  "20": {"family":"Kernite","mineralsPerMillionM3":{"type:34":0,"type:35":0,"type:36":500000,"type:37":1000000,"type:38":0,"type:39":0,"type:40":0}},
  "21": {"family":"Hedbergite","mineralsPerMillionM3":{"type:34":0,"type:35":1500000,"type:36":0,"type:37":0,"type:38":400000,"type:39":0,"type:40":0}},
  "22": {"family":"Arkonor","mineralsPerMillionM3":{"type:34":0,"type:35":2000000,"type:36":750000,"type:37":0,"type:38":0,"type:39":0,"type:40":75000}},
  "1223": {"family":"Bistot","mineralsPerMillionM3":{"type:34":0,"type:35":2000000,"type:36":750000,"type:37":0,"type:38":0,"type:39":100000,"type:40":0}},
  "1224": {"family":"Pyroxeres","mineralsPerMillionM3":{"type:34":0,"type:35":3000000,"type:36":1000000,"type:37":0,"type:38":0,"type:39":0,"type:40":0}},
  "1225": {"family":"Crokite","mineralsPerMillionM3":{"type:34":0,"type:35":500000,"type:36":1250000,"type:37":0,"type:38":500000,"type:39":0,"type:40":0}},
  "1226": {"family":"Jaspet","mineralsPerMillionM3":{"type:34":0,"type:35":0,"type:36":750000,"type:37":0,"type:38":250000,"type:39":0,"type:40":0}},
  "1227": {"family":"Omber","mineralsPerMillionM3":{"type:34":0,"type:35":1500000,"type:36":0,"type:37":1250000,"type:38":0,"type:39":0,"type:40":0}},
  "1228": {"family":"Scordite","mineralsPerMillionM3":{"type:34":10000000,"type:35":7333333,"type:36":0,"type:37":0,"type:38":0,"type:39":0,"type:40":0}},
  "1229": {"family":"Gneiss","mineralsPerMillionM3":{"type:34":0,"type:35":4000000,"type:36":3000000,"type:37":1600000,"type:38":0,"type:39":0,"type:40":0}},
  "1230": {"family":"Veldspar","mineralsPerMillionM3":{"type:34":40000000,"type:35":0,"type:36":0,"type:37":0,"type:38":0,"type:39":0,"type:40":0}},
  "1231": {"family":"Hemorphite","mineralsPerMillionM3":{"type:34":0,"type:35":0,"type:36":0,"type:37":800000,"type:38":300000,"type:39":0,"type:40":0}},
  "1232": {"family":"Dark Ochre","mineralsPerMillionM3":{"type:34":0,"type:35":0,"type:36":1700000,"type:37":1500000,"type:38":400000,"type:39":0,"type:40":0}},
  "74521": {"family":null,"mineralsPerMillionM3":{"type:34":0,"type:35":9700000,"type:36":0,"type:37":0,"type:38":0,"type:39":0,"type:40":0}},
  "74525": {"family":null,"mineralsPerMillionM3":{"type:34":0,"type:35":0,"type:36":0,"type:37":4000000,"type:38":0,"type:39":0,"type:40":0}},
  "74529": {"family":null,"mineralsPerMillionM3":{"type:34":0,"type:35":0,"type:36":0,"type:37":0,"type:38":0,"type:39":166250,"type:40":0}},
  "74533": {"family":null,"mineralsPerMillionM3":{"type:34":0,"type:35":0,"type:36":0,"type:37":0,"type:38":0,"type:39":0,"type:40":106250}},
  "81900": {"family":null,"mineralsPerMillionM3":{"type:34":2500000,"type:35":1666666,"type:36":4583333,"type:37":0,"type:38":0,"type:39":0,"type:40":0}},
  "81975": {"family":null,"mineralsPerMillionM3":{"type:34":3125000,"type:35":0,"type:36":0,"type:37":1000000,"type:38":0,"type:39":0,"type:40":0}},
  "82016": {"family":null,"mineralsPerMillionM3":{"type:34":2250000,"type:35":375000,"type:36":0,"type:37":0,"type:38":262500,"type:39":0,"type:40":0}},
  "82163": {"family":null,"mineralsPerMillionM3":{"type:34":4000000,"type:35":0,"type:36":0,"type:37":240000,"type:38":0,"type:39":120000,"type:40":0}},
  "82205": {"family":null,"mineralsPerMillionM3":{"type:34":1600000,"type:35":0,"type:36":0,"type:37":0,"type:38":0,"type:39":0,"type:40":80000}},
};

module.exports = deepFreeze({ HEADER, ORE_YIELD });
