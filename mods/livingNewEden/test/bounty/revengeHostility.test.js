"use strict";

const assert = require("node:assert");

const { harness: H } = require("./revengeLive.test");

const NAVY = 9400001;
const RAT = 9400002;

function fakeHostility(hunt) {
  const h = { hostiles: [], getterCalls: 0 };
  Object.assign(h, {
    getStatus: () => ({ state: "ready" }),
    scan(input) {
      hunt.calls.push(["hostilityScan", input]);
      return { ok: true, hostiles: h.hostiles.map((x) => ({ ...x })) };
    },
    sync(input) {
      hunt.calls.push(["hostilitySync", input]);
      return { ok: true, engaged: [], kept: [], released: [], refused: [], responded: [], countered: [],
        uncountered: [] };
    },
    releaseOwner(ownerKey) {
      hunt.calls.push(["hostilityRelease", ownerKey]);
      return { ok: true, released: 0 };
    },
  });
  return h;
}

function start(opened, over) {
  const P = H.settings(over);
  const rev = H.revengeRow(opened, P);
  const ref = {};
  const r = H.rig(opened, P, { deps: { getNpcHostility: () => {
    ref.h.getterCalls += 1;
    return ref.h;
  } } });
  ref.h = fakeHostility(r.hunt);
  const t1 = H.T0 + 1000;
  r.pass(t1);
  const ids = r.scene.of("mark")[0][1];
  return { ...r, hostility: ref.h, rev, ids, t1, key: `revenge:${rev.revengeId}` };
}

const roster = (c) => c[1].attackers.map((a) => [a.entityId, a.targetId]);
const names = (hunt) => hunt.calls.map((c) => c[0]);

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  if (!driver.ok) {
    skip("RH1 revenge squads as an npcHostility owner", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("RH1 revenge squad as an npcHostility owner: flag off untouched, quarry share on the NPC attacker, sync "
    + "before attackTargets, zeros before a warp, NPCs alone are no contact, finish releases the owner", () => {
    H.withStore(driver, (opened) => {
      const off = start(opened, {});
      off.hostility.hostiles = [{ entityId: NAVY, attackingId: off.ids[0] }];
      off.hunt.moveOwn({ x: 1000, y: 0, z: 0 });
      off.pass(off.t1 + 1000);
      assert.strictEqual(off.hostility.getterCalls, 0, "flag off: the core is never asked");
      assert.deepStrictEqual(off.hunt.of("attack").map((c) => c[1]), [off.ids]);
      off.svc.stop();
    });

    H.withStore(driver, (opened) => {
      const on = start(opened, { revengeNpcHostilityEnabled: true });
      assert.ok(on.ids.length >= 2, String(on.ids.length));
      on.hostility.hostiles = [{ entityId: NAVY, attackingId: on.ids[0] }];
      on.hunt.moveOwn({ x: 1000, y: 0, z: 0 });
      on.hunt.calls.length = 0;
      on.pass(on.t1 + 1000);
      const sync = on.hunt.calls.find((c) => c[0] === "hostilitySync");
      assert.deepStrictEqual([sync[1].ownerKey, sync[1].profileFlag, sync[1].replaceOrders, sync[1].counterPriority],
        [on.key, true, true, "attackerFirst"]);
      assert.deepStrictEqual(roster(sync), on.ids.map((id) => [id, id === on.ids[0] ? NAVY : 0]),
        "the ship under fire counters, the rest stays on the killer");
      assert.ok(names(on.hunt).indexOf("hostilitySync") < names(on.hunt).indexOf("attack"), "sync first");
      assert.deepStrictEqual(on.hunt.of("attack").map((c) => [c[1], c[2]]), [[on.ids.slice(1), [H.KILLER_SHIP]]],
        "no attackTargets for the npc ship, never the NPC as a target");
      assert.strictEqual(on.counters().revengeEngaged, 1);

      on.hunt.players.set(H.SYS, []);
      on.pass(on.t1 + 2000);
      on.pass(on.t1 + 2000 + H.base().playerHunt.exitGraceMs);
      assert.strictEqual(H.rowOf(opened, on.rev.revengeId).state, "DONE");
      assert.deepStrictEqual(on.hunt.of("hostilityRelease").map((c) => c[1]), [on.key], "finish releases once");
      on.svc.stop();
    });

    H.withStore(driver, (opened) => {
      const npcOnly = start(opened, { revengeNpcHostilityEnabled: true });
      npcOnly.hostility.hostiles = [{ entityId: NAVY, attackingId: npcOnly.ids[0] }];
      npcOnly.pass(npcOnly.t1 + 1000);
      assert.strictEqual(npcOnly.counters().revengeEngaged, 0, "a fight with the navy alone is no contact");
      assert.ok(npcOnly.hunt.of("attack").every((c) => !c[2].includes(NAVY)));
      npcOnly.svc.stop();
    });

    H.withStore(driver, (opened) => {
      const HP = H.base().playerHunt;
      const warp = start(opened, { revengeNpcHostilityEnabled: true });
      warp.hostility.hostiles = [{ entityId: RAT, attackingId: 0 }];
      warp.hunt.calls.length = 0;
      warp.pass(warp.t1 + HP.scanCycleMs);
      const order = names(warp.hunt).filter((n) => n === "hostilitySync" || n === "warp");
      assert.deepStrictEqual(order, ["hostilitySync", "warp"], "the sync goes before the warp");
      assert.deepStrictEqual(roster(warp.hunt.calls.find((c) => c[0] === "hostilitySync")),
        warp.ids.map((id) => [id, 0]), "a moving squad sends zeros");
      warp.svc.stop();
    });
  });
};
