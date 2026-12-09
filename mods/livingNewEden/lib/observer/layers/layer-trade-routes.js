"use strict";

const LAYER_ID = "layer-trade-routes";
const LAYER_ORDER = 28;
const LAYER_KIND = "routes";
const WIDTH_MAX = 4;
const WIDTH_STEP = 10;
const GOODS_SHOWN = 3;
const LEGEND = Object.freeze([
  Object.freeze(["PRIMARY", "between primary hubs", "#4fc3f7", "solid"]),
  Object.freeze(["REGIONAL", "regional hub to primary hub", "#7fd18b", "dashed"]),
]);

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function widthOf(flowIsk, maxFlow) {
  if (!(maxFlow > 0) || !(flowIsk > 0)) return 1;
  return Math.round((1 + (WIDTH_MAX - 1) * Math.min(1, flowIsk / maxFlow)) * WIDTH_STEP) / WIDTH_STEP;
}

function buildTradeRoutesItems(routes, systemName) {
  const nameOf = (id) => safe(() => systemName(id), null) || `#${id}`;
  const list = Array.isArray(routes) ? routes : [];
  const maxFlow = list.reduce((m, r) => Math.max(m, r.flowIsk || 0), 0);
  const itemOf = (r) => {
    const goods = (Array.isArray(r.items) ? r.items : []).slice(0, GOODS_SHOWN).map((x) => x.commodity);
    const lines = [`${nameOf(r.a)} - ${nameOf(r.b)}`, `${r.jumps} jumps, risk ${r.riskPermille} permille`,
      `flow ${r.flowIsk} ISK/day`, `goods: ${goods.length > 0 ? goods.join(", ") : "-"}`];
    return [[...r.systems], r.tier, 0, null, lines, null, widthOf(r.flowIsk, maxFlow)];
  };
  return list.filter((r) => Array.isArray(r.systems) && r.systems.length > 0).map(itemOf);
}

function buildTradeRoutesLayerView(deps) {
  const getHubs = typeof deps.getHubs === "function" ? deps.getHubs : () => null;
  const passesOf = (h) => {
    const s = h && typeof h.getStatus === "function" ? h.getStatus() : null;
    return s && s.routes ? `${s.routes.state}:${s.routes.passes}` : "off";
  };
  function cacheKey() {
    return safe(() => `tr:${passesOf(getHubs())}`, "troff");
  }
  function getData() {
    return safe(() => {
      const h = getHubs();
      const r = h && typeof h.listRoutes === "function" ? h.listRoutes() : null;
      if (!r || r.ok !== true) return { available: false, reason: String((r && r.reason) || "HUBS_UNAVAILABLE") };
      const systemName = typeof h.systemName === "function" ? (id) => h.systemName(id) : () => null;
      const items = buildTradeRoutesItems(r.routes, systemName);
      return { available: true, key: cacheKey(), legend: LEGEND.map((l) => [...l]), items,
        note: `${items.length} trade routes` };
    }, { available: false, reason: "HUBS_UNAVAILABLE" });
  }
  return { title: "Trade routes", listed: false, mapLayer: { kind: LAYER_KIND, order: LAYER_ORDER }, cacheKey,
    getData };
}

module.exports = { LAYER_ID, LAYER_KIND, buildTradeRoutesItems, buildTradeRoutesLayerView };
