"use strict";

const assert = require("node:assert");

const { VERDICT, judgeFaction } = require("../../lib/strategy/activity/verdict");

const I = 900000;
const NOW = 1000 * I;
const MINUTE = 60000;

function firstReview(over) {
  return { now: NOW, intervalMs: I, staleFactor: 3, startedAt: NOW - MINUTE,
    strategy: { state: "running", reason: null, aiState: "on", aiReason: null, seedState: "done" },
    failedServices: [], row: { status: "ACTIVE", lastReviewAt: null }, memory: null,
    reviewEvent: { found: true, state: "QUEUED", attempts: 0, lastError: null, dueAt: NOW - 20 * MINUTE },
    activityCount: 0, lastRefusal: null, nextReviewAt: NOW - 20 * MINUTE, ...over };
}

module.exports = ({ test }) => {
  test("verdict: a first review past its due time reads overdue, not in ~-", () => {
    const v = judgeFaction(firstReview());
    assert.strictEqual(v.code, VERDICT.WAITING, v.sentence);
    assert.strictEqual(v.sentence, "Waiting for the first review after start (overdue ~20 min).");
    const held = judgeFaction(firstReview({ governorHold: true }));
    assert.strictEqual(held.sentence, "Waiting for the first review after start (overdue ~20 min — server under load).");
    const ahead = judgeFaction(firstReview({ nextReviewAt: NOW + 5 * MINUTE }));
    assert.strictEqual(ahead.sentence, "Waiting for the first review after start (in ~5 min).");
  });
};
