"use strict";

const { textLines } = require("../../i18n/content");

const CONTEXTS = Object.freeze(["WORK_MINE", "WORK_HAUL", "WORK_RAT", "WORK_EXPLORE", "WORK_BUILD", "WORK_RUN", "HELD",
  "TRAVEL", "RETURN_FULL", "RETURN_EMPTY", "LAST_LOST", "LAST_RICH", "LAST_DONE", "IDLE_miner", "IDLE_hauler",
  "IDLE_ratter", "IDLE_explorer", "IDLE_industrialist", "IDLE_missioner", "GENERIC"]);

const PLACEHOLDERS = Object.freeze(["system", "home", "place", "corp", "ticker", "lost", "isk"]);

function lines(context) {
  const prefix = `fc-${context.toLowerCase()}-`;
  return textLines(`chatter.freeCorps.${context}`, (i) => `${prefix}${String(i + 1).padStart(2, "0")}`);
}

const LINES = Object.freeze(Object.fromEntries(CONTEXTS.map((context) => [context, lines(context)])));

module.exports = { CONTEXTS, PLACEHOLDERS, LINES };
