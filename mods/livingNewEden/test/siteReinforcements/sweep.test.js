"use strict";

const assert = require("node:assert");

const { loadDriver, withStore } = require("../notices/storeHelper");
const R = require("./rig");
const { createUnavailablePresence } = require("../../lib/presence");

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("SRS1 site reinforcement sweep", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("SRS1 sweep despawns a wave after lingerMs once its pilot left the system; a pilot in system keeps it", () => {
    withStore(driver, (opened) => {
      const p = R.settings({ lingerMs: 60000 });
      const r = R.rig(opened, p);
      assert.strictEqual(r.svc.onNpcKill(R.kill()).outcome, "SPAWNED");
      const ids = r.svc.getStatus().live;
      assert.deepStrictEqual([r.fake.calls.spawn.length, ids > 0], [1, true]);
      r.presence.list = null;
      assert.deepStrictEqual(r.svc.sweep(R.T0 + 60000), { ok: true, swept: 0 }, "no presence list");
      r.presence.list = [{ systemId: R.SYS, characters: [{ characterId: R.CHAR }] }];
      assert.deepStrictEqual(r.svc.sweep(R.T0 + 59999), { ok: true, swept: 0 });
      assert.deepStrictEqual(r.svc.sweep(R.T0 + 600000), { ok: true, swept: 0 }, "pilot still in system");
      assert.strictEqual(r.fake.calls.despawn.length, 0);
      r.presence.list = [{ systemId: R.SYS_B, characters: [{ characterId: R.CHAR }] }];
      assert.deepStrictEqual(r.svc.sweep(R.T0 + 60000), { ok: true, swept: ids });
      assert.deepStrictEqual(r.fake.calls.despawn.map(([s, list]) => [s, list.length]), [[R.SYS, ids]]);
      assert.strictEqual(r.svc.getStatus().live, 0);
      assert.strictEqual(r.svc.getStatus().counters.swept, ids);
      assert.deepStrictEqual(r.svc.sweep(R.T0 + 120000), { ok: true, swept: 0 });

      const failing = R.rig(opened, p, { journal: r.journal, clock: r.clock, seam: { despawnFailed: [800001] } });
      assert.strictEqual(failing.svc.onNpcKill(R.kill({ siteInstanceId: 7011 })).outcome, "SPAWNED");
      const spawned = failing.svc.getStatus().live;
      failing.presence.list = [];
      assert.deepStrictEqual(failing.svc.sweep(R.T0 + 60000), { ok: true, swept: spawned - 1 });
      assert.strictEqual(failing.svc.getStatus().live, 1, "a failed despawn stays live");
      assert.strictEqual(failing.svc.getStatus().counters.despawnFailed, 1);

      const off = R.rig(opened, p, { journal: r.journal, clock: r.clock,
        presence: createUnavailablePresence("disabled_by_config") });
      assert.strictEqual(off.svc.onNpcKill(R.kill({ siteInstanceId: 7012 })).outcome, "SPAWNED");
      const kept = off.svc.getStatus().live;
      assert.deepStrictEqual(off.svc.sweep(R.T0 + 3600000), { ok: true, swept: 0 }, "presence unavailable");
      assert.deepStrictEqual([off.svc.getStatus().live, off.fake.calls.despawn.length], [kept, 0]);
    });
  });
};
