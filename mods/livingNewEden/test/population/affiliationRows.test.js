"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const { settingsOf } = require("../../lib/population/schema");
const { identityKey } = require("../../lib/population/lifecycle/schema");
const { displayNameOf } = require("../../lib/population/near");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 77;
const T0 = 1700000000000;
const N = 50;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const BASE = { enabled: true, size: N, seedRowsPerSlice: 100, flushRowsPerSlice: 400, maxEventsPerPass: 5000,
  maxPassMs: 50, maxRoutesPerPass: 100 };
const LIFE = { enabled: true, awayPerDayPermille: 1000, maxAwayPermille: 1000, awayMinMs: HOUR, awayMaxMs: HOUR,
  quitOnReturnPermille: 1000, rookieSystemIds: String(F.sid(6)) };

function service(store) {
  const graph = F.fakeGraph();
  const settings = settingsOf({ population: F.populationConfig({ ...BASE, lifecycle: LIFE }) });
  return createPopulationService({ store, worldSeed: SEED, clock: { now: () => T0 }, settings,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }), listStations: F.listStations,
    buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0 });
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("PA1 population affiliation rows", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("PA1 listAffiliations pages by pilotId, skips names on request and follows rebirth", async () => {
    await F.withStore(driver, async (store) => {
      const svc = service(store);
      assert.deepStrictEqual(svc.listAffiliations(0, 10), { ok: false, reason: "NOT_RUNNING" });
      assert.strictEqual(await svc.boot(), "running");
      const first = svc.listAffiliations(0, 20);
      assert.deepStrictEqual([first.ok, first.rows.length, first.nextAfter, first.done], [true, 20, 20, false]);
      assert.deepStrictEqual(first.rows.map((r) => r.pilotId), Array.from({ length: 20 }, (_, i) => i + 1));
      const one = first.rows[0];
      assert.deepStrictEqual([one.identityKey, one.name, one.corpId], [1, displayNameOf(SEED, 1), 0]);
      assert.ok(one.homeSystemId > 0);
      let after = 0;
      let total = 0;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = svc.listAffiliations(after, 20, () => false);
        assert.ok(page.rows.every((r) => !("name" in r)), "needName false = no name");
        total += page.rows.length;
        after = page.nextAfter;
        if (page.done) break;
      }
      assert.strictEqual(total, N);
      assert.deepStrictEqual(svc.listAffiliationCorps(0, 10), { ok: true, rows: [], nextAfter: 0, done: true });
      svc.runPass(T0 + DAY + HOUR);
      svc.runPass(T0 + DAY + 2 * HOUR);
      const reborn = svc.listAffiliations(0, 1).rows[0];
      assert.deepStrictEqual([reborn.identityKey, reborn.name], [identityKey(1, 1), displayNameOf(SEED, identityKey(1, 1))]);
      svc.stop();
      assert.deepStrictEqual(svc.listAffiliations(0, 10), { ok: false, reason: "NOT_RUNNING" });
    });
  });
};
