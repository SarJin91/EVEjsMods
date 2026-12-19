"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig, SCHEMA } = require("../_support/configCache");
const { TIER } = require("../../lib/economy/hubs/schema");
const { buildRoutes } = require("../../lib/economy/hubs/routes");
const { riskOf } = require("../../lib/economy/hubs/risk");
const { flowsOf } = require("../../lib/economy/hubs/flows");
const { startHubs, createUnavailableHubs } = require("../../lib/economy/hubs");
const { buildTradeRoutesLayerView } = require("../../lib/observer/layers/layer-trade-routes");
const { createGankRepository } = require("../../lib/highsecLife/gank/repository");
const { createGankFeed } = require("../../lib/highsecLife/gank/feed");
const { loadDriver, withStore } = require("../notices/storeHelper");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const REPO_DIR = path.resolve(MOD_DIR, "..", "..");
const ENV0 = Object.freeze({ EVEJS_DATA_ROOT: os.tmpdir() });
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

const SYSTEMS = Object.freeze([[10, 1, "highsec"], [11, 1, "highsec"], [12, 1, "lowsec"], [13, 2, "highsec"],
  [20, 2, "highsec"], [31, 3, "lowsec"], [30, 3, "highsec"], [40, 4, "highsec"], [50, 5, "lowsec"],
  [60, 6, "highsec"], [70, 7, "highsec"]]);
const EDGES = Object.freeze([[10, 11], [11, 13], [13, 20], [10, 12], [12, 20], [20, 31], [31, 30], [30, 40],
  [50, 11], [70, 12]]);
const STATIONS = Object.freeze({ 10: 3, 20: 3, 30: 3, 40: 2, 50: 2, 60: 2, 70: 2 });

function makeGraph() {
  const byId = new Map(SYSTEMS.map(([id, regionId, secClass]) => [id, Object.freeze({ id, name: `S${id}`, regionId,
    secClass })]));
  const neighbors = new Map(SYSTEMS.map(([id]) => [id, []]));
  for (const [a, b] of EDGES) {
    neighbors.get(a).push(b);
    neighbors.get(b).push(a);
  }
  for (const list of neighbors.values()) list.sort((a, b) => a - b);
  const calls = { findRoute: 0 };
  function findRoute(from, to, constraints) {
    calls.findRoute += 1;
    const avoid = new Set((constraints && constraints.avoidSecClasses) || []);
    if (!byId.has(from) || !byId.has(to)) return { ok: false, reason: "UNKNOWN_SYSTEM" };
    if (avoid.has(byId.get(to).secClass)) return { ok: false, reason: "UNREACHABLE" };
    const prev = new Map([[from, null]]);
    let frontier = [from];
    while (frontier.length > 0 && !prev.has(to)) {
      const next = [];
      for (const id of frontier) {
        for (const n of neighbors.get(id)) {
          if (prev.has(n) || avoid.has(byId.get(n).secClass)) continue;
          prev.set(n, id);
          next.push(n);
        }
      }
      frontier = next;
    }
    if (!prev.has(to)) return { ok: false, reason: "UNREACHABLE" };
    const route = [];
    for (let at = to; at !== null; at = prev.get(at)) route.unshift(at);
    return { ok: true, route, jumps: route.length - 1 };
  }
  return Object.freeze({
    calls,
    getSystem: (id) => byId.get(Number(id)) || null,
    getNeighbors: (id) => (neighbors.has(Number(id)) ? neighbors.get(Number(id)) : null),
    getSystemsBySecClass: (c) => SYSTEMS.filter((s) => s[2] === c).map((s) => s[0]).sort((a, b) => a - b),
    getSystemIds: () => SYSTEMS.map((s) => s[0]),
    getRegionName: (id) => `R${id}`,
    findRoute,
  });
}

function registryOf(primary, regional) {
  const hubs = [...primary.map((id, rank) => ({ systemId: id, tier: TIER.PRIMARY, rank })),
    ...regional.map((id, rank) => ({ systemId: id, tier: TIER.REGIONAL, rank }))];
  return { hubs, bySystem: new Map(hubs.map((h) => [h.systemId, h])) };
}

