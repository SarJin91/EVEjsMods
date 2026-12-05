"use strict";

const MINING_ROLE = "mining";
const LOGISTICS_ROLE = "logistics";
const REQUIRED = "required";
const LEGACY = "legacy";

function hullsOf(template) {
  const sums = new Map();
  for (const e of template) sums.set(e.hullGroup, (sums.get(e.hullGroup) || 0) + e.count);
  return [...sums.keys()].sort().map((g) => ({ itemKey: `group:${g}`, count: sums.get(g) }));
}

function paidOf(template, free) {
  const set = free instanceof Set ? free : new Set(Array.isArray(free) ? free : []);
  return template.filter((e) => !set.has(e.hullGroup));
}

function noteOf(hulls, candidates, availableOf, inProduction) {
  if (!Array.isArray(candidates) || candidates.length === 0) return "NO_HULLS_NO_STATION";
  const missing = [];
  const scattered = [];
  for (const h of hulls) {
    const group = h.itemKey.slice("group:".length);
    let best = 0;
    let sum = 0;
    for (const c of candidates || []) {
      const n = availableOf(c.stationId, group);
      if (n > best) best = n;
      sum += n;
    }
    if (best >= h.count) continue;
    if (sum >= h.count) scattered.push(group);
    else missing.push(group);
  }
  if (missing.length > 0) {
    const building = missing.find((g) => (inProduction && inProduction[g]) > 0);
    return building !== undefined ? `NO_HULLS_IN_PRODUCTION:${building}` : `NO_HULLS:${missing[0]}`;
  }
  if (scattered.length > 0) return `NO_HULLS_SCATTERED:${scattered[0]}`;
  return "NO_HULLS_SCATTERED";
}

function createHullLedger(snapshot, params) {
  const P = params && params.production;
  const pr = snapshot && snapshot.production;
  const policy = P && P.mobilizeHulls === REQUIRED && pr && pr.mode === "ready" ? REQUIRED : LEGACY;
  const exempt = Boolean(snapshot && snapshot.doctrine && snapshot.doctrine.hullsRequired === false);
  const free = new Set(P && Array.isArray(P.freeHullGroups) ? P.freeHullGroups : []);
  const paidHulls = (template) => hullsOf(paidOf(template, free));
  const freePick = (candidates) => {
    const c = (candidates || [])[0];
    return c ? { stationId: c.stationId, systemId: c.systemId, hulls: [] } : null;
  };
  const stock = new Map();
  for (const s of (pr && pr.stations) || []) {
    const m = new Map();
    for (const g of Object.keys(s.hulls || {})) m.set(`group:${g}`, s.hulls[g]);
    stock.set(s.stationId, m);
  }

  function needs(role) {
    if (exempt) return false;
    if (policy !== REQUIRED) return false;
    if (role === LOGISTICS_ROLE) return P.logisticsNeedsHulls === true;
    return role !== MINING_ROLE || P.miningNeedsHulls === true;
  }

  function has(stationId, hulls) {
    const m = stock.get(stationId);
    return Boolean(m) && hulls.every((h) => (m.get(h.itemKey) || 0) >= h.count);
  }

  function pick(template, candidates) {
    if (!Array.isArray(template) || template.length === 0) return null;
    const hulls = paidHulls(template);
    if (hulls.length === 0) return freePick(candidates);
    for (const c of candidates || []) {
      if (has(c.stationId, hulls)) return { stationId: c.stationId, systemId: c.systemId, hulls };
    }
    return null;
  }

  function take(stationId, hulls) {
    const m = stock.get(stationId);
    if (!m) return;
    for (const h of hulls) m.set(h.itemKey, (m.get(h.itemKey) || 0) - h.count);
  }

  function available(stationId, group) {
    const m = stock.get(stationId);
    return m ? Math.max(0, m.get(`group:${group}`) || 0) : 0;
  }

  function pickWithNote(template, candidates, inProduction) {
    if (!Array.isArray(template) || template.length === 0) return { picked: null, note: "NO_TEMPLATE" };
    const hulls = paidHulls(template);
    const picked = pick(template, candidates);
    if (picked) return { picked, note: null };
    return { picked: null, note: noteOf(hulls, candidates, available, inProduction) };
  }

  function fork() {
    const clonedStock = new Map();
    for (const [stationId, groups] of stock) {
      const clonedGroups = new Map(groups);
      clonedStock.set(stationId, clonedGroups);
    }
    function forkedTake(stationId, hulls) {
      const m = clonedStock.get(stationId);
      if (!m) return;
      for (const h of hulls) m.set(h.itemKey, (m.get(h.itemKey) || 0) - h.count);
    }
    function forkedAvailable(stationId, group) {
      const m = clonedStock.get(stationId);
      return m ? Math.max(0, m.get(`group:${group}`) || 0) : 0;
    }
    function forkedHas(stationId, hulls) {
      const m = clonedStock.get(stationId);
      return Boolean(m) && hulls.every((h) => (m.get(h.itemKey) || 0) >= h.count);
    }
    function forkedPick(template, candidates) {
      if (!Array.isArray(template) || template.length === 0) return null;
      const hulls = paidHulls(template);
      if (hulls.length === 0) return freePick(candidates);
      for (const c of candidates || []) {
        if (forkedHas(c.stationId, hulls)) return { stationId: c.stationId, systemId: c.systemId, hulls };
      }
      return null;
    }
    function forkedPickWithNote(template, candidates, inProduction) {
      if (!Array.isArray(template) || template.length === 0) return { picked: null, note: "NO_TEMPLATE" };
      const hulls = paidHulls(template);
      const picked = forkedPick(template, candidates);
      if (picked) return { picked, note: null };
      return { picked: null, note: noteOf(hulls, candidates, forkedAvailable, inProduction) };
    }

    return Object.freeze({
      policy,
      needs,
      pick: forkedPick,
      pickWithNote: forkedPickWithNote,
      take: forkedTake,
      available: forkedAvailable,
      fork
    });
  }

  return Object.freeze({ policy, needs, pick, pickWithNote, take, available, fork });
}

module.exports = { createHullLedger, hullsOf, paidOf, noteOf };
