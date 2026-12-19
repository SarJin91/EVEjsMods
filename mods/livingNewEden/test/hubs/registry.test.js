"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../_support/configCache");
const { buildHubRegistry, nearestHubs } = require("../../lib/economy/hubs/registry");
const { startHubs, createUnavailableHubs } = require("../../lib/economy/hubs");
const { DROP, TIER } = require("../../lib/economy/hubs/schema");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const REPO_DIR = path.resolve(MOD_DIR, "..", "..");
const ENV0 = Object.freeze({ EVEJS_DATA_ROOT: os.tmpdir() });

const sys = (systemId, regionId, stations, secClass = "highsec") => ({ systemId, regionId, secClass, stations });

function makeGraph(systems, edges) {
  const byId = new Map(systems.map((s) => [s.systemId, Object.freeze({ id: s.systemId, name: `S${s.systemId}`,
    regionId: s.regionId, secClass: s.secClass })]));
  const neighbors = new Map(systems.map((s) => [s.systemId, []]));
  for (const [a, b] of edges) {
    neighbors.get(a).push(b);
    neighbors.get(b).push(a);
  }
  for (const list of neighbors.values()) list.sort((a, b) => a - b);
  return Object.freeze({
    getSystem: (id) => byId.get(Number(id)) || null,
    getNeighbors: (id) => (neighbors.has(Number(id)) ? neighbors.get(Number(id)) : null),
    getSystemsBySecClass: (c) => systems.filter((s) => s.secClass === c).map((s) => s.systemId).sort((a, b) => a - b),
    getRegionName: (id) => `R${id}`,
  });
}

