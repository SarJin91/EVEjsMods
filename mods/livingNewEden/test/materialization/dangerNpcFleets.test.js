"use strict";

const assert = require("node:assert");

const { harness } = require("./service.test");
const { harness: C } = require("../battle/contacts.test");
const { rolesOf } = require("../../lib/adapter/dangerNpc");

const SYS = harness.SYS;
const COMP_A = Object.freeze([{ hullGroup: "cruiser", count: 1 }, { hullGroup: "logistics", count: 1 }]);
const ROLE_PROFILE = "lne_danger_role_logi";

function fakeTools() {
  const t = {
    calls: [],
    toolReads: 0,
    client: "livingNewEden",
    rolesOf: (members) => rolesOf(members),
    profileIndex: () => ({ ok: true, index: { [`${C.SANSHA}|logistics`]: { profileId: ROLE_PROFILE,
      fitId: "logi_fit", role: "logistics" } } }),
    registerFleet(spec) {
      t.calls.push(["registerFleet", spec]);
      return { ok: true, key: spec.key, alreadyRegistered: false };
    },
    updateFleet(key, patch) {
      t.calls.push(["updateFleet", key, patch]);
      return { ok: true };
    },
    releaseFleet(key) {
      t.calls.push(["releaseFleet", key]);
      return { ok: true, released: true };
    },
  };
  return t;
}

module.exports = ({ test, skip }) => {
  const driver = harness.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("DN1 a LIVE battle registers both sides with roles, the role member spawns with its role profile, "
    + "manual retarget leaves registered sides alone, the exit releases both fleets", () => {
    const s = harness.setup(driver);
    try {
      const tools = fakeTools();
      const id = s.mk(SYS, null, COMP_A);
      const svc = s.start({ materialization: { dangerNpc: { enabled: true, dpsFits: false } },
        adapter: { dangerNpcTools: () => {
          tools.toolReads += 1;
          return { ok: true, tools };
        } } });
      assert.deepStrictEqual(svc.runPass().materialized, [id]);
      const spawns = s.calls("spawnShip").map((c, i) => ({ entityId: 5001 + i, profileId: c[2] }));
      const logi = spawns.find((x) => x.profileId === ROLE_PROFILE);
      assert.ok(logi, JSON.stringify(spawns));
      const regs = tools.calls.filter((c) => c[0] === "registerFleet").map((c) => c[1]);
      assert.deepStrictEqual(regs.map((r) => [r.key, r.client, r.systemId]),
        [[`lne:${id}:A`, "livingNewEden", SYS], [`lne:${id}:B`, "livingNewEden", SYS]]);
      const sideA = regs[0].members.map((m) => m.entityId);
      const sideB = regs[1].members.map((m) => m.entityId);
      assert.deepStrictEqual([regs[0].enemyIds, regs[1].enemyIds], [sideB, sideA]);
      assert.deepStrictEqual(regs[0].members.find((m) => m.entityId === logi.entityId),
        { entityId: logi.entityId, role: "logistics", fitId: "logi_fit" });
      assert.ok(regs[0].members.concat(regs[1].members).filter((m) => m.entityId !== logi.entityId)
        .every((m) => m.role === "dps" && m.fitId === undefined));
      assert.deepStrictEqual([s.count("dangerNpc.fleetsRegistered"), s.count("dangerNpc.roleShips.logistics"),
        s.count("dangerNpc.roleShips.dps"), s.count("dangerNpc.noFit")], [2, 1, 3, 0]);

      s.npc.alive.delete(sideB[0]);
      svc.runPass();
      assert.deepStrictEqual(s.calls("orderAttack"), [], "registered sides are driven by dangerNPC");

      const grace = s.env.cfg.materialization.exitGraceMs;
      s.presence.observed.delete(SYS);
      const t0 = s.env.clock.now();
      svc.runPass();
      s.env.clock.set(t0 + grace);
      assert.deepStrictEqual(svc.runPass().exited, [id]);
      assert.deepStrictEqual(tools.calls.filter((c) => c[0] === "releaseFleet").map((c) => c[1]),
        [`lne:${id}:A`, `lne:${id}:B`]);
    } finally {
      s.env.close();
    }
  });

  needsDriver("DN2 flag off: no API read and the same orders as before; an API refusal counts its reason once "
    + "and the battle runs as before", () => {
    const run = (materialization, toolsResult) => {
      const s = harness.setup(driver);
      try {
        let reads = 0;
        const id = s.mk(SYS);
        const svc = s.start({ materialization, adapter: { dangerNpcTools: () => {
          reads += 1;
          return toolsResult;
        } } });
        assert.deepStrictEqual(svc.runPass().materialized, [id]);
        s.npc.alive.delete(5003);
        svc.runPass();
        return { reads, orders: s.calls("orderAttack"), profiles: s.calls("spawnShip").map((c) => c[2]),
          skipped: s.count("dangerNpc.skipped.API_MISMATCH"), registered: s.count("dangerNpc.fleetsRegistered") };
      } finally {
        s.env.close();
      }
    };
    const off = run({ dangerNpc: { enabled: false, dpsFits: false } }, { ok: true, tools: fakeTools() });
    assert.strictEqual(off.reads, 0);
    assert.deepStrictEqual(off.orders, [["orderAttack", SYS, 5001, 5004]]);
    const refused = run({ dangerNpc: { enabled: true, dpsFits: false } }, { ok: false, reason: "API_MISMATCH" });
    assert.deepStrictEqual([refused.orders, refused.profiles, refused.skipped, refused.registered],
      [off.orders, off.profiles, 1, 0]);
  });
};
