"use strict";

const assert = require("node:assert");
const {
  createEntry, isDue, advance, pause, applyCycleResult, cycleOk, cycleFail, createTickBudget, rotate,
  nextDue,
} = require("../../lib/core/cycleSchedule");

module.exports = ({ test }) => {
  test("CB4 cycleSchedule: due/advance without drift (+= durationMs), a backlog of more than one cycle resets to "
    + "simMs, pause after a failed CycleResult; tick budget: limit, deferred, reset at a new nowMs", () => {
    const e = createEntry(77, "volley");
    assert.deepStrictEqual(e, { id: 77, kind: "volley", nextAtSimMs: 0, applyAtSimMs: null, targetId: null,
      lastReason: null });
    assert.strictEqual(isDue(e, 0), true, "a new entry is due at once");

    advance(e, 1000, 100000);
    assert.strictEqual(e.nextAtSimMs, 101000);
    assert.strictEqual(isDue(e, 100999), false);
    assert.strictEqual(isDue(e, 101000), true);
    advance(e, 1000, 101400);
    assert.strictEqual(e.nextAtSimMs, 102000);
    advance(e, 1000, 103000);
    assert.strictEqual(e.nextAtSimMs, 103000);
    assert.strictEqual(isDue(e, 103000), true);
    advance(e, 1000, 105500);
    assert.strictEqual(e.nextAtSimMs, 106500);
    assert.strictEqual(e.lastReason, null);

    pause(e, 2000, 106500, "NO_AMMO");
    assert.strictEqual(e.nextAtSimMs, 108500);
    assert.strictEqual(e.lastReason, "NO_AMMO");

    assert.deepStrictEqual(cycleOk(3000, { hit: true }), { ok: true, durationMs: 3000, data: { hit: true } });
    assert.deepStrictEqual(cycleFail("NO_SNAPSHOT", null), { ok: false, reason: "NO_SNAPSHOT", retryMs: null });
    applyCycleResult(e, cycleOk(3000, {}), 108500, 2000);
    assert.strictEqual(e.nextAtSimMs, 111500);
    assert.strictEqual(e.lastReason, null, "an ok cycle clears the last reason");
    applyCycleResult(e, cycleFail("TARGET_GONE", 4000), 111500, 2000);
    assert.strictEqual(e.nextAtSimMs, 115500);
    applyCycleResult(e, cycleFail("ERROR", null), 115500, 2000);
    assert.strictEqual(e.nextAtSimMs, 117500, "retryMs null -> the caller's fallback (combatReacquireMs)");
    assert.strictEqual(e.lastReason, "ERROR");
    applyCycleResult(e, null, 117500, 2000);
    assert.strictEqual(e.lastReason, "ERROR", "no result = an error, paused by the fallback");
    assert.strictEqual(e.nextAtSimMs, 119500);

    const budget = createTickBudget(2);
    assert.deepStrictEqual([budget.take(500), budget.take(500), budget.take(500), budget.take(500)],
      [true, true, false, false]);
    assert.strictEqual(budget.used, 2);
    assert.strictEqual(budget.deferred, 2);
    assert.strictEqual(budget.take(1000), true, "a new tick (nowMs) resets the budget");
    assert.strictEqual(budget.used, 1);
    assert.strictEqual(budget.deferred, 0);
    assert.strictEqual(createTickBudget(0).take(1), false, "limit 0 lets nothing through");
  });

  test("CS-N1 nextDue: the first shot counts from now, a late one from its plan, a lag of two cycles or of maxLagMs "
    + "(the greater) drops the backlog; a tracked entry is armed by a shot and disarmed by a pause, others keep their "
    + "shape", () => {
    assert.strictEqual(nextDue(1000, false, 4000, 1300, 4000), 5300);
    assert.strictEqual(nextDue(1000, true, 4000, 1300, 4000), 5000);
    assert.strictEqual(nextDue(1000, undefined, 4000, 1300, 4000), 5000);
    assert.strictEqual(nextDue(1000, true, 4000, 8999, 4000), 5000);
    assert.strictEqual(nextDue(1000, true, 4000, 9000, 4000), 13000);
    assert.strictEqual(nextDue(1000, true, 1000, 4999, 4000), 2000);
    assert.strictEqual(nextDue(1000, true, 1000, 5000, 4000), 6000);
    assert.strictEqual(nextDue(1000, true, 1000, 3000, 0), 4000, "no maxLagMs: two cycles");

    const e = { ...createEntry(1, "volley"), armed: false, nextAtSimMs: 1000 };
    advance(e, 1000, 1700, 4000);
    assert.deepStrictEqual([e.nextAtSimMs, e.armed], [2700, true]);
    applyCycleResult(e, cycleOk(1000, {}), 5200, 2000, 4000);
    assert.deepStrictEqual([e.nextAtSimMs, e.armed], [3700, true]);
    pause(e, 500, 5200, "X");
    assert.deepStrictEqual([e.nextAtSimMs, e.armed], [5700, false]);
    const plain = createEntry(2, "remote");
    advance(plain, 1000, 100);
    pause(plain, 500, 100, null);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(plain, "armed"), false);
  });

  test("CS-N2 at the shared limit a backlog waits a full cycle, a short delay keeps its plan; crowded covers this tick "
    + "and the one before", () => {
    assert.strictEqual(nextDue(1000, true, 1000, 2500, 4000, true), 3500);
    assert.strictEqual(nextDue(1000, true, 1000, 2500, 4000, false), 2000);
    assert.strictEqual(nextDue(1000, true, 1000, 1500, 4000, true), 2000);
    const b = createTickBudget(1);
    const seen = [];
    for (const [nowMs, takes] of [[1, 2], [2, 1], [3, 1]]) {
      for (let i = 0; i < takes; i += 1) b.take(nowMs);
      seen.push(b.crowded);
    }
    assert.deepStrictEqual(seen, [true, true, false]);
  });

  test("CS-N3 a shot owed from an earlier tick passes the full limit and takes no place of the new ones", () => {
    const b = createTickBudget(1);
    assert.deepStrictEqual([b.take(1), b.take(1), b.take(2, true), b.take(2), b.take(2)], [true, false, true, true,
      false]);
    assert.deepStrictEqual([b.used, b.deferred], [1, 1]);
  });

  test("CB-R1 rotate: a shifted copy by offset modulo the length; empty list, bad or negative offset are safe", () => {
    const list = ["a", "b", "c"];
    assert.deepStrictEqual([0, 1, 2, 3, 4].map((k) => rotate(list, k).join("")), ["abc", "bca", "cab", "abc", "bca"]);
    assert.deepStrictEqual(list, ["a", "b", "c"], "the input stays as it was");
    assert.notStrictEqual(rotate(list, 0), list);
    assert.deepStrictEqual(rotate(list, -1), ["c", "a", "b"]);
    assert.deepStrictEqual(rotate(list, "x"), ["a", "b", "c"]);
    assert.deepStrictEqual(rotate([], 5), []);
    assert.deepStrictEqual(rotate(null, 1), []);
  });
};