function routesConfig(extra) {
  const r = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_HUBS_ENABLED: "1",
    EVEJS_LNE_HUBS_ROUTES_ENABLED: "1", EVEJS_LNE_HUBS_PRIMARY_SYSTEM_IDS: "10,20,30",
    EVEJS_LNE_HUBS_REGIONAL_SYSTEM_IDS: "40,50,60,70", EVEJS_LNE_HUBS_REGIONAL_MIN_STATIONS: "2", ...(extra || {}) } });
  assert.ok(r.ok, r.errors.join(" | "));
  return r.config;
}

async function settle(hubs) {
  for (let i = 0; i < 300; i += 1) {
    const s = hubs.getStatus();
    if (s.state !== "loading" && s.routes.state !== "waiting" && s.routes.state !== "building") break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return hubs.getStatus();
}

function bootRoutes(config, over) {
  const graph = makeGraph();
  const reads = { loss: 0, gank: 0 };
  const lines = [];
  const metrics = [];
  const o = over || {};
  const started = startHubs({ config, logger: { log: (l) => lines.push(l) }, clock: { now: () => T0 },
    setTimer: () => ({ cancel() {} }),
    telemetry: { count: (n, v) => metrics.push([n, v]), observe: (n, v) => metrics.push([n, v]),
      gauge: (n, v) => metrics.push([n, v]) },
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
    listStations: (id) => ({ ok: true, stations: new Array(STATIONS[id] || 0).fill(1) }),
    getPrices: () => ({ indexOf: (regionId, c) => (regionId === 2 && c === "hull:freighter" ? 1400 : 1000) }),
    getLossReplacement: () => ({ regionLossTotals: (q) => {
      reads.loss += 1;
      if (o.lossThrows) throw new Error("loss read failed");
      assert.strictEqual(q.sinceDays, config.hubs.routes.riskWindowDays);
      return { ok: true, rows: [{ regionId: 3, lostIsk: 40000000000 }] };
    } }),
    getHighsecLife: () => ({ gankFeed: { available: true, summarizeInTx: (tx, q) => {
      reads.gank += 1;
      assert.strictEqual(tx.inTransaction, true);
      assert.deepStrictEqual([q.toAt - q.fromAt, q.scanLimit], [config.hubs.routes.riskWindowDays * 86400000,
        config.hubs.routes.gankScanLimit]);
      return { ok: true, bySystem: [{ systemId: 12, kills: 3 }] };
    } } }),
    getStore: () => ({ transaction: (label, fn) => ({ ok: true, value: fn({ inTransaction: true }) }) }) });
  assert.strictEqual(started.ok, true, JSON.stringify(started));
  return { hubs: started.hubs, graph, reads, lines, metrics };
}

const routeKeys = (routes) => routes.map((r) => [r.routeId, r.tier, r.jumps, r.systems.join("-")]);

module.exports = ({ test, skip }) => {
  test("THR7 routes: every primary pair plus each regional hub to its nearest primary (tie -> lower id), a highsec "
    + "pair avoids low and null and falls back to any route, unreachable hubs counted, maxRoutes limit", () => {
    const graph = makeGraph();
    const P = { maxRoutes: 120 };
    const built = buildRoutes(registryOf([10, 20, 30], [40, 50, 60, 70]), graph, P);
    assert.strictEqual(built.ok, true);
    assert.deepStrictEqual(routeKeys(built.routes), [
      ["tr:10:20", TIER.PRIMARY, 3, "10-11-13-20"],
      ["tr:10:30", TIER.PRIMARY, 4, "10-12-20-31-30"],
      ["tr:20:30", TIER.PRIMARY, 2, "20-31-30"],
      ["tr:30:40", TIER.REGIONAL, 1, "30-40"],
      ["tr:10:50", TIER.REGIONAL, 2, "10-11-50"],
      ["tr:10:70", TIER.REGIONAL, 2, "10-12-70"]]);
    assert.deepStrictEqual([built.unreachable, built.truncated], [1, false]);
    const r = built.routes[1];
    assert.deepStrictEqual([r.a, r.b, r.regions, r.regionA, r.regionB, r.aPrimary, r.bPrimary],
      [10, 30, [1, 2, 3], 1, 3, true, true]);
    const reg = built.routes[3];
    assert.deepStrictEqual([reg.a, reg.b, reg.aPrimary, reg.bPrimary], [30, 40, true, false]);
    assert.ok(Object.isFrozen(r) && Object.isFrozen(r.systems));
    const cut = buildRoutes(registryOf([10, 20, 30], [40, 50, 60, 70]), graph, { maxRoutes: 3 });
    assert.deepStrictEqual([cut.routes.map((x) => x.routeId), cut.truncated], [["tr:10:20", "tr:10:30", "tr:20:30"],
      true]);
  });

  test("THR8 risk: lowsec and nullsec jumps + largest regional war share + gank kills per system with a cap, "
    + "clamped to riskMaxPermille; a source that is off adds 0", () => {
    const P = resolveConfig({ modDir: MOD_DIR, env: ENV0 }).config.hubs.routes;
    const sec = { 10: "highsec", 12: "lowsec", 20: "highsec", 31: "nullsec", 30: "highsec" };
    const route = { systems: [10, 12, 20, 31, 30], regions: [1, 2, 3] };
    const inputs = { secClassOf: (id) => sec[id], regionLossIsk: new Map([[2, 10000000000], [3, 40000000000]]),
      gankKills: new Map([[12, 3], [31, 20], [99, 50]]) };
    assert.strictEqual(riskOf(route, inputs, P), 30 + 60 + 300 + 60 + 200);
    assert.strictEqual(riskOf(route, { ...inputs, regionLossIsk: new Map([[2, 10000000000]]) }, P),
      30 + 60 + 150 + 60 + 200);
    assert.strictEqual(riskOf(route, { secClassOf: inputs.secClassOf, regionLossIsk: null, gankKills: null }, P), 90);
    assert.strictEqual(riskOf(route, inputs, { ...P, riskMaxPermille: 500 }), 500);
    assert.strictEqual(riskOf({ systems: [10], regions: [1] }, {}, P), 0);
    assert.ok(Number.isSafeInteger(riskOf(route, { ...inputs, regionLossIsk: new Map([[3, 7]]) }, P)));
  });

  test("THR9 flow: steady base split by group weights without prices, arbitrage above minGap toward the higher "
    + "index scaled by (1000 - risk), tie -> primary end or lower id, top maxFlowsPerRoute, integers only", () => {
    const P = resolveConfig({ modDir: MOD_DIR, env: ENV0 }).config.hubs.routes;
    const route = { tier: TIER.PRIMARY, a: 10, b: 20, regionA: 1, regionB: 2, aPrimary: true, bPrimary: true };
    const flat = flowsOf(route, 0, () => 1000, P);
    assert.deepStrictEqual(flat.items.map((x) => [x.commodity, x.flowIsk, x.toward]),
      ["min:34", "min:35", "min:36", "min:37", "min:38", "min:39"].map((c) => [c, 142857142, 10]));
    assert.strictEqual(flat.flowIsk, 6 * 142857142);
    assert.deepStrictEqual(flowsOf(route, 0, null, P), flat, "prices off = base only");
    assert.strictEqual(flowsOf(route, 500, null, P).items[0].flowIsk, 71428571);
    const idx = (regionId, c) => {
      if (c === "hull:freighter") return regionId === 2 ? 1400 : 1000;
      if (c === "ore:lowsec") return regionId === 1 ? 1100 : 1000;
      if (c === "min:34") return regionId === 2 ? 1020 : 1000;
      return 1000;
    };
    const arb = flowsOf(route, 0, idx, { ...P, maxFlowsPerRoute: 3 });
    assert.deepStrictEqual(arb.items.map((x) => [x.commodity, x.flowIsk, x.toward]), [
      ["hull:freighter", 5000000000 + 66666666, 20],
      ["ore:lowsec", 1165000000 + 133333333, 10],
      ["min:34", 142857142, 20]]);
    assert.ok(arb.items.every((x) => Number.isSafeInteger(x.flowIsk)));
    assert.ok(!flowsOf(route, 0, () => 1500, P).items.some((x) => x.commodity === "ammo"));
    const regional = { tier: TIER.REGIONAL, a: 40, b: 50, regionA: 4, regionB: 5, aPrimary: false, bPrimary: true };
    const reg = flowsOf(regional, 0, null, P);
    assert.deepStrictEqual([reg.items[0].flowIsk, reg.items[0].toward], [14285714, 50]);
    const none = flowsOf(route, 0, null, { ...P, weightMineralPermille: 0, weightOrePermille: 0,
      weightHullPermille: 0 });
    assert.deepStrictEqual(none, { flowIsk: 0, items: [] });
  });

  test("THR10 facade: flag off -> ROUTES_OFF and no pass; routes, routesAt, systemFlowIsk, routeRisk with cache, "
    + "regionNetFlow; a failing source counts and the pass goes on; two services on the same inputs agree; view, "
    + "map layer, config W406-W408 and env rows", async () => {
    const defaults = resolveConfig({ modDir: MOD_DIR, env: ENV0 });
    assert.ok(defaults.ok, defaults.errors.join(" | "));
    const R = defaults.config.hubs.routes;
    assert.deepStrictEqual([R.enabled, R.passMs, R.maxPassMs, R.maxRoutes, R.routesPerSlice, R.routeRiskCacheSize,
      R.baseFlowPrimaryIskPerDay, R.capacityPrimaryIskPerDay, R.minGapPermille, R.gapRefPermille, R.maxFlowsPerRoute,
      R.riskWarRefIsk, R.riskMaxPermille, R.gankScanLimit], [false, 1800000, 50, 120, 10, 256, 2000000000,
      5000000000, 30, 300, 6, 20000000000, 800, 2000]);

    const off = bootRoutes(resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_HUBS_ENABLED: "1",
      EVEJS_LNE_HUBS_PRIMARY_SYSTEM_IDS: "10,20,30" } }).config);
    await settle(off.hubs);
    assert.strictEqual(off.hubs.getStatus().state, "ready");
    for (const r of [off.hubs.listRoutes(), off.hubs.routesAt(10), off.hubs.systemFlowIsk(10),
      off.hubs.routeRisk(10, 20), off.hubs.regionNetFlow(1, "min:34")]) {
      assert.deepStrictEqual(r, { ok: false, reason: "ROUTES_OFF" });
    }
    assert.deepStrictEqual([off.reads, off.graph.calls.findRoute], [{ loss: 0, gank: 0 }, 0]);
    assert.strictEqual(off.hubs.viewData().routes.state, "off");
    off.hubs.stop("test");
    assert.strictEqual(createUnavailableHubs("HUBS_DISABLED").listRoutes().reason, "HUBS_OFF");

    const config = routesConfig();
    const one = bootRoutes(config);
    assert.strictEqual(one.hubs.listRoutes().reason, "ROUTES_NOT_READY");
    const st = await settle(one.hubs);
    assert.deepStrictEqual([st.state, st.routes.state, st.routes.routes, st.routes.unreachable, st.routes.passes],
      ["ready", "ready", 6, 1, 1]);
    assert.deepStrictEqual(one.reads, { loss: 1, gank: 1 });
    const listed = one.hubs.listRoutes();
    const byId = new Map(listed.routes.map((r) => [r.routeId, r]));
    assert.strictEqual(byId.get("tr:10:30").riskPermille, 30 + 30 + 300 + 60);
    assert.strictEqual(byId.get("tr:10:20").riskPermille, 0);
    assert.deepStrictEqual(one.hubs.routesAt(12).routes.map((r) => r.routeId), ["tr:10:30", "tr:10:70"]);
    assert.deepStrictEqual(one.hubs.systemFlowIsk(12), { ok: true,
      flowIsk: byId.get("tr:10:30").flowIsk + byId.get("tr:10:70").flowIsk });
    assert.deepStrictEqual(one.hubs.systemFlowIsk(60), { ok: true, flowIsk: 0 });
    assert.strictEqual(one.hubs.systemFlowIsk(0).reason, "HUBS_INVALID_INPUT");
    for (const hubId of [10, 20, 30, 40, 50, 60, 70]) {
      const inflow = listed.routes.reduce((s, r) => s + r.items.filter((x) => x.toward === hubId)
        .reduce((t, x) => t + x.flowIsk, 0), 0);
      assert.deepStrictEqual(one.hubs.hubInflowIsk(hubId), { ok: true, flowIsk: inflow }, `inflow of ${hubId}`);
    }
    assert.ok(one.hubs.hubInflowIsk(10).flowIsk > 0);
    assert.strictEqual(one.hubs.hubInflowIsk(0).reason, "HUBS_INVALID_INPUT");
    assert.strictEqual(off.hubs.hubInflowIsk(10).reason, "ROUTES_OFF");
    assert.strictEqual(createUnavailableHubs("HUBS_DISABLED").hubInflowIsk(10).reason, "HUBS_OFF");
    const freighter = byId.get("tr:10:20").items.find((x) => x.commodity === "hull:freighter");
    assert.deepStrictEqual([freighter.toward, one.hubs.regionNetFlow(2, "hull:freighter").flowIsk > 0,
      one.hubs.regionNetFlow(1, "hull:freighter").flowIsk < 0], [20, true, true]);
    let net = 0;
    for (const regionId of [1, 2, 3, 4, 5, 6, 7]) net += one.hubs.regionNetFlow(regionId, "hull:freighter").flowIsk;
    assert.strictEqual(net, 0);
    const calls = one.graph.calls.findRoute;
    const risk = one.hubs.routeRisk(10, 30);
    assert.deepStrictEqual(risk, { ok: true, riskPermille: byId.get("tr:10:30").riskPermille, jumps: 4 });
    const afterFirst = one.graph.calls.findRoute;
    assert.ok(afterFirst > calls);
    assert.deepStrictEqual(one.hubs.routeRisk(10, 30), risk);
    assert.strictEqual(one.graph.calls.findRoute, afterFirst, "second answer comes from the cache");
    assert.strictEqual(one.hubs.routeRisk(10, 999).reason, "UNKNOWN_SYSTEM");
    assert.ok(one.metrics.some(([n]) => n === "hubs.passMs"));
    assert.ok(one.metrics.some(([n, v]) => n === "hubs.routes" && v === 6));
    assert.ok(one.metrics.some(([n, v]) => n === "hubs.flowIskTotal" && v === st.routes.flowIskTotal));
    assert.ok(one.lines.some((l) => l.startsWith("hubs: routes ready routes=6 unreachable=1")), one.lines.join(" | "));

    const two = bootRoutes(config);
    await settle(two.hubs);
    assert.deepStrictEqual(two.hubs.listRoutes(), listed, "restart gives the same routes after the first pass");

    const failing = bootRoutes(config, { lossThrows: true });
    const fs1 = await settle(failing.hubs);
    assert.deepStrictEqual([fs1.routes.state, fs1.routes.counters.sourceFailed], ["ready", 1]);
    assert.strictEqual(failing.hubs.listRoutes().routes.find((r) => r.routeId === "tr:10:30").riskPermille, 120);

    const view = one.hubs.viewData();
    assert.deepStrictEqual([view.routes.state, view.routes.rows.length, view.routes.rows[0].from,
      view.routes.rows[0].goods.length], ["ready", 6, "S10", 3]);
    assert.ok(view.routes.rows.every((r, i, a) => i === 0 || a[i - 1].flowIsk >= r.flowIsk));
    const layer = buildTradeRoutesLayerView({ getHubs: () => one.hubs });
    const data = layer.getData();
    assert.deepStrictEqual([layer.mapLayer.kind, data.available, data.items.length], ["routes", true, 6]);
    const widths = data.items.map((x) => x[6]);
    assert.ok(Math.max(...widths) === 4 && widths.every((w) => w >= 1 && w <= 4), widths.join(","));
    assert.strictEqual(buildTradeRoutesLayerView({ getHubs: () => off.hubs }).getData().available, false);
    for (const h of [one, two, failing]) h.hubs.stop("test");
    assert.strictEqual(one.hubs.listRoutes().reason, "ROUTES_NOT_READY");

    const codes = (w) => w.map((x) => (x.match(/\(W40[678]\)/) || [null])[0]).filter(Boolean);
    assert.deepStrictEqual(codes(defaults.warnings), []);
    assert.deepStrictEqual(codes(resolveConfig({ modDir: MOD_DIR, env: { ...ENV0,
      EVEJS_LNE_HUBS_ROUTES_ENABLED: "1", EVEJS_LNE_HUBS_ROUTES_MIN_GAP_PERMILLE: "300",
      EVEJS_LNE_HUBS_ROUTES_MAX_ROUTES: "501" } }).warnings), ["(W406)", "(W407)", "(W408)"]);
    assert.deepStrictEqual(codes(resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_HUBS_ENABLED: "1",
      EVEJS_LNE_HUBS_ROUTES_ENABLED: "1", EVEJS_LNE_HUBS_ROUTES_MAX_ROUTES: "500" } }).warnings), []);
    const envText = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    const compose = fs.readFileSync(path.join(REPO_DIR, "compose.yaml"), "utf8");
    assert.ok(compose.includes("EVEJS_LNE_HUBS_ROUTES_ENABLED: ${EVEJS_LNE_HUBS_ROUTES_ENABLED:-0}"));
    for (const row of SCHEMA) {
      if (!row.key.startsWith("hubs.routes.")) continue;
      assert.ok(envText.includes(`# ${row.env}=`), row.env);
      assert.ok(compose.includes(`${row.env}: \${${row.env}:-`), row.env);
    }
  });

  const driver = loadDriver();
  const gankCase = "THR11 gank feed summary: bySystem lists kills per system sorted by kills then id and cut at "
    + "scanLimit, the other fields stay as they were";
  if (!driver.ok) {
    skip(gankCase, `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }
  test(gankCase, () => withStore(driver, (opened) => {
    const store = opened.store;
    const repo = createGankRepository();
    const gang = { gang_id: 1, name: "Crimson Reavers", base_system_id: 30002768, empire_faction_id: 500001,
      sec_milli: -2000, sec_at: T0, standing_milli: 0, ganks: 0, kills: 0, state: "ACTIVE", created_at: T0,
      updated_at: T0, retired_at: null };
    const event = (key, at, systemId, outcome) => ({ gank_key: key, system_id: systemId, bucket: 1, at, gang_id: 1,
      victim_pilot_id: 77, victim_identity_key: 5, victim_type_id: 20185, victim_class: "FREIGHTER", escorts: 0,
      gankers: 12, value_isk: 1000, damage: 1, effective_ehp: 1, outcome, mode: "VIRTUAL", field_id: null });
    const tx = (fn) => {
      const r = store.transaction("test", fn);
      assert.ok(r.ok, JSON.stringify(r));
      return r.value;
    };
    tx((db) => {
      assert.ok(repo.insertGangInTx(db, gang).ok);
      for (const e of [event("g1", T0 + 1, 30002769, "VICTIM_KILLED"), event("g2", T0 + 2, 30002768, "VICTIM_KILLED"),
        event("g3", T0 + 3, 30002768, "VICTIM_KILLED"), event("g4", T0 + 4, 30002770, "VICTIM_KILLED"),
        event("g5", T0 + 5, 30002771, "VICTIM_SURVIVED")]) assert.ok(repo.insertEventInTx(db, e).ok);
      return null;
    });
    const feed = createGankFeed();
    const sum = tx((db) => feed.summarizeInTx(db, { fromAt: T0, toAt: T0 + 100, scanLimit: 100 }));
    assert.deepStrictEqual(sum.bySystem.map((x) => [x.systemId, x.kills]), [[30002768, 2], [30002769, 1],
      [30002770, 1]]);
    assert.deepStrictEqual([sum.kills, sum.ganks, sum.valueIsk, sum.topSystemId, sum.truncated, sum.topGang.name],
      [4, 5, 4000, 30002768, false, "Crimson Reavers"]);
    const cut = tx((db) => feed.summarizeInTx(db, { fromAt: T0, toAt: T0 + 100, scanLimit: 1 }));
    assert.deepStrictEqual([cut.bySystem.map((x) => [x.systemId, x.kills]), cut.truncated], [[[30002769, 1]], true]);
    assert.ok(Object.isFrozen(sum.bySystem));
  }));
};
