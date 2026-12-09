"use strict";

const assert = require("node:assert");
const { decide, decideSync, decideQueued, queuedKey, adoptOrderKey, landingSlots, WARP_COUNTER_NAMES,
  ENTITY_WARP_IN_LEAD_TICKS, SYNC_HOLD_MIN_MS } = require("../../lib/core/wingWarp");

const CFG = Object.freeze({ formationSpacingMeters: 1000, formationMaxDistanceMeters: 12000, formationLeadMs: 1000,
  formationWedgeAngleDeg: 45, wingWarpJoinRangeMeters: 20000, wingWarpCatchUpMs: 2000,
  wingWarpStartTimeoutMs: 5000, wingWarpMaxMs: 300000 });
const KEY = "100:1000000:0:0";
const SLOT = Object.freeze({ x: 1000000, y: 0, z: 1000 });

const ALIGNING = Object.freeze({ warpish: true, aligning: true, inWarp: false, key: KEY, hasDestinationKeys: false,
  activatedAtMs: null });
const IN_WARP = Object.freeze({ ...ALIGNING, aligning: false, inWarp: true, activatedAtMs: 5000 });
const STOPPED = Object.freeze({ warpish: false, aligning: false, inWarp: false, key: null, hasDestinationKeys: false,
  activatedAtMs: null });

