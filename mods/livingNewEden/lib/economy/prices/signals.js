"use strict";

const { SUPPLY_ITEM_KINDS, commodityOfStock, commodityOfLedgerHull } = require("./catalog");

const OFF_REASONS = Object.freeze(["LOSS_REPLACEMENT_OFF", "LOSS_REPLACEMENT_DISABLED",
  "LOSS_REPLACEMENT_UNAVAILABLE"]);

const failed = (reason, detail) => ({ ok: false, reason, ...(detail ? { detail: String(detail) } : {}) });
const empty = () => ({ ok: true, available: false, byRegion: new Map(), truncated: false });

function readSupplyInTx(tx, deps, P) {
  const repo = deps && deps.stationRepository;
  if (!repo || typeof repo.stockByRegionInTx !== "function") {
    return { ok: true, available: false, byRegion: new Map(), stationRegions: new Set(), truncated: false };
  }
  const graph = deps.graph;
  if (!graph || typeof graph.getSystem !== "function") return failed("PRICES_SIGNAL_FAILED", "graph");
  const regionOfSystem = (systemId) => {
    const sys = graph.getSystem(systemId);
    return sys && Number.isSafeInteger(sys.regionId) ? sys.regionId : null;
  };
  const r = repo.stockByRegionInTx(tx, { itemKinds: [...SUPPLY_ITEM_KINDS], regionOfSystem, limit: P.maxStockRows });
  if (!r || r.ok !== true) return failed("PRICES_SIGNAL_FAILED", `stock ${(r && r.reason) || "no_result"}`);
  const byRegion = new Map();
  for (const row of r.rows) {
    const commodity = commodityOfStock(row.itemKind, row.itemKey);
    if (commodity === null) continue;
    let m = byRegion.get(row.regionId);
    if (!m) byRegion.set(row.regionId, (m = new Map()));
    m.set(commodity, (m.get(commodity) || 0) + row.quantity);
  }
  return { ok: true, available: true, byRegion, stationRegions: new Set(r.regions), truncated: r.truncated === true };
}

function callFacade(lossFacade, method, query) {
  if (!lossFacade || typeof lossFacade[method] !== "function") return { ok: true, off: true };
  let r;
  try {
    r = lossFacade[method](query);
  } catch (err) {
    return failed("PRICES_SIGNAL_FAILED", `${method} ${String((err && err.message) || err).slice(0, 120)}`);
  }
  if (r && r.ok === true && Array.isArray(r.rows)) return { ok: true, off: false, rows: r.rows, truncated: r.truncated };
  if (r && OFF_REASONS.includes(r.reason)) return { ok: true, off: true };
  return failed("PRICES_SIGNAL_FAILED", `${method} ${(r && r.reason) || "no_result"}`);
}

function readDemand(lossFacade, P) {
  const r = callFacade(lossFacade, "replacementDemand", { sinceDays: P.windowDays });
  if (!r.ok) return r;
  if (r.off) return empty();
  const byRegion = new Map();
  for (const row of r.rows) {
    const commodity = commodityOfLedgerHull(row && row.hull);
    if (commodity === null || !(row.lost > 0) || !Number.isSafeInteger(row.regionId)) continue;
    let m = byRegion.get(row.regionId);
    if (!m) byRegion.set(row.regionId, (m = new Map()));
    m.set(commodity, (m.get(commodity) || 0) + row.lost);
  }
  return { ok: true, available: true, byRegion, truncated: r.truncated === true };
}

function readWar(lossFacade, P) {
  const r = callFacade(lossFacade, "regionLossTotals", { sinceDays: P.windowDays });
  if (!r.ok) return r;
  if (r.off) return empty();
  const byRegion = new Map();
  for (const row of r.rows) {
    if (!row || !Number.isSafeInteger(row.regionId) || !(row.lostIsk > 0)) continue;
    byRegion.set(row.regionId, (byRegion.get(row.regionId) || 0) + row.lostIsk);
  }
  return { ok: true, available: true, byRegion, truncated: r.truncated === true };
}

module.exports = { readSupplyInTx, readDemand, readWar };
