"use strict";

const assert = require("node:assert/strict");

const { createRegistry } = require("../lib/fleet/registry");

const LIMITS = Object.freeze({ maxFleets: 2, maxMembersPerFleet: 3 });

const spec = (key, ids, role = "dps") => ({
  key, client: "test", systemId: 30000142, members: ids.map((entityId) => ({ entityId, role })), enemyIds: [900],
});

module.exports = ({ test }) => {
  test("fleet and member limits refuse with a reason", () => {
    const registry = createRegistry({ enabled: true, limits: LIMITS });
    assert.equal(registry.register(spec("a", [1, 2])).ok, true);
    assert.equal(registry.register(spec("b", [3])).ok, true);
    assert.deepEqual(registry.register(spec("c", [4])), { ok: false, reason: "LIMIT_FLEETS" });
    assert.deepEqual(registry.register(spec("a", [1, 2, 5, 6])), { ok: false, reason: "LIMIT_MEMBERS" });
    assert.deepEqual(registry.update("a", { members: [1, 2, 5, 6].map((entityId) => ({ entityId, role: "dps" })) }),
      { ok: false, reason: "LIMIT_MEMBERS" });
    assert.deepEqual(registry.stats().registerRefused, { LIMIT_FLEETS: 1, LIMIT_MEMBERS: 1 });
    assert.deepEqual(createRegistry({ enabled: false, limits: LIMITS }).register(spec("a", [1])),
      { ok: false, reason: "DISABLED" });
  });

  test("same key replaces members without a duplicate entry", () => {
    const registry = createRegistry({ enabled: true, limits: LIMITS });
    assert.deepEqual(registry.register(spec("a", [1, 2])), { ok: true, key: "a", alreadyRegistered: false });
    assert.deepEqual(registry.register(spec("a", [2, 3], "tackle")), { ok: true, key: "a", alreadyRegistered: true });
    const fleets = registry.list();
    assert.equal(fleets.length, 1);
    assert.deepEqual(fleets[0].members.map((member) => member.entityId), [2, 3]);
    assert.deepEqual(registry.roleOf(1), { ok: false, reason: "NOT_MANAGED" });
    assert.deepEqual(registry.roleOf(3), { ok: true, key: "a", role: "tackle" });
    assert.equal(registry.stats().fleetsRegistered, 1);
  });

  test("member hold flag is kept and must be a boolean", () => {
    const registry = createRegistry({ enabled: true, limits: LIMITS });
    const withHold = (hold) => ({ ...spec("a", [1]), members: [{ entityId: 1, role: "dps", hold }] });
    assert.deepEqual(registry.register(withHold("yes")), { ok: false, reason: "BAD_INPUT" });
    assert.equal(registry.register(withHold(true)).ok, true);
    assert.equal(registry.list()[0].members[0].hold, true);
    assert.equal(registry.update("a", { members: [{ entityId: 1, role: "dps" }] }).ok, true);
    assert.equal(registry.list()[0].members[0].hold, false);
  });

  test("roleOf after release is NOT_MANAGED", () => {
    const registry = createRegistry({ enabled: true, limits: LIMITS });
    registry.register(spec("a", [1, 2]));
    assert.equal(registry.roleOf(1).role, "dps");
    assert.deepEqual(registry.release("a"), { ok: true, released: true });
    assert.deepEqual(registry.roleOf(1), { ok: false, reason: "NOT_MANAGED" });
    assert.deepEqual(registry.release("a"), { ok: true, released: false });
    assert.deepEqual(registry.list(), []);
  });
};
