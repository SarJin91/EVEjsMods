"use strict";

const { KIND, MAX_NAME_CHARS, MAX_FACT_KEY } = require("../schema");
const { weightOf } = require("../data/kinds");

const FACT_VERSION = 1;
const PREFIX = "pc:";
const SYSTEM_KINDS = Object.freeze([KIND.POP_CORP_CLAIM_WON, KIND.POP_CORP_CLAIM_LOST]);

function cleanName(v) {
  return typeof v === "string" && v.trim() !== "" ? v.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS) : null;
}

function placeOf(ctx, systemId) {
  let p = null;
  try {
    p = ctx && typeof ctx.place === "function" ? ctx.place(systemId) : null;
  } catch (_err) {
    p = null;
  }
  return { systemName: cleanName(p && p.systemName), regionName: cleanName(p && p.regionName) };
}

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function factsOfPopulationEvents(events, ctx) {
  const kinds = ctx && Array.isArray(ctx.kinds) ? ctx.kinds : [];
  const facts = [];
  let skipped = 0;
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || !kinds.includes(e.kind)) {
      skipped += 1;
      continue;
    }
    const factKey = `${PREFIX}${e.key}`;
    const located = SYSTEM_KINDS.includes(e.kind);
    if (typeof e.key !== "string" || e.key === "" || factKey.length > MAX_FACT_KEY || !isCount(e.at)
      || (located && !(Number.isSafeInteger(e.systemId) && e.systemId > 0))) {
      skipped += 1;
      continue;
    }
    const place = located ? placeOf(ctx, e.systemId) : { systemName: null, regionName: null };
    const data = { v: FACT_VERSION, systemName: place.systemName, regionName: place.regionName,
      factionA: cleanName(e.a), factionB: cleanName(e.b), ...(isCount(e.n) ? { destroyed: e.n } : {}),
      ...(isCount(e.m) ? { lost: e.m } : {}) };
    facts.push({ factKey, kind: e.kind, at: e.at, systemId: located ? e.systemId : null,
      weight: weightOf(e.kind, data), data });
  }
  return { facts, skipped };
}

module.exports = { factsOfPopulationEvents, PREFIX };
