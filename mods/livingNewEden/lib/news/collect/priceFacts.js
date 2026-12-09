"use strict";

const { MAX_NAME_CHARS, MAX_FACT_KEY } = require("../schema");
const { weightOf } = require("../data/kinds");

const FACT_VERSION = 1;

function cleanName(v) {
  return typeof v === "string" && v.trim() !== "" ? v.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS) : null;
}

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function regionOf(ctx, regionId) {
  try {
    return ctx && typeof ctx.regionName === "function" ? cleanName(ctx.regionName(regionId)) : null;
  } catch (_err) {
    return null;
  }
}

function factsOfPriceEvents(events, ctx) {
  const kinds = ctx && Array.isArray(ctx.kinds) ? ctx.kinds : [];
  const facts = [];
  let skipped = 0;
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || !kinds.includes(e.kind) || typeof e.key !== "string" || e.key === "" || e.key.length > MAX_FACT_KEY
      || !isCount(e.at) || typeof e.commodity !== "string" || e.commodity === "") {
      skipped += 1;
      continue;
    }
    const data = { v: FACT_VERSION, regionName: regionOf(ctx, e.regionId), commodity: e.commodity,
      fromPermille: e.fromPermille, toPermille: e.toPermille, deltaPermille: e.deltaPermille };
    facts.push({ factKey: e.key, kind: e.kind, at: e.at, systemId: null, weight: weightOf(e.kind, data), data });
  }
  return { facts, skipped };
}

module.exports = { factsOfPriceEvents };
