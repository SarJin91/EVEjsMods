"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const { buildSystemTable, buildHubWeights } = require("../../lib/population/context");
const { pickHub } = require("../../lib/population/rules");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { createRng } = require("../../lib/util/rng");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 77;
const T0 = 1700000000000;
const N = 200;
const UNKNOWN = 30999999;
const HUBS = Object.freeze([[F.sid(3), "PRIMARY"], [F.sid(8), "REGIONAL"], [F.sid(11), "REGIONAL"],
  [UNKNOWN, "REGIONAL"]]);

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeHubs(opts = {}) {
  const calls = { isReady: 0, listHubs: 0, hubOf: 0, hubInflowIsk: 0 };
  const state = { ready: opts.ready !== false, status: opts.status || null, inflow: new Map(opts.inflow || []) };
  const hubNums = HUBS.filter(([id]) => id !== UNKNOWN).map(([id]) => id - F.BASE);
  const facade = {
    getStatus: () => ({ state: state.status || (state.ready ? "ready" : "loading") }),
    isReady: () => {
      calls.isReady += 1;
      return state.ready;
    },
    listHubs: () => {
      calls.listHubs += 1;
      return { ok: true, hubs: HUBS.map(([systemId, tier]) => ({ systemId, tier })) };
    },
    hubOf: (id) => {
      calls.hubOf += 1;
      const n = id - F.BASE;
      if (!(n >= 1 && n <= 11)) return { ok: false, reason: "NO_HUB" };
      const jumps = Math.min(...hubNums.map((h) => Math.abs(h - n)));
      return { ok: true, hubSystemId: 0, tier: null, jumps };
    },
    hubInflowIsk: (id) => {
      calls.hubInflowIsk += 1;
      return { ok: true, flowIsk: state.inflow.get(id) || 0 };
    },
  };
  return { calls, state, facade };
}

const throwingHubs = () => {
  const calls = { any: 0 };
  const boom = () => {
    calls.any += 1;
    throw new Error("hubs facade must not be read");
  };
  return { calls, facade: { getStatus: boom, isReady: boom, listHubs: boom, hubOf: boom, hubInflowIsk: boom } };
};

const hubSettings = (over) => ({ ...F.populationConfig().hubs, ...over });

