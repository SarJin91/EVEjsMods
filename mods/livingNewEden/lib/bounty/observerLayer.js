"use strict";

const { BLUR } = require("./view");

const LAYER_ID = "layer-bounty";
const LAYER_ORDER = 27;
const GALAXY_WORK_CLASS = "MAINTENANCE";
const MIN_REFRESH_MS = 1000;
const MAX_NAMED_REGIONS = 5;
const KIND = Object.freeze({ LEAD: "lead", WANTED: "wanted", AREA: "wanted-area" });
const LEGEND = Object.freeze([
  Object.freeze([KIND.WANTED, "wanted trace", "#ff5030", "ring"]),
  Object.freeze([KIND.AREA, "wanted area", "#ffa090", "ring", null, "dashed"]),
  Object.freeze([KIND.LEAD, "fresh lead", "#ffe040", "diamond"]),
]);

const isId = (v) => Number.isSafeInteger(v) && v > 0;

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function layerSettingsOf(P) {
  const s = P || {};
  return Object.freeze({ enabled: s.observerLayerEnabled === true, maxSystems: s.observerMaxSystems });
}

function kindOf(e) {
  if (e.lead > 0) return KIND.LEAD;
  return e.wanted > 0 ? KIND.WANTED : KIND.AREA;
}

const RANK = Object.freeze({ [KIND.LEAD]: 0, [KIND.WANTED]: 1, [KIND.AREA]: 2 });

function linesOf(e) {
  const lines = [];
  if (e.lead > 0) lines.push(`fresh leads: ${e.lead} pilot(s)`);
  if (e.wanted > 0) lines.push(`wanted trace: ${e.wanted}`);
  if (e.area > 0) lines.push(`wanted area: ${e.area}`);
  return lines;
}

function countOf(e, kind) {
  if (kind === KIND.LEAD) return e.lead;
  return kind === KIND.WANTED ? e.wanted : e.area;
}

function buildBountyLayer(deps) {
  const { clock } = deps;
  const getGovernor = typeof deps.getGovernor === "function" ? deps.getGovernor : () => null;
  const listSightings = typeof deps.listSightings === "function" ? deps.listSightings
    : () => ({ ok: false, reason: "NOT_READY" });
  const leadCounts = typeof deps.leadCounts === "function" ? deps.leadCounts : () => new Map();
  const regionNameOf = typeof deps.regionNameOf === "function" ? deps.regionNameOf : () => null;
  const s = deps.settings || {};
  const int = (v, min) => Math.max(min, Math.trunc(Number(v) || 0));
  const areaMax = int(s.areaMax, 0);
  const maxSystems = int(s.maxSystems, 0);
  const refreshMs = int(s.refreshMs, MIN_REFRESH_MS);
  const keyAt = (now) => `k${Math.floor(now / refreshMs)}`;

  function admitted() {
    try {
      const governor = getGovernor();
      return !governor || typeof governor.admits !== "function" || governor.admits(GALAXY_WORK_CLASS) !== false;
    } catch (_err) {
      return true;
    }
  }

  function regionNote(counts) {
    let total = 0;
    for (const n of counts.values()) total += n;
    if (total === 0) return "";
    const named = [...counts.entries()].filter(([id]) => id !== null)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_NAMED_REGIONS)
      .map(([id, n]) => {
        const name = safe(() => regionNameOf(id), null);
        return `${typeof name === "string" && name !== "" ? name : `region ${id}`} ${n}`;
      });
    return `; region-level: ${total}` + (named.length > 0 ? ` (${named.join(", ")})` : "");
  }

  function getData() {
    if (!admitted()) return { available: false, reason: "GOVERNOR_HOLD" };
    const now = clock.now();
    const read = safe(() => listSightings({ now, areaMax }), null);
    if (!read || read.ok !== true || !Array.isArray(read.rows)) {
      return { available: false, reason: String((read && read.reason) || "SIGHTINGS_FAILED") };
    }
    const bySystem = new Map();
    const entry = (id) => {
      if (!bySystem.has(id)) bySystem.set(id, { lead: 0, wanted: 0, area: 0 });
      return bySystem.get(id);
    };
    const regions = new Map();
    for (const row of read.rows) {
      if (!row) continue;
      if (row.blur === BLUR.REGION) {
        const id = isId(row.regionId) ? row.regionId : null;
        regions.set(id, (regions.get(id) || 0) + 1);
        continue;
      }
      const field = row.blur === BLUR.SYSTEM ? "wanted" : row.blur === BLUR.CONSTELLATION ? "area" : null;
      if (!field || !Array.isArray(row.systemIds)) continue;
      for (const id of new Set(row.systemIds)) if (isId(id)) entry(id)[field] += 1;
    }
    const leads = safe(() => leadCounts(now), null);
    if (leads instanceof Map) {
      for (const [id, n] of leads) if (isId(id) && Number.isSafeInteger(n) && n > 0) entry(id).lead += n;
    }
    const ranked = [...bySystem.entries()].map(([id, e]) => ({ id, e, kind: kindOf(e) }))
      .sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.id - b.id);
    const shown = ranked.slice(0, maxSystems);
    const items = shown.map(({ id, e, kind }) => [id, kind, String(countOf(e, kind)), linesOf(e), null]);
    const note = `${read.rows.length} trace(s), ${shown.length} system(s)`
      + (ranked.length > shown.length ? ` (truncated from ${ranked.length})` : "") + regionNote(regions);
    return { available: true, key: keyAt(now), legend: LEGEND.map((l) => [...l]), items, note };
  }

  function cacheKey() {
    if (!admitted()) return null;
    return keyAt(clock.now());
  }

  return { title: "Wanted", listed: false, mapLayer: { kind: "marks", order: LAYER_ORDER }, cacheKey, getData };
}

module.exports = { LAYER_ID, LAYER_ORDER, LEGEND, MIN_REFRESH_MS, layerSettingsOf, buildBountyLayer };
