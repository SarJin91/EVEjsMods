"use strict";

const { ARCHETYPE, INTENT, STATE } = require("./schema");

const EARN = Object.freeze({ NONE: 0, ACTIVITY: 1, TRADE: 2, POD: 3 });
const ACTIVITY_INTENTS = Object.freeze([INTENT.MINE, INTENT.RAT, INTENT.EXPLORE]);

function earningOf(p, next, jumped) {
  if (next.state === STATE.POD) return EARN.POD;
  if (p.state === STATE.ACTIVE && ACTIVITY_INTENTS.includes(p.intent)) return EARN.ACTIVITY;
  if ((p.archetype === ARCHETYPE.TRADER || p.archetype === ARCHETYPE.COMMUTER) && p.state === STATE.TRAVEL
    && next.state === STATE.DOCKED && jumped === true) return EARN.TRADE;
  return EARN.NONE;
}

module.exports = { EARN, earningOf };