function obs(extra = {}) {
  return { host: ALIGNING, copy: { warpish: false, aligning: false, inWarp: false }, recordState: "ACTIVE",
    distanceM: 1000, scrambled: false, nowMs: 1000, simNowMs: 1000, budgetLeft: 8, slot: SLOT,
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
    assert.deepStrictEqual(WARP_COUNTER_NAMES.filter((n) => n.includes("BUSY")), []);
    assert.ok(WARP_COUNTER_NAMES.includes("wingWarp.refused.OTHER"));
  });

  test("WW2 fallbacks and cancel: CANCEL, ALIGN_STOPPED, START_TIMEOUT, TOO_FAR, DUNGEON, RETURNING, "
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
    assert.strictEqual(reason({ host: { ...ALIGNING, site: "UNKNOWN" } }), "DUNGEON");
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

  test("WW3 warp into a site: OPEN aligns to slots around the clamped warp-in point, OPEN with the flag off -> "
    + "DUNGEON, ROOM -> DUNGEON_ROOM, PRIVATE -> DUNGEON_PRIVATE, destination keys without a site -> DUNGEON", () => {
    const cfg = { ...CFG, wingWarpIntoSitesEnabled: true };
    const site = (s, extra = {}) => ({ ...ALIGNING, hasDestinationKeys: true, site: s, ...extra });
    const gate = { x: 5e9, y: 0, z: 0 };
    const slots = landingSlots({ formation: "wedge", order: new Map([[501, 0], [502, 1]]), count: 2, maxRadius: 0,
      hostPosition: { x: 0, y: 0, z: 0 }, targetPoint: gate, cfg });
    const open = decide(null, obs({ host: site("OPEN"), slot: slots.get(501) }), cfg);
    assert.strictEqual(open.action, "ALIGN");
    for (const p of slots.values()) {
      assert.ok(Math.hypot(p.x - gate.x, p.y, p.z) <= cfg.formationMaxDistanceMeters + 1, "around the gate point");
    }
    assert.strictEqual(decide(null, obs({ host: site("OPEN") }), CFG).reason, "DUNGEON", "flag off");
    assert.strictEqual(decide(null, obs({ host: site("ROOM") }), cfg).reason, "DUNGEON_ROOM");
    assert.strictEqual(decide(null, obs({ host: site("PRIVATE") }), cfg).reason, "DUNGEON_PRIVATE");
    assert.strictEqual(decide(null, obs({ host: site(undefined) }), cfg).reason, "DUNGEON");
    assert.strictEqual(decide(null, obs({ host: site("NONE", { hasDestinationKeys: false }) }), cfg).action, "ALIGN");
    for (const name of ["wingWarp.fallback.DUNGEON_ROOM", "wingWarp.fallback.DUNGEON_PRIVATE", "wingWarp.site.OPEN"]) {
      assert.ok(WARP_COUNTER_NAMES.includes(name), name);
    }
  });

  test("WW4 sync: WAIT while the pilot is not aligned or has a queued change, TOGETHER on the pilot's activation "
    + "tick (snap when the copy is not aligned, no budget needed), a pilot already in warp -> JOIN at its stamp + 5 "
    + "or LATE; the mod tick holds SYNC and releases after the timeout; no catch-up after a sync warp", () => {
    const align = { phase: "ALIGN", key: KEY, joinAtStamp: null };
    const o = (extra = {}) => ({ stamp: 100, hostAligned: true, hostQueued: false, hostStamp: null, copyAligned: true,
      budgetLeft: 8, ...extra });
    assert.strictEqual(decideSync(align, o({ hostAligned: false })).action, "WAIT");
    assert.strictEqual(decideSync(align, o({ hostQueued: true })).action, "WAIT");
    assert.deepStrictEqual(decideSync(align, o()), { action: "TOGETHER", snap: false });
    assert.deepStrictEqual(decideSync(align, o({ copyAligned: false, budgetLeft: 0 })), { action: "TOGETHER",
      snap: true });
    assert.strictEqual(ENTITY_WARP_IN_LEAD_TICKS, 5);
    assert.deepStrictEqual(decideSync(align, o({ hostStamp: 98 })), { action: "SCHEDULE_JOIN", joinAtStamp: 103 });
    assert.deepStrictEqual(decideSync(align, o({ hostStamp: 95 })), { action: "JOIN", joinAtStamp: 100 });
    assert.strictEqual(decideSync(align, o({ hostStamp: 90 })).action, "LATE");
    const join = { phase: "JOIN", key: KEY, joinAtStamp: 103 };
    assert.strictEqual(decideSync(join, o({ stamp: 102 })).action, "WAIT");
    assert.deepStrictEqual(decideSync(join, o({ stamp: 103 })), { action: "JOIN", joinAtStamp: 103 });
    assert.strictEqual(decideSync(join, o({ stamp: 103, budgetLeft: 0 })).action, "LATE");
    assert.strictEqual(decideSync(join, o({ stamp: 104 })).action, "LATE");

    const aligned = decide(null, obs({ sync: true }), CFG).next;
    const held = decide(aligned, obs({ sync: true, host: IN_WARP, simNowMs: 5000 }), CFG);
    assert.deepStrictEqual([held.action, held.reason], ["HOLD", "SYNC"]);
    const timedOut = decide(held.next, obs({ sync: true, host: IN_WARP, simNowMs: 5000 + SYNC_HOLD_MIN_MS }), CFG);
    assert.deepStrictEqual([timedOut.action, timedOut.syncTimeout], ["RELEASE", true]);
    assert.strictEqual(decide({ ...aligned, phase: "JOIN", joinAtStamp: 103 }, obs({ sync: true }), CFG).action,
      "HOLD");
    assert.strictEqual(decide({ ...aligned, syncFailed: true }, obs({ sync: true, host: IN_WARP }), CFG).action,
      "RELEASE");
    const late = decide(null, obs({ sync: true, host: IN_WARP }), CFG);
    assert.strictEqual(late.action, "ALIGN", "a pilot already in warp: register the copy for the hook");
    const synced = { ...timedOut.next, syncMode: "TOGETHER", catchUpSent: false, hostActivatedAtMs: 0 };
    const copyAligning = { warpish: true, aligning: true, inWarp: false };
    assert.strictEqual(decide(synced, obs({ copy: copyAligning, simNowMs: 9000 }), CFG).action, "HOLD",
      "no catch-up after a sync warp");
  });

  test("WW5 sync hold: the mod tick does not release a copy waiting for JOIN at the pilot's stamp + 5, even when "
    + "the sim clock is past that tick's time or wingWarpStartTimeoutMs is below five ticks; it releases two ticks "
    + "later", () => {
    assert.strictEqual(SYNC_HOLD_MIN_MS, (ENTITY_WARP_IN_LEAD_TICKS + 2) * 1000);
    const join = { ...decide(null, obs({ sync: true }), CFG).next, phase: "JOIN", joinAtStamp: 105 };
    for (const cfg of [CFG, { ...CFG, wingWarpStartTimeoutMs: 1000 }]) {
      for (const simNowMs of [5000 + 5000, 5000 + 5600, 5000 + SYNC_HOLD_MIN_MS - 1]) {
        const out = decide(join, obs({ sync: true, host: IN_WARP, simNowMs }), cfg);
        assert.deepStrictEqual([out.action, out.reason], ["HOLD", "SYNC"], `simNow ${simNowMs}`);
      }
      const out = decide(join, obs({ sync: true, host: IN_WARP, simNowMs: 5000 + SYNC_HOLD_MIN_MS }), cfg);
      assert.deepStrictEqual([out.action, out.syncTimeout], ["RELEASE", true]);
    }
    const long = { ...CFG, wingWarpStartTimeoutMs: 20000 };
    assert.strictEqual(decide(join, obs({ sync: true, host: IN_WARP, simNowMs: 24999 }), long).action, "HOLD");
    assert.strictEqual(decide(join, obs({ sync: true, host: IN_WARP, simNowMs: 25000 }), long).action, "RELEASE");
  });

  test("WW6 queued pilot order: TOGETHER (snap unless aligned) only for an aligned pilot with a queued warp and a "
    + "copy that may join; the queued key is adopted by the pilot's applied warp with the same order key only", () => {
    const o = (extra = {}) => ({ hostQueuedWarp: true, hostAligned: true, recordState: "ACTIVE",
      host: { site: "NONE", hasDestinationKeys: false }, distanceM: 1000, scrambled: false, slot: SLOT,
      copyAligned: false, ...extra });
    assert.deepStrictEqual(decideQueued(null, o(), CFG), { action: "TOGETHER", snap: true });
    assert.deepStrictEqual(decideQueued({ phase: "ALIGN", key: KEY }, o({ copyAligned: true }), CFG),
      { action: "TOGETHER", snap: false });
    assert.strictEqual(decideQueued({ phase: "LANDED", key: KEY }, o(), CFG).action, "TOGETHER");
    const skip = (state, extra, cfg = CFG) => decideQueued(state, o(extra), cfg).reason;
    assert.strictEqual(skip({ phase: "WARP" }, {}), "PHASE");
    assert.strictEqual(skip({ phase: "ALIGN", syncFailed: true }, {}), "PHASE");
    assert.strictEqual(skip(null, { hostQueuedWarp: false }), "NOT_QUEUED");
    assert.strictEqual(skip(null, { hostAligned: false }), "HOST_ALIGNING");
    assert.strictEqual(skip(null, { distanceM: 20001 }), "TOO_FAR");
    assert.strictEqual(skip(null, { recordState: "RETURNING" }), "RETURNING");
    assert.strictEqual(skip(null, { host: { site: "ROOM", hasDestinationKeys: true } },
      { ...CFG, wingWarpIntoSitesEnabled: true }), "DUNGEON_ROOM");
    assert.strictEqual(skip(null, { scrambled: true }), "SCRAMBLED");
    assert.strictEqual(skip(null, { slot: null }), "NO_PLAN");

    const queued = { phase: "WARP", key: queuedKey("1:2:3:0"), orderKey: "1:2:3:0" };
    assert.deepStrictEqual(adoptOrderKey(queued, { key: KEY, orderKey: "1:2:3:0" }),
      { phase: "WARP", key: KEY, orderKey: null });
    assert.strictEqual(adoptOrderKey(queued, { key: KEY, orderKey: "9:9:9:0" }), queued, "another order");
    assert.strictEqual(adoptOrderKey(queued, { key: null, orderKey: "1:2:3:0" }), queued, "pilot not warping");
    const plain = { phase: "WARP", key: KEY };
    assert.strictEqual(adoptOrderKey(plain, { key: "other", orderKey: "1:2:3:0" }), plain);
    assert.strictEqual(adoptOrderKey(null, { key: KEY }), null);
    assert.ok(WARP_COUNTER_NAMES.includes("wingWarp.sync.snapFailed"));
    assert.ok(WARP_COUNTER_NAMES.includes("wingWarp.sync.queued"));
  });
};
