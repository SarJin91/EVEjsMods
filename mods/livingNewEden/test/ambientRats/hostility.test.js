"use strict";

const assert = require("node:assert");

const { harness: H } = require("./service.test");
const { buildDefaultServiceDefs } = require("../../lib/runtime/services");

const FAR = 5_000_000;
const NAVY = 77001;
const PILOT = 80;

function fakeHostility(log) {
  const h = {
    hostiles: [],
    getStatus: () => ({ state: "ready" }),
    scan(input) {
      log.push(["scan", input.systemId, input.selfFactionId, [...input.excludeIds]]);
      return { ok: true, hostiles: h.hostiles.map((x) => ({ ...x })) };
    },
    sync(input) {
      log.push(["sync", input.ownerKey, input.attackers.map((a) => [a.entityId, a.targetId]), input.replaceOrders,
        input.factionId]);
      return { ok: true, engaged: [], kept: [], released: [], refused: [], responded: [], countered: [],
        uncountered: [] };
    },
    releaseOwner(ownerKey) {
      log.push(["release", ownerKey]);
      return { ok: true, released: 0 };
    },
  };
  return h;
}

function setup(overrides, withScene) {
  const log = [];
  const aggressed = new Map();
  let getterCalls = 0;
  const hostility = fakeHostility(log);
  const ref = {};
  const scene = {
    readGroup: (_systemId, ids) => ({ ok: true, ships: ids.filter((id) => ref.h.live.has(id)).map((id) => ({
      entityId: id, position: ref.h.live.get(id).position, manualTargetId: 0,
      aggressorEntityId: aggressed.has(id) ? PILOT : 0, aggressedAtMs: aggressed.get(id) || 0 })) }),
    orderGroup: (systemId, orders) => {
      log.push(["order", orders.map((o) => [o.entityId, o.targetId])]);
      ref.h.calls.orders.push({ systemId, orders });
      return { ok: true, failed: [] };
    },
  };
  const deps = { getNpcHostility: () => { getterCalls += 1; return hostility; }, ...(withScene ? { scene } : {}) };
  ref.h = H.harness(overrides, { deps });
  const h = ref.h;
  h.space.set(H.SYS_A, 1);
  h.players.set(H.SYS_A, [{ characterId: 8, entityId: PILOT, position: H.P(0) }]);
  h.pass(H.T0);
  const spawned = h.calls.spawn[0];
  const near = H.P(FAR * (spawned.anchorId - 40000000) + 1000);
  h.standings.set(8, -10);
  h.players.set(H.SYS_A, [{ characterId: 8, entityId: PILOT, position: near }]);
  const ids = [...h.live.keys()];
  return { h, log, hostility, aggressed, ids, key: `ambient:${spawned.groupKey}`, getters: () => getterCalls };
}

module.exports = ({ test }) => {
  test("AH1 ambient group as an npcHostility owner: flag off untouched, NPC target synced before the orders, "
    + "a player aggressor first, wiped / left / stop release the owner", () => {
    const off = setup({}, true);
    off.hostility.hostiles = [{ entityId: NAVY, attackingId: 0 }];
    off.h.pass(H.T0 + 1000);
    assert.strictEqual(off.getters(), 0, "flag off: the getter is never called");
    assert.deepStrictEqual(off.log.filter((c) => c[0] === "order").at(-1)[1], off.ids.map((id) => [id, PILOT]),
      "flag off: the bad standing pilot as before");

    const on = setup({ npcHostilityEnabled: true }, true);
    on.hostility.hostiles = [{ entityId: NAVY, attackingId: 0 }];
    on.log.length = 0;
    on.h.pass(H.T0 + 1000);
    const syncAt = on.log.findIndex((c) => c[0] === "sync");
    assert.deepStrictEqual(on.log[syncAt].slice(1), [on.key, on.ids.map((id) => [id, NAVY]), true, 500010]);
    const orderAt = on.log.findIndex((c) => c[0] === "order");
    assert.ok(orderAt < 0 || orderAt > syncAt, "the sync goes before orderGroup");
    assert.ok(on.log.filter((c) => c[0] === "order").every((c) => c[1].every(([, t]) => t !== NAVY)),
      "orderGroup never gets the NPC");
    assert.deepStrictEqual(on.log.filter((c) => c[0] === "scan")[0].slice(1, 4), [H.SYS_A, 500010, on.ids]);
    assert.ok(on.h.counts.get("npcSynced") >= 1 && on.h.counts.get("npcAssigned") === on.ids.length);

    on.aggressed.set(on.ids[0], H.T0 + 1500);
    on.log.length = 0;
    on.h.pass(H.T0 + 2000);
    assert.deepStrictEqual(on.log.find((c) => c[0] === "sync")[2], on.ids.map((id) => [id, 0]),
      "a player aggressor comes first: zeros");
    assert.deepStrictEqual(on.log.find((c) => c[0] === "order")[1], on.ids.map((id) => [id, PILOT]));

    on.log.length = 0;
    on.h.live.clear();
    on.h.pass(H.T0 + 3000);
    assert.deepStrictEqual(on.log.filter((c) => c[0] === "release"), [["release", on.key]], "wiped");

    const left = setup({ npcHostilityEnabled: true }, false);
    left.h.pass(H.T0 + 1000);
    left.h.space.set(H.SYS_A, 0);
    left.h.players.set(H.SYS_A, []);
    left.h.pass(H.T0 + 2000);
    left.h.pass(H.T0 + 2000 + H.BASE.ambientRats.exitGraceMs);
    assert.deepStrictEqual(left.log.filter((c) => c[0] === "release"), [["release", left.key]], "left");
    assert.strictEqual(left.h.counts.get("left"), 1);

    const stopped = setup({ npcHostilityEnabled: true }, false);
    stopped.h.pass(H.T0 + 1000);
    stopped.h.svc.stop("test");
    assert.deepStrictEqual(stopped.log.filter((c) => c[0] === "release"), [["release", stopped.key]], "stop");
    assert.deepStrictEqual([...off.h.bad, ...on.h.bad, ...left.h.bad, ...stopped.h.bad], []);

    const seen = [];
    const def = buildDefaultServiceDefs({ startAmbientRats: (deps) => {
      seen.push(deps);
      return { ok: false, reason: "x" };
    } }).find((d) => d.name === "ambientRats");
    const marker = { marker: 1 };
    def.start({ config: H.BASE, clock: { now: () => H.T0 }, npcHostility: marker }, { logger: { log() {} } });
    assert.strictEqual(seen[0].getNpcHostility(), marker, "services.js hands the core over");
  });
};
