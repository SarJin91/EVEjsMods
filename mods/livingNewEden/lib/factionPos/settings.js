"use strict";

const { ANCHOR_KINDS, SIZES } = require("./schema");
const { HULL_GROUPS, CAPITAL_HULL_GROUPS } = require("../fleets/schema");

const BANDS = Object.freeze(["highsec", "lowsec", "nullsec"]);
const NONE = "none";
const TOWER_SIZES = Object.freeze(SIZES.filter((s) => s !== "S"));

function listOf(text, allowed, allowEmpty) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (allowEmpty && trimmed === NONE) return Object.freeze([]);
  const out = [];
  for (const raw of trimmed.split(",")) {
    const name = raw.trim();
    if (name === "" || !allowed.includes(name) || out.includes(name)) return null;
    out.push(name);
  }
  return Object.freeze(out);
}

function parseBands(text) {
  return listOf(text, BANDS, false);
}

function parseAnchorKinds(text) {
  return listOf(text, ANCHOR_KINDS, false);
}

function parseCapitals(text) {
  return listOf(text, CAPITAL_HULL_GROUPS, true);
}

function parseEscortTemplate(text) {
  if (typeof text !== "string") return null;
  const out = {};
  for (const raw of text.trim().split(",")) {
    const [group, n, extra] = raw.trim().split(":");
    const count = Number(n);
    if (extra !== undefined || !HULL_GROUPS.includes(group) || CAPITAL_HULL_GROUPS.includes(group)
      || Object.prototype.hasOwnProperty.call(out, group) || !Number.isSafeInteger(count) || count < 1) return null;
    out[group] = count;
  }
  return Object.freeze(out);
}

function parseTowerSize(text) {
  return typeof text === "string" && TOWER_SIZES.includes(text.trim()) ? text.trim() : null;
}

function planSettingsOf(section) {
  const C = section || {};
  const parsed = { allowedBands: parseBands(C.allowedBands), anchorKinds: parseAnchorKinds(C.anchorKinds),
    towerSize: parseTowerSize(C.towerSize), escortTemplate: parseEscortTemplate(C.escortTemplate),
    escortNullCapitals: parseCapitals(C.escortNullCapitals) };
  const bad = Object.keys(parsed).find((k) => parsed[k] === null);
  return bad === undefined ? { ok: true, settings: Object.freeze(parsed) } : { ok: false, reason: "FPOS_SETTINGS",
    detail: bad };
}

module.exports = { BANDS, parseBands, parseAnchorKinds, parseCapitals, parseEscortTemplate, parseTowerSize,
  planSettingsOf };
