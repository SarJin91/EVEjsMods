"use strict";

const assert = require("node:assert");
const { decide, landingSlots, WARP_COUNTER_NAMES } = require("../../lib/core/wingWarp");

const CFG = Object.freeze({ formationSpacingMeters: 1000, formationMaxDistanceMeters: 12000, formationLeadMs: 1000,
  formationWedgeAngleDeg: 45, wingWarpJoinRangeMeters: 20000, wingWarpCatchUpMs: 2000,
  wingWarpStartTimeoutMs: 5000, wingWarpMaxMs: 300000 });
const KEY = "100:1000000:0:0";
const SLOT = Object.freeze({ x: 1000000, y: 0, z: 1000 });

const ALIGNING = Object.freeze({ warpish: true, aligning: true, inWarp: false, key: KEY, dungeon: false,
  activatedAtMs: null });
const IN_WARP = Object.freeze({ ...ALIGNING, aligning: false, inWarp: true, activatedAtMs: 5000 });
const STOPPED = Object.freeze({ warpish: false, aligning: false, inWarp: false, key: null, dungeon: false,
  activatedAtMs: null });

function obs(extra = {}) {
  return { host: ALIGNING, copy: { warpish: false, aligning: false, inWarp: false }, recordState: "ACTIVE",
    blocker: null, distanceM: 1000, scrambled: false, nowMs: 1000, simNowMs: 1000, budgetLeft: 8, slot: SLOT,
    ...extra };
}

module.exports = ({ test }) => {
  test("WW1 happy path: ALIGN once, same key holds, RELEASE when the pilot is in warp, copy warp then LANDED; "
    + "two copies of formation none land on different points", () => {
    const a = decide(null, obs(), CFG);
    assert.strictEqual(a.action, "ALIGN");
    assert.deepStrictEqual([a.next.phase, a.next.key, a.next.slot], ["ALIGN", KEY, SLOT]);
    const h = decide(a.next, obs(), CFG);
    assert.deepStrictEqual([h.action, h.next], ["HOLD", a.next], "second tick sends no order");
    const r = decide(h.next, obs({ host: IN_WARP, nowMs: 2000 }), CFG);
    assert.deepStrictEqual([r.action, r.next.phase, r.next.releasedAtMs, r.next.hostActivatedAtMs],
      ["RELEASE", "WARP", 2000, 5000]);
    const w = decide(r.next, obs({ host: STOPPED, copy: { warpish: true, aligning: false, inWarp: true },
      nowMs: 2500 }), CFG);
    assert.deepStrictEqual([w.action, w.next.sawWarp, w.next.sawInWarp], ["HOLD", true, true],
      "the pilot does not count in the WARP phase");
    const l = decide(w.next, obs({ host: STOPPED, nowMs: 9000 }), CFG);
    assert.deepStrictEqual([l.action, l.next], ["LANDED", { phase: "LANDED", key: KEY }]);
    assert.deepStrictEqual(decide(l.next, obs({ host: STOPPED }), CFG), { action: "PASS", next: null });
    assert.strictEqual(decide(l.next, obs({ host: IN_WARP }), CFG).action, "HOLD", "landed before the pilot: hold");

    const slots = landingSlots({ formation: "none", order: new Map([[501, 0], [502, 1]]), count: 2, maxRadius: 0,
      hostPosition: { x: 0, y: 0, z: 0 }, targetPoint: { x: 1000000, y: 0, z: 0 }, cfg: CFG });
    assert.strictEqual(slots.size, 2);
    assert.notDeepStrictEqual(slots.get(501), slots.get(502));
    for (const p of slots.values()) {
      assert.ok(Math.hypot(p.x - 1000000, p.y, p.z) <= CFG.formationMaxDistanceMeters + 1, "around the landing point");
    }
    assert.ok(WARP_COUNTER_NAMES.includes("wingWarp.fallback.BUSY.DRONES"));
    assert.ok(WARP_COUNTER_NAMES.includes("wingWarp.refused.OTHER"));
  });

  test("WW2 fallbacks and cancel: CANCEL, ALIGN_STOPPED, START_TIMEOUT, TOO_FAR, DUNGEON, BUSY, RETURNING, "
    + "SCRAMBLED, NO_PLAN, no budget holds, catch-up after the delay, EXPIRE", () => {
    const aligned = decide(null, obs(), CFG).next;
    assert.deepStrictEqual(decide(aligned, obs({ host: STOPPED }), CFG), { action: "CANCEL", next: null });
    const released = decide(aligned, obs({ host: IN_WARP, nowMs: 2000 }), CFG).next;
    const seen = decide(released, obs({ copy: { warpish: true, aligning: true, inWarp: false }, nowMs: 2500 }), CFG);
    assert.strictEqual(seen.action, "HOLD");
    assert.strictEqual(decide(seen.next, obs({ nowMs: 3000 }), CFG).reason, "ALIGN_STOPPED");
    assert.strictEqual(decide(released, obs({ nowMs: 6999 }), CFG).action, "HOLD", "order queued before the timeout");
    assert.strictEqual(decide(released, obs({ nowMs: 7000 }), CFG).reason, "START_TIMEOUT");
    assert.strictEqual(decide(released, obs({ nowMs: 2000 + CFG.wingWarpMaxMs }), CFG).action, "EXPIRE");

    const copyAligning = { warpish: true, aligning: true, inWarp: false };
    assert.strictEqual(decide(released, obs({ copy: copyAligning, simNowMs: 6999 }), CFG).action, "HOLD");
    const caught = decide(released, obs({ copy: copyAligning, simNowMs: 7000 }), CFG);
    assert.deepStrictEqual([caught.action, caught.next.catchUpSent], ["CATCH_UP", true]);
    assert.strictEqual(decide(caught.next, obs({ copy: copyAligning, simNowMs: 9000 }), CFG).action, "HOLD",
      "one catch-up");

    const reason = (o, state = null) => decide(state, obs(o), CFG).reason;
    assert.strictEqual(reason({ distanceM: 20001 }), "TOO_FAR");
    assert.strictEqual(reason({ host: { ...ALIGNING, dungeon: true } }), "DUNGEON");
    assert.strictEqual(reason({ blocker: "DRONES" }), "BUSY.DRONES");
    assert.strictEqual(reason({ blocker: "TASK" }, aligned), "BUSY.TASK");
    assert.strictEqual(reason({ recordState: "RETURNING" }), "RETURNING");
    assert.strictEqual(reason({ host: IN_WARP, scrambled: true }), "SCRAMBLED");
    assert.strictEqual(reason({ host: { ...IN_WARP, key: null } }), "NO_PLAN");
    assert.strictEqual(reason({ slot: null }), "NO_PLAN");
    const wait = decide(null, obs({ host: { ...ALIGNING, key: null } }), CFG);
    assert.deepStrictEqual([wait.action, wait.reason], ["HOLD", "WAIT"]);
    const broke = decide(null, obs({ budgetLeft: 0 }), CFG);
    assert.deepStrictEqual([broke.action, broke.reason, broke.next], ["HOLD", "BUDGET", null]);
    assert.strictEqual(decide(aligned, obs({ host: IN_WARP, budgetLeft: 0 }), CFG).reason, "BUDGET");
    const moved = decide(aligned, obs({ host: { ...ALIGNING, key: "200:5:5:5" }, slot: { x: 5, y: 5, z: 5 } }), CFG);
    assert.deepStrictEqual([moved.action, moved.next.key], ["ALIGN", "200:5:5:5"], "new key -> new slot");
  });
};
