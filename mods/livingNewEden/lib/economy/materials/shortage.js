"use strict";

const { FLOW_CLASS } = require("./reasonClass");

const PERMILLE = 1000n;
const STATUS = Object.freeze({ CRITICAL: "CRITICAL", SHORT: "SHORT", BALANCED: "BALANCED", SURPLUS: "SURPLUS" });
const STATUS_RANK = Object.freeze({ CRITICAL: 0, SHORT: 1, BALANCED: 2, SURPLUS: 3 });
const MINED_CLASSES = Object.freeze([FLOW_CLASS.MINED, FLOW_CLASS.EXTRACTED, FLOW_CLASS.SALVAGE]);
const IMPORT_CLASSES = Object.freeze([FLOW_CLASS.TRANSFER, FLOW_CLASS.TRADE]);
const USE_CLASSES = Object.freeze([FLOW_CLASS.CONSUMED_BUILD, FLOW_CLASS.FLEET]);

const isObject = (v) => v !== null && typeof v === "object";
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPositive = (v) => Number.isSafeInteger(v) && v > 0;
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function validParams(p) {
  return isObject(p) && isPositive(p.maxSystemsPerFaction) && isCount(p.shortCoverPermille)
    && isCount(p.criticalCoverPermille) && isCount(p.surplusDays);
}

function entryOf(items, itemKey) {
  let e = items.get(itemKey);
  if (!e) {
    e = { extractable: false, mined: 0n, importIn: 0n, importOut: 0n, used: 0n, stock: 0n };
    items.set(itemKey, e);
  }
  return e;
}

function addMixes(items, controlledMixes, maxSystems) {
  const mixes = controlledMixes.filter((m) => isObject(m) && isPositive(m.systemId)
    && isObject(m.mineralsPerMillionM3)).sort((a, b) => a.systemId - b.systemId).slice(0, maxSystems);
  for (const m of mixes) {
    for (const key of Object.keys(m.mineralsPerMillionM3).sort()) {
      const value = m.mineralsPerMillionM3[key];
      if (!isCount(value)) continue;
      const e = entryOf(items, key);
      if (value > 0) e.extractable = true;
    }
  }
  return mixes.length;
}

function addFlows(items, flows) {
  for (const f of flows) {
    if (!isObject(f) || typeof f.itemKey !== "string" || !isCount(f.inUnits) || !isCount(f.outUnits)) continue;
    const e = entryOf(items, f.itemKey);
    if (MINED_CLASSES.includes(f.flowClass)) e.mined += BigInt(f.inUnits);
    else if (IMPORT_CLASSES.includes(f.flowClass)) {
      e.importIn += BigInt(f.inUnits);
      e.importOut += BigInt(f.outUnits);
    } else if (USE_CLASSES.includes(f.flowClass)) e.used += BigInt(f.outUnits);
  }
}

function addStock(items, stock) {
  for (const s of stock) {
    if (!isObject(s) || typeof s.itemKey !== "string" || !isCount(s.quantity)) continue;
    entryOf(items, s.itemKey).stock += BigInt(s.quantity);
  }
}

function statusOf(e, coverPermille, days, p, known) {
  if (known.mixComplete && e.used > 0n && !e.extractable) return STATUS.CRITICAL;
  if (coverPermille !== null && coverPermille < BigInt(p.criticalCoverPermille)) return STATUS.CRITICAL;
  if (coverPermille !== null && coverPermille < BigInt(p.shortCoverPermille)) return STATUS.SHORT;
  if (!known.historyPending && e.extractable && e.stock > 0n && e.stock * days > BigInt(p.surplusDays) * e.used) {
    return STATUS.SURPLUS;
  }
  return STATUS.BALANCED;
}

function itemRow(itemKey, e, historyDays, p, known) {
  const days = BigInt(historyDays);
  const imported = e.importIn > e.importOut ? e.importIn - e.importOut : 0n;
  const coverPermille = e.used > 0n ? ((e.mined + imported) * PERMILLE) / e.used : null;
  const status = statusOf(e, coverPermille, days, p, known);
  return Object.freeze({
    itemKey,
    extractable: e.extractable,
    minedPerDay: Number(e.mined / days),
    inPerDay: Number(imported / days),
    usePerDay: Number(e.used / days),
    stock: Number(e.stock),
    coverPermille: coverPermille === null ? null : Number(coverPermille),
    status,
  });
}

function compareRows(a, b) {
  const byStatus = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (byStatus !== 0) return byStatus;
  if (a.coverPermille !== b.coverPermille) {
    if (a.coverPermille === null) return 1;
    if (b.coverPermille === null) return -1;
    return a.coverPermille - b.coverPermille;
  }
  return compareText(a.itemKey, b.itemKey);
}

function historyDaysOf(today, firstDay, windowDays) {
  if (!isCount(today) || !isPositive(windowDays)) return 1;
  if (!isCount(firstDay) || firstDay > today) return 1;
  return Math.max(1, Math.min(windowDays, today - firstDay + 1));
}

function buildProfile(input) {
  const o = isObject(input) ? input : {};
  const { controlledMixes, flows, stock, historyDays, params } = o;
  if (!Array.isArray(controlledMixes) || !Array.isArray(flows) || !Array.isArray(stock) || !isPositive(historyDays)
    || !validParams(params)) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  const known = Object.freeze({ mixComplete: o.mixComplete !== false, historyPending: o.historyPending === true });
  const items = new Map();
  const systems = addMixes(items, controlledMixes, params.maxSystemsPerFaction);
  addFlows(items, flows);
  addStock(items, stock);
  const rows = [];
  for (const [itemKey, e] of items) {
    if (!e.extractable && e.mined === 0n && e.importIn === 0n && e.importOut === 0n && e.used === 0n
      && e.stock === 0n) continue;
    rows.push(itemRow(itemKey, e, historyDays, params, known));
  }
  rows.sort(compareRows);
  return { ok: true, historyDays, systems, items: Object.freeze(rows) };
}

module.exports = { STATUS, STATUS_RANK, buildProfile, historyDaysOf };
