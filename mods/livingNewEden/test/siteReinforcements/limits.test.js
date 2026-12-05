"use strict";

const assert = require("node:assert");

const { loadDriver, withStore } = require("../notices/storeHelper");
const R = require("./rig");

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("SRL1 site reinforcement limits", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("SRL1 maxPerSystemPerDay and maxPerDay count srf keys of the current day; the next day starts fresh", () => {
    withStore(driver, (opened) => {
      const r = R.rig(opened, R.settings({ maxPerSystemPerDay: 2, maxPerDay: 3 }));
      const at = (inst, systemId, atMs = R.T0) => r.svc.onNpcKill(R.kill({ siteInstanceId: inst, systemId, atMs }));
      assert.deepStrictEqual([at(1, R.SYS), at(2, R.SYS)].map((o) => o.outcome), ["SPAWNED", "SPAWNED"]);
      assert.deepStrictEqual(at(3, R.SYS), { ok: true, outcome: "LIMIT", reason: "LIMIT_SYSTEM" });
      assert.strictEqual(at(4, R.SYS_B).outcome, "SPAWNED");
      assert.deepStrictEqual(at(5, R.SYS_B), { ok: true, outcome: "LIMIT", reason: "LIMIT_DAY" });
      assert.strictEqual(r.fake.calls.spawn.length, 3);
      assert.strictEqual(r.rows().length, 3);
      const c = r.svc.getStatus().counters;
      assert.deepStrictEqual([c.limitSystem, c.limitDay, c.reserved, c.spawned], [1, 1, 3, 3]);
      assert.strictEqual(at(6, R.SYS, R.T0 + 86400000).outcome, "SPAWNED", "next day");
      assert.strictEqual(r.rows().length, 4);
    });
  });
};
