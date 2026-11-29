"use strict";

const assert = require("node:assert");

const { harness: H } = require("./live.test");

const SYS = 63;
const NAVY = 9300001;
const NAVY2 = 9300002;
const FAR_PILOT = 140000077;
const GATE_BASE = 70000000;

function fakeHostility() {
  const h = { hostiles: [], calls: [], getterCalls: 0 };
  Object.assign(h, {
    getStatus: () => ({ state: "ready" }),
    scan(input) {
      h.calls.push(["scan", input]);
      return { ok: true, hostiles: h.hostiles.map((x) => ({ ...x })) };
    },
    sync(input) {
      h.calls.push(["sync", input]);
      return { ok: true, engaged: [], kept: [], released: [], refused: [], responded: [], countered: [],
        uncountered: [] };
    },
    releaseOwner(ownerKey) {
      h.calls.push(["release", ownerKey]);
      return { ok: true, released: 0 };
    },
  });
  h.of = (name) => h.calls.filter((c) => c[0] === name).map((c) => c[1]);
  return h;
}

function withNpcFields(scene) {
  scene.readAggression = (_sys, ids) => ({ ok: true, ships: ids.map((entityId) => {
    const a = scene.alive.get(entityId);
    return a ? { entityId, alive: true, aggressorId: a.aggressorId, npcAggressorId: a.npcAggressorId || null,
      inWarp: a.inWarp, position: { x: 0, y: 0, z: 0 }, nearestPlayerId: a.nearestId || null }
      : { entityId, alive: false, aggressorId: null, npcAggressorId: null, inWarp: false, position: null };
  }) });
  scene.fleeToGate = (sys, id, to, o) => {
    scene.calls.push(["fleeToGate", sys, id, to, o]);
    return { ok: true, gateId: GATE_BASE + to, mode: "warp" };
  };
  scene.jumpAtGate = () => ({ ok: true, jumped: false, distanceMeters: 50000 });
}

function start(opened, archetype, over) {
  const [wantedId] = H.seed(opened, [{ systemId: SYS, level: 3, archetype }]);
  const hostility = fakeHostility();
  const r = H.rig(opened, H.settings(over), { getNpcHostility: () => {
    hostility.getterCalls += 1;
    return hostility;
  } });
  withNpcFields(r.scene);
  r.presence.space.set(SYS, 1);
  r.pass(H.T0 + 5000);
  const marks = r.scene.of("mark");
  return { ...r, hostility, wantedId, bossId: marks[0][1][0], escortIds: marks[1] ? marks[1][1] : [] };
}

