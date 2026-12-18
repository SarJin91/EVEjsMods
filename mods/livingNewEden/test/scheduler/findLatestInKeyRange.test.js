"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { upScheduledEvents, upScheduledEventsLiveIndex } = require("../../lib/scheduler/schema");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createEventStore } = require("../../lib/scheduler/eventStore");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const START_MS = 1760000000000;
const F = 500019;
const PREFIX = `strategy:review:${F}:`;
const RANGE = Object.freeze({ fromKey: PREFIX, toKey: `strategy:review:${F};` });

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function withDb(driver, rows, fn) {
  const db = new driver.Database(":memory:");
  try {
    upScheduledEvents(db);
    upScheduledEventsLiveIndex(db);
    const ins = db.prepare(`INSERT INTO world_scheduled_events (event_id, idempotency_key, event_type, aggregate_type,
      aggregate_id, priority, due_at, payload, payload_hash, state, attempts, last_error, outcome, created_at,
      claimed_at, finished_at, version) VALUES (?, ?, 'STRATEGY_REVIEW', 'faction', ?, 3, ?, '{}', ?, ?, 0, ?, ?, 0,
      ?, ?, 1)`);
    for (const [id, key, state, dueAt] of rows) {
      ins.run(id, key, String(F), dueAt, "0".repeat(64), state, state === "QUARANTINED" ? "boom" : null,
        state === "DONE" ? "OK" : null, state === "CLAIMED" ? 1 : null,
        state === "DONE" || state === "QUARANTINED" ? 2 : null);
    }
    const clock = createManualClock(START_MS);
    const events = createEventStore({ clock, ids: createIdGenerator({ clock, rng: createRng(3) }),
      limits: { maxPayloadBytes: 4096, maxAttempts: 5, retryBaseMs: 1000, retryMaxMs: 60000 } });
    db.exec("BEGIN");
    try {
      return fn(events, db);
    } finally {
      db.exec("ROLLBACK");
    }
  } finally {
    db.close();
  }
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("find-latest-in-key-range: a live event wins over a newer DONE one; other factions stay out", () => {
    const rows = [
      ["ev-live", `${PREFIX}10`, "QUEUED", 1000],
      ["ev-done", `${PREFIX}12`, "DONE", 5000],
      ["ev-other", `strategy:review:${F}0:99`, "QUEUED", 9000],
      ["ev-next", `strategy:review:${F + 1}:99`, "RETRY", 9000],
    ];
    withDb(driver, rows, (events, db) => {
      const r = events.findLatestInKeyRange(db, RANGE);
      assert.deepStrictEqual([r.ok, r.found, r.event.eventId, r.event.state, r.event.dueAt],
        [true, true, "ev-live", "QUEUED", 1000]);
    });
  });

  needsDriver("find-latest-in-key-range: without a live event the newest one in any state is returned", () => {
    const rows = [
      ["ev-old", `${PREFIX}10`, "DONE", 1000],
      ["ev-quar", `${PREFIX}11`, "QUARANTINED", 3000],
      ["ev-mid", `${PREFIX}9`, "DONE", 2000],
    ];
    withDb(driver, rows, (events, db) => {
      const r = events.findLatestInKeyRange(db, RANGE);
      assert.deepStrictEqual([r.found, r.event.eventId, r.event.state, r.event.lastError],
        [true, "ev-quar", "QUARANTINED", "boom"]);
    });
  });

  needsDriver("find-latest-in-key-range: equal due times pick the larger event id among live events", () => {
    const rows = [
      ["ev-a", `${PREFIX}20`, "RETRY", 4000],
      ["ev-b", `${PREFIX}3`, "CLAIMED", 4000],
      ["ev-c", `${PREFIX}7`, "QUEUED", 1000],
      ["ev-z", `${PREFIX}9`, "DONE", 9000],
    ];
    withDb(driver, rows, (events, db) => {
      assert.strictEqual(events.findLatestInKeyRange(db, RANGE).event.eventId, "ev-b");
    });
  });

  needsDriver("find-latest-in-key-range: with a live event the DONE history is neither sorted nor scanned", () => {
    const rows = [];
    for (let i = 0; i < 5000; i += 1) rows.push([`ev-d${i}`, `${PREFIX}${i}`, "DONE", 10 + i]);
    rows.push(["ev-live", `${PREFIX}5000`, "QUEUED", 6000]);
    withDb(driver, rows, (events, db) => {
      const prepared = [];
      const tx = {
        inTransaction: true,
        prepare(sql) {
          const stmt = db.prepare(sql);
          const entry = { sql, calls: 0 };
          prepared.push(entry);
          return new Proxy(stmt, {
            get(target, prop) {
              const v = target[prop];
              if (typeof v !== "function") return v;
              return (...args) => { entry.calls += 1; return v.apply(target, args); };
            },
          });
        },
      };
      const r = events.findLatestInKeyRange(tx, RANGE);
      assert.deepStrictEqual([r.found, r.event.eventId], [true, "ev-live"]);
      const used = prepared.filter((p) => p.calls > 0);
      assert.strictEqual(used.length, 1);
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${used[0].sql}`).all(RANGE.fromKey, RANGE.toKey)
        .map((p) => p.detail).join(" | ");
      assert.ok(plan.includes("world_scheduled_events_live"), plan);
      assert.ok(!plan.includes("TEMP B-TREE") && !plan.includes("autoindex"), plan);
    });
  });

  needsDriver("find-latest-in-key-range: an empty range is found:false; bad input and no tx are refused", () => {
    withDb(driver, [["ev-x", `strategy:review:${F + 1}:1`, "QUEUED", 1]], (events, db) => {
      assert.deepStrictEqual(events.findLatestInKeyRange(db, RANGE), { ok: true, found: false });
      assert.strictEqual(events.findLatestInKeyRange(db, { fromKey: RANGE.toKey, toKey: RANGE.fromKey }).reason,
        "SCHEDULER_INVALID_INPUT");
      assert.strictEqual(events.findLatestInKeyRange({ inTransaction: false }, RANGE).reason, "TX_REQUIRED");
    });
  });
};
