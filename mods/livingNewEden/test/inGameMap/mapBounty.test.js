"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { createMapWindow } = require("../../lib/inGameMap/window/service");
const { bountyCountsOf, mergeBountyMarks } = require("../../lib/inGameMap/window/bountyMarks");
const { jumpsFrom, wantedRowWire } = require("../../lib/inGameMap/window/wanted");
const { indexStatic } = require("../../lib/inGameMap/window/builder");
const { sightingsOf } = require("../../lib/bounty/view");
const { createBountyService } = require("../../lib/bounty/service");
const { BOUNTY_METHODS, createUnavailableBounty } = require("../../lib/bounty");
const R = require("../../lib/bounty/repository");
const { LEVELS } = require("../../lib/bounty/data/levels");
const { buildSnapshot } = require("../../lib/jobBoard/readModel");
const { toWireV1 } = require("../../lib/jobBoard/wire");
const { loadDriver, withStore } = require("../notices/storeHelper");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const COMPOSE = path.resolve(MOD_DIR, "..", "..", "compose.yaml");
const T0 = 1760000000000;
const MIN = 60000;
const CHAR = 90000001;
const CHAR2 = 90000002;
const R1 = 10000001;
const R2 = 10000002;
const MAP_ON = { EVEJS_LNE_INGAME_MAP_ENABLED: "1", EVEJS_LNE_INGAME_MAP_WINDOW_ENABLED: "1" };
const BOUNTY_ON = { ...MAP_ON, EVEJS_LNE_INGAME_MAP_WINDOW_BOUNTY_ENABLED: "1" };
const KEYS = [
  ["windowBountyEnabled", "WINDOW_BOUNTY_ENABLED", false, "1", true],
  ["windowBountyTopRows", "WINDOW_BOUNTY_TOP_ROWS", 20, "7", 7],
  ["windowBountyNearJumps", "WINDOW_BOUNTY_NEAR_JUMPS", 8, "3", 3],
  ["windowBountyMaxMarkers", "WINDOW_BOUNTY_MAX_MARKERS", 60, "9", 9],
  ["windowBountyAreaMaxSystems", "WINDOW_BOUNTY_AREA_MAX_SYSTEMS", 30, "5", 5],
  ["windowBountyRefreshMs", "WINDOW_BOUNTY_REFRESH_MS", 30000, "60000", 60000],
];

function resolve(env) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.config;
}

function deepFreeze(v) {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

const STATIC = { available: true, key: "g1",
  systems: { count: 8, id: [30000001, 30000002, 30000003, 30000004, 30000005, 30000006, 30000007, 30000008],
    x: [0, 10, 20, 30, 60, 70, 80, 90], y: [0, 5, 0, 5, 0, 5, 0, 5], sec: [5, 4, 3, 2, -1, -2, -3, -4],
    cls: [0, 1, 1, 1, 2, 2, 2, 2], region: [0, 0, 0, 0, 1, 1, 1, 1], name: ["A", "B", "C", "D", "E", "F", "G", "H"] },
  regions: [[R1, "The Forge"], [R2, "Lonetrek"]], edges: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7] };

function fakeViews() {
  const defs = new Map();
  const add = (id, data, key) => defs.set(id, { data, key });
  add("galaxy-static", STATIC, "g1");
  add("galaxy-state", { available: true, key: "s1", systems: [[30000001, 500001, "STABLE", []]], names: [],
    bastions: [] }, "s1");
  add("layer-fleets", { available: true, items: [[[30000001, 30000002, 30000003], 0, 0.5, "5", [], 500001]] }, "f1");
  add("layer-battles-open", { available: true, items: [[30000006, 0, "b", ["x", "y"], null]] }, "b1");
  add("layer-events", { available: true, items: [] }, "e1");
  add("layer-invasions", { available: true, items: [[30000003, 0, "i", ["z"], null]] }, "i1");
  return { getView: (id) => {
    const d = defs.get(id);
    return d ? { cacheKey: () => d.key, getData: () => d.data } : null;
  } };
}

