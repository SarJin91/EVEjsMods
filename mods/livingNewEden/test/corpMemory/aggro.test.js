"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { startCorpMemoryAggro, createUnavailableCorpMemoryAggro } = require("../../lib/corpMemory");
const { CORP_MEMORY_AGGRO_METHODS } = require("../../lib/corpMemory/aggro");
const liveProfiles = require("../../lib/adapter/data/liveProfiles");
const { WAVE_OPERATOR_KIND } = require("../../lib/adapter/miningEncounters");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SYSTEM = 30001984;
const CORP_A = 1000125;
const SHIP = 9007;
const T0 = 1760000000000;

function resolve(env = {}) {
  return config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
    EVEJS_LNE_CORP_MEMORY_ENABLED: "1", ...env } });
}

function rig(env, parts = {}) {
  const calls = [];
  const timers = [];
  const state = { grudges: [{ ownerId: CORP_A, heat: 50 }], npcs: new Map([[1, { entityId: 1, ownerId: CORP_A,
    operatorKind: null, npcEntityType: "npc", paused: false, position: { x: 0, y: 0, z: 0 }, currentTargetId: 0,
    grudgeTargetId: 0, foreignOrder: false }]]) };
  const grudgeScene = {
    readOwnedNpcs(systemId, owners, opts) {
      calls.push(["read", systemId, [...owners], opts.maxScan]);
      return { ok: true, npcs: [...state.npcs.values()].filter((n) => owners.has(n.ownerId)).map((n) => ({ ...n })),
        truncated: false, nextOffset: 0 };
    },
    orderAttack(systemId, orders) {
      calls.push(["attack", systemId, orders]);
      for (const o of orders) Object.assign(state.npcs.get(o.entityId), { grudgeTargetId: o.targetShipId,
        currentTargetId: o.targetShipId });
      return { ok: true, issued: orders.map((o) => o.entityId), failed: [], foreign: [] };
    },
    orderRelease(systemId, releases) {
      calls.push(["release", systemId, releases]);
      for (const r of releases) Object.assign(state.npcs.get(r.entityId), { grudgeTargetId: 0, currentTargetId: 0 });
      return { ok: true, released: releases.map((r) => r.entityId), untouched: [], failed: [] };
    },
  };
  const hunt = { readPlayerShips(systemId) {
    calls.push(["players", systemId]);
    return { ok: true, ships: [{ characterId: 7, entityId: SHIP, position: { x: 1000, y: 0, z: 0 }, capsule: false,
      cloaked: false }] };
  } };
  const adapter = {
    checkGrudgeScene: () => ({ ok: true }), checkHuntScene: () => ({ ok: true }),
    getGrudgeScene: () => grudgeScene, getHuntScene: () => hunt,
  };
  const presence = { listPresence: () => [{ systemId: SYSTEM, characters: [{ characterId: 7, state: "space" }] }] };
  const corpMemory = { grudgesOf: (cid, opts) => {
    calls.push(["grudges", cid, opts.minTier]);
    return state.grudges;
  } };
  const setTimer = (fn, ms) => {
    const t = { fn, ms, cancelled: false, cancel() { t.cancelled = true; }, hasRef: () => false };
    timers.push(t);
    return t;
  };
  if (parts.orderAttack) grudgeScene.orderAttack = parts.orderAttack;
  const resolved = resolve(env);
  const started = startCorpMemoryAggro({ config: resolved.config, corpMemory: parts.corpMemory || corpMemory,
    presence: parts.presence || presence, adapter: { ...adapter, getHuntScene: () => parts.hunt || hunt },
    clock: { now: () => T0 }, getGraph: () => null, logger: { log() {} }, setTimer, nowMs: () => 0 });
  return { started, calls, timers, state };
}

