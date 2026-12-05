"use strict";

const EVENT_BYTES = 200;
const NEWS_EVENT = Object.freeze({
  ALLIANCE_FOUNDED: "POP_ALLIANCE_FOUNDED",
  ALLIANCE_DISSOLVED: "POP_ALLIANCE_DISSOLVED",
  ALLIANCE_WAR: "POP_ALLIANCE_WAR",
  ALLIANCE_PEACE: "POP_ALLIANCE_PEACE",
  CLAIM_WON: "POP_CORP_CLAIM_WON",
  CLAIM_LOST: "POP_CORP_CLAIM_LOST",
  HULLS_UP: "POP_CORP_HULLS_UP",
  HULLS_DOWN: "POP_CORP_HULLS_DOWN",
  CORP_BANKRUPT: "POP_CORP_BANKRUPT",
});

function createNewsFeed(opts) {
  const max = Number.isSafeInteger(opts && opts.max) && opts.max >= 1 ? opts.max : 1;
  const onDrop = opts && typeof opts.onDrop === "function" ? opts.onDrop : () => {};
  const ring = new Array(max);
  let head = 0;
  let count = 0;
  let nextSeq = 1;

  function push(e) {
    if (!e || typeof e.key !== "string" || e.key === "" || typeof e.kind !== "string") return;
    const event = Object.freeze({ seq: nextSeq, key: e.key, kind: e.kind,
      at: Number.isSafeInteger(e.at) ? e.at : 0, systemId: Number.isSafeInteger(e.systemId) ? e.systemId : null,
      a: typeof e.a === "string" ? e.a : null, b: typeof e.b === "string" ? e.b : null,
      n: Number.isSafeInteger(e.n) ? e.n : null, m: Number.isSafeInteger(e.m) ? e.m : null });
    nextSeq += 1;
    if (count === max) {
      ring[head] = event;
      head = (head + 1) % max;
      onDrop();
      return;
    }
    ring[(head + count) % max] = event;
    count += 1;
  }

  function listAfter(afterSeq, limit) {
    // A cursor past the newest seq belongs to an earlier feed instance, so the read starts over.
    const after = Number.isSafeInteger(afterSeq) && afterSeq > 0 && afterSeq < nextSeq ? afterSeq : 0;
    const n = Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
    const oldest = nextSeq - count;
    const start = Math.max(after + 1, oldest);
    const dropped = Math.max(0, oldest - after - 1);
    const events = [];
    for (let seq = start; seq < nextSeq && events.length < n; seq += 1) {
      events.push(ring[(head + (seq - oldest)) % max]);
    }
    const next = events.length > 0 ? events[events.length - 1].seq : Math.max(after, start - 1);
    return { events, next, dropped };
  }

  return Object.freeze({ push, listAfter, size: () => count, approxBytes: () => count * EVENT_BYTES });
}

module.exports = { createNewsFeed, NEWS_EVENT };
