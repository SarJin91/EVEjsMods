"use strict";

const { listKeys, sharedTemplate, sharedText } = require("../i18n/content");

const MAX_LINE = 160;

const SET_NAMES = Object.freeze(["DISTRESS", "THANKS", "LOST", "DISTRESS_GATE", "THANKS_GATE", "LOST_GATE",
  "DISTRESS_POD", "THANKS_POD"]);

const SETS = Object.freeze(Object.fromEntries(SET_NAMES.map((set) => [set, listKeys(`situation.line.${set}`)])));

const LINE_SETS = Object.freeze(Object.keys(SETS));

function cleanValue(value, fallback) {
  const s = typeof value === "string" ? value.replace(/[^\x20-\x7e]/g, "").trim() : "";
  return (s === "" ? fallback : s).slice(0, 60);
}

function renderLine(set, index, vars) {
  const lines = Object.prototype.hasOwnProperty.call(SETS, set) ? SETS[set] : null;
  if (!lines || lines.length === 0 || !Number.isSafeInteger(index) || index < 0) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  const v = vars && typeof vars === "object" ? vars : {};
  const belt = cleanValue(v.belt, sharedTemplate("situation.fallback.belt"));
  const system = cleanValue(v.system, sharedTemplate("situation.fallback.system"));
  const text = sharedTemplate(lines[index % lines.length]).replace(/\{belt\}/g, belt).replace(/\{anchor\}/g, belt)
    .replace(/\{system\}/g, system);
  return { ok: true, text: text.slice(0, MAX_LINE) };
}

function beltLabelOf(name, ordinal) {
  const s = typeof name === "string" ? name.replace(/[^\x20-\x7e]/g, "").trim() : "";
  if (s !== "") return s.slice(0, 60);
  return sharedText("situation.beltLabel", { n: Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : 1 });
}

function gateLabelOf(name) {
  const s = typeof name === "string" ? name.replace(/[^\x20-\x7e]/g, "").trim() : "";
  return s !== "" ? s.slice(0, 60) : sharedTemplate("situation.gateLabel");
}

module.exports = { SETS, LINE_SETS, MAX_LINE, renderLine, beltLabelOf, gateLabelOf };