module.exports = ({ test }) => {
  test("CPM22 corpMemoryAggro: off = refusal with no timer and no adapter call; one pass attacks; a lower tier "
    + "releases; stop releases the tracked NPCs", () => {
    for (const env of [{ EVEJS_LNE_CORP_MEMORY_AGGRO_ENABLED: "0" }, { EVEJS_LNE_CORP_MEMORY_ENABLED: "0" }]) {
      const off = rig(env);
      assert.deepStrictEqual(off.started, { ok: false, reason: "disabled_by_config" });
      assert.deepStrictEqual([off.timers, off.calls], [[], []]);
    }
    assert.deepStrictEqual(Object.keys(createUnavailableCorpMemoryAggro("CORP_MEMORY_AGGRO_DISABLED")),
      [...CORP_MEMORY_AGGRO_METHODS]);

    const r = rig();
    assert.strictEqual(r.started.ok, true, JSON.stringify(r.started));
    const aggro = r.started.corpMemoryAggro;
    assert.deepStrictEqual(Object.keys(aggro), [...CORP_MEMORY_AGGRO_METHODS]);
    assert.strictEqual(r.timers.length, 1);
    aggro.runPass();
    assert.deepStrictEqual(r.calls.filter((c) => c[0] === "attack"), [["attack", SYSTEM,
      [{ entityId: 1, targetShipId: SHIP }]]]);
    assert.ok(r.calls.some((c) => c[0] === "grudges" && c[2] === "HOSTILE"));
    assert.strictEqual(aggro.getStatus().tracked, 1);

    r.calls.length = 0;
    aggro.runPass();
    assert.deepStrictEqual(r.calls.filter((c) => c[0] === "attack" || c[0] === "release"), [], "kept target");

    r.state.grudges = [];
    aggro.runPass();
    assert.deepStrictEqual(r.calls.filter((c) => c[0] === "release"), [["release", SYSTEM,
      [{ entityId: 1, targetShipId: SHIP }]]]);
    assert.strictEqual(aggro.getStatus().tracked, 0);

    r.state.grudges = [{ ownerId: CORP_A, heat: 50 }];
    aggro.runPass();
    assert.strictEqual(aggro.getStatus().tracked, 1);
    r.calls.length = 0;
    aggro.stop();
    assert.deepStrictEqual(r.calls, [["release", SYSTEM, [{ entityId: 1, targetShipId: SHIP }]]]);
    assert.strictEqual(aggro.getStatus().state, "stopped");
    assert.ok(r.timers.every((t) => t.cancelled), "the poller timer is cancelled");
  });

  test("CPM22b corpMemoryAggro: the player cursor moves by the players served; a throw for one player or "
    + "system does not stop the others", () => {
    const presence = { listPresence: () => [1, 2, 3].map((s) => ({ systemId: s,
      characters: [{ characterId: 10 + s, state: "space" }] })) };
    const hunt = { readPlayerShips(systemId) {
      if (systemId === failSystem) throw new Error("scene boom");
      seen.push(systemId);
      return { ok: true, ships: [{ characterId: 10 + systemId, entityId: SHIP + systemId,
        position: { x: 1000, y: 0, z: 0 }, capsule: false, cloaked: false }] };
    } };
    let failSystem = 0;
    let failChar = 0;
    const seen = [];
    const corpMemory = { grudgesOf: (cid) => {
      if (cid === failChar) throw new Error("grudge boom");
      return [{ ownerId: CORP_A, heat: 50 }];
    } };
    const orderAttack = () => ({ ok: false, reason: "REFUSED" });
    const r = rig({ EVEJS_LNE_CORP_MEMORY_AGGRO_MAX_PLAYERS_PER_PASS: "2",
      EVEJS_LNE_CORP_MEMORY_AGGRO_MAX_ORDERS_PER_PASS: "1" }, { presence, hunt, corpMemory, orderAttack });
    assert.strictEqual(r.started.ok, true, JSON.stringify(r.started));
    const aggro = r.started.corpMemoryAggro;
    for (let k = 0; k < 4; k += 1) aggro.runPass();
    assert.deepStrictEqual(seen, [1, 2, 3, 1], "one system per pass, none skipped");

    const r2 = rig({ EVEJS_LNE_CORP_MEMORY_AGGRO_MAX_PLAYERS_PER_PASS: "2" }, { presence, hunt, corpMemory,
      orderAttack });
    seen.length = 0;
    failChar = 11;
    failSystem = 2;
    r2.started.corpMemoryAggro.runPass();
    r2.started.corpMemoryAggro.runPass();
    assert.deepStrictEqual(seen, [3], "the third player is reached past both throws");
    const counters = r2.started.corpMemoryAggro.getStatus().counters;
    assert.deepStrictEqual([counters.passFailed, counters.readFailed], [0, 3]);
    r.started.corpMemoryAggro.stop();
    r2.started.corpMemoryAggro.stop();
  });

  test("CPM24 config: aggro keys and defaults, the operator kind check, W294 only without presence", () => {
    const resolved = resolve();
    const c = resolved.config.corpMemory;
    assert.deepStrictEqual({ enabled: c.aggroEnabled, minTier: c.aggroMinTier, everyMs: c.aggroEveryMs,
      players: c.aggroMaxPlayersPerPass, owners: c.aggroMaxOwnersPerPlayer, orders: c.aggroMaxOrdersPerPass,
      scan: c.aggroMaxScan, range: c.aggroRangeMeters, highsec: c.aggroHighsecEnabled, yieldMs: c.aggroYieldMs,
      tracked: c.aggroMaxTracked }, { enabled: true, minTier: "HOSTILE", everyMs: 3000, players: 16, owners: 16,
      orders: 32, scan: 128, range: 300000, highsec: true, yieldMs: 600000, tracked: 512 });
    const kinds = c.aggroExcludeOperatorKinds.split(",");
    for (const kind of [liveProfiles.TRAFFIC_OPERATOR_KIND, liveProfiles.SITUATION_OPERATOR_KIND,
      liveProfiles.BOUNTY_OPERATOR_KIND, liveProfiles.HEAVY_OPERATOR_KIND, liveProfiles.LIVE_DUEL_OPERATOR_KIND,
      WAVE_OPERATOR_KIND]) {
      assert.ok(kinds.includes(kind), kind);
    }
    assert.ok(!(resolved.warnings || []).some((w) => w.includes("W294")), (resolved.warnings || []).join("\n"));

    const bad = resolve({ EVEJS_LNE_CORP_MEMORY_AGGRO_EXCLUDE_OPERATOR_KINDS: "lne bounty!" });
    assert.strictEqual(bad.config.corpMemory.aggroExcludeOperatorKinds, c.aggroExcludeOperatorKinds);
    const issues = [...(bad.warnings || []), ...(bad.errors || [])].map(String);
    assert.ok(issues.some((w) => w.includes("EVEJS_LNE_CORP_MEMORY_AGGRO_EXCLUDE_OPERATOR_KINDS")
      && w.includes("ignored")), issues.join("\n"));

    const noPresence = resolve({ EVEJS_LNE_PRESENCE_ENABLED: "0" });
    assert.ok((noPresence.warnings || []).some((w) => w.includes("W294")), (noPresence.warnings || []).join("\n"));
  });
};
