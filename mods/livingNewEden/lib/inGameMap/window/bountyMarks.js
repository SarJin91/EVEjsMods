"use strict";

const { BOUNTY_MARKS, LEAD_MARK } = require("./marks");
const { asciiName, LABEL_CHARS } = require("./wire");

const MAX_REASON = 60;
const BLUR_SYSTEM = "system";
const BLUR_CONSTELLATION = "constellation";
const BLUR_REGION = "region";

function createBountySightings(deps) {
  const bump = typeof deps.bump === "function" ? deps.bump : () => {};
  const refreshMs = Math.max(1, deps.refreshMs);
  let memo = null;

  function fetch(now) {
    const bounty = deps.getBounty();
    if (!bounty || typeof bounty.listMapSightings !== "function") return { ok: false, reason: "BOUNTY_OFF" };
    let res;
    try {
      res = bounty.listMapSightings({ now, areaMax: deps.areaMax });
    } catch (err) {
      return { ok: false, reason: String((err && err.message) || err).slice(0, MAX_REASON) };
    }
    if (!res || res.ok !== true || !Array.isArray(res.rows)) {
      return { ok: false, reason: String((res && res.reason) || "NO_RESULT").slice(0, MAX_REASON) };
    }
    return { ok: true, rows: res.rows };
  }

  function read() {
    const now = deps.clock.now();
    const bucket = Math.floor(now / refreshMs);
    if (memo && memo.bucket === bucket) return memo.result;
    const result = fetch(now);
    if (!result.ok) bump("mapBountyRefused");
    memo = { bucket, result };
    return result;
  }

  return { read, clear: () => { memo = null; } };
}

function bountyCountsOf(rows, at) {
  const counts = new Map();
  let bz = 0;
  const add = (kind, idx) => {
    if (!Number.isSafeInteger(idx) || idx < 0) return;
    const key = `${kind}:${idx}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  const nodeOf = (systemId) => (Number.isSafeInteger(systemId) ? at.nodeOf(systemId) : -1);
  const regionNode = (regionId) => (Number.isSafeInteger(regionId) ? at.ids.indexOf(regionId) : -1);
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !Array.isArray(row.systemIds)) continue;
    if (at.scope === "galaxy") {
      const first = nodeOf(row.systemIds[0]);
      const idx = first >= 0 ? first : regionNode(row.regionId);
      if (row.blur === BLUR_SYSTEM) add(BOUNTY_MARKS.system.kind, idx);
      else if (row.blur === BLUR_CONSTELLATION || row.blur === BLUR_REGION) add(BOUNTY_MARKS.area.kind, idx);
      continue;
    }
    if (row.blur === BLUR_SYSTEM) add(BOUNTY_MARKS.system.kind, nodeOf(row.systemIds[0]));
    else if (row.blur === BLUR_CONSTELLATION) {
      const nodes = new Set();
      for (const systemId of row.systemIds) {
        const idx = nodeOf(systemId);
        if (Number.isSafeInteger(idx) && idx >= 0) nodes.add(idx);
      }
      for (const idx of nodes) add(BOUNTY_MARKS.area.kind, idx);
    } else if (row.blur === BLUR_REGION && row.regionId === at.id) bz += 1;
  }
  return { counts, bz };
}

function leadCountsOf(rows, at) {
  const counts = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !Number.isSafeInteger(row.systemId) || row.systemId <= 0) continue;
    let idx = -1;
    if (at.scope === "galaxy" && Number.isSafeInteger(row.regionId)) idx = at.ids.indexOf(row.regionId);
    if (idx < 0) idx = at.nodeOf(row.systemId);
    if (!Number.isSafeInteger(idx) || idx < 0) continue;
    const key = `${LEAD_MARK.kind}:${idx}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

const legendRow = (def) => [def.kind, asciiName(def.label, LABEL_CHARS), ...def.rgb];
const byKindIdx = (p, q) => p[0] - q[0] || p[1] - q[1];

function mergeBountyMarks(view, got, limits) {
  const all = [...got.counts].map(([key, count]) => {
    const [kind, idx] = key.split(":").map(Number);
    return [kind, idx, count];
  }).sort((p, q) => (q[0] === LEAD_MARK.kind) - (p[0] === LEAD_MARK.kind) || byKindIdx(p, q));
  const maxMarkers = Math.max(0, limits.maxMarkers);
  const reserve = Math.min(all.length, Math.max(0, limits.bountyMaxMarkers), maxMarkers);
  const bz = Number.isSafeInteger(got.bz) && got.bz > 0 ? got.bz : 0;
  if (reserve === 0 && bz === 0) return { state: view.state, truncMk: view.trunc.mk, added: [], bz: 0 };
  const baseMk = view.state.mk;
  const base = baseMk.slice(0, Math.max(0, maxMarkers - reserve));
  const added = all.slice(0, reserve).sort(byKindIdx);
  const kinds = new Set(base.map((m) => m[0]));
  const addedKinds = new Set(added.map((m) => m[0]));
  const mkl = view.state.mkl.filter((row) => kinds.has(row[0]))
    .concat([BOUNTY_MARKS.system, BOUNTY_MARKS.area, LEAD_MARK].filter((def) => addedKinds.has(def.kind))
      .map(legendRow));
  return {
    state: { ...view.state, mk: base.concat(added), mkl, ...(bz > 0 ? { bz } : {}) },
    truncMk: view.trunc.mk + (baseMk.length - base.length) + (all.length - reserve),
    added,
    bz,
  };
}

module.exports = { createBountySightings, bountyCountsOf, leadCountsOf, mergeBountyMarks };