const SIGHTINGS = [
  { blur: "system", systemIds: [30000002], regionId: R1 },
  { blur: "constellation", systemIds: [30000004, 30000005, 30000008], regionId: R1 },
  { blur: "region", systemIds: [], regionId: R1 },
  { blur: "region", systemIds: [], regionId: R2 },
];

function fakeBounty(rows, tab) {
  const calls = { map: 0, tab: [] };
  return { calls, listMapSightings: () => {
    calls.map += 1;
    return { ok: true, rows };
  }, listWantedTab: (q) => {
    calls.tab.push(q);
    return tab(q);
  } };
}

function rig(cfg, bounty) {
  const now = { t: 6000000 };
  const counts = {};
  const adapter = { handlers: null, registerMapClientService(world, spec) {
    adapter.handlers = spec.handlers;
    return { ok: true, unregister() {} };
  }, boardHookState: () => ({ status: "ABSENT" }), publishClientPart: () => ({ ok: false, reason: "BAD_PART" }),
  sendMapNotification: () => ({ ok: false, reason: "NO_SESSION" }) };
  const ctx = { views: fakeViews() };
  if (bounty) ctx.bounty = bounty;
  const w = createMapWindow({ config: cfg, ctx, adapter, world: {}, clock: { now: () => now.t },
    telemetry: { count: (name, n) => {
      counts[name] = (counts[name] || 0) + n;
    }, observe: () => {} }, log: () => {}, nowMs: () => 0 });
  assert.strictEqual(w.ok, true, JSON.stringify(w));
  const call = (characterId, args) => adapter.handlers.GetMap({ characterId, systemId: 30000001, corporationId: 0,
    args, badArgs: false });
  const wanted = (characterId, args) => adapter.handlers.GetWanted({ characterId, systemId: 30000001,
    corporationId: 0, args, badArgs: false });
  return { now, counts, call, wanted, ctx };
}

function boardGraph() {
  return {
    getSystem: (id) => (Number.isInteger(id) && id >= 1 && id <= 400 ? { id, name: `Sys-${id}`,
      constellationId: 20000000 + Math.ceil(id / 10), regionId: 10000000 + Math.ceil(id / 100) } : null),
    getConstellationName: (c) => `Con-${c - 20000000}`,
    getRegionName: (r) => `Reg-${r - 10000000}`,
    getNeighbors: () => [],
    getSystemsInConstellation: (c) => {
      const first = (c - 20000000 - 1) * 10 + 1;
      return Array.from({ length: 10 }, (_v, i) => first + 9 - i);
    },
  };
}

function target(i, over = {}) {
  return { wantedId: `bnt:${i}:1`, characterId: 90000000 + i, level: 1, smuggler: 0, traceSystemId: 2,
    traceAt: T0 - 120 * MIN, rewardIsk: 1000 * i, ...over };
}

