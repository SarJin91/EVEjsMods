"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { gankSettingsOf } = require("../../lib/highsecLife/schema");
const { createGankLive } = require("../../lib/highsecLife/gank/live");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SYS = 30002768;
const POLL_MS = 2000;
const PASSES = 10;
const T0 = 1000000;

function settings(over) {
  const base = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.gank;
  const r = gankSettingsOf({ highsecLife: { gank: { ...base, enabled: true, systemIds: String(SYS), v2Enabled: true,
    liveEnabled: true, ...(over || {}) } } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function harness(over) {
  const txNames = [];
  const counters = {};
  const store = { transaction: (name, fn) => {
    txNames.push(name);
    return { ok: true, value: fn({}) };
  } };
  const repo = {
    listOpenLiveInTx: () => ({ ok: true, rows: [] }),
    listUnslottedInTx: () => ({ ok: true, gangs: [] }),
    listActiveSlotsInTx: () => ({ ok: true, slots: [] }),
  };
  const scene = { readShips() {}, readPlayers() {}, readNodes() {}, despawn() {}, spawnGankers() {},
    orderGankAttack() {}, warpGankers() {}, armPilotTarget() {}, disarmPilotTarget() {} };
  const traffic = { gankVictimsIn() {}, holdForGank() {}, gankHoldState() {}, releaseGankHold() {} };
  const deps = { getStore: () => store, getJournal: () => null, getTraffic: () => traffic,
    getTrafficScene: () => scene, getWrecks: () => null,
    civilianHulls: { civilianProfileId: () => "ganker-profile" },
    getVirtualCorps: () => ({ ensureOwnerIdentity: () => ({ ok: true }), getOwnerIdentity: () => ({ ok: true }) }) };
  const core = { v2Key: (systemId, bucket) => `${systemId}:${bucket}`, observed: () => true,
    readGangs: () => ({ ok: false, reason: "READ" }), settleVirtual: () => "stop" };
  const made = createGankLive({ deps, settings: settings(over), core, repo, worldSeed: 1,
    bump: (k) => { counters[k] = (counters[k] || 0) + 1; }, metric: () => {}, log: () => {}, nowMs: () => 0 });
  assert.ok(made.ok, JSON.stringify(made));
  const count = (name) => txNames.filter((n) => n === name).length;
  const run = (from, passes) => {
    for (let i = 0; i < passes; i += 1) made.live.runPass(from + i * POLL_MS);
  };
  return { live: made.live, counters, count, run };
}

module.exports = ({ test }) => {
  test("gank-live-idle: ten idle passes in 20 s run one recover and one slot transaction", () => {
    const h = harness();
    h.run(T0, PASSES);
    assert.deepStrictEqual([h.count("highsecLife.gankLiveRecover"), h.count("highsecLife.gankLiveSlots"),
      h.counters.liveRecoverSkipped, h.counters.liveEnsureSkipped], [1, 1, PASSES - 1, PASSES - 1]);
  });

  test("gank-live-idle: a new gang makes the next pass assign corporations", () => {
    const h = harness();
    h.run(T0, 2);
    h.live.markGangsDirty();
    h.run(T0 + 2 * POLL_MS, 2);
    assert.deepStrictEqual([h.count("highsecLife.gankLiveSlots"), h.count("highsecLife.gankLiveRecover")], [2, 1]);
  });

  test("gank-live-idle: a pending gank runs the slot transaction every pass", () => {
    const h = harness();
    assert.strictEqual(h.live.offer({ systemId: SYS, bucket: 1, at: T0, factionId: 500001, plan: {}, now: T0 }),
      "PENDING");
    h.run(T0, PASSES);
    assert.deepStrictEqual([h.live.status().pending, h.count("highsecLife.gankLiveSlots"),
      h.count("highsecLife.gankLiveRecover")], [1, PASSES, 1]);
  });

  test("gank-live-idle: zero intervals keep both transactions in every pass", () => {
    const h = harness({ liveRecoverIntervalMs: 0, gankerCorpEnsureIntervalMs: 0 });
    h.run(T0, PASSES);
    assert.deepStrictEqual([h.count("highsecLife.gankLiveRecover"), h.count("highsecLife.gankLiveSlots"),
      h.counters.liveRecoverSkipped, h.counters.liveEnsureSkipped], [PASSES, PASSES, undefined, undefined]);
  });
};
