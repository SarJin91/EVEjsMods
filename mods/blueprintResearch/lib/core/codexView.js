"use strict";

const { STATE, statusOf } = require("./research");

const TABS = Object.freeze(["starter", "catalog", "progress", "discovered", "scans", "analysis", "tree"]);
const TREE_NODE_FIELDS = Object.freeze(["i", "parent", "typeId", "blueprintTypeId", "name", "quantity", "shareMille",
  "depth", "kind", "state", "pct", "paths", "points", "threshold", "scan", "kill", "analysis", "usage", "flow", "lab", "locked", "need",
  "blocks"]);
const CODEX_ROW_FIELDS = Object.freeze(["typeId", "blueprintTypeId", "name", "categoryId", "points", "threshold",
  "state", "pct", "kills", "scans", "analysis", "bpcDrops", "bpcMax", "bpoDropped", "noPointsStock", "usage",
  "starter", "flow", "lab", "locked", "blockers"]);
const SOURCE_FIELDS = Object.freeze(["kills", "scans", "analysis", "usage", "flow", "lab"]);
const SCAN_FIELDS = Object.freeze(["shipId", "hullTypeId", "hullName", "ageS", "first", "count"]);
const MAX_TEXT_BYTES = 256;

function count(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function clipBytes(text, maxBytes = MAX_TEXT_BYTES) {
  const value = String(text);
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let out = "";
  let used = 0;
  for (const ch of value) {
    const size = Buffer.byteLength(ch, "utf8");
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

function blockersText(blockers) {
  const list = Array.isArray(blockers) ? blockers : [];
  return clipBytes(list.map((b) => `${b.name} ${b.pct}/${b.need}%`).join("; "));
}

function toRow(entry, row, noPointsStock, cfg, lock = null) {
  const status = statusOf(row, entry, cfg);
  const storedBlueprint = row ? count(row.blueprintTypeId) : 0;
  const locked = Boolean(lock && lock.locked === true) && status.state !== STATE.CLAIMED;
  return {
    typeId: entry.productTypeId,
    blueprintTypeId: storedBlueprint || entry.blueprintTypeId,
    name: clipBytes(entry.productName),
    categoryId: count(entry.categoryId),
    points: status.points,
    threshold: status.target,
    state: locked && status.state === STATE.READY ? STATE.LOCKED : status.state,
    pct: status.percent,
    sources: { kills: row ? count(row.pointsKill) : 0, scans: row ? count(row.pointsScan) : 0,
      analysis: row ? count(row.pointsAnalysis) : 0, usage: row ? count(row.pointsUsage) : 0,
      flow: row ? count(row.pointsFlow) : 0, lab: row ? count(row.pointsLab) : 0 },
    bpcDrops: status.bpcDropped,
    bpcMax: cfg.bpcLimitPerType,
    bpoDropped: status.bpoDropped,
    noPointsStock: count(noPointsStock),
    starter: entry.starter === true,
    locked: locked ? 1 : 0,
    blockers: locked ? blockersText(lock.blockers) : "",
  };
}

function rowToList(row) {
  return CODEX_ROW_FIELDS.map((field) => {
    if (SOURCE_FIELDS.includes(field)) return row.sources[field];
    if (field === "starter") return row.starter === true ? 1 : 0;
    return row[field];
  });
}

function pageOf(rows, page, size) {
  const list = Array.isArray(rows) ? rows : [];
  const start = page * size;
  return { rows: list.slice(start, start + size), hasMore: list.length > start + size };
}

function normalizeFilter(filter, maxChars) {
  if (typeof filter !== "string") return "";
  return [...filter.trim().toLowerCase()].slice(0, maxChars).join("");
}

function scanToList(scan, nowMs) {
  return [scan.shipId, scan.hullTypeId, clipBytes(scan.hullName), Math.max(0, Math.floor((nowMs - scan.atMs) / 1000)),
    scan.first, scan.count];
}

module.exports = { TABS, CODEX_ROW_FIELDS, TREE_NODE_FIELDS, SCAN_FIELDS, MAX_TEXT_BYTES, clipBytes, blockersText, toRow, rowToList, pageOf,
  normalizeFilter, scanToList };
