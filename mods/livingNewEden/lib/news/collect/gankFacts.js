"use strict";

const { KIND, MAX_NAME_CHARS, MAX_FACT_KEY } = require("../schema");
const { weightOf } = require("../data/kinds");

const FACT_VERSION = 1;
const FREIGHTER_CLASS = "FREIGHTER";
const KILLED = "VICTIM_KILLED";
const FREIGHTER_PREFIX = "gkf:";
const CYCLE_PREFIX = "gkc:";
const FALLBACK_HULL = "Freighter";

function cleanName(v) {
  return typeof v === "string" && v.trim() !== "" ? v.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS) : null;
}

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function placeOf(ctx, systemId) {
  const p = safe(() => ctx.place(systemId), null);
  return { systemName: cleanName(p && p.systemName), regionName: cleanName(p && p.regionName) };
}

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function factsOfGankRows(rows, ctx) {
  const facts = [];
  let skipped = 0;
  const minIsk = Number.isSafeInteger(ctx && ctx.minIsk) ? ctx.minIsk : 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.victimClass !== FREIGHTER_CLASS || row.outcome !== KILLED) continue;
    const factKey = `${FREIGHTER_PREFIX}${row.gankKey}`;
    if (typeof row.gankKey !== "string" || row.gankKey === "" || factKey.length > MAX_FACT_KEY
      || !isCount(row.at) || !isCount(row.systemId) || !isCount(row.valueIsk)) {
      skipped += 1;
      continue;
    }
    if (row.valueIsk < minIsk) continue;
    const place = placeOf(ctx, row.systemId);
    const gangName = cleanName(row.gangName);
    const hullName = cleanName(safe(() => ctx.hullName(row.victimTypeId), null)) || FALLBACK_HULL;
    const data = { v: FACT_VERSION, systemName: place.systemName, regionName: place.regionName, factionA: gangName,
      factionB: null, gangName, hullName, valueIsk: row.valueIsk };
    facts.push({ factKey, kind: KIND.GANK_FREIGHTER, at: row.at, systemId: row.systemId,
      weight: weightOf(KIND.GANK_FREIGHTER, data), data });
  }
  return { facts, skipped };
}

function factOfGankPeriod(periodEnd, summary, ctx) {
  if (!Number.isSafeInteger(periodEnd) || periodEnd <= 0) return null;
  if (!summary || summary.ok !== true || !isCount(summary.kills) || summary.kills === 0) return null;
  const topSystemName = Number.isSafeInteger(summary.topSystemId)
    ? placeOf(ctx, summary.topSystemId).systemName : null;
  const gangName = cleanName(summary.topGang && summary.topGang.name);
  const data = { v: FACT_VERSION, systemName: topSystemName, regionName: null, factionA: gangName, factionB: null,
    destroyed: summary.kills, kills: summary.kills, ganks: isCount(summary.ganks) ? summary.ganks : summary.kills,
    valueIsk: isCount(summary.valueIsk) ? summary.valueIsk : 0, gangName, topSystemName };
  return { factKey: `${CYCLE_PREFIX}${periodEnd}`, kind: KIND.GANKS_CYCLE, at: periodEnd - 1, systemId: null,
    weight: weightOf(KIND.GANKS_CYCLE, data), data };
}

const cycleKeyOf = (periodEnd) => `${CYCLE_PREFIX}${periodEnd}`;

module.exports = { factsOfGankRows, factOfGankPeriod, cycleKeyOf, FREIGHTER_PREFIX, CYCLE_PREFIX };