const roster = (input) => input.attackers.map((a) => [a.entityId, a.targetId]);

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  if (!driver.ok) {
    skip("BH1/BH2 bounty live hostility on a store", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("BH1 bounty live as a defend-only npcHostility owner: flag off untouched, the boss fires back, a player "
    + "aggressor first, the flight phase releases, a boss lost to NPCs ends lostScene without a payout", () => {
    H.withStore(driver, (opened) => {
      const off = start(opened, "BRAWLER", {});
      off.scene.alive.get(off.bossId).npcAggressorId = NAVY;
      off.hostility.hostiles = [{ entityId: NAVY, attackingId: off.bossId }];
      off.pass(H.T0 + 10000);
      assert.strictEqual(off.hostility.getterCalls, 0, "flag off: the core is never asked");
      off.svc.stop();
    });

    H.withStore(driver, (opened) => {
      const on = start(opened, "BRAWLER", { npcHostilityEnabled: true });
      const key = `bounty:${on.wantedId}`;
      assert.deepStrictEqual(on.hostility.of("sync"), [], "nobody shooting: no sync");
      on.scene.alive.get(on.bossId).npcAggressorId = NAVY;
      on.hostility.hostiles = [{ entityId: NAVY, attackingId: on.bossId }];
      on.pass(H.T0 + 10000);
      const sync = on.hostility.of("sync").at(-1);
      assert.deepStrictEqual([sync.ownerKey, sync.factionId > 0, sync.counterPriority, sync.replaceOrders,
        sync.profileFlag], [key, true, "playerFirst", false, false]);
      assert.deepStrictEqual(roster(sync), [[on.bossId, NAVY], ...on.escortIds.map((id) => [id, 0])]);
      const scan = on.hostility.of("scan").at(-1);
      assert.deepStrictEqual([scan.systemId, scan.probeEntityId, scan.rangeMeters, scan.excludeIds],
        [SYS, on.bossId, H.settings().npcScanRangeMeters, [on.bossId, ...on.escortIds]]);

      on.scene.alive.get(on.bossId).aggressorId = H.AGGRESSOR;
      on.hostility.hostiles = [{ entityId: NAVY, attackingId: on.bossId },
        { entityId: NAVY2, attackingId: on.escortIds[0] }];
      on.pass(H.T0 + 15000);
      assert.deepStrictEqual(roster(on.hostility.of("sync").at(-1)), [[on.bossId, 0], [on.escortIds[0], NAVY2],
        ...on.escortIds.slice(1).map((id) => [id, 0])], "a player aggressor keeps the boss");
      assert.ok(on.scene.of("orderAttack").every((c) => c[2] !== NAVY && c[2] !== NAVY2));

      on.scene.alive.get(on.bossId).aggressorId = null;
      on.hostility.hostiles = [{ entityId: NAVY, attackingId: on.bossId }];
      on.pass(H.T0 + 20000);
      on.scene.alive.delete(on.bossId);
      on.pass(H.T0 + 25000);
      const row = H.rowOf(opened, on.wantedId);
      assert.deepStrictEqual([row.state, row.killed_by, row.payout_state], ["ROAMING", null, "NONE"]);
      const c = on.svc.getStatus().counters;
      assert.deepStrictEqual([c.lostScene, c.lostToNpc, c.killed], [1, 1, 0]);
      assert.deepStrictEqual(on.hostility.of("release"), [key], "the end releases the owner once");
      on.svc.stop();
    });

    H.withStore(driver, (opened) => {
      const run = start(opened, "RUNNER", { npcHostilityEnabled: true });
      const key = `bounty:${run.wantedId}`;
      run.hostility.hostiles = [{ entityId: NAVY, attackingId: run.escortIds[0] }];
      run.pass(H.T0 + 10000);
      assert.deepStrictEqual(roster(run.hostility.of("sync").at(-1)).filter((p) => p[1] > 0),
        [[run.escortIds[0], NAVY]]);
      run.scene.alive.get(run.bossId).npcAggressorId = NAVY;
      run.pass(H.T0 + 15000);
      assert.strictEqual(run.scene.of("fleeToGate").length, 1, "NPC fire starts the escape");
      assert.deepStrictEqual(run.hostility.of("release"), [key], "the gate phase releases the owner");
      run.pass(H.T0 + 15000 + H.settings().runnerWarpRetryMs);
      assert.ok(run.scene.of("orderAttack").every((c) => c[2] !== NAVY), "never an attack order on the NPC");
      assert.ok(run.scene.of("warpOff").every((c) => c[2] === null), "no warp-off away from the NPC");
      run.svc.stop();
    });
  });

  test("BH2 an AMBUSH escort started by NPC fire alone spawns at the boss, not at a far pilot; a stale NPC "
    + "aggressor does not refresh the NPC hit time", () => {
    H.withStore(driver, (opened) => {
      const over = { npcHostilityEnabled: true, ambushAtAggressor: true };
      const P = H.settings(over);
      const amb = start(opened, "AMBUSH", over);
      Object.assign(amb.scene.alive.get(amb.bossId), { npcAggressorId: NAVY, nearestId: FAR_PILOT });
      const hitAt = H.T0 + 10000;
      amb.pass(hitAt);
      amb.pass(hitAt + P.ambushDelayMs);
      assert.deepStrictEqual(amb.scene.of("spawnGroup").slice(1).map((c) => c[1].anchor.entityId), [amb.bossId]);
      let c = amb.svc.getStatus().counters;
      assert.deepStrictEqual([c.ambush, c.ambushAtAggressor], [1, 0]);
      amb.pass(hitAt + P.npcLossWindowMs + 1000);
      amb.scene.alive.delete(amb.bossId);
      amb.pass(hitAt + P.npcLossWindowMs + 2000);
      c = amb.svc.getStatus().counters;
      assert.deepStrictEqual([c.lostScene, c.lostToNpc], [1, 0], "the same old aggressor is no fresh hit");
      amb.svc.stop();
    });
  });
};
