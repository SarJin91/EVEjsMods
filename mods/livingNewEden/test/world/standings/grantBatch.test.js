"use strict";

const assert = require("node:assert");

const S = require("../../../lib/world/standings/schema");
const { planCharacterPrune } = require("../../../lib/world/standings/pruneRules");
const { applyStandingGrantFrom, applyStandingBatchFrom } = require("../../../lib/adapter/standingWrite");
const { harness: H } = require("../../battle/settlement.test");
const { harness: T } = require("../standings.test");

const { GURISTAS } = T;
const CHARACTER = 7;
const KILLS = 5;
const BACKLOG = 150;
const RETRY_LATER_MS = 3600000;
const BATCH_OFF = Object.freeze({ EVEJS_LNE_STANDINGS_MAX_GRANTS_PER_BATCH: "1" });

function vendor() {
  const receipts = new Map();
  const standing = new Map();
  const v = { calls: 0, rows: 0, failing: false, receipts,
    applyStandingChanges(characterID, changes, options) {
      v.calls += 1;
      if (v.failing) throw new Error("vendor boom");
      const key = options.idempotencyKey;
      const fp = JSON.stringify({ characterID, changes });
      if (receipts.has(key)) {
        if (receipts.get(key).fp !== fp) return { success: false, errorMsg: "IDEMPOTENCY_KEY_REUSED" };
        return { success: true, duplicate: true, data: receipts.get(key).result };
      }
      const appliedChanges = changes.map((c) => {
        const id = `${characterID}:${c.ownerID}`;
        const before = standing.get(id) || 0;
        const after = c.rawChange > 0 ? before + (10 - before) * c.rawChange : before + (10 + before) * c.rawChange;
        standing.set(id, after);
        v.rows += 1;
        return { fromID: c.ownerID, toID: characterID, rawChange: c.rawChange, previousStanding: before, standing: after };
      });
      const result = { modifications: [], appliedChanges };
      receipts.set(key, { fp, result });
      return { success: true, data: result };
    },
    standingOf: (characterId, ownerId) => standing.get(`${characterId}:${ownerId}`) || 0 };
  return v;
}

function adapterOf(v) {
  return { applyStandingGrant: (grant, data) => applyStandingGrantFrom(v, grant, data),
    applyStandingGrantBatch: (batch, data) => applyStandingBatchFrom(v, batch, data),
    listStandingReceiptKeys: (characterId, prefix) => ({ ok: true, found: true,
      keys: [...v.receipts.keys()].filter((k) => k.startsWith(prefix)) }),
    checkStandingWrite: () => ({ ok: true }), readPirateFactionIds: () => ({ ok: true, ids: new Set([GURISTAS]) }) };
}

function boot(reopen, shared, v, env = {}) {
  const e = T.bootStd(reopen(), shared, env, v, { adapter: adapterOf(v) });
  T.seedSystem(e, H.S.N5, GURISTAS);
  return e;
}

