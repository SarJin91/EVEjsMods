"use strict";

const assert = require("node:assert");

const { VERDICT } = require("../../lib/strategy/activity/verdict");
const { buildActivityView } = require("../../lib/strategy/activity/activityView");

const I = 900000;
const NOW = 1000 * I;
const F = 500019;
const LIVE = Object.freeze(["QUEUED", "RETRY", "CLAIMED"]);

const schedule = Object.freeze({ bucketOf: (f, t) => Math.floor(t / I), dueOf: (f, b) => b * I,
  reviewKey: (f, b) => `strategy:review:${f}:${b}`, nextOf: (f, at) => ({ dueAt: (Math.floor(at / I) + 1) * I }) });

function fakeScheduler(events) {
  const byKey = (key) => events.find((e) => e.idempotencyKey === key) || null;
  return {
    getStatus: () => ({ state: "ready" }),
    findByKey: (key) => {
      const e = byKey(key);
      return e ? { ok: true, found: true, event: e } : { ok: true, found: false };
    },
    findLatestInKeyRange: ({ fromKey, toKey }) => {
      const hits = events.filter((e) => e.idempotencyKey >= fromKey && e.idempotencyKey < toKey)
        .sort((a, b) => Number(LIVE.includes(b.state)) - Number(LIVE.includes(a.state)) || b.dueAt - a.dueAt);
      return hits.length > 0 ? { ok: true, found: true, event: hits[0] } : { ok: true, found: false };
    },
  };
}

function factionOf(events, opts) {
  const o = opts || {};
  const view = buildActivityView({
    store: { isOpen: () => true, transaction: (name, fn) => ({ ok: true, value: fn({ inTransaction: true }) }) },
    repository: { listFactions: () => ({ ok: true, records: [{ factionId: F, status: "ACTIVE" }] }),
      getChangeCount: () => 1 },
    registry: { listActiveFactions: () => [{ factionId: F }], getCampaignsForFaction: () => [] },
    getStatus: () => ({ state: "running", reason: null, seq: 1, seed: { state: "done" },
      ai: { state: "on", reason: null }, campaigns: [] }),
    clock: { now: () => NOW },
    config: { observer: { factionActivityMaxItems: 5, factionActivityStaleFactor: 3, factionActivityRefreshMs: 15000 },
      strategy: { reviewIntervalMs: I, maxFleetsReadPerReview: 64 }, siege: { maxOpenSieges: 10 } },
    getGovernor: () => ({ admits: (workClass) => workClass !== o.heldClass }),
    getAiService: () => ({ getMemory: () => null, getSeq: () => 1, getStatus: () => ({ lastRefusal: null }),
      schedule }),
    scheduler: fakeScheduler(events),
  });
  const data = view.getData();
  assert.strictEqual(data.available, true, JSON.stringify(data));
  return data.factions[0];
}

const event = (bucket, state, workClass) => Object.freeze({ idempotencyKey: schedule.reviewKey(F, bucket), state,
  attempts: 0, lastError: null, dueAt: schedule.dueOf(F, bucket), workClass: workClass || "STRATEGY" });

module.exports = ({ test }) => {
  test("activity-review-event: the first review queued two buckets before bucketOf(now) is found; "
    + "the verdict is WAITING overdue, not ERROR", () => {
    const bucket = schedule.bucketOf(F, NOW) - 2;
    const f = factionOf([event(bucket, "QUEUED")]);
    assert.notStrictEqual(f.verdict.code, VERDICT.ERROR, f.verdict.sentence);
    assert.strictEqual(f.verdict.code, VERDICT.WAITING, f.verdict.sentence);
    assert.ok(f.verdict.sentence.includes("overdue ~30 min"), f.verdict.sentence);
    assert.deepStrictEqual(f.plans.reviewEvent, { state: "QUEUED", attempts: 0, lastError: null });
    assert.strictEqual(f.plans.nextReviewAt, schedule.dueOf(F, bucket));
    const held = factionOf([event(bucket, "QUEUED")], { heldClass: "STRATEGY" });
    assert.ok(held.verdict.sentence.includes("server under load"), held.verdict.sentence);
  });

  test("activity-review-event: the broken-chain ERROR stays only when the faction has no live review event", () => {
    const bucket = schedule.bucketOf(F, NOW) + 1;
    const none = factionOf([{ ...event(bucket, "QUEUED"), idempotencyKey: schedule.reviewKey(F + 1, bucket) }]);
    assert.strictEqual(none.verdict.code, VERDICT.ERROR, none.verdict.sentence);
    assert.ok(none.verdict.sentence.includes("review chain is broken"), none.verdict.sentence);
    const doneOnly = factionOf([event(schedule.bucketOf(F, NOW) - 1, "DONE")]);
    assert.strictEqual(doneOnly.verdict.code, VERDICT.ERROR, doneOnly.verdict.sentence);
    const quarantined = factionOf([{ ...event(schedule.bucketOf(F, NOW) - 3, "QUARANTINED"), lastError: "boom" }]);
    assert.strictEqual(quarantined.verdict.code, VERDICT.ERROR);
    assert.ok(quarantined.verdict.sentence.includes("quarantined"), quarantined.verdict.sentence);
  });
};
