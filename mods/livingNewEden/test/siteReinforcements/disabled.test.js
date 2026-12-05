"use strict";

const assert = require("node:assert");

const { startSiteReinforcements, createUnavailableSiteReinforcements } = require("../../lib/siteReinforcements");
const { STUB_DISABLED } = require("../../lib/siteReinforcements/schema");
const { getSiteReinforcements } = require("../../lib/adapter/killObservation");

function spyPersistence() {
  const writes = [];
  return { writes, persistence: { worldSeed: 1, journal: {},
    store: { transaction: (name) => { writes.push(name); return { ok: true, value: null }; } } } };
}

module.exports = ({ test }) => {
  test("SRD1 disabled by default: stub disabled_by_config, no journal writes, the kill listener does no I/O", () => {
    const spy = spyPersistence();
    let seamCalls = 0;
    const getSeam = () => { seamCalls += 1; return null; };
    for (const config of [{}, { siteReinforcements: { enabled: false } }, { siteReinforcements: {} }]) {
      assert.deepStrictEqual(startSiteReinforcements({ config, persistence: spy.persistence, getSeam }),
        { ok: false, reason: STUB_DISABLED });
    }
    const stub = createUnavailableSiteReinforcements(STUB_DISABLED);
    assert.deepStrictEqual(stub.onNpcKill({ characterId: 1, victimFactionId: 500010, systemId: 2, atMs: 3,
      siteInstanceId: 4 }), { ok: false, reason: STUB_DISABLED });
    assert.deepStrictEqual(stub.sweep(10), { ok: true, swept: 0 });
    assert.deepStrictEqual(stub.getStatus(), { state: "unavailable", reason: STUB_DISABLED, counters: {}, live: 0 });
    assert.deepStrictEqual([spy.writes, seamCalls], [[], 0]);

    const bad = startSiteReinforcements({ config: { siteReinforcements: { enabled: true, triggerKills: 0 } },
      persistence: spy.persistence });
    assert.deepStrictEqual(bad, { ok: false, reason: "SITE_REINF_START_FAILED", detail: "settings.triggerKills" });
    assert.strictEqual(startSiteReinforcements({ config: { siteReinforcements: { enabled: true } } }).reason,
      "SITE_REINF_DEPENDENCY_UNAVAILABLE");
    const on = startSiteReinforcements({ config: { siteReinforcements: { enabled: true } },
      persistence: spy.persistence, getSeam });
    assert.strictEqual(on.ok, true);
    assert.strictEqual(on.settings.triggerKills, 3, "defaults merged");
    assert.strictEqual(on.siteReinforcements.getStatus().state, "running");
    assert.ok(getSiteReinforcements(), "the kill listener is attached while running");
    on.siteReinforcements.stop();
    assert.strictEqual(getSiteReinforcements(), null, "stop detaches the kill listener");
    assert.deepStrictEqual([spy.writes, seamCalls], [[], 0]);
  });
};