function grant(e, atMs, characterId = CHARACTER) {
  const r = e.standings.onNpcKill({ characterId, victimFactionId: GURISTAS, systemId: H.S.N5, atMs });
  assert.strictEqual(r.outcome, "GRANTED", JSON.stringify(r));
  return r.factionId;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("GB1 grants of one character in a pass are one vendor call with the same standing as one call each",
    async () => {
      const run = (env, characterId) => H.withStore(driver, async (reopen) => {
        const shared = H.sharedOf();
        const v = vendor();
        const e = boot(reopen, shared, v, env);
        const base = shared.clock.now();
        let factionId = null;
        for (let i = 0; i < KILLS - 1; i += 1) {
          shared.clock.set(base + i * 2);
          factionId = grant(e, base + i, characterId);
          if (i !== 1) continue;
          shared.clock.set(base + i * 2 + 1);
          assert.strictEqual(e.standings.onNavyPenalty({ kind: "KILL", characterId, factionId, systemId: H.S.N5,
            atMs: base + i, victimId: 99 }).outcome, "CHARGED");
        }
        await T.passesAt(e, shared, base + KILLS * 2);
        const mine = (rows) => rows.filter((r) => r.k.startsWith(S.charRange(characterId).from)).map((r) => r.state);
        const out = { calls: v.calls, rows: v.rows, standing: v.standingOf(characterId, factionId),
          states: mine(T.outboxRows(e)), events: mine(T.grantEvents(e)), counters: e.standings.getStatus().counters };
        e.standings.stop("test");
        return out;
      });
      const single = await run(BATCH_OFF, CHARACTER);
      const batched = await run({}, CHARACTER + 1);
      assert.deepStrictEqual([single.calls, batched.calls], [KILLS, 1], "one record write instead of one per grant");
      assert.strictEqual(batched.rows, single.rows, "every grant is its own standing change");
      assert.strictEqual(batched.standing, single.standing, "the summed standing is identical");
      assert.deepStrictEqual(batched.states, Array(KILLS).fill("APPLIED"));
      assert.deepStrictEqual(batched.events, Array(KILLS).fill("DONE"));
      assert.deepStrictEqual([batched.counters.applied, batched.counters.batches, batched.counters.batchCovered],
        [KILLS, 1, KILLS - 1]);
    });

  needsDriver("GB2 a vendor throw on the batch keeps every grant pending and the next pass applies them once", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const v = vendor();
      const ref = vendor();
      const e = boot(reopen, shared, v);
      const base = shared.clock.now();
      let factionId = null;
      for (let i = 0; i < KILLS; i += 1) factionId = grant(e, base + i);
      v.failing = true;
      await T.passesAt(e, shared, base);
      assert.ok(v.calls > 0 && v.rows === 0, "called and nothing written");
      assert.ok(T.outboxRows(e).every((r) => r.state === "PENDING"), "no grant lost");
      v.failing = false;
      const failedCalls = v.calls;
      await T.passesAt(e, shared, base + RETRY_LATER_MS);
      assert.deepStrictEqual(T.outboxRows(e).map((r) => r.state), Array(KILLS).fill("APPLIED"));
      assert.deepStrictEqual([v.rows, v.calls - failedCalls], [KILLS, 1], "each grant written once, in one call");
      for (let i = 0; i < KILLS; i += 1) {
        ref.applyStandingChanges(CHARACTER, [{ ownerID: factionId, rawChange: e.config.standings.rawChangePerGrant }],
          { idempotencyKey: `ref${i}` });
      }
      assert.strictEqual(v.standingOf(CHARACTER, factionId), ref.standingOf(CHARACTER, factionId));
      e.standings.stop("test");
    }));

  needsDriver("GB3 a batch written before a lost commit is not written again when a new grant joins", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const v = vendor();
      const e = boot(reopen, shared, v);
      const base = shared.clock.now();
      for (let i = 0; i < 3; i += 1) grant(e, base + i);
      const first = T.evOf(T.grantEvents(e)[0]);
      const lost = e.handler(first, { now: base });
      assert.deepStrictEqual([lost.outcome, v.rows], ["APPLIED", 3], "written, commit never ran");
      grant(e, base + 10);
      await T.passesAt(e, shared, base);
      assert.strictEqual(v.rows, 4, "the three old grants stay written once, the new one once");
      assert.deepStrictEqual(T.outboxRows(e).map((r) => r.state), Array(4).fill("APPLIED"));
      e.standings.stop("test");
    }));

  needsDriver("GB5 a written batch is never repeated grant by grant: unreadable receipts wait, batch size 1 after a restart",
    () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const v = vendor();
      const e = boot(reopen, shared, v);
      const base = shared.clock.now();
      for (let i = 0; i < 3; i += 1) grant(e, base + i);
      assert.strictEqual(e.handler(T.evOf(T.grantEvents(e)[0]), { now: base }).outcome, "APPLIED");
      e.standings.stop("restart");
      e.store.close("restart");
      const adapter = adapterOf(v);
      const read = adapter.listStandingReceiptKeys;
      adapter.listStandingReceiptKeys = () => ({ ok: false, reason: "RECEIPT_READ_THREW" });
      const e2 = T.bootStd(reopen(), shared, BATCH_OFF, v, { adapter });
      await T.passesAt(e2, shared, base);
      assert.deepStrictEqual([v.rows, T.outboxRows(e2).map((r) => r.state)], [3, Array(3).fill("PENDING")]);
      adapter.listStandingReceiptKeys = read;
      await T.passesAt(e2, shared, base + RETRY_LATER_MS);
      assert.deepStrictEqual([v.rows, v.calls, T.outboxRows(e2).map((r) => r.state)],
        [3, 1, Array(3).fill("APPLIED")]);
      e2.standings.stop("test");
    }));

  needsDriver("GB6 a grant applied by a batch whose own event comes after the max age still finishes as applied", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const v = vendor();
      const e = boot(reopen, shared, v);
      const base = shared.clock.now();
      for (let i = 0; i < 2; i += 1) grant(e, base + i);
      const r = e.handler(T.evOf(T.grantEvents(e)[0]), { now: base });
      e.tx((db) => r.effect(db));
      await T.passesAt(e, shared, base + e.config.standings.grantMaxAgeMs + 1);
      assert.deepStrictEqual(T.grantEvents(e).map((row) => row.state), ["DONE", "DONE"]);
      assert.deepStrictEqual(T.outboxRows(e).map((row) => row.state), ["APPLIED", "APPLIED"]);
      assert.strictEqual(v.calls, 1);
      e.standings.stop("test");
    }));

  needsDriver("GB7 a backlog longer than the scan limit still goes out in full batches", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const v = vendor();
      const e = boot(reopen, shared, v);
      const { maxGrantsPerBatch, batchScanRows } = e.config.standings;
      assert.ok(BACKLOG > batchScanRows);
      const base = shared.clock.now();
      for (let i = 0; i < BACKLOG; i += 1) grant(e, base + i);
      for (let i = 0; i < BACKLOG && T.grantEvents(e).some((row) => row.state !== "DONE"); i += 1) {
        await T.passesAt(e, shared, base + BACKLOG);
      }
      assert.ok(T.outboxRows(e).every((row) => row.state === "APPLIED"));
      assert.deepStrictEqual([v.rows, v.calls], [BACKLOG, Math.ceil(BACKLOG / maxGrantsPerBatch)]);
      e.standings.stop("test");
    }));

  needsDriver("GB8 a grant whose key cannot be read back goes out alone, so a lost commit repeats nothing", () =>
    H.withStore(driver, async (reopen) => {
      const day = 20000;
      const good = `lne:std:${CHARACTER}:${day}:500001:30000001:k1`;
      const odd = `lne:std:${CHARACTER}:${day}:500001:30000001:zz1`;
      assert.strictEqual(S.batchKey(CHARACTER, [good, odd]), null);
      const shared = H.sharedOf();
      const v = vendor();
      const e = boot(reopen, shared, v);
      const base = shared.clock.now();
      const factionId = grant(e, base);
      grant(e, base + 1);
      const body = { characterId: CHARACTER, factionId, systemId: H.S.N5, rawChange: e.config.standings.rawChangePerGrant };
      e.tx((db) => {
        const out = e.journal.enqueueOutbox(db, { key: odd, aggregate: { type: "character", id: String(CHARACTER) },
          eventType: S.EVENT_TYPE, payload: body });
        const r = e.scheduler.enqueue(S.EVENT_TYPE, String(CHARACTER), base, { ...body, journalId: out.journalId }, odd,
          { tx: db });
        assert.ok(out.ok && r.ok, JSON.stringify([out, r]));
      });
      const first = T.grantEvents(e).find((row) => row.k !== odd);
      assert.strictEqual(e.handler(T.evOf(first), { now: base }).outcome, "APPLIED");
      grant(e, base + 2);
      await T.passesAt(e, shared, base);
      assert.strictEqual(v.rows, 4, "four grants, four changes");
      assert.ok(v.receipts.has(odd), "written under its own key");
      assert.deepStrictEqual(T.outboxRows(e).map((row) => row.state), Array(4).fill("APPLIED"));
      e.standings.stop("test");
    }));

  needsDriver("GB9 without a receipt reader only grants that may sit in a written batch wait; new grants still go out", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const v = vendor();
      const adapter = adapterOf(v);
      const read = adapter.listStandingReceiptKeys;
      const missing = () => ({ ok: false, reason: "SEAM_UNAVAILABLE" });
      const e = T.bootStd(reopen(), shared, {}, v, { adapter });
      T.seedSystem(e, H.S.N5, GURISTAS);
      const base = shared.clock.now();
      for (let i = 0; i < 3; i += 1) grant(e, base + i);
      const first = T.evOf(T.grantEvents(e)[0]);
      assert.strictEqual(e.handler(first, { now: base }).outcome, "APPLIED");
      adapter.listStandingReceiptKeys = missing;
      assert.deepStrictEqual(e.handler(first, { now: base }), { ok: false, reason: "SEAM_UNAVAILABLE" });
      assert.strictEqual(v.rows, 3, "same process: the written batch is not repeated");
      e.standings.stop("restart");
      e.store.close("restart");
      shared.clock.set(base + 1000);
      const e2 = T.bootStd(reopen(), shared, {}, v, { adapter });
      grant(e2, base + 1000);
      await T.passesAt(e2, shared, base + 1000);
      assert.strictEqual(v.rows, 4, "only the grant made after the start is written");
      assert.deepStrictEqual(T.outboxRows(e2).map((row) => row.state), ["PENDING", "PENDING", "PENDING", "APPLIED"]);
      adapter.listStandingReceiptKeys = read;
      await T.passesAt(e2, shared, base + RETRY_LATER_MS);
      assert.strictEqual(v.rows, 4);
      assert.deepStrictEqual(T.outboxRows(e2).map((row) => row.state), Array(4).fill("APPLIED"));
      e2.standings.stop("test");
    }));

  test("GB4 batch key lists its grants; prune drops it only when every grant is done and keeps their rows meanwhile",
    () => {
      const day = 20000;
      const k = (slot) => `lne:std:${CHARACTER}:${day}:500001:30000001:k${slot}`;
      const bKey = S.batchKey(CHARACTER, [k(1), k(2)]);
      assert.deepStrictEqual(S.batchMembersOf(bKey), [k(1), k(2)]);
      assert.strictEqual(S.batchMembersOf(k(1)), null);
      const at = S.dayEndMs(day) + 2 * S.DAY_MS;
      const row = (journalId, key, state) => ({ journalId, key, kind: "OUTBOX", eventType: S.EVENT_TYPE, state,
        createdAt: at - S.DAY_MS * 3, appliedAt: state === "PENDING" ? null : at - S.DAY_MS * 3 });
      const plan = (states) => planCharacterPrune({ now: at, retentionMs: S.DAY_MS, receiptGraceMs: 0,
        rows: [row(1, k(1), states[0]), row(2, k(2), states[1])], scanComplete: true, lastScannedKey: bKey,
        receiptKeys: [bKey] });
      const held = plan(["APPLIED", "PENDING"]);
      assert.deepStrictEqual([held.receiptsToDelete, held.rowsIfReceiptGone, held.kept.pending], [[], [], 1]);
      const done = plan(["APPLIED", "APPLIED"]);
      assert.deepStrictEqual(done.receiptsToDelete, [bKey]);
      assert.deepStrictEqual(done.rowsIfReceiptGone.map((r) => r.journalId), [1, 2]);
    });
};
