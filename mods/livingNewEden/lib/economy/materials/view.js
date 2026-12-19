"use strict";

const { FLOW_CLASS } = require("./reasonClass");

const VIEW_ID = "materials";
const VIEW_TITLE = "Materials";
const VIEW_ORDER = 57;

const COLUMNS = Object.freeze([
  ["mined", FLOW_CLASS.MINED, "inUnits"],
  ["extracted", FLOW_CLASS.EXTRACTED, "inUnits"],
  ["imported", FLOW_CLASS.TRANSFER, "inUnits"],
  ["exported", FLOW_CLASS.TRANSFER, "outUnits"],
  ["bought", FLOW_CLASS.TRADE, "inUnits"],
  ["sold", FLOW_CLASS.TRADE, "outUnits"],
  ["salvaged", FLOW_CLASS.SALVAGE, "inUnits"],
  ["usedBuild", FLOW_CLASS.CONSUMED_BUILD, "outUnits"],
  ["usedFleets", FLOW_CLASS.FLEET, "outUnits"],
  ["returnedFleets", FLOW_CLASS.FLEET, "inUnits"],
  ["swappedIn", FLOW_CLASS.SWAP, "inUnits"],
  ["swappedOut", FLOW_CLASS.SWAP, "outUnits"],
  ["eventIn", FLOW_CLASS.EVENT, "inUnits"],
  ["eventOut", FLOW_CLASS.EVENT, "outUnits"],
  ["otherIn", FLOW_CLASS.OTHER, "inUnits"],
  ["otherOut", FLOW_CLASS.OTHER, "outUnits"],
]);

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function emptyRow(factionId, itemKey, names) {
  const row = { factionId, faction: names.get(factionId) || String(factionId), item: itemKey };
  for (const [name] of COLUMNS) row[name] = 0;
  row.stock = 0;
  return row;
}

function buildMaterialsView(read, opts) {
  const o = opts || {};
  if (!read || read.ok !== true) {
    return { available: false, reason: String((read && read.reason) || "MATERIALS_UNAVAILABLE") };
  }
  const names = o.factionNames instanceof Map ? o.factionNames : new Map();
  const maxRows = Number.isSafeInteger(o.maxRows) && o.maxRows > 0 ? o.maxRows : 1;
  const rows = new Map();
  const rowOf = (factionId, itemKey) => {
    const key = `${factionId}|${itemKey}`;
    if (!rows.has(key)) rows.set(key, emptyRow(factionId, itemKey, names));
    return rows.get(key);
  };
  for (const f of read.flows) {
    const row = rowOf(f.factionId, f.itemKey);
    for (const [name, cls, field] of COLUMNS) if (cls === f.flowClass) row[name] += f[field];
  }
  for (const s of read.stock) rowOf(s.factionId, s.itemKey).stock = s.quantity;
  const list = [...rows.values()].sort((a, b) => a.factionId - b.factionId
    || (a.item < b.item ? -1 : a.item > b.item ? 1 : 0));
  return {
    available: true,
    windowDays: o.windowDays === undefined ? null : o.windowDays,
    sinceDay: read.sinceDay,
    truncated: read.truncated === true || list.length > maxRows,
    ledger: o.status || null,
    rows: list.slice(0, maxRows),
    profile: profileSection(o.profiles || null, names, maxRows),
    trades: tradeSection(o.trades || null, names),
  };
}

function tradeSection(read, names) {
  if (!read || read.ok !== true || !Array.isArray(read.trades)) {
    return { state: "off", rows: [] };
  }
  const nameOf = (id) => names.get(id) || String(id);
  return { state: "ready", rows: read.trades.map((t) => ({ tradeId: t.tradeId, buyer: nameOf(t.buyerFactionId),
    seller: nameOf(t.sellerFactionId), item: t.itemKey, quantity: t.quantity, priceIsk: t.priceIsk,
    state: t.state === "SHIPPING" && t.endedAt !== null ? "UNPAID" : t.state, convoyId: t.convoyId,
    deliveredUnits: t.deliveredUnits, settledIsk: t.settledIsk, createdAt: t.createdAt, endedAt: t.endedAt,
    endReason: t.endReason })) };
}

function profileSection(profiles, names, maxRows) {
  if (!profiles || typeof profiles.getStatus !== "function") return { state: "off", factions: [] };
  const status = profiles.getStatus();
  const factions = [];
  let rows = 0;
  let truncated = false;
  for (const p of profiles.listFactions()) {
    const base = { factionId: p.factionId, faction: names.get(p.factionId) || String(p.factionId) };
    if (!p.ok) {
      factions.push({ ...base, reason: p.reason, items: [] });
      continue;
    }
    const room = Math.max(0, maxRows - rows);
    if (room < p.items.length) truncated = true;
    const items = p.items.slice(0, room).map((i) => ({ item: i.name, status: i.status, cover: i.coverPermille,
      extractable: i.extractable, minedPerDay: i.minedPerDay, inPerDay: i.inPerDay, usePerDay: i.usePerDay,
      stock: i.stock }));
    rows += items.length;
    factions.push({ ...base, historyDays: p.historyDays, systems: p.systems, mixPending: p.mixPending, items });
  }
  return { state: status.state, refreshedAt: status.refreshedAt, truncated: truncated || status.truncated,
    shortages: status.shortages, surpluses: status.surpluses, factions };
}

function registerMaterialsView(deps) {
  const views = deps && deps.views;
  if (!views || typeof views.registerView !== "function") return null;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const ledger = deps.ledger;
  const now = deps.now;
  let names = null;
  const namesOf = () => {
    if (names === null) names = safe(() => deps.readFactionNames(), new Map());
    return names instanceof Map ? names : new Map();
  };
  const profiles = deps.profiles || null;
  const def = { title: VIEW_TITLE, order: VIEW_ORDER,
    cacheKey: () => safe(() => `${ledger.viewCacheKey()}|p${profiles ? profiles.getSeq() : 0}`, null),
    getData: () => safe(() => buildMaterialsView(ledger.readView(now()), { factionNames: namesOf(),
      maxRows: deps.maxRows, windowDays: deps.windowDays, status: ledger.getStatus(), profiles,
      trades: typeof deps.readTrades === "function" ? safe(() => deps.readTrades(), null) : null }),
    { available: false, reason: "MATERIALS_VIEW_FAILED" }) };
  const r = safe(() => views.registerView(VIEW_ID, def), null);
  if (!r || r.ok !== true || typeof r.unregister !== "function") {
    log(`materials: view ${VIEW_ID} not registered - ${(r && r.reason) || "no result"}`);
    return null;
  }
  return r;
}

module.exports = { VIEW_ID, buildMaterialsView, registerMaterialsView };
