"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { createBountyService } = require("../../lib/bounty/service");
const { startBounty } = require("../../lib/bounty");
const { buildBountyLayer, LAYER_ID, LAYER_ORDER } = require("../../lib/bounty/observerLayer");
const { LEVELS } = require("../../lib/bounty/data/levels");
const { findCompose } = require("../config/composeKeys.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const MIN = 60000;
const LINKS = Object.freeze({ 1: [2], 2: [1, 3], 3: [2, 4], 4: [3, 5], 5: [4, 6], 6: [5, 7], 7: [6] });
const CONSTELLATIONS = Object.freeze({ 20000001: [1, 2, 3], 20000002: [4, 5, 6, 7] });
const REGION_NAMES = Object.freeze({ 10000001: "Catch", 10000002: "Delve" });
const PILOTS = Object.freeze([90000001, 90000002]);
const BOSS_NAMES = Object.freeze({ 91001: "Kor Vash", 91002: "Mira Tal", 91003: "Dax Holt", 91004: "Eno Sar" });

let baseConfig = null;
function baseCfg() {
  if (!baseConfig) {
    const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    assert.deepStrictEqual(r.errors || [], []);
    baseConfig = r.config;
  }
  return baseConfig;
}

function settingsOf(extra) {
  return Object.freeze({ ...baseCfg().bountyHunters, liveEnabled: false, payoutEnabled: false, revengeEnabled: false,
    leadEnabled: true, leadScanJumps: 2, leadMaxPerScan: 3, leadScanCooldownMs: MIN, leadTtlMs: 15 * MIN,
    leadMaxCharacters: 500, leadPostMaxRows: 10, ...extra });
}

function target(n, o) {
  return Object.freeze({ wantedId: `bnt:${n}:1`, gangSlot: n, cycle: 1, factionId: 500010, characterId: 91000 + n,
    level: 1, archetype: "brawler", smuggler: 0, state: "ROAMING", systemId: 1, stayIndex: 0,
    nextMoveAt: T0 + 60 * MIN, expiresAt: T0 + 600 * MIN, traceSystemId: null, traceAt: null, rewardIsk: 1000000,
    createdAt: T0 - 120 * MIN, endedAt: null, ...o });
}

function graph() {
  const constellationOf = (id) => (id <= 3 ? 20000001 : 20000002);
  return {
    getSystem: (id) => (LINKS[id] ? { id, name: `S${id}`, regionId: id <= 5 ? 10000001 : 10000002,
      constellationId: constellationOf(id), secClass: "nullsec" } : null),
    getNeighbors: (id) => (LINKS[id] ? LINKS[id].slice() : null),
    getSystemsInConstellation: (cid) => (CONSTELLATIONS[cid] || []).slice(),
    getRegionName: (rid) => REGION_NAMES[rid] || null,
    getConstellationName: (cid) => `C${cid}`,
  };
}

function rig(rows, settings) {
  const state = { tx: 0 };
  const store = { transaction() {
    state.tx += 1;
    return { ok: true, value: { recovered: 0, rows, heads: [], revenge: null, nemesis: null } };
  } };
  const service = createBountyService({ store, worldSeed: 4242, levels: LEVELS, settings: settings || settingsOf(),
    factionIds: [500010], getGraph: () => graph(), getVirtualCorps: () => null,
    characterNameOf: (id) => BOSS_NAMES[id] || null, sendCharacterSystemLine: () => ({ ok: true }),
    defer: () => {} });
  assert.deepStrictEqual(service.boot(T0), { ok: true });
  return { service, state };
}

function layerOf(service, clock, extra) {
  return buildBountyLayer({ clock, listSightings: (q) => service.listMapSightings(q),
    leadCounts: (now) => service.leadCountsBySystem(now), regionNameOf: (id) => service.regionNameOf(id),
    settings: { areaMax: 2, maxSystems: 300, refreshMs: 5000 }, ...extra });
}

const pick = (data) => data.items.map(([id, kind, label, lines]) => [id, kind, label, lines]);

module.exports = ({ test }) => {
  test("OL1 blur: L1 wanted on the trace, L3 wanted-area on the area, L5 only in the note; current system hidden", () => {
    const rows = [
      target(1, { level: 1, systemId: 3, traceSystemId: 1, traceAt: T0 - 10 * MIN }),
      target(2, { level: 3, systemId: 7, traceSystemId: 4, traceAt: T0 - 30 * MIN }),
      target(3, { level: 5, systemId: 6, traceSystemId: 6, traceAt: T0 - 60 * MIN }),
      target(4, { level: 1, systemId: 2, traceSystemId: 2, traceAt: T0 - MIN }),
    ];
    const { service } = rig(rows);
    const data = layerOf(service, { now: () => T0 }).getData();
    assert.strictEqual(data.available, true);
    assert.deepStrictEqual(pick(data), [
      [1, "wanted", "1", ["wanted trace: 1"]],
      [4, "wanted-area", "1", ["wanted area: 1"]],
      [5, "wanted-area", "1", ["wanted area: 1"]]]);
    assert.strictEqual(data.note, "3 trace(s), 3 system(s); region-level: 1 (Delve 1)");
    const ids = data.items.map((i) => i[0]);
    for (const current of [3, 7, 6, 2]) assert.ok(!ids.includes(current), `current system ${current} hidden`);
    assert.deepStrictEqual(data.legend.map((l) => l[0]), ["wanted", "wanted-area", "lead"]);
    assert.strictEqual(data.key, `k${Math.floor(T0 / 5000)}`);
  });

  test("OL2 leads: pilot count per system, one item per system by priority, maxSystems cut, no names", () => {
    const rows = [
      target(1, { level: 1, systemId: 2, traceSystemId: 2, traceAt: T0 - 10 * MIN }),
      target(2, { level: 3, systemId: 4, traceSystemId: 4, traceAt: T0 - 30 * MIN }),
      target(3, { level: 2, systemId: 3 }),
    ];
    const { service, state } = rig(rows);
    const txAfterBoot = state.tx;
    assert.strictEqual(service.onProbeScan({ characterId: PILOTS[0], systemId: 1, atMs: T0 }).outcome, "FOUND");
    assert.strictEqual(service.onProbeScan({ characterId: PILOTS[1], systemId: 4, atMs: T0 }).outcome, "FOUND");
    const clock = { t: T0 + MIN, now() { return this.t; } };
    const data = layerOf(service, clock).getData();
    assert.deepStrictEqual(pick(data), [
      [2, "lead", "2", ["fresh leads: 2 pilot(s)", "wanted trace: 1"]],
      [3, "lead", "2", ["fresh leads: 2 pilot(s)"]],
      [4, "lead", "1", ["fresh leads: 1 pilot(s)", "wanted area: 1"]],
      [5, "wanted-area", "1", ["wanted area: 1"]]]);
    const text = JSON.stringify(data);
    for (const secret of [...PILOTS.map(String), ...Object.values(BOSS_NAMES), "bnt:"]) {
      assert.ok(!text.includes(secret), `${secret} not exposed`);
    }
    const cut = layerOf(service, clock, { settings: { areaMax: 2, maxSystems: 2, refreshMs: 5000 } }).getData();
    assert.deepStrictEqual(cut.items.map((i) => i[0]), [2, 3]);
    assert.strictEqual(cut.note, "2 trace(s), 2 system(s) (truncated from 4)");
    clock.t = T0 + 15 * MIN;
    assert.deepStrictEqual(pick(layerOf(service, clock).getData()).map((i) => i.slice(0, 2)),
      [[2, "wanted"], [4, "wanted-area"], [5, "wanted-area"]], "leads expire with ttl");
    assert.strictEqual(state.tx, txAfterBoot, "no transaction");
    const off = rig(rows, settingsOf({ leadEnabled: false })).service;
    assert.strictEqual(off.leadCountsBySystem(T0).size, 0);
  });

  test("OL3 registration: off by default or without galaxy, on registers, stop unregisters, governor hold", () => {
    const base = baseCfg();
    const conf = (layer, galaxy) => ({ ...base, modules: { ...base.modules, virtualCorps: { enabled: true } },
      virtualCorps: { ...base.virtualCorps, enabled: true },
      bountyHunters: { ...base.bountyHunters, enabled: true, factionIds: "500010", payoutEnabled: false,
        liveEnabled: false, ...(layer === undefined ? {} : { observerLayerEnabled: layer }) },
      observer: { ...base.observer, galaxyEnabled: galaxy } });
    let txs = 0;
    const registered = [];
    let unregistered = 0;
    let admits = true;
    let reply = null;
    const views = { registerView(id, def) {
      registered.push([id, def]);
      return reply || { ok: true, unregister() { unregistered += 1; } };
    } };
    const logger = { lines: [], log(l) { this.lines.push(l); } };
    const start = (c) => startBounty({ config: c, clock: { now: () => T0 }, logger, views,
      persistence: { ok: true, worldSeed: 1, store: { transaction() {
        txs += 1;
        return { ok: true, value: { recovered: 0, rows: [], heads: [], revenge: null, nemesis: null } };
      } } },
      setTimer: () => ({ cancel() {}, hasRef: () => false }),
      getGraph: () => graph(), getVirtualCorps: () => null,
      homeStationOf: () => ({ stationId: 60000001, corporationId: 1000127, systemId: 1 }),
      bloodlinesOf: () => [1], getGovernor: () => ({ admits: (cls) => (cls === "MAINTENANCE" ? admits : true) }) });
    for (const c of [conf(undefined, true), conf(false, true), conf(true, false)]) {
      const r = start(c);
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      r.bounty.stop();
    }
    assert.deepStrictEqual([registered.length, unregistered], [0, 0]);
    const on = start(conf(true, true));
    assert.strictEqual(on.ok, true, JSON.stringify(on));
    assert.strictEqual(registered.length, 1);
    const [id, def] = registered[0];
    assert.deepStrictEqual([id, def.title, def.listed, def.mapLayer], [LAYER_ID, "Wanted", false,
      { kind: "marks", order: LAYER_ORDER }]);
    const txBefore = txs;
    assert.deepStrictEqual(def.getData(), { available: true, key: def.cacheKey(), legend: def.getData().legend,
      items: [], note: "0 trace(s), 0 system(s)" });
    admits = false;
    assert.deepStrictEqual(def.getData(), { available: false, reason: "GOVERNOR_HOLD" });
    assert.strictEqual(def.cacheKey(), null);
    assert.strictEqual(txs, txBefore, "getData opens no transaction");
    on.bounty.stop();
    on.bounty.stop();
    assert.strictEqual(unregistered, 1);
    reply = { ok: false, reason: "VIEW_ID_TAKEN" };
    const refused = start(conf(true, true));
    assert.strictEqual(refused.ok, true, "bounty runs without the layer");
    assert.ok(logger.lines.includes(`bounty: view ${LAYER_ID} not registered - VIEW_ID_TAKEN`));
    refused.bounty.stop();
    assert.strictEqual(unregistered, 1);
  });

  test("OL4 config: layer keys default off and 300, env sets and clamps them, compose lines", () => {
    const rows = config.SCHEMA.filter((r) => r.key === "bountyHunters.observerLayerEnabled"
      || r.key === "bountyHunters.observerMaxSystems");
    assert.deepStrictEqual(rows.map((r) => [r.key, r.env, r.type, r.default, r.min, r.max]), [
      ["bountyHunters.observerLayerEnabled", "EVEJS_LNE_BOUNTY_OBSERVER_LAYER_ENABLED", "boolean", false,
        undefined, undefined],
      ["bountyHunters.observerMaxSystems", "EVEJS_LNE_BOUNTY_OBSERVER_MAX_SYSTEMS", "integer", 300, 1, 2000]]);
    const bh = (env) => config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } })
      .config.bountyHunters;
    const def = baseCfg().bountyHunters;
    assert.deepStrictEqual([def.observerLayerEnabled, def.observerMaxSystems], [false, 300]);
    const on = bh({ EVEJS_LNE_BOUNTY_OBSERVER_LAYER_ENABLED: "1", EVEJS_LNE_BOUNTY_OBSERVER_MAX_SYSTEMS: "40" });
    assert.deepStrictEqual([on.observerLayerEnabled, on.observerMaxSystems], [true, 40]);
    assert.strictEqual(bh({ EVEJS_LNE_BOUNTY_OBSERVER_MAX_SYSTEMS: "5000" }).observerMaxSystems, 2000);
    const composeFile = findCompose();
    if (composeFile) {
      const text = fs.readFileSync(composeFile, "utf8");
      assert.ok(text.includes("EVEJS_LNE_BOUNTY_OBSERVER_LAYER_ENABLED: ${EVEJS_LNE_BOUNTY_OBSERVER_LAYER_ENABLED:-0}"));
      assert.ok(text.includes("EVEJS_LNE_BOUNTY_OBSERVER_MAX_SYSTEMS: ${EVEJS_LNE_BOUNTY_OBSERVER_MAX_SYSTEMS:-}"));
    }
  });
};
