"use strict";

const assert = require("node:assert");

const { helpSinkOf } = require("../../lib/corpMemory");
const { theftOf, createSiteOwnerOf } = require("../../lib/corpMemory/theft");
const { createPayoutPump } = require("../../lib/frontJobs/payoutPump");
const { createFrontJobRepository } = require("../../lib/frontJobs/repository");
const { jobHelpOf } = require("../../lib/frontJobs/rules");
const { cfg, withFile, open, boot, loadDriver, T0 } = require("../corpMemory/service.test").harness;
const STD = require("../world/standings.test").harness;
const PAY = require("../frontJobs/payout.test").harness;
const { harness: H } = require("../battle/settlement.test");

const GURISTAS = 500010;
const CALDARI = 500001;
const SYS = 30000142;

const win = (extra = {}) => ({ instanceId: 11, systemId: SYS, own: true, lneEventId: "ev1", excluded: false,
  contentKey: "c1", outcomeId: "o1", characterId: 7, atMs: T0 + 5, ...extra });
const incursion = (extra = {}) => ({ eventId: "ev1", eventType: "pirate_incursion", factionId: GURISTAS,
  reason: { contentFactionId: GURISTAS }, ...extra });
const readerOf = (event) => () => ({ ok: true, event });

module.exports = ({ test, skip }) => {
  test("CPM32 theftOf: own faction site gives a theft offense; foreign, excluded, neutral and aggressor rows skip", () => {
    const siteOwnerOf = createSiteOwnerOf(null);
    const take = (w, event, extra = {}) => theftOf({ win: w, readEvent: readerOf(event), siteOwnerOf, now: T0,
      ...extra });
    assert.deepStrictEqual(take(win(), incursion()), { take: true, offense: { characterId: 7, ownerId: GURISTAS,
      ownerKind: "faction", factionId: GURISTAS, kind: "theft", key: "hack:11:c1:o1", systemId: SYS, atMs: T0 + 5 } });
    assert.strictEqual(take(win({ atMs: 0 }), incursion()).offense.atMs, T0);
    assert.strictEqual(take(win({ contentKey: "x".repeat(300) }), incursion()).offense.key.length, 256);
    assert.deepStrictEqual(take(win({ own: false }), incursion()), { take: false, skip: "NOT_OWN" });
    assert.deepStrictEqual(take(win({ excluded: true }), incursion()), { take: false, skip: "EXCLUDED" });
    assert.deepStrictEqual(take(win({ lneEventId: null }), incursion()), { take: false, skip: "NO_EVENT_ID" });
    assert.deepStrictEqual(take(win(), null), { take: false, skip: "NO_EVENT" });
    assert.deepStrictEqual(take(win(), incursion(), { readEvent: () => ({ ok: false, reason: "TX_FAILED" }) }),
      { take: false, skip: "READ_FAILED" });
    assert.deepStrictEqual(take(win(), incursion({ eventType: "rich_vein_front" })), { take: false, skip: "NEUTRAL" });
    assert.deepStrictEqual(take(win(), incursion({ factionId: CALDARI, reason: { contentFactionId: CALDARI } })),
      { take: false, skip: "NEUTRAL" }, "faction without templates for this type");
    const opponent = { eventId: "ev1", eventType: "insurgent_resistance", factionId: CALDARI };
    assert.strictEqual(take(win(), { ...opponent, reason: { contentFactionId: GURISTAS } }).offense.ownerId, GURISTAS,
      "the site owner is the content faction, not the aggressor in faction_id");
    assert.deepStrictEqual(take(win(), { ...opponent, reason: {} }), { take: false, skip: "NEUTRAL" });
    assert.strictEqual(take(win(), incursion({ reason: {} })).offense.ownerId, GURISTAS, "SELF falls back to faction_id");
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("CPM33-CPM35 corp memory sources on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("CPM33 theft source: hack win -> theft row, repeat = DUPLICATE, stop unsubscribes, flag off = no subscription",
    () => {
      withFile((file) => {
        const opened = open(driver, file);
        try {
          const subs = [];
          let unsubscribed = 0;
          const adapter = { onSiteContainerHacked(fn) {
            subs.push(fn);
            return { ok: true, unsubscribe: () => { unsubscribed += 1; } };
          } };
          const events = { getEvent: (id) => ({ ok: true, event: id === "ev1" ? incursion() : null }) };
          const cm = boot(opened, cfg({ theftEnabled: true }), { now: () => T0 }, { adapter,
            getEvents: () => events });
          assert.strictEqual(subs.length, 1);
          assert.strictEqual(cm.getStatus().theft, "on");
          subs[0](win());
          subs[0](win());
          subs[0](win({ own: false }));
          subs[0](win({ lneEventId: "gone" }));
          assert.deepStrictEqual(cm.heatOf(7, GURISTAS).lastKillAt, null);
          assert.strictEqual(cm.grudgesOf(7, { minTier: "NONE" })[0].lastKillAt, null);
          const r = opened.store.transaction("test.read", (db) => db.prepare(
            "SELECT owner_id, owner_kind, thefts, kills, last_theft_key FROM world_corp_memory").all());
          assert.deepStrictEqual(r.value.map((x) => [Number(x.owner_id), x.owner_kind, Number(x.thefts),
            Number(x.kills), x.last_theft_key]), [[GURISTAS, "faction", 1, 0, "hack:11:c1:o1"]]);
          const c = cm.getStatus().counters;
          assert.deepStrictEqual([c.offensesRecorded, c.offenseDuplicate, c.theftSkipNotOwn, c.theftSkipNoEvent],
            [1, 1, 1, 1]);
          cm.stop("test");
          assert.strictEqual(unsubscribed, 1);
          const off = boot(opened, cfg({ theftEnabled: false }), { now: () => T0 }, { adapter,
            getEvents: () => events });
          assert.deepStrictEqual([subs.length, off.getStatus().theft], [1, "off"]);
          off.stop("test");
          const refused = boot(opened, cfg({ theftEnabled: true }), { now: () => T0 }, { adapter: {
            onSiteContainerHacked: () => ({ ok: false, reason: "SEAM_UNAVAILABLE", detail: "drift_x" }) } });
          assert.strictEqual(refused.getStatus().theft, "unavailable:drift_x");
          refused.stop("test");
        } finally {
          opened.store.close("test_cleanup");
        }
      });
    });

  test("CPM34 standings: GRANTED emits defense help, DEBOUNCED does not, a throwing sink keeps the result", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const calls = [];
      let sink = { onHelp: (h) => {
        calls.push(h);
        return { ok: true, outcome: "RECORDED" };
      } };
      const env = STD.bootStd(reopen(), shared, { EVEJS_LNE_STANDINGS_DEBOUNCE_WINDOW_MS: "600000" },
        STD.fakeRuntime(), { getHelpSink: () => sink });
      STD.seedSystem(env, H.S.N5, GURISTAS);
      const base = shared.clock.now();
      const kill = (atMs, characterId = 7) => env.standings.onNpcKill({ characterId, victimFactionId: GURISTAS,
        systemId: H.S.N5, atMs });
      const granted = kill(base);
      assert.strictEqual(granted.outcome, "GRANTED");
      assert.deepStrictEqual(calls, [{ characterId: 7, ownerId: granted.factionId, kind: "defense",
        key: `def:${granted.key}`, systemId: H.S.N5, atMs: base }]);
      assert.strictEqual(kill(base + 1).outcome, "DEBOUNCED");
      assert.strictEqual(calls.length, 1);
      sink = { onHelp: () => {
        throw new Error("sink boom");
      } };
      const other = kill(base, 8);
      assert.deepStrictEqual([other.ok, other.outcome], [true, "GRANTED"]);
      const c = env.standings.getStatus().counters;
      assert.deepStrictEqual([c.helpEmitted, c.helpEmitFailed], [1, 1]);
      env.standings.stop("test");
      const cm = { onHelp() {} };
      assert.strictEqual(helpSinkOf(cfg({ favorEnabled: true }), cm), cm);
      assert.strictEqual(helpSinkOf(cfg({ favorEnabled: false }), cm), null);
      assert.strictEqual(helpSinkOf(cfg({ favorEnabled: true, enabled: false }), cm), null);
    }));

  test("CPM35 payout pump: PAID calls onPaid once, a later pass does not, no onPaid behaves as before", () =>
    H.withStore(driver, async (reopen) => {
      const { store } = reopen();
      const [key] = PAY.seed(store, PAY.job(0, PAY.T0), [9001]);
      PAY.seed(store, PAY.job(1, PAY.T0), [9002]);
      const paid = [];
      const counters = {};
      const count = (name, n = 1) => { counters[name] = (counters[name] || 0) + n; };
      const pump = createPayoutPump({ store, repo: createFrontJobRepository(), adapter: PAY.fakeAdapter().adapter,
        params: PAY.PARAMS, count, isStopped: () => false, onPaid: (row, now) => paid.push(jobHelpOf(row, now)) });
      const s = await pump.runPass(PAY.T0);
      assert.strictEqual(s.paid, 2);
      assert.deepStrictEqual(paid[0], { characterId: 9001, ownerId: CALDARI, kind: "job", key: `job:${key}`,
        systemId: 30000001, atMs: PAY.T0 });
      await pump.runPass(PAY.T0 + 1000);
      assert.strictEqual(paid.length, 2);

      PAY.seed(store, PAY.job(2, PAY.T0), [9003]);
      const throwing = createPayoutPump({ store, repo: createFrontJobRepository(), adapter: PAY.fakeAdapter().adapter,
        params: PAY.PARAMS, count, isStopped: () => false, onPaid: () => {
          throw new Error("boom");
        } });
      assert.strictEqual((await throwing.runPass(PAY.T0 + 2000)).paid, 1);
      assert.strictEqual(counters.helpEmitFailed, 1);
      PAY.seed(store, PAY.job(3, PAY.T0), [9004]);
      const plain = createPayoutPump({ store, repo: createFrontJobRepository(), adapter: PAY.fakeAdapter().adapter,
        params: PAY.PARAMS, count, isStopped: () => false });
      assert.strictEqual((await plain.runPass(PAY.T0 + 3000)).paid, 1);
      assert.strictEqual(counters.payoutsPaid, 4);
    }));
};
