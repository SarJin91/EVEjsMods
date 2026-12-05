"use strict";

const { AI_VOICES } = require("./voices");
const { textLines } = require("../../i18n/content");

const CONTEXTS = Object.freeze(["CHATTER", "ADDRESS", "SITE_ARRIVAL", "SITE_BANTER"]);
const FAME_CONTEXTS = Object.freeze(["FAME_LEGEND", "FAME_ENEMY"]);
const PLACEHOLDERS = Object.freeze(["system", "pilot"]);

const CONTEXT_HINTS = Object.freeze({
  CHATTER: "the crew of an NPC fleet talking among themselves on the Local channel of a star system",
  ADDRESS: "an NPC fleet pilot speaking to a capsuleer who is in the same star system, on Local",
  SITE_ARRIVAL: "an NPC pilot reacting when a capsuleer warps into the combat site the NPCs guard",
  SITE_BANTER: "NPC pilots in a combat site talking to each other while a capsuleer is there",
  FAME_LEGEND: "an NPC pilot on Local recognizing a famous capsuleer, a hero of the pilot's own faction, in the same "
    + "star system",
  FAME_ENEMY: "an NPC pilot on Local recognizing a capsuleer the pilot's faction has declared a public enemy, in the "
    + "same star system",
});

const linesOf = (voice, ctx) => textLines(`voice.${voice}.${ctx}`, (i) => `fv.${voice}.${ctx}.${i + 1}`);

const LINES = Object.freeze(Object.fromEntries(AI_VOICES.map((voice) => [voice,
  Object.freeze(Object.fromEntries([...CONTEXTS, ...FAME_CONTEXTS].map((ctx) => [ctx, linesOf(voice, ctx)])))])));

module.exports = { CONTEXTS, FAME_CONTEXTS, PLACEHOLDERS, CONTEXT_HINTS, LINES };
