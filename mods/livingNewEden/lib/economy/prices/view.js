"use strict";

const repository = require("./repository");
const { flowDaysInTx, FLOW_FIELDS } = require("../market/flowRepository");
const { BASE_PERMILLE } = require("./model");
const { DAY_MS } = require("./schema");

const VIEW_ID = "prices";
const VIEW_ORDER = 84;
const LABEL_PREFIX = "pricesView.";
const LABEL_KEYS = Object.freeze(["title", "off", "error", "empty", "truncated", "cells", "movers24h", "movers7d",
  "flow", "news", "col.region", "col.item", "col.index", "col.target", "col.supply", "col.demand", "col.war",
  "col.change24h", "col.change7d", "col.from", "col.to", "col.change", "col.day", "col.sold", "col.soldIsk",
  "col.tax", "col.short", "col.import", "col.bought", "col.boughtIsk", "col.fee", "col.kind", "kind.PRICE_SPIKE",
  "kind.PRICE_CRASH", "total"]);
const WEEK_DAYS = 7;
const KEY_SEPARATOR = "|";

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function relativeOf(from, to) {
  if (!(Number.isSafeInteger(from) && from > 0) || !Number.isSafeInteger(to)) return 0;
  return Math.trunc(((to - from) * BASE_PERMILLE) / from);
}

function compareCells(a, b) {
  const d = Math.abs(b.indexPermille - BASE_PERMILLE) - Math.abs(a.indexPermille - BASE_PERMILLE);
  if (d !== 0) return d;
  if (a.regionId !== b.regionId) return a.regionId - b.regionId;
  if (a.commodity < b.commodity) return -1;
  return a.commodity > b.commodity ? 1 : 0;
}

function pickCells(snapshot, limit) {
  const out = [];
  if (!snapshot || typeof snapshot.forEach !== "function" || !isLimit(limit)) return out;
  snapshot.forEach((indexPermille, key) => {
    const at = typeof key === "string" ? key.indexOf(KEY_SEPARATOR) : -1;
    if (at <= 0 || !Number.isSafeInteger(indexPermille)) return;
    const regionId = Number(key.slice(0, at));
    if (!isAmount(regionId)) return;
    out.push({ regionId, commodity: key.slice(at + 1), indexPermille });
  });
  return out.sort(compareCells).slice(0, limit);
}

function readViewInTx(tx, opts) {
  const o = opts || {};
  if (!isAmount(o.today) || !isLimit(o.pageRows) || !isLimit(o.topMovers) || !isLimit(o.flowDays)
    || !Array.isArray(o.cells)) {
    return { ok: false, reason: "PRICES_INVALID_INPUT", detail: "opts" };
  }
  const weekFrom = Math.max(0, o.today - WEEK_DAYS + 1);
  const cells = [];
  for (const c of o.cells.slice(0, o.pageRows)) {
    const row = repository.indexRowInTx(tx, c.regionId, c.commodity);
    if (!row.ok) return row;
    const history = repository.historyInTx(tx, c.regionId, c.commodity, weekFrom, WEEK_DAYS);
    if (!history.ok) return history;
    cells.push({ regionId: c.regionId, commodity: c.commodity, indexPermille: c.indexPermille, row: row.row,
      history: history.rows });
  }
  const movers24h = repository.moversInTx(tx, o.today, o.topMovers);
  if (!movers24h.ok) return movers24h;
  const movers7d = repository.moversInTx(tx, weekFrom, o.topMovers);
  if (!movers7d.ok) return movers7d;
  const flow = flowDaysInTx(tx, Math.max(0, o.today - o.flowDays + 1), o.pageRows);
  if (!flow.ok) return flow;
  let recentNews = [];
  if (o.newsEnabled === true) {
    const news = repository.recentNewsInTx(tx, o.topMovers);
    if (!news.ok) return news;
    recentNews = news.rows;
  }
  return { ok: true, today: o.today, cells, movers24h: movers24h.rows, movers7d: movers7d.rows,
    flow: { rows: flow.rows }, recentNews };
}

function codesOf(snapshot) {
  const out = new Set();
  if (!snapshot || snapshot.ok !== true) return [];
  const add = (list) => {
    for (const r of Array.isArray(list) ? list : []) if (r && typeof r.commodity === "string") out.add(r.commodity);
  };
  add(snapshot.cells);
  add(snapshot.movers24h);
  add(snapshot.movers7d);
  add(snapshot.flow && snapshot.flow.rows);
  add(snapshot.recentNews);
  return [...out].sort();
}

function cellOf(c, today, place) {
  const r = c.row || null;
  const history = Array.isArray(c.history) ? c.history : [];
  const todayRow = history.find((h) => h.day === today) || null;
  const first = history.length > 0 ? history[0] : null;
  return { ...place(c.regionId, c.commodity), indexPermille: c.indexPermille,
    targetPermille: r ? r.targetPermille : null, supplyPermille: r ? r.supplyPermille : null,
    demandPermille: r ? r.demandPermille : null, warPermille: r ? r.warPermille : null,
    change24hPermille: todayRow ? relativeOf(todayRow.open, todayRow.close) : 0,
    change7dPermille: first ? relativeOf(first.open, c.indexPermille) : 0 };
}

