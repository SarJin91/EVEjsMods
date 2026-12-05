"use strict";

const { OUTCOME } = require("./schema");
const { sharedText } = require("../i18n/content");

const MAX_LINE = 400;
const ELLIPSIS = "...";
const MS_PER_MINUTE = 60000;

function oneLine(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

function cut(text) {
  return text.length <= MAX_LINE ? text : `${text.slice(0, MAX_LINE - ELLIPSIS.length)}${ELLIPSIS}`;
}

function clockOf(at) {
  const d = new Date(Number.isFinite(at) ? at : 0);
  return Number.isNaN(d.getTime()) ? "--:--" : d.toISOString().slice(11, 16);
}

const nameOr = (name, fallbackKey) => (typeof name === "string" && name.trim() !== "" ? oneLine(name)
  : sharedText(fallbackKey));

function namesOf(o) {
  const attacker = nameOr(o.attackerName, "battle.unknownAttacker");
  const system = nameOr(o.systemName, "battle.unknownSystem");
  const place = o.regionName ? sharedText("battle.place", { system, region: oneLine(o.regionName) }) : system;
  return { attacker, system, place };
}

function etaLine(o) {
  const { attacker, place } = namesOf(o);
  const held = typeof o.defenderName === "string" && o.defenderName.trim() !== ""
    ? sharedText("battle.held", { defender: oneLine(o.defenderName) }) : "";
  const minutes = Math.max(1, Math.round((o.etaAt - o.now) / MS_PER_MINUTE));
  return cut(oneLine(sharedText("battle.eta", { attacker, place, held, clock: clockOf(o.etaAt), minutes })));
}

const END_KEY = Object.freeze({
  [OUTCOME.ABORTED]: "battle.end.aborted",
  [OUTCOME.INTERCEPTED]: "battle.end.intercepted",
  [OUTCOME.CANCELLED]: "battle.end.cancelled",
  [OUTCOME.NO_FIGHT]: "battle.end.noFight",
  [OUTCOME.NO_CONTACT]: "battle.end.noContact",
});

function endKeyOf(o) {
  if (o.outcome === OUTCOME.SETTLED) {
    if (o.attackerWon === true) return "battle.end.attackerWon";
    return o.attackerWon === false ? "battle.end.defended" : "battle.end.over";
  }
  return Object.prototype.hasOwnProperty.call(END_KEY, o.outcome) ? END_KEY[o.outcome] : "battle.end.pending";
}

function endLine(o) {
  return cut(oneLine(sharedText(endKeyOf(o), namesOf(o))));
}

module.exports = { etaLine, endLine, MAX_LINE };
