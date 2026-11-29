"use strict";

const assert = require("node:assert");
const { createSalvageCredit, salvageCreditFromGame, SALVAGE_CREDIT_COUNTER_NAMES } =
  require("../../lib/adapter/salvageCredit");

const OWNER = 42;
const METHOD = "c133a532-97d5-55bf-9ba6-0f853e614c8a";
const SYSTEM = 30000142;

function rig(opts = {}) {
  const r = { flushes: 0, vendorEvents: [], contributions: [] };
  r.callbacks = {
    random: () => 0.5,
    onWreckSalvaged(event) {
      r.vendorEvents.push(event);
      if (opts.vendorThrows) throw new Error("vendor boom");
      if (event.characterID > 0) r.flushes += 1;
    },
  };
  r.deps = {
    salvagingMethodId: METHOD,
    buildLocationValues: (systemId) => ({ solarsystem: [systemId], region: [10000002] }),
    recordContribution(charId, methodId, contribution) {
      r.contributions.push([charId, methodId, contribution]);
      if (opts.recordThrows) throw new Error("record boom");
      if (contribution.deferSave !== true) r.flushes += 1;
      return opts.recordFails ? { success: false } : { success: true };
    },
  };
  return r;
}

function event(targetID, extra = {}) {
  return { sourceEntity: { itemID: 7, systemID: SYSTEM }, targetEntity: { itemID: targetID }, targetID,
    characterID: OWNER, moduleID: 77, moduleTypeID: 25861, rewards: [{ itemType: 25590, quantity: 1 }],
    nowMs: 1000, ...extra };
}

module.exports = ({ test }) => {
  test("SC1 deferred: five twin wrecks in one tick give zero synchronous achievement flushes; the vendor callback "
    + "gets characterID 0 and the rest of the event unchanged; the owner is credited with deferSave", () => {
    const r = rig();
    const credit = createSalvageCredit({ mode: "deferred", deps: r.deps });
    assert.strictEqual(credit.mode, "deferred");
    const cb = credit.wrap(r.callbacks);
    assert.notStrictEqual(cb, r.callbacks);
    assert.strictEqual(cb.random, r.callbacks.random, "other callbacks stay");
    const events = [101, 102, 103, 104, 105].map((id) => event(id));
    for (const e of events) cb.onWreckSalvaged(e);
    assert.strictEqual(r.flushes, 0);
    assert.strictEqual(r.vendorEvents.length, 5);
    r.vendorEvents.forEach((seen, i) => {
      assert.strictEqual(seen.characterID, 0);
      assert.strictEqual(seen.targetID, events[i].targetID);
      assert.strictEqual(seen.sourceEntity, events[i].sourceEntity);
      assert.strictEqual(seen.rewards, events[i].rewards);
      assert.strictEqual(events[i].characterID, OWNER, "the caller's event is not mutated");
    });
    assert.deepStrictEqual(r.contributions, events.map((e) => [OWNER, METHOD, { delta: 1,
      uniqueValueType: "salvage_wreck", deferSave: true,
      valuesByType: { solarsystem: [SYSTEM], region: [10000002], salvage_wreck: [`wreck:${e.targetID}`] } }]));
    const stats = credit.stats();
    assert.strictEqual(stats.mode, "deferred");
    assert.deepStrictEqual(Object.keys(stats.counters), [...SALVAGE_CREDIT_COUNTER_NAMES]);
    assert.strictEqual(stats.counters["salvage.credit.deferred"], 5);
  });

  test("SC2 off records nothing and still forwards the vendor event with characterID 0; deferred without deps "
    + "degrades to off; salvageCreditFromGame without the consumer -> ok:false with an off credit", () => {
    const r = rig();
    const credit = createSalvageCredit({ mode: "off", deps: r.deps });
    credit.wrap(r.callbacks).onWreckSalvaged(event(201));
    assert.deepStrictEqual([r.contributions.length, r.vendorEvents.length, r.vendorEvents[0].characterID, r.flushes],
      [0, 1, 0, 0]);
    assert.strictEqual(credit.stats().counters["salvage.credit.skipped"], 1);
    assert.strictEqual(createSalvageCredit({ mode: "deferred", deps: null }).mode, "off");
    const adapter = { isConsumerAvailable: () => false, requireGame: () => assert.fail("no require") };
    const made = salvageCreditFromGame(adapter, { mode: "deferred" });
    assert.deepStrictEqual([made.ok, made.reason, made.credit.mode], [false, "probe_salvageCredit_unavailable", "off"]);
    const drift = salvageCreditFromGame({ isConsumerAvailable: () => true,
      requireGame: (rel) => ({ ok: true, exports: rel.endsWith("achievementRuntime")
        ? { METHOD_IDS: {}, buildLocationValues: () => ({}) } : { recordContribution: () => ({ success: true }) } }) },
    { mode: "deferred" });
    assert.deepStrictEqual([drift.ok, drift.reason, drift.credit.mode], [false, "drift:METHOD_IDS.SALVAGING", "off"]);
  });

  test("SC3 vendor mode returns the very same callbacks object", () => {
    const r = rig();
    const credit = createSalvageCredit({ mode: "vendor", deps: null });
    assert.strictEqual(credit.wrap(r.callbacks), r.callbacks);
    assert.strictEqual(salvageCreditFromGame(null, { mode: "vendor" }).credit.mode, "vendor");
  });

  test("SC4 errors never escape: a failing or throwing record counts an error, a throwing vendor callback still "
    + "gets the deferred record, no vendor callback still records, characterID 0 is skipped", () => {
    for (const opts of [{ recordThrows: true }, { recordFails: true }]) {
      const r = rig(opts);
      const credit = createSalvageCredit({ mode: "deferred", deps: r.deps });
      assert.doesNotThrow(() => credit.wrap(r.callbacks).onWreckSalvaged(event(301)));
      assert.strictEqual(credit.stats().counters["salvage.credit.error"], 1, JSON.stringify(opts));
    }
    const broken = rig();
    broken.deps.buildLocationValues = () => { throw new Error("location boom"); };
    const brokenCredit = createSalvageCredit({ mode: "deferred", deps: broken.deps });
    assert.doesNotThrow(() => brokenCredit.wrap(broken.callbacks).onWreckSalvaged(event(302)));
    assert.deepStrictEqual([broken.contributions.length, brokenCredit.stats().counters["salvage.credit.error"]], [0, 1]);

    const v = rig({ vendorThrows: true });
    const vc = createSalvageCredit({ mode: "deferred", deps: v.deps });
    assert.doesNotThrow(() => vc.wrap(v.callbacks).onWreckSalvaged(event(303)));
    assert.deepStrictEqual([v.contributions.length, vc.stats().counters["salvage.credit.vendor.error"],
      vc.stats().counters["salvage.credit.deferred"]], [1, 1, 1]);

    const bare = rig();
    const bc = createSalvageCredit({ mode: "deferred", deps: bare.deps });
    bc.wrap({}).onWreckSalvaged(event(304));
    assert.strictEqual(bare.contributions.length, 1);

    const zero = rig();
    const zc = createSalvageCredit({ mode: "deferred", deps: zero.deps });
    zc.wrap(zero.callbacks).onWreckSalvaged(event(305, { characterID: 0 }));
    zc.wrap(zero.callbacks).onWreckSalvaged(event(undefined));
    assert.deepStrictEqual([zero.contributions.length, zc.stats().counters["salvage.credit.skipped"]], [0, 2]);
  });
};