function moverOf(m, place) {
  return { ...place(m.regionId, m.commodity), fromPermille: m.fromPermille, toPermille: m.toPermille,
    deltaPermille: m.deltaPermille, changePermille: relativeOf(m.fromPermille, m.toPermille) };
}

function flowOf(rows, item, pageRows) {
  const list = Array.isArray(rows) ? rows : [];
  const byDay = new Map();
  for (const r of list) {
    if (!byDay.has(r.day)) {
      byDay.set(r.day, { day: r.day, at: r.day * DAY_MS, total: Object.fromEntries(FLOW_FIELDS.map((f) => [f, 0])),
        rows: [] });
    }
    const d = byDay.get(r.day);
    const values = Object.fromEntries(FLOW_FIELDS.map((f) => [f, isAmount(r[f]) ? r[f] : 0]));
    for (const f of FLOW_FIELDS) d.total[f] += values[f];
    d.rows.push({ commodity: r.commodity, item: item(r.commodity), ...values });
  }
  return { days: [...byDay.values()].sort((a, b) => b.day - a.day), truncated: list.length >= pageRows };
}

function buildPricesView(snapshot, opts) {
  const o = opts || {};
  const labels = o.labels && typeof o.labels === "object" ? o.labels : {};
  if (o.state !== "on" || !snapshot || snapshot.ok !== true) {
    return { available: false, state: o.state === "on" ? "error" : "off",
      reason: String((snapshot && snapshot.reason) || o.reason || "PRICES_OFF"), labels };
  }
  const items = o.items && typeof o.items === "object" ? o.items : {};
  const regionName = typeof o.regionName === "function" ? o.regionName : () => null;
  const pageRows = isLimit(o.pageRows) ? o.pageRows : 1;
  const item = (code) => (typeof items[code] === "string" ? items[code] : code);
  const names = new Map();
  const nameOf = (id) => {
    if (!names.has(id)) names.set(id, id > 0 ? safe(() => regionName(id), null) || null : null);
    return names.get(id);
  };
  const place = (regionId, commodity) => ({ regionId, region: nameOf(regionId), commodity, item: item(commodity) });
  const today = snapshot.today;
  const cells = (Array.isArray(snapshot.cells) ? snapshot.cells : []).slice().sort(compareCells).slice(0, pageRows)
    .map((c) => cellOf(c, today, place));
  const news = (Array.isArray(snapshot.recentNews) ? snapshot.recentNews : []).map((n) => ({ seq: n.seq,
    kind: n.kind, ...place(n.regionId, n.commodity), day: n.day, at: n.at, fromPermille: n.fromPermille,
    toPermille: n.toPermille, deltaPermille: n.deltaPermille }));
  return {
    available: true,
    state: "on",
    labels,
    today,
    snapshotRows: isAmount(o.snapshotRows) ? o.snapshotRows : null,
    truncated: o.truncated === true,
    cells,
    movers24h: (Array.isArray(snapshot.movers24h) ? snapshot.movers24h : []).map((m) => moverOf(m, place)),
    movers7d: (Array.isArray(snapshot.movers7d) ? snapshot.movers7d : []).map((m) => moverOf(m, place)),
    flow: flowOf(snapshot.flow && snapshot.flow.rows, item, pageRows),
    news,
  };
}

function labelsOf(texts) {
  const out = {};
  for (const key of LABEL_KEYS) out[key] = safe(() => texts.t(`${LABEL_PREFIX}${key}`), key);
  return out;
}

function registerPricesView(deps) {
  const views = deps && deps.views;
  if (!views || typeof views.registerView !== "function") return null;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const getPrices = typeof deps.getPrices === "function" ? deps.getPrices : () => null;
  const title = typeof deps.title === "string" && deps.title !== "" ? deps.title : VIEW_ID;
  const offView = () => buildPricesView(null, { state: "off", reason: "PRICES_UNAVAILABLE" });
  const def = { title, order: VIEW_ORDER, listed: true,
    cacheKey: () => safe(() => {
      const p = getPrices();
      return p && typeof p.viewCacheKey === "function" ? String(p.viewCacheKey()) : "pxoff";
    }, "pxoff"),
    getData: () => safe(() => {
      const p = getPrices();
      return p && typeof p.viewData === "function" ? p.viewData() : offView();
    }, offView()) };
  const r = safe(() => views.registerView(VIEW_ID, def), null);
  if (!r || r.ok !== true || typeof r.unregister !== "function") {
    log(`prices: view ${VIEW_ID} not registered - ${(r && r.reason) || "no result"}`);
    return null;
  }
  let done = false;
  return Object.freeze({ unregister() {
    if (done) return;
    done = true;
    safe(() => r.unregister(), null);
  } });
}

module.exports = { VIEW_ID, VIEW_ORDER, LABEL_PREFIX, LABEL_KEYS, pickCells, readViewInTx, codesOf, buildPricesView,
  labelsOf, registerPricesView };
