"use strict";

const VIEW_ID = "hubs";
const VIEW_ORDER = 85;
const LABEL_PREFIX = "hubsView.";
const LABEL_KEYS = Object.freeze(["title", "off", "loading", "failed", "empty", "truncated", "summary", "hubs",
  "dropped", "routing", "col.system", "col.region", "col.tier", "col.stations", "col.reason", "col.count",
  "tier.PRIMARY", "tier.REGIONAL", "routing.market", "routing.contract", "routing.deferred", "routing.unavailable",
  "routes", "routes.off", "routes.pending", "routes.unreachable", "col.from", "col.to", "col.jumps", "col.risk",
  "col.flow", "col.goods"]);
const ROUTING_KEYS = Object.freeze(["market", "contract", "deferred", "unavailable"]);
const ROUTE_GOODS_SHOWN = 3;

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function routingOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  return Object.fromEntries(ROUTING_KEYS.map((k) => [k, isCount(raw[k]) ? raw[k] : 0]));
}

function buildHubsView(data, opts) {
  const o = opts || {};
  const labels = o.labels && typeof o.labels === "object" ? o.labels : {};
  const d = data && typeof data === "object" ? data : {};
  const status = d.status && typeof d.status === "object" ? d.status : null;
  if (o.state !== "on" || !status) {
    return { available: false, state: "off", reason: String(o.reason || "HUBS_OFF"), labels };
  }
  const systemName = typeof o.systemName === "function" ? o.systemName : () => null;
  const regionName = typeof o.regionName === "function" ? o.regionName : () => null;
  const systemOf = typeof o.systemOf === "function" ? o.systemOf : () => null;
  const pageRows = isLimit(o.pageRows) ? o.pageRows : 1;
  const hubs = Array.isArray(d.hubs) ? d.hubs : [];
  const dropped = Array.isArray(d.dropped) ? d.dropped : [];
  const place = (systemId, regionId) => ({ systemId, system: safe(() => systemName(systemId), null) || null,
    regionId, region: regionId > 0 ? safe(() => regionName(regionId), null) || null : null });
  return {
    available: status.state === "ready",
    state: status.state,
    reason: status.reason || null,
    labels,
    summary: { hubs: status.hubs, primary: status.primary, regional: status.regional, dropped: status.dropped,
      systems: status.systems, truncated: status.truncated === true, bootMs: status.bootMs },
    hubs: hubs.slice(0, pageRows).map((h) => ({ ...place(h.systemId, h.regionId), tier: h.tier, rank: h.rank,
      stations: h.stations })),
    truncated: hubs.length > pageRows,
    dropped: dropped.slice(0, pageRows).map((x) => {
      const v = safe(() => systemOf(x.systemId), null);
      return { ...place(x.systemId, v && isCount(v.regionId) ? v.regionId : 0), reason: x.reason };
    }),
    routing: routingOf(d.routing),
    routes: routesOf(d, pageRows, (id) => safe(() => systemName(id), null) || null),
  };
}

function routesOf(d, pageRows, nameOf) {
  const rs = d.routeStatus && typeof d.routeStatus === "object" ? d.routeStatus : null;
  if (!rs || rs.state === "off") {
    return { state: "off", rows: [], truncated: false, unreachable: 0, flowIskTotal: 0 };
  }
  const list = Array.isArray(d.routes) ? d.routes : [];
  const rows = [...list].sort((x, y) => (y.flowIsk - x.flowIsk) || (x.routeId < y.routeId ? -1 : 1))
    .slice(0, pageRows).map((r) => ({ routeId: r.routeId, fromId: r.a, from: nameOf(r.a), toId: r.b, to: nameOf(r.b),
      tier: r.tier, jumps: r.jumps, riskPermille: r.riskPermille, flowIsk: r.flowIsk,
      goods: (Array.isArray(r.items) ? r.items : []).slice(0, ROUTE_GOODS_SHOWN).map((x) => x.commodity) }));
  return { state: rs.state, rows, truncated: list.length > pageRows || rs.truncated === true,
    unreachable: isCount(rs.unreachable) ? rs.unreachable : 0,
    flowIskTotal: isCount(rs.flowIskTotal) ? rs.flowIskTotal : 0 };
}

function labelsOf(texts) {
  const out = {};
  for (const key of LABEL_KEYS) out[key] = safe(() => texts.t(`${LABEL_PREFIX}${key}`), key);
  return out;
}

function registerHubsView(deps) {
  const views = deps && deps.views;
  if (!views || typeof views.registerView !== "function") return null;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const getHubs = typeof deps.getHubs === "function" ? deps.getHubs : () => null;
  const title = typeof deps.title === "string" && deps.title !== "" ? deps.title : VIEW_ID;
  const offView = () => buildHubsView(null, { state: "off", reason: "HUBS_UNAVAILABLE" });
  const def = { title, order: VIEW_ORDER, listed: true,
    cacheKey: () => safe(() => {
      const h = getHubs();
      return h && typeof h.viewCacheKey === "function" ? String(h.viewCacheKey()) : "hboff";
    }, "hboff"),
    getData: () => safe(() => {
      const h = getHubs();
      return h && typeof h.viewData === "function" ? h.viewData() : offView();
    }, offView()) };
  const r = safe(() => views.registerView(VIEW_ID, def), null);
  if (!r || r.ok !== true || typeof r.unregister !== "function") {
    log(`hubs: view ${VIEW_ID} not registered - ${(r && r.reason) || "no result"}`);
    return null;
  }
  let done = false;
  return Object.freeze({ unregister() {
    if (done) return;
    done = true;
    safe(() => r.unregister(), null);
  } });
}

module.exports = { VIEW_ID, VIEW_ORDER, LABEL_PREFIX, LABEL_KEYS, ROUTING_KEYS, buildHubsView, labelsOf,
  registerHubsView };
