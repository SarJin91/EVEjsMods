"use strict";

const ALLIANCE_SLOT_IDS = Object.freeze([590001, 590002, 590003, 590004, 590005, 590006, 590007, 590008]);
const SLOT_SET = new Set(ALLIANCE_SLOT_IDS);

function isAllianceSlot(id) {
  return SLOT_SET.has(Number(id));
}

module.exports = { ALLIANCE_SLOT_IDS, isAllianceSlot };