module.exports = ({ test, skip }) => {
  test("BM1 sightingsOf: blur per level, delayed / nickless rows skipped, areaMax cut, reward order", () => {
    const rows = [
      target(1, { level: 1, traceSystemId: 2 }),
      target(2, { level: 3, traceSystemId: 12 }),
      target(3, { level: 5, traceSystemId: 150 }),
      target(4, { level: 1, traceAt: T0 - MIN }),
      target(5, { level: 2, traceSystemId: 7 }),
    ];
    const o = { now: T0, levels: LEVELS, graph: boardGraph(), areaMax: 3,
      nickOf: (t) => (t.characterId === 90000005 ? null : `Nick ${t.characterId}`) };
    const got = sightingsOf(rows, o);
    assert.deepStrictEqual(got.map((r) => [r.blur, r.regionId]),
      [["region", 10000002], ["constellation", 10000001], ["system", 10000001]]);
    assert.deepStrictEqual([got[0].systemIds, got[2].systemIds], [[], [2]]);
    const area = got[1].systemIds;
    assert.ok(area.length === 3 && area.includes(12) && area.every((id, i) => id === area[0] + i && id >= 11),
      JSON.stringify(area));
    const deep = sightingsOf([target(2, { level: 3, traceSystemId: 19 })], o);
    assert.ok(deep[0].systemIds.length === 3 && deep[0].systemIds.includes(19), JSON.stringify(deep));
    const spots = new Set();
    for (let i = 1; i <= 12; i += 1) {
      const s = sightingsOf([target(i, { level: 3, traceSystemId: 15 })], { ...o, nickOf: () => "N" });
      assert.ok(s[0].systemIds.includes(15), JSON.stringify(s));
      spots.add(s[0].systemIds.indexOf(15));
    }
    assert.ok(spots.size > 1, `trace always at index ${[...spots]}`);
    const l3 = [target(2, { level: 3, traceSystemId: 12 })];
    for (const graph of [null, { ...boardGraph(), getSystemsInConstellation: () => [] },
      { ...boardGraph(), getSystem: () => null }, { ...boardGraph(), getSystemsInConstellation: () => [11, 13] },
      { ...boardGraph(), getSystemsInConstellation: () => {
        throw new Error("boom");
      } }]) {
      assert.deepStrictEqual(sightingsOf(l3, { ...o, graph }), []);
    }
    assert.deepStrictEqual(sightingsOf([], o), []);
    assert.deepStrictEqual(BOUNTY_METHODS.filter((m) => m.startsWith("list")),
      ["listBoardRows", "listMapSightings", "listWantedTab"]);
    const stub = createUnavailableBounty("BOUNTY_UNAVAILABLE");
    assert.deepStrictEqual([stub.listMapSightings({}), stub.listWantedTab({})],
      [{ ok: false, reason: "NOT_READY" }, { ok: false, reason: "NOT_READY" }]);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("BM1b bounty listWantedTab / listMapSightings on a store", `better-sqlite3 unavailable (${driver.detail})`);
  } else {
    test("BM1b listWantedTab past boardTopRows with characterId/seenAt/regionId, no transaction; board wire unchanged",
      () => {
        withStore(driver, (opened) => {
          const seeded = opened.store.transaction("bm1.seed", (tx) => {
            for (let slot = 1; slot <= 8; slot += 1) {
              const made = R.createInTx(tx, { slot, cycle: 1, factionId: 500010, characterId: 100 + slot, level: 1,
                archetype: "BRAWLER", smuggler: 0, systemId: 5, nextMoveAt: T0 + 3600000, expiresAt: T0 + 86400000,
                rewardIsk: 3000000 * slot, seed: slot }, T0 - 3600000);
              assert.ok(made.ok, JSON.stringify(made));
              const moved = R.moveInTx(tx, made.target, 6, T0 + 3600000, T0 - 30 * MIN);
              assert.ok(moved.ok, JSON.stringify(moved));
            }
            return { ok: true };
          });
          assert.ok(seeded.ok, JSON.stringify(seeded));
          const spy = [];
          const store = { transaction(name, fn) {
            spy.push(name);
            return opened.store.transaction(name, fn);
          } };
          const vc = { getOwnerIdentity: () => ({ ok: false, reason: "NOT_LINKED" }),
            countOwnerCharacters: () => ({ ok: true, ready: true, total: 8 }),
            ensureOwnerIdentity: () => ({ ok: true, queued: true }) };
          const base = resolve({ EVEJS_DATA_ROOT: os.tmpdir() }).bountyHunters;
          const P = { ...base, enabled: true, boardEnabled: false, boardTopRows: 5, maxGangs: 4, gangMembers: 2,
            maxActive: 8 };
          const svc = createBountyService({ store, worldSeed: 7, settings: P, factionIds: [500010], levels: LEVELS,
            getGraph: () => boardGraph(), getVirtualCorps: () => vc,
            homeStationOf: () => ({ stationId: 60000001, corporationId: 1000127, systemId: 1 }),
            bloodlinesOf: () => [1], ownerCharacterBudget: 64,
            systemFactionsOf: (ids) => ({ ok: true, entries: ids.map((systemId) => ({ systemId, factionId: 500010 })) }),
            characterNameOf: (id) => `Nick ${id}` });
          assert.deepStrictEqual(svc.listWantedTab({ now: T0, distances: null, topRows: 20 }),
            { ok: false, reason: "NOT_READY" });
          assert.strictEqual(svc.boot(T0).ok, true);
          const before = spy.length;
          const tab = svc.listWantedTab({ now: T0, distances: null, topRows: 20 });
          assert.strictEqual(tab.ok, true, JSON.stringify(tab));
          assert.strictEqual(tab.top.length, 8, "more than boardTopRows, and boardEnabled is not checked");
          assert.deepStrictEqual(tab.top[0], { wantedId: "bnt:8:1", nick: "Nick 108", level: 1, rewardIsk: 24000000, smuggler: false,
            characterId: 108, seen: { kind: "system", name: "Sys-5" }, ageS: 1800, jumps: null, systemId: 5,
            seenAt: T0 - 30 * MIN, regionId: 10000001 });
          assert.strictEqual(svc.listWantedTab({ now: T0, distances: null, topRows: 2 }).top.length, 2,
            "a new keep rebuilds the cache");
          const near = svc.listWantedTab({ now: T0, distances: new Map([[5, 1]]), topRows: 20 });
          assert.deepStrictEqual([near.near.length, near.near[0].jumps, near.top.length], [6, 1, 2]);
          const map = svc.listMapSightings({ now: T0, areaMax: 30 });
          assert.deepStrictEqual([map.ok, map.rows.length, map.rows[0]], [true, 8,
            { blur: "system", systemIds: [5], regionId: 10000001 }]);
          assert.deepStrictEqual(spy.slice(before), [], "RAM only");

          const board = createBountyService({ store, worldSeed: 7, settings: { ...P, boardEnabled: true },
            factionIds: [500010], levels: LEVELS, getGraph: () => boardGraph(), getVirtualCorps: () => vc,
            homeStationOf: () => ({ stationId: 60000001, corporationId: 1000127, systemId: 1 }),
            bloodlinesOf: () => [1], ownerCharacterBudget: 64,
            systemFactionsOf: (ids) => ({ ok: true, entries: ids.map((systemId) => ({ systemId, factionId: 500010 })) }),
            characterNameOf: (id) => `Nick ${id}` });
          assert.strictEqual(board.boot(T0).ok, true);
          const rows = board.listBoardRows({ now: T0, distances: null });
          assert.strictEqual(rows.top.length, 5);
          const wire = toWireV1(buildSnapshot({ now: T0, viewer: { characterId: 1, systemId: 5 },
            jobs: { ok: true, jobs: [] }, wars: { ok: true, rows: [] }, jumpsOf: () => null,
            names: { system: () => "Home" }, limits: { maxJobRows: 5, maxWarRows: 5 }, wanted: rows }), { pollMs: 0 });
          assert.deepStrictEqual(Object.keys(wire.wanted.t[0]), ["nick", "lv", "rw", "sm", "seen", "kind", "age", "j",
            "sid"]);
          svc.stop();
          board.stop();
          assert.deepStrictEqual(svc.listMapSightings({ now: T0, areaMax: 30 }), { ok: false, reason: "NOT_READY" });
        });
      });
  }

  test("BM2 bountyCountsOf + mergeBountyMarks: kinds 7/8 per scope, bz, reserve cut, mkl, no mutation", () => {
    const nodeOf = (sid) => ({ 30000002: 1, 30000004: 3, 30000005: 4 })[sid] ?? -1;
    const region = bountyCountsOf(SIGHTINGS, { scope: "region", id: R1, ids: [30000001, 30000002, 30000003,
      30000004, 30000005], nodeOf });
    assert.deepStrictEqual([[...region.counts], region.bz], [[["7:1", 1], ["8:3", 1], ["8:4", 1]], 1],
      "the outer node 4 is marked too");
    const galaxyNode = (sid) => (sid >= 30000005 ? 1 : 0);
    const galaxy = bountyCountsOf(SIGHTINGS, { scope: "galaxy", id: 0, ids: [R1, R2], nodeOf: galaxyNode });
    assert.deepStrictEqual([[...galaxy.counts], galaxy.bz], [[["7:0", 1], ["8:0", 2], ["8:1", 1]], 0]);

    const view = deepFreeze({ static: { ids: [] }, state: { own: [], mk: [[1, 0, 1], [4, 2, 1], [6, 1, 3]],
      mkl: [[1, "fleets", 1, 2, 3], [4, "invasion", 1, 2, 3], [6, "sighting", 1, 2, 3]] }, trunc: { sys: 0, mk: 1 } });
    const m = mergeBountyMarks(view, region, { maxMarkers: 3, bountyMaxMarkers: 2 });
    assert.deepStrictEqual(m.state.mk, [[1, 0, 1], [7, 1, 1], [8, 3, 1]]);
    assert.deepStrictEqual([m.truncMk, m.bz, m.state.bz], [1 + 2 + 1, 1, 1]);
    assert.deepStrictEqual(m.state.mkl, [[1, "fleets", 1, 2, 3], [7, "wanted", 0xff, 0x50, 0x30],
      [8, "wanted area", 0xff, 0xa0, 0x90]]);
    assert.deepStrictEqual(view.state.mk.length, 3);
    const none = mergeBountyMarks(view, { counts: new Map(), bz: 0 }, { maxMarkers: 200, bountyMaxMarkers: 60 });
    assert.deepStrictEqual([none.state === view.state, none.added, none.bz], [true, [], 0]);
    const bzOnly = mergeBountyMarks(view, { counts: new Map(), bz: 2 }, { maxMarkers: 200, bountyMaxMarkers: 60 });
    assert.deepStrictEqual([bzOnly.state.mk, bzOnly.state.bz, bzOnly.added], [view.state.mk, 2, []]);
  });

  test("BM3 GetMap layer: off = identical with args[5]; on: mask 0 identical, mask 1 = 7/8 + bz, BAD_ARGS, memo", () => {
    const off = resolve(MAP_ON);
    const offBounty = fakeBounty(SIGHTINGS, () => ({ ok: false, reason: "X" }));
    const a = rig(off, offBounty);
    const plain = a.call(CHAR, [1, "region", R1, "", ""]);
    const withMask = a.call(CHAR2, [1, "region", R1, "", "", 1]);
    assert.deepStrictEqual(withMask, plain);
    assert.ok(!("bounty" in plain.ui));
    assert.deepStrictEqual([offBounty.calls.map, offBounty.calls.tab.length], [0, 0]);
    const w = a.wanted(CHAR, [1, ""]);
    assert.deepStrictEqual([w, offBounty.calls.tab.length], [{ v: 1, ok: false, reason: "DISABLED" }, 0]);

    const on = resolve(BOUNTY_ON);
    const bounty = fakeBounty(SIGHTINGS, () => ({ ok: false, reason: "X" }));
    const r = rig(on, bounty);
    const zero = r.call(CHAR, [1, "region", R1, "", "", 0]);
    const none = r.call(CHAR2, [1, "region", R1, "", ""]);
    assert.deepStrictEqual(zero, none);
    assert.strictEqual(bounty.calls.map, 0);
    assert.deepStrictEqual(zero.ui, { ...plain.ui, bounty: 1 });
    assert.deepStrictEqual({ ...zero, ui: plain.ui }, plain, "only ui differs from the answer with the flag off");
    r.now.t += on.inGameMap.windowMinIntervalMs;
    const layer = r.call(CHAR, [1, "region", R1, "", "", 1]);
    assert.deepStrictEqual(layer.state.mk, [[1, 1, 1], [4, 2, 1], [7, 1, 1], [8, 3, 1], [8, 4, 1]]);
    assert.deepStrictEqual(layer.state.mkl.slice(-2).map((row) => row[0]), [7, 8]);
    assert.strictEqual(layer.state.bz, 1);
    assert.notStrictEqual(layer.st, zero.st);
    assert.strictEqual(layer.sk, zero.sk);
    const again = r.call(CHAR2, [1, "region", R1, "", "", 1]);
    assert.strictEqual(again.st, layer.st);
    assert.strictEqual(bounty.calls.map, 1, "one listMapSightings per bucket");
    r.now.t += on.inGameMap.windowMinIntervalMs;
    const after = r.call(CHAR2, [1, "region", R1, "", ""]);
    assert.deepStrictEqual([after.st, after.state.mk, "bz" in after.state], [zero.st, zero.state.mk, false],
      "the shared cache entry is not mutated");
    const g = r.call(CHAR, [1, "galaxy", 0, "", "", 1]);
    assert.deepStrictEqual(g.state.mk.filter((x) => x[0] >= 7), [[7, 0, 1], [8, 0, 2], [8, 1, 1]]);
    assert.ok(!("bz" in g.state));
    for (const bad of [-1, "1", 1.5]) {
      assert.deepStrictEqual(r.call(CHAR, [1, "region", R1, "", "", bad]), { v: 1, ok: false, reason: "BAD_ARGS" });
    }
    assert.strictEqual(r.counts["inGameMap.window.mapBountyMerged"], 3);

    const refused = fakeBounty(SIGHTINGS, () => ({ ok: false, reason: "X" }));
    refused.listMapSightings = () => {
      refused.calls.map += 1;
      return { ok: false, reason: "NOT_READY" };
    };
    const q = rig(on, refused);
    const base = q.call(CHAR, [1, "region", R1, "", ""]);
    assert.deepStrictEqual(q.call(CHAR2, [1, "region", R1, "", "", 1]), base);
    q.call(90000003, [1, "region", R1, "", "", 1]);
    assert.deepStrictEqual([refused.calls.map, q.counts["inGameMap.window.mapBountyRefused"]], [1, 1]);
  });

  test("BM4 GetWanted: row shape, ts not age, known k, own limiter, DISABLED without reads, near from the BFS", () => {
    const index = indexStatic(STATIC);
    const d = jumpsFrom(index, 0, 8);
    assert.deepStrictEqual([d.get(30000001), d.get(30000004), d.get(30000008), d.size], [0, 3, 7, 8]);
    assert.strictEqual(jumpsFrom(index, 0, 2).has(30000004), false);

    const row = (nick, systemId, over = {}) => ({ nick, level: 2, rewardIsk: 3000000, smuggler: false,
      characterId: 3019001, seen: { kind: "system", name: "Jita" }, ageS: 600, jumps: null, systemId,
      seenAt: T0 - 10 * MIN, regionId: R1, ...over });
    const tab = (q) => {
      const near = [row("Near One", 30000004)].filter((x) => q.distances && q.distances.has(x.systemId))
        .map((x) => ({ ...x, jumps: q.distances.get(x.systemId) }));
      return { ok: true, summary: { total: 3, byLevel: [0, 3, 0, 0, 0, 0] }, near,
        top: [row("Top One", 30000099), row("", 1), row("No Seen", 1, { seen: null, seenAt: undefined,
          systemId: undefined, regionId: undefined, characterId: 0 })], more: 0 };
    };
    const cfg = resolve(BOUNTY_ON);
    const bounty = fakeBounty([], tab);
    const r = rig(cfg, bounty);
    const first = r.wanted(CHAR, [1, ""]);
    assert.strictEqual(first.ok, true, JSON.stringify(first));
    assert.deepStrictEqual(Object.keys(first), ["v", "ok", "k", "at", "ui", "s", "n", "t", "m"]);
    assert.deepStrictEqual([first.ui, first.s, first.m], [{ pollMs: cfg.inGameMap.windowPollMs }, [3, 0, 3, 0, 0, 0,
      0], 0]);
    assert.deepStrictEqual(first.n, [{ nick: "Near One", lv: 2, rw: "3.0M ISK", sm: false, seen: "Jita",
      kind: "system", ts: Math.floor((T0 - 10 * MIN) / 1000), j: 3, sid: 30000004, rid: R1, cid: 3019001 }]);
    assert.deepStrictEqual(first.t.map((x) => x.nick), ["Top One", "No Seen"], "a row without a nick is dropped");
    assert.deepStrictEqual(first.t[1], { nick: "No Seen", lv: 2, rw: "3.0M ISK", sm: false, seen: "", kind: "",
      ts: -1, j: -1, sid: -1, rid: -1, cid: -1 });
    assert.strictEqual(bounty.calls.tab[0].topRows, cfg.inGameMap.windowBountyTopRows);

    const limited = r.wanted(CHAR, [1, first.k]);
    assert.strictEqual(limited.reason, "RATE_LIMIT");
    assert.ok(Number.isSafeInteger(limited.retryMs) && limited.retryMs > 0, JSON.stringify(limited));
    assert.strictEqual(r.call(CHAR, [1, "region", R1, "", ""]).ok, true, "GetMap has its own limiter");

    r.now.t += cfg.inGameMap.windowMinIntervalMs;
    const same = r.wanted(CHAR, [1, first.k]);
    assert.deepStrictEqual(Object.keys(same), ["v", "ok", "k", "at", "ui"]);
    assert.strictEqual(same.k, first.k, "a later now with the same rows keeps the key");
    assert.notStrictEqual(same.at, first.at);
    assert.deepStrictEqual([r.counts["inGameMap.window.wantedReads"], r.counts["inGameMap.window.wantedUnchanged"]],
      [2, 1]);
    assert.strictEqual(r.wanted(CHAR2, [1, 5]).reason, "BAD_ARGS");
    assert.strictEqual(r.wanted(0, [1, ""]).reason, "NO_CHARACTER");
    assert.strictEqual(wantedRowWire({ nick: "x", level: 9 }), null);

    const nf = rig(cfg, { listMapSightings: () => ({ ok: true, rows: [] }) });
    assert.deepStrictEqual(nf.wanted(CHAR, [1, ""]), { v: 1, ok: false, reason: "DISABLED" });
    const failing = rig(cfg, fakeBounty([], () => ({ ok: false, reason: "TAB_FAILED" })));
    assert.deepStrictEqual(failing.wanted(CHAR, [1, ""]), { v: 1, ok: false, reason: "TAB_FAILED" });
    assert.strictEqual(failing.counts["inGameMap.window.wantedRefused"], 1);
    const busy = rig(cfg, bounty);
    busy.ctx.governor = { admits: () => false };
    assert.strictEqual(busy.wanted(CHAR, [1, ""]).reason, "BUSY");
  });

  test("BM5 config: six bounty keys with defaults and env, each env in compose.yaml", () => {
    const def = resolve({}).inGameMap;
    const env = Object.fromEntries(KEYS.map(([, suffix, , raw]) => [`EVEJS_LNE_INGAME_MAP_${suffix}`, raw]));
    const set = resolve(env).inGameMap;
    const compose = fs.readFileSync(COMPOSE, "utf8");
    for (const [key, suffix, dflt, , value] of KEYS) {
      assert.strictEqual(def[key], dflt, key);
      assert.strictEqual(set[key], value, key);
      const name = `EVEJS_LNE_INGAME_MAP_${suffix}`;
      const tail = key === "windowBountyEnabled" ? ":-0}" : ":-}";
      assert.ok(compose.includes(`${name}: \${${name}${tail}`), name);
    }
  });
};
