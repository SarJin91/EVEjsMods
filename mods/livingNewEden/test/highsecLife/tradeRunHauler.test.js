"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { createTradeRunPass } = require("../../lib/freeCorps/tradeRunPass");
const { REF_PRICE_MILLI } = require("../../lib/economy/data/mineralRefPrices");
const { bfs } = require("../../lib/strategy/ai/bfs");
const { createRng } = require("../../lib/util/rng");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const DEFAULTS = resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const T0 = Date.UTC(2026, 11, 19, 12, 0, 0);
const ROUTE = Object.freeze([30000001, 30000002, 30000003, 30000004]);
const OFF_ROUTE = 30000099;
const SELLER = 500001;
const BUYER = 500002;
const STEP_MS = 600000;
const TICK_MS = 10000;
const STOCK = 30000;
const HAULER_PROFILE = "ore_mining_badger_hauler";

const graph = Object.freeze({
  getNeighbors: (id) => {
    const i = ROUTE.indexOf(id);
    return i < 0 ? [] : [ROUTE[i - 1], ROUTE[i + 1]].filter((x) => x !== undefined);
  },
  getSystem: (id) => (ROUTE.includes(id) ? { systemId: id, secClass: "highsec" } : null),
  findRoute: (from, to) => {
    const a = ROUTE.indexOf(from);
    const b = ROUTE.indexOf(to);
    if (a < 0 || b < 0) return { ok: false, reason: "UNKNOWN_SYSTEM" };
    const route = a <= b ? ROUTE.slice(a, b + 1) : ROUTE.slice(b, a + 1).reverse();
    return { ok: true, route, jumps: route.length - 1 };
  },
});

function glueOf(liveEnabled, stationsReady = true) {
  const stations = { "st-sell": { stationId: "st-sell", systemId: ROUTE[0], factionId: SELLER },
    "st-buy": { stationId: "st-buy", systemId: ROUTE[3], factionId: BUYER } };
  const repository = {
    listStationsOfFaction: (_tx, f) => ({ ok: true,
      records: Object.values(stations).filter((s) => s.factionId === f) }),
    getStock: () => ({ ok: true, items: [{ itemKind: "mineral", itemKey: "type:34", quantity: STOCK }] }),
    getStation: (_tx, id) => ({ ok: true, record: stations[id] || null }),
  };
  const bought = [];
  const book = {
    countOpenInTx: () => ({ ok: true, count: bought.length }),
    buyInTx: (_tx, run) => {
      bought.push({ ...run, state: "BOUGHT" });
      return { ok: true, duplicate: false };
    },
    getByVentureInTx: (_tx, id) => ({ ok: true, run: bought.find((r) => r.ventureId === id) || null }),
    sellInTx: (_tx, run) => {
      if (!stationsReady) return { ok: false, reason: "STATIONS_NOT_READY", retry: true };
      run.state = "DELIVERED";
      return { ok: true, duplicate: false, state: "DELIVERED", earnedIsk: run.sellIskQuote };
    },
    listOrphansInTx: () => ({ ok: true, rows: [] }),
  };
  const market = { listShortages: () => ({ ok: true, rows: [{ factionId: BUYER, itemKey: "type:34", status: "CRITICAL",
    stock: 0, usePerDay: 100 }] }),
  listSurpluses: () => ({ ok: true, rows: [{ factionId: SELLER, itemKey: "type:34", status: "SURPLUS", stock: STOCK,
    usePerDay: 10 }] }) };
  const glue = createTradeRunPass({ book, bfs, getStations: () => ({ getMode: () => "ready", repository }),
    getMaterials: () => market, ventures: { jumpsPerStep: 1, stepMs: STEP_MS },
    settings: { maxJumps: 15, marginPermille: 150, premiumMaxPermille: 300, cargoUnitsPerPilot: 10000,
      surplusDays: 14, prices: REF_PRICE_MILLI, startEnabled: true, liveEnabled, maxOpen: 4, maxStartsPerPass: 1,
      lossRiskScalePermille: 1000, maxStations: 4, maxBfsSystems: 5000, memoMax: 8, sweepPerPass: 8 } });
  const venture = { venture_id: "fcv:1:1", seq: 1, kind: "HAUL", crew: 2, home_system_id: ROUTE[0], work_steps: 2,
    sec_band: "highsec", state: "TRAVEL" };
  const pass = (now) => glue.begin({}, { now, graph, tally: () => {}, logs: [] });
  const started = pass(T0).start({ corp_id: 1, archetype: "hauler", home_system_id: ROUTE[0], seed: 99,
    name: "Ore Road Haulers" }, { isk: 500000 }, venture);
  assert.ok(started && bought.length === 1, JSON.stringify(started));
  return { glue, run: bought[0], venture, pass, row: started.row };
}

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });

function trafficOf({ observed, start, tradeRuns = null, wanted = 0 }) {
  const clock = { t: start, now() { return clock.t; } };
  const seeded = createRng(20261219).nextFloat;
  const rngCalls = { n: 0 };
  const rng = () => {
    rngCalls.n += 1;
    return seeded();
  };
  const spawns = [];
  const fills = [];
  const alive = new Set();
  let next = 7000;
  const scene = {
    readNodes: () => ({ ok: true, gates: [node(50001, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
      belts: [] }),
    readPlayers: () => ({ ok: true, ships: [{ characterId: 1 }] }),
    spawnCivilian: (systemId, spec) => {
      next += 1;
      alive.add(next);
      spawns.push({ systemId, entityId: next, profileId: spec.profileId, slimName: spec.slimName || null });
      return { ok: true, entityId: next };
    },
    warpTo: () => ({ ok: true, warped: true }),
    readShips: (_id, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((e) => alive.has(e)).map((e) => ({ entityId: e, position: { x: 0, y: 0, z: 0 }, inWarp: false })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (_id, ids) => {
      for (const e of ids) alive.delete(e);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listTrafficIds: () => ({ ok: true, ids: [...alive].sort((a, b) => a - b) }),
    dockPointOf: () => ({ ok: false, reason: "NO_DOCK" }),
    fillCargo: (systemId, entityId, spec) => {
      fills.push({ systemId, entityId, spec });
      const units = Math.min(spec.maxUnits || Number.MAX_SAFE_INTEGER, Math.floor(spec.maxM3 / 0.01));
      return { ok: true, typeId: spec.typeId, units, addedUnits: units, addedIsk: 1000, scanned: true };
    },
  };
  const base = DEFAULTS.highsecLife.traffic;
  const t = trafficSettingsOf({ highsecLife: { civilianHullsEnabled: true, traffic: { ...base, cargoEnabled: true,
    namesEnabled: true, spawnIntervalMs: TICK_MS, maxShipsPerSystem: 30, civiliansPerShip: 1, pairCivilians: 1, minCivilians: 1,
    undockEnabled: false, gateIdleEnabled: false, explorerEnabled: false, minerEnabled: false,
    ratterEnabled: false } } });
  assert.ok(t.ok, JSON.stringify(t));
  const presence = { observedSystems: () => observed, getSystemPresence: () => ({ space: 1 }) };
  const made = createTraffic({ settings: t.settings, scene, clock, rng, getPresence: () => presence,
    describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => wanted,
    profilesByRole: { HAULER: [{ profileId: HAULER_PROFILE, weight: 1 }] },
    getGovernor: () => ({ admits: () => true }), ...(tradeRuns ? { tradeRuns } : {}) });
  assert.ok(made.ok, JSON.stringify(made));
  const tick = () => {
    made.traffic.tick();
    clock.t += TICK_MS;
  };
  return { traffic: made.traffic, tick, spawns, fills, alive, rngCalls };
}

function liveDep(glue, lost) {
  return { maxLivePerSystem: DEFAULTS.materials.runs.maxLivePerSystem,
    runsIn: (id, at) => ({ ok: true, runs: glue.runsIn(id, at) }),
    onLost: (spec) => {
      lost.push(spec);
      return { ok: true, duplicate: lost.length > 1 };
    } };
}

module.exports = ({ test }) => {
  test("observed system on a run route: traffic spawns a run hauler with the run goods, its kill reports the loss",
    () => {
      const g = glueOf(true);
      const span = g.row.travel_steps * STEP_MS;
      const at = T0 + Math.floor(span / ROUTE.length) + 1;
      assert.deepStrictEqual(g.glue.runsIn(ROUTE[1], at).map((r) => [r.runId, r.typeId, r.quantity]),
        [[g.run.runId, 34, g.run.quantity]]);
      assert.deepStrictEqual(g.glue.runsIn(ROUTE[3], at), [], "the run is not in a later system yet");
      const lost = [];
      const tr = trafficOf({ observed: [ROUTE[1]], start: at, tradeRuns: liveDep(g.glue, lost) });
      tr.tick();
      tr.tick();
      assert.strictEqual(tr.spawns.length, 1);
      assert.deepStrictEqual([tr.spawns[0].systemId, tr.spawns[0].profileId, tr.spawns[0].slimName],
        [ROUTE[1], HAULER_PROFILE, "Ore Road Haulers"]);
      assert.strictEqual(tr.fills.length, 1);
      assert.deepStrictEqual([tr.fills[0].spec.typeId, tr.fills[0].spec.maxUnits], [34, g.run.quantity]);
      assert.ok(tr.fills[0].spec.maxIsk <= DEFAULTS.highsecLife.traffic.cargoMaxIskPerShip, "inside the cargo budget");
      const c1 = tr.traffic.status().counters;
      assert.deepStrictEqual([c1.tradeRunHaulers, c1.tradeRunCargo], [1, 1]);
      tr.tick();
      assert.strictEqual(tr.spawns.length, 1, "one hauler per run and system");
      tr.alive.delete(tr.spawns[0].entityId);
      tr.tick();
      tr.tick();
      assert.deepStrictEqual(lost.map((l) => [l.runId, l.ventureId]), [[g.run.runId, g.run.ventureId]]);
      assert.strictEqual(tr.traffic.status().counters.tradeRunHaulerLost, 1);
      assert.strictEqual(tr.spawns.length, 1, "a killed run hauler does not come back");
      tr.traffic.stop();
    });

  test("unobserved systems: no run hauler, the run still closes at its deadline", () => {
    const g = glueOf(true);
    const lost = [];
    const tr = trafficOf({ observed: [OFF_ROUTE], start: T0 + 1, tradeRuns: liveDep(g.glue, lost), wanted: 2 });
    for (let i = 0; i < 3; i += 1) tr.tick();
    assert.strictEqual(tr.traffic.status().counters.tradeRunHaulers, 0);
    assert.ok(tr.fills.every((f) => f.spec.maxUnits === undefined), "plain traffic cargo only");
    assert.deepStrictEqual(lost, []);
    const end = T0 + g.row.travel_steps * STEP_MS;
    const closed = g.pass(end).close({ ...g.venture, kind: "HAUL" }, "DONE");
    assert.deepStrictEqual([closed.state, closed.earnedIsk], ["DELIVERED", g.run.sellIskQuote]);
    for (const id of ROUTE) assert.deepStrictEqual(g.glue.runsIn(id, T0 + 1), [], "a closed run leaves the index");
    tr.traffic.stop();
  });

  test("run close deferred while stations are not ready: the run leaves the live index, no hauler shows it", () => {
    const g = glueOf(true, false);
    const at = T0 + Math.floor((g.row.travel_steps * STEP_MS) / ROUTE.length) + 1;
    assert.strictEqual(g.glue.runsIn(ROUTE[1], at).length, 1);
    const closed = g.pass(at).close({ ...g.venture, kind: "HAUL" }, "DONE");
    assert.deepStrictEqual([closed.state, closed.deferred], ["BOUGHT", true]);
    for (const id of ROUTE) assert.deepStrictEqual(g.glue.runsIn(id, at), [], "a deferred run is not live");
  });

  test("liveEnabled off: traffic spawns, cargo and rng draws are identical to traffic without runs", () => {
    assert.deepStrictEqual([DEFAULTS.materials.runs.liveEnabled, DEFAULTS.materials.runs.maxLivePerSystem],
      [false, 2]);
    const g = glueOf(false);
    assert.deepStrictEqual(g.glue.runsIn(ROUTE[0], T0 + 1), []);
    const plain = trafficOf({ observed: [ROUTE[0]], start: T0 + 1, wanted: 3 });
    const off = trafficOf({ observed: [ROUTE[0]], start: T0 + 1, wanted: 3, tradeRuns: liveDep(g.glue, []) });
    for (let i = 0; i < 4; i += 1) {
      plain.tick();
      off.tick();
    }
    assert.ok(plain.spawns.length > 0);
    assert.deepStrictEqual(off.spawns, plain.spawns);
    assert.deepStrictEqual(off.fills, plain.fills);
    assert.strictEqual(off.rngCalls.n, plain.rngCalls.n);
    plain.traffic.stop();
    off.traffic.stop();
  });
};