function makeService(store, opts = {}) {
  const graph = F.fakeGraph();
  const clock = { t: T0, now() { return this.t; } };
  const lines = [];
  const metrics = [];
  const distanceCalls = { n: 0 };
  const svc = createPopulationService({ store, worldSeed: SEED, clock,
    settings: F.settings({ enabled: true, size: N, seedRowsPerSlice: 100, flushRowsPerSlice: 400,
      maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 100, hubPermille: 1000,
      ...(opts.hubs ? { hubs: hubSettings(opts.hubs) } : {}) }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
    listStations: F.listStations,
    buildHubDistance: (...a) => {
      distanceCalls.n += 1;
      return buildHubDistance(...a);
    },
    yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    logger: { log: (l) => lines.push(l) },
    telemetry: { count: (n, v) => metrics.push([n, v]), gauge() {}, observe() {} },
    ...(opts.getHubs ? { getHubs: opts.getHubs } : {}),
    ...(opts.setTimer ? { setTimer: opts.setTimer } : {}) });
  return { svc, clock, lines, metrics, distanceCalls };
}

const views = (svc) => Array.from({ length: N }, (_, i) => svc.pilot(i + 1));
const fallbacks = (m) => m.metrics.filter(([n]) => n === "population.hubsFallback").length;

function manualTimers() {
  const timers = [];
  const setTimer = (fn, ms) => {
    const t = { fn, ms, cancelled: false };
    timers.push(t);
    return { cancel() { t.cancelled = true; }, hasRef: () => false };
  };
  const firePending = () => {
    const live = timers.filter((t) => !t.cancelled && !t.fired);
    for (const t of live) {
      t.fired = true;
      t.fn();
    }
    return live.length;
  };
  return { timers, setTimer, firePending };
}

async function bootWithTimers(m, timers, onFire) {
  let done = false;
  const p = m.svc.boot().then((st) => {
    done = true;
    return st;
  });
  for (let i = 0; i < 200 && !done; i += 1) {
    await tick();
    if (timers.firePending() > 0 && onFire) onFire();
  }
  return p;
}

module.exports = ({ test, skip }) => {
  test("THR17 population table from the hubs registry: hubIds keep only known systems, hubJumps from hubOf "
    + "(no hub -> -1), isHub follows the registry; the service boots on it without the hub BFS", async () => {
    const graph = F.fakeGraph();
    const S = F.settings({});
    const ids = HUBS.map(([id]) => id);
    const fake = fakeHubs();
    const jumpsOf = (id) => {
      const r = fake.facade.hubOf(id);
      return r.ok ? r.jumps : -1;
    };
    const t = buildSystemTable({ graph, stationCountOf: (id) => F.STATIONS.get(id) || 0, S, hubIds: ids, hubJumpsOf: jumpsOf });
    assert.deepStrictEqual([...t.hubIds], [F.sid(3), F.sid(8), F.sid(11)]);
    assert.deepStrictEqual([F.sid(1), F.sid(6), F.sid(10), F.sid(12)].map((id) => t.hubJumps[t.indexOf.get(id)]),
      [2, 2, 1, -1]);
    assert.deepStrictEqual([t.sys(F.sid(8)).isHub, t.sys(F.sid(4)).isHub], [true, false]);
    const legacy = F.table(S, graph);
    assert.deepStrictEqual([...legacy.hubIds], [F.HUB], "without hubIds the config list stays");
    assert.deepStrictEqual(buildSystemTable({ graph, stationCountOf: (id) => F.STATIONS.get(id) || 0, S,
      hubDistance: buildHubDistance(graph, S.hubSystemIds, S.maxHubJumps), hubIds: ids }).hubIds, legacy.hubIds,
    "hubIds without hubJumpsOf are ignored");

    const driver = loadDriver();
    if (!driver.ok) {
      skip("THR17 service boot", `no sqlite driver: ${driver.detail || driver.reason}`);
      return;
    }
    await F.withStore(driver, async (store) => {
      const hubs = fakeHubs();
      const m = makeService(store, { hubs: { fromRegistry: true, waitMs: 0 }, getHubs: () => hubs.facade });
      assert.strictEqual(await m.svc.boot(), "running");
      assert.deepStrictEqual(m.svc.getStatus().hubs, { source: "registry", hubs: 4, weighted: 3, weightTotal: 6000,
        rebuilds: 1 });
      assert.strictEqual(m.distanceCalls.n, 0, "no hub BFS with the registry");
      assert.strictEqual(fallbacks(m), 0);
      m.svc.stop();
    });
  });

  test("THR18 fallback: hubs not ready after waitMs, or off -> population.hubSystemIds, one counter and one log "
    + "line; a registry that gets ready during the wait is used; W410 and config defaults", async () => {
    const env = { EVEJS_DATA_ROOT: os.tmpdir() };
    const d = resolveConfig({ modDir: MOD_DIR, env });
    assert.ok(d.ok, d.errors.join(" | "));
    const H = d.config.population.hubs;
    assert.deepStrictEqual([H.fromRegistry, H.waitMs, H.primaryHubWeight, H.flowWeightPermille, H.flowRefIsk,
      H.weightsRefreshMs], [false, 60000, 4000, 2000, 5000000000, 600000]);
    assert.ok(!d.warnings.some((w) => w.includes("W410")));
    const on = resolveConfig({ modDir: MOD_DIR, env: { ...env, EVEJS_LNE_POPULATION_HUBS_FROM_REGISTRY: "1" } });
    assert.ok(on.ok && on.config.population.hubs.fromRegistry === true);
    assert.ok(on.warnings.some((w) => w.startsWith("population.hubs.fromRegistry without hubs.enabled")
      && w.includes("(W410)")), on.warnings.join(" | "));
    const both = resolveConfig({ modDir: MOD_DIR, env: { ...env, EVEJS_LNE_POPULATION_HUBS_FROM_REGISTRY: "1",
      EVEJS_LNE_HUBS_ENABLED: "1" } });
    assert.ok(!both.warnings.some((w) => w.includes("W410")));

    const driver = loadDriver();
    if (!driver.ok) {
      skip("THR18 service fallback", `no sqlite driver: ${driver.detail || driver.reason}`);
      return;
    }
    await F.withStore(driver, async (store) => {
      const hubs = fakeHubs({ ready: false });
      const now = makeService(store, { hubs: { fromRegistry: true, waitMs: 0 }, getHubs: () => hubs.facade });
      assert.strictEqual(await now.svc.boot(), "running");
      assert.deepStrictEqual(now.svc.getStatus().hubs, { source: "fallback", hubs: 0, weighted: 0, weightTotal: 0,
        rebuilds: 0 });
      assert.deepStrictEqual([fallbacks(now), now.distanceCalls.n, hubs.calls.listHubs], [1, 1, 0]);
      assert.strictEqual(now.lines.filter((l) => l.includes("hub registry not used")).length, 1);
      now.svc.runPass(T0 + 3600000);
      assert.strictEqual(fallbacks(now), 1, "no counter per pass");
      now.svc.stop();

      const off = fakeHubs({ ready: false, status: "off" });
      const t0 = manualTimers();
      const o = makeService(store, { hubs: { fromRegistry: true, waitMs: 60000 }, getHubs: () => off.facade,
        setTimer: t0.setTimer });
      assert.strictEqual(await o.svc.boot(), "running");
      assert.deepStrictEqual([o.svc.getStatus().hubs.source, t0.timers.length], ["fallback", 0], "hubs off: no wait");
      assert.ok(o.lines.some((l) => l.includes("hubs off")));
      o.svc.stop();

      const slow = fakeHubs({ ready: false });
      const t1 = manualTimers();
      const late = makeService(store, { hubs: { fromRegistry: true, waitMs: 3000 }, getHubs: () => slow.facade,
        setTimer: t1.setTimer });
      assert.strictEqual(await bootWithTimers(late, t1), "running");
      assert.deepStrictEqual([late.svc.getStatus().hubs.source, t1.timers.length, t1.timers[0].ms],
        ["fallback", 3, 1000], "three polls of 1 s, then the fallback");
      assert.ok(late.lines.some((l) => l.includes("not ready after 3000 ms")));
      late.svc.stop();

      const soon = fakeHubs({ ready: false });
      const t2 = manualTimers();
      const ready = makeService(store, { hubs: { fromRegistry: true, waitMs: 60000 }, getHubs: () => soon.facade,
        setTimer: t2.setTimer });
      let fired = 0;
      assert.strictEqual(await bootWithTimers(ready, t2, () => {
        fired += 1;
        if (fired === 1) soon.state.ready = true;
      }), "running");
      assert.deepStrictEqual([ready.svc.getStatus().hubs.source, t2.timers.length, fallbacks(ready)],
        ["registry", 2, 0]);
      ready.svc.stop();
    });
  });

  test("THR19 weighted hub pick: primary weight vs 1000 plus inflow bonus capped at flowRefIsk, cumulative pick on a "
    + "fixed seed matches the weights, refused candidates give 0; flag off never reads the hubs facade and keeps "
    + "every pilot step", async () => {
    const H = hubSettings({});
    const ids = [F.sid(3), F.sid(8), F.sid(11), F.sid(6)];
    const tiers = new Map([[F.sid(3), "PRIMARY"]]);
    const inflow = new Map([[F.sid(8), H.flowRefIsk * 3], [F.sid(11), H.flowRefIsk / 2]]);
    const w = buildHubWeights(ids, (id) => tiers.get(id) || null, (id) => inflow.get(id) || 0, H);
    const each = [4000, 1000 + 2000, 1000 + 1000, 1000];
    assert.deepStrictEqual([...w.ids], ids);
    assert.deepStrictEqual([...w.cum], each.map((_, i) => each.slice(0, i + 1).reduce((s, x) => s + x, 0)));
    assert.strictEqual(w.total, 10000);
    const table = F.table(F.settings({}));
    const rng = createRng(4242);
    const DRAWS = 20000;
    const counts = new Map(ids.map((id) => [id, 0]));
    for (let i = 0; i < DRAWS; i += 1) {
      const id = pickHub(table, rng, w, () => true);
      counts.set(id, counts.get(id) + 1);
    }
    ids.forEach((id, k) => {
      const share = counts.get(id) / DRAWS;
      assert.ok(Math.abs(share - each[k] / w.total) < 0.015, `hub ${id} share ${share}`);
    });
    assert.strictEqual(pickHub(table, createRng(1), w, () => false), 0, "a refused candidate falls back");
    assert.strictEqual(pickHub(table, createRng(1), null, () => true), 0, "no weights -> the equal pick");

    const driver = loadDriver();
    if (!driver.ok) {
      skip("THR19 flag off service", `no sqlite driver: ${driver.detail || driver.reason}`);
      return;
    }
    const run = async (getHubs) => F.withStore(driver, async (store) => {
      const m = makeService(store, getHubs ? { getHubs } : {});
      await m.svc.boot();
      for (let k = 1; k <= 12; k += 1) m.svc.runPass(T0 + k * 900000);
      const out = { views: views(m.svc), hubs: m.svc.getStatus().hubs };
      m.svc.stop();
      return out;
    });
    const thrower = throwingHubs();
    const plain = await run(null);
    const wired = await run(() => thrower.facade);
    assert.strictEqual(thrower.calls.any, 0, "flag off: the hubs facade is never called");
    assert.strictEqual(wired.hubs, undefined, "flag off: no hubs status block");
    assert.deepStrictEqual(wired.views, plain.views);
    assert.ok(plain.views.some((v) => v.seq > 0));
  });

  test("THR20 hub weights rebuild on the pass timer at most every weightsRefreshMs, one inflow read per hub and "
    + "none per pilot, and follow a new route inflow", async () => {
    const driver = loadDriver();
    if (!driver.ok) {
      skip("THR20 weights refresh", `no sqlite driver: ${driver.detail || driver.reason}`);
      return;
    }
    await F.withStore(driver, async (store) => {
      const hubs = fakeHubs();
      const m = makeService(store, { hubs: { fromRegistry: true, waitMs: 0, weightsRefreshMs: 600000 },
        getHubs: () => hubs.facade });
      await m.svc.boot();
      const hubOfBoot = hubs.calls.hubOf;
      assert.deepStrictEqual([m.svc.getStatus().hubs.rebuilds, hubs.calls.hubInflowIsk], [1, 3]);
      let events = 0;
      for (let k = 1; k <= 6; k += 1) events += m.svc.runPass(T0 + k * 60000).events;
      assert.ok(events > 0, "pilots stepped");
      assert.deepStrictEqual([m.svc.getStatus().hubs.rebuilds, hubs.calls.hubInflowIsk, hubs.calls.hubOf],
        [1, 3, hubOfBoot], "no rebuild before weightsRefreshMs and no read per pilot");
      hubs.state.inflow.set(F.sid(8), 5000000000);
      m.svc.runPass(T0 + 600000);
      assert.deepStrictEqual([m.svc.getStatus().hubs.rebuilds, hubs.calls.hubInflowIsk,
        m.svc.getStatus().hubs.weightTotal], [2, 6, 8000], "full inflow adds flowWeightPermille");
      m.svc.runPass(T0 + 900000);
      assert.strictEqual(m.svc.getStatus().hubs.rebuilds, 2);
      m.svc.stop();
    });
  });
};
