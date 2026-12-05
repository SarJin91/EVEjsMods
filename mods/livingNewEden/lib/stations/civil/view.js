"use strict";

const { BANDS, ONLINE, ANCHORING } = require("./schema");

const VIEW_ORDER = 56;
const WORK_CLASS = "MAINTENANCE";

function call(fn, fallback) {
  try {
    return typeof fn === "function" ? fn() : fallback;
  } catch (_err) {
    return fallback;
  }
}

function summarize(rows, names, systemName) {
  const factions = new Map();
  const systems = new Map();
  for (const r of rows) {
    let f = factions.get(r.factionId);
    if (!f) {
      f = { faction: names.get(r.factionId) || r.factionId, factionId: r.factionId,
        bands: Object.fromEntries(BANDS.map((b) => [b, { online: 0, anchoring: 0 }])) };
      factions.set(r.factionId, f);
    }
    if (f.bands[r.band]) {
      if (r.state === ONLINE) f.bands[r.band].online += 1;
      else if (r.state === ANCHORING) f.bands[r.band].anchoring += 1;
    }
    systems.set(r.systemId, (systems.get(r.systemId) || 0) + 1);
  }
  return {
    factions: [...factions.values()].sort((a, b) => a.factionId - b.factionId),
    systems: [...systems.entries()].sort((a, b) => a[0] - b[0])
      .map(([id, count]) => ({ systemId: id, system: systemName(id) || id, count })),
  };
}

function buildCivilView(deps) {
  const { store, repo } = deps;
  const names = deps.factionNames instanceof Map ? deps.factionNames : new Map();
  const maxRows = Math.max(1, Math.trunc(Number(deps.maxRows) || 1));

  function admitted() {
    const governor = call(deps.getGovernor, null);
    return call(() => !governor || typeof governor.admits !== "function" || governor.admits(WORK_CLASS) !== false,
      true);
  }

  function systemName(id) {
    const graph = call(deps.getGraph, null);
    const v = graph ? call(() => graph.getSystem(id), null) : null;
    return v ? v.name : null;
  }

  function getData() {
    if (call(() => store.isOpen(), false) !== true) return { available: false, reason: "STORE_CLOSED" };
    if (!admitted()) return { available: false, reason: "GOVERNOR_HOLD" };
    const tx = store.transaction("observer.civilStructures", (db) => repo.listForView(db, maxRows + 1));
    const read = tx.ok ? tx.value : tx;
    if (!tx.ok || !read || !read.ok) return { available: false, reason: String((read && read.reason) || "TX_FAILED") };
    const st = call(deps.getStatus, {}) || {};
    const rows = read.rows.slice(0, maxRows);
    return { available: true, state: st.state || null, mode: st.mode || null, counters: st.counters || null,
      truncated: read.rows.length > maxRows, total: rows.length, ...summarize(rows, names, systemName) };
  }

  return { title: "Civil structures", order: VIEW_ORDER, getData };
}

module.exports = { buildCivilView, VIEW_ORDER };