async function waitReady(hubs) {
  for (let i = 0; i < 200 && hubs.getStatus().state === "loading"; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return hubs.getStatus().state;
}

module.exports = ({ test }) => {
  test("THR1 hub registry: primary hubs in config order, regional hub = most NPC stations (tie -> lower id), "
    + "override wins, region without stations has no hub, every dropped reason", () => {
    const systems = [sys(101, 1, 4), sys(102, 1, 9), sys(201, 2, 3), sys(202, 2, 3), sys(203, 2, 1),
      sys(301, 3, 0), sys(401, 4, 2), sys(402, 4, 5), sys(501, 5, 0, "wormhole"), sys(502, 5, 2, "wormhole")];
    const input = { primaryIds: [101, 998, 502, 101], overrideIds: [999, 402, 401, 501, 301, 102],
      regionalMode: "auto", minStations: 1, bands: ["highsec", "lowsec", "nullsec"], systems };
    const r = buildHubRegistry(input);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(Object.isFrozen(r) && Object.isFrozen(r.hubs) && Object.isFrozen(r.hubs[0]));
    assert.deepStrictEqual(r.hubs.map((h) => [h.systemId, h.regionId, h.tier, h.rank, h.stations]),
      [[101, 1, TIER.PRIMARY, 0, 4], [201, 2, TIER.REGIONAL, 0, 3], [401, 4, TIER.REGIONAL, 1, 2]]);
    assert.deepStrictEqual(r.dropped.map((d) => [d.systemId, d.reason]), [[998, DROP.UNKNOWN_SYSTEM],
      [502, DROP.BAD_BAND], [102, DROP.REGION_HAS_PRIMARY], [301, DROP.NO_STATIONS], [402, DROP.DUPLICATE_REGION],
      [501, DROP.BAD_BAND], [999, DROP.UNKNOWN_SYSTEM]]);
    assert.deepStrictEqual([...r.byRegion.entries()], [[1, 101], [2, 201], [4, 401]]);
    assert.strictEqual(r.bySystem.get(201).tier, TIER.REGIONAL);

    const noOverride = buildHubRegistry({ ...input, overrideIds: [] });
    assert.deepStrictEqual(noOverride.hubs.map((h) => h.systemId), [101, 201, 402], "auto pick in region 4");
    const off = buildHubRegistry({ ...input, regionalMode: "off" });
    assert.deepStrictEqual(off.hubs.map((h) => h.systemId), [101]);
    assert.deepStrictEqual(off.dropped.map((d) => d.systemId), [998, 502], "overrides are not read when off");
    const strict = buildHubRegistry({ ...input, overrideIds: [], minStations: 4 });
    assert.deepStrictEqual(strict.hubs.map((h) => h.systemId), [101, 402]);
    for (const bad of [{ ...input, primaryIds: [0] }, { ...input, regionalMode: "x" }, { ...input, systems: [{}] },
      null]) {
      assert.strictEqual(buildHubRegistry(bad).reason, "HUBS_INVALID_INPUT");
    }
  });

  test("THR2 nearest hub: multi-source BFS, equal distance -> lower hub id, maxHubJumps limit; marketEligible "
    + "with radius 0 and 2, not ready, invalid input; flag off facade", async () => {
    const systems = [sys(10, 1, 1), sys(19, 1, 0), sys(15, 1, 0), sys(12, 2, 0), sys(20, 2, 1), sys(30, 2, 0),
      sys(31, 2, 0)];
    const edges = [[10, 19], [19, 15], [15, 12], [12, 20], [20, 30], [30, 31]];
    const graph = makeGraph(systems, edges);
    const near = nearestHubs(graph, [20, 10], 5);
    assert.strictEqual(near.ok, true);
    assert.deepStrictEqual([...near.nearest.entries()].map(([id, n]) => [id, n.hubSystemId, n.jumps])
      .sort((a, b) => a[0] - b[0]), [[10, 10, 0], [12, 20, 1], [15, 10, 2], [19, 10, 1], [20, 20, 0], [30, 20, 1],
      [31, 20, 2]]);
    assert.strictEqual(near.truncated, false);
    const short = nearestHubs(graph, [10, 20], 1);
    assert.strictEqual(short.nearest.has(15), false);
    assert.strictEqual(short.truncated, true);
    assert.strictEqual(nearestHubs(null, [10], 1).reason, "GRAPH_INVALID");

    const r = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_HUBS_ENABLED: "1",
      EVEJS_LNE_HUBS_PRIMARY_SYSTEM_IDS: "10,20", EVEJS_LNE_HUBS_REGIONAL_MODE: "off",
      EVEJS_LNE_HUBS_MAX_HUB_JUMPS: "5" } });
    assert.ok(r.ok, r.errors.join(" | "));
    const lines = [];
    const metrics = [];
    const started = startHubs({ config: r.config, logger: { log: (l) => lines.push(l) },
      telemetry: { count: (n, v) => metrics.push([n, v]), observe: (n) => metrics.push([n]),
        gauge: (n, v) => metrics.push([n, v]) },
      getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
      listStations: (id) => ({ ok: true, stations: systems.find((s) => s.systemId === id).stations > 0 ? [1] : [] }) });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    const hubs = started.hubs;
    assert.deepStrictEqual(hubs.marketEligible(10, 0), { ok: false, reason: "HUBS_NOT_READY" });
    assert.strictEqual(await waitReady(hubs), "ready");
    assert.deepStrictEqual(hubs.marketEligible(10, 0), { ok: true, eligible: true, hubSystemId: 10, jumps: 0 });
    assert.deepStrictEqual(hubs.marketEligible(19, 0), { ok: true, eligible: false, hubSystemId: 10, jumps: 1 });
    assert.deepStrictEqual(hubs.marketEligible(15, 2), { ok: true, eligible: true, hubSystemId: 10, jumps: 2 });
    assert.deepStrictEqual(hubs.marketEligible(31, 2), { ok: true, eligible: true, hubSystemId: 20, jumps: 2 });
    assert.strictEqual(hubs.marketEligible(777, 2).eligible, false, "outside the map is not an error");
    assert.strictEqual(hubs.marketEligible(undefined, 0).reason, "HUBS_INVALID_INPUT");
    assert.strictEqual(hubs.marketEligible(10, -1).reason, "HUBS_INVALID_INPUT");
    assert.deepStrictEqual(hubs.hubOf(12), { ok: true, hubSystemId: 20, tier: TIER.PRIMARY, jumps: 1 });
    assert.strictEqual(hubs.isHub(20) && !hubs.isHub(12), true);
    assert.deepStrictEqual(hubs.listHubs().hubs.map((h) => h.systemId), [10, 20]);
    const view = hubs.viewData();
    assert.deepStrictEqual([view.available, view.state, view.hubs.map((h) => [h.system, h.region])],
      [true, "ready", [["S10", "R1"], ["S20", "R2"]]]);
    assert.ok(metrics.some(([n, v]) => n === "hubs.count" && v === 2));
    assert.ok(lines.some((l) => l.startsWith("hubs: ready hubs=2")), lines.join(" | "));
    hubs.stop("test");
    assert.strictEqual(hubs.isHub(10), false);

    const def = resolveConfig({ modDir: MOD_DIR, env: ENV0 });
    assert.deepStrictEqual(startHubs({ config: def.config }), { ok: false, reason: "disabled_by_config" });
    const offHubs = createUnavailableHubs("HUBS_DISABLED", "disabled_by_config");
    assert.strictEqual(offHubs.getStatus().state, "off");
    assert.deepStrictEqual(offHubs.marketEligible(10, 0), { ok: false, reason: "HUBS_OFF" });
    assert.deepStrictEqual(offHubs.hubOf(10), { ok: false, reason: "HUBS_OFF" });
    assert.strictEqual(offHubs.isHub(10), false);
    assert.deepStrictEqual([offHubs.viewData().available, offHubs.viewData().state], [false, "off"]);
  });

  test("THR6 station reads: all reads failing or a failed share above stationsMaxFailedPercent -> failed with "
    + "STATIONS_UNAVAILABLE and marketEligible not ready; a share at the limit stays ready", async () => {
    const systems = [sys(10, 1, 1), sys(11, 1, 0), sys(20, 2, 2), sys(21, 2, 0)];
    const graph = makeGraph(systems, [[10, 11], [11, 20], [20, 21]]);
    const boot = async (failing, percent) => {
      const r = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_HUBS_ENABLED: "1",
        EVEJS_LNE_HUBS_PRIMARY_SYSTEM_IDS: "10", EVEJS_LNE_HUBS_STATIONS_MAX_FAILED_PERCENT: String(percent) } });
      assert.ok(r.ok, r.errors.join(" | "));
      const lines = [];
      const started = startHubs({ config: r.config, logger: { log: (l) => lines.push(l) },
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
        listStations: (id) => (failing.includes(id) ? { ok: false, reason: "WORLD_DATA_DRIFT" }
          : { ok: true, stations: new Array(systems.find((s) => s.systemId === id).stations).fill(1) }) });
      assert.strictEqual(started.ok, true, JSON.stringify(started));
      const state = await waitReady(started.hubs);
      return { hubs: started.hubs, state, lines };
    };
    const all = await boot([10, 11, 20, 21], 100);
    assert.strictEqual(all.state, "failed");
    assert.strictEqual(all.hubs.getStatus().reason, "STATIONS_UNAVAILABLE: 4/4 reads failed");
    assert.deepStrictEqual(all.hubs.marketEligible(10, 0), { ok: false, reason: "HUBS_NOT_READY" });
    assert.ok(all.lines.some((l) => l.startsWith("hubs: failed - STATIONS_UNAVAILABLE")), all.lines.join(" | "));
    const above = await boot([20, 21, 11], 50);
    assert.strictEqual(above.state, "failed");
    const atLimit = await boot([20, 21], 50);
    assert.strictEqual(atLimit.state, "ready");
    assert.strictEqual(atLimit.hubs.getStatus().counters.stationsReadFailed, 2);
    const none = await boot([], 0);
    assert.strictEqual(none.state, "ready");
    assert.deepStrictEqual(none.hubs.listHubs().hubs.map((h) => h.systemId), [10, 20]);
    for (const h of [all, above, atLimit, none]) h.hubs.stop("test");
  });

  test("THR5 config: hub keys default off, W403 / W404 / W405, a bad list is ignored with a warning and falls "
    + "back to the default, rows in .env.example and compose.yaml with 0 for the flags", () => {
    const def = resolveConfig({ modDir: MOD_DIR, env: ENV0 });
    assert.ok(def.ok, def.errors.join(" | "));
    const H = def.config.hubs;
    assert.deepStrictEqual([H.enabled, H.primarySystemIds, H.regionalMode, H.regionalSystemIds, H.bands,
      H.regionalMinStations, H.maxHubJumps, H.bootSystemsPerSlice, H.stationsMaxFailedPercent, H.view.pageRows],
    [false, "30000142,30002187,30002659,30002510,30002053", "auto", "", "highsec,lowsec,nullsec", 1, 20, 500, 50,
      100]);
    assert.deepStrictEqual([def.config.trade.marketSellHubRoutingEnabled, def.config.trade.marketSellHubMaxJumps],
      [false, 0]);
    const codes = (w) => w.map((x) => (x.match(/\(W40[345]\)/) || [null])[0]).filter(Boolean);
    assert.deepStrictEqual(codes(def.warnings), []);
    const routingOnly = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0,
      EVEJS_LNE_TRADE_MARKET_SELL_HUB_ROUTING_ENABLED: "1" } });
    assert.deepStrictEqual(codes(routingOnly.warnings), ["(W403)", "(W404)"]);
    const wired = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_HUBS_ENABLED: "1",
      EVEJS_LNE_TRADE_MARKET_SELL_HUB_ROUTING_ENABLED: "1", EVEJS_LNE_TRADE_MARKET_SELL_ORDERS_ENABLED: "1",
      EVEJS_LNE_TRADE_WTS_ENABLED: "1" } });
    assert.deepStrictEqual(codes(wired.warnings), []);
    const life = { ...ENV0, EVEJS_LNE_HUBS_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_ENABLED: "1" };
    assert.deepStrictEqual(codes(resolveConfig({ modDir: MOD_DIR, env: life }).warnings), []);
    assert.deepStrictEqual(codes(resolveConfig({ modDir: MOD_DIR, env: { ...life,
      EVEJS_LNE_HUBS_PRIMARY_SYSTEM_IDS: "30000142" } }).warnings), ["(W405)"]);
    for (const [k, v] of [["PRIMARY_SYSTEM_IDS", "1,1"], ["PRIMARY_SYSTEM_IDS", "x"], ["REGIONAL_MODE", "all"],
      ["REGIONAL_SYSTEM_IDS", "5,0"], ["BANDS", "wormhole"]]) {
      const bad = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, [`EVEJS_LNE_HUBS_${k}`]: v } });
      assert.ok(bad.warnings.some((w) => w.startsWith(`EVEJS_LNE_HUBS_${k}=`) && w.endsWith("- ignored")),
        `${k}=${v}: ${bad.warnings.join(" | ")}`);
      assert.deepStrictEqual([bad.config.hubs.primarySystemIds, bad.config.hubs.regionalMode,
        bad.config.hubs.regionalSystemIds, bad.config.hubs.bands], [H.primarySystemIds, "auto", "", H.bands]);
    }
    const ok = resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, EVEJS_LNE_HUBS_REGIONAL_SYSTEM_IDS: "30000001" } });
    assert.ok(ok.ok, ok.errors.join(" | "));

    const envText = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    const compose = fs.readFileSync(path.join(REPO_DIR, "compose.yaml"), "utf8");
    const keys = ["HUBS_ENABLED", "HUBS_PRIMARY_SYSTEM_IDS", "HUBS_REGIONAL_MODE", "HUBS_REGIONAL_SYSTEM_IDS",
      "HUBS_BANDS", "HUBS_REGIONAL_MIN_STATIONS", "HUBS_MAX_HUB_JUMPS", "HUBS_BOOT_SYSTEMS_PER_SLICE",
      "HUBS_STATIONS_MAX_FAILED_PERCENT", "HUBS_VIEW_PAGE_ROWS", "TRADE_MARKET_SELL_HUB_ROUTING_ENABLED", "TRADE_MARKET_SELL_HUB_MAX_JUMPS"];
    const flags = new Set(["HUBS_ENABLED", "TRADE_MARKET_SELL_HUB_ROUTING_ENABLED"]);
    for (const k of keys) {
      assert.ok(envText.includes(`# EVEJS_LNE_${k}=`), `.env.example ${k}`);
      const fallback = flags.has(k) ? "0" : "";
      assert.ok(compose.includes(`EVEJS_LNE_${k}: \${EVEJS_LNE_${k}:-${fallback}}`), `compose ${k}`);
    }
  });
};
