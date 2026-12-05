"use strict";

const assert = require("node:assert");

const { loadDriver, withStore } = require("../notices/storeHelper");
const R = require("./rig");

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("SRI1 site reinforcement idempotency", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("SRI1 one wave = one srf key; a restarted service on the same journal gets DUPLICATE for that index", () => {
    withStore(driver, (opened) => {
      const p = R.settings({ triggerKills: 3 });
      const a = R.rig(opened, p);
      const outcomes = [1, 2, 3].map((n) => a.svc.onNpcKill(R.kill({ atMs: R.T0 + n })));
      assert.deepStrictEqual(outcomes.map((o) => o.outcome), ["SKIPPED", "SKIPPED", "SPAWNED"]);
      assert.deepStrictEqual(outcomes[0], { ok: true, outcome: "SKIPPED", reason: "TOO_FEW_KILLS" });
      assert.strictEqual(a.fake.calls.spawn.length, 1);
      assert.deepStrictEqual(a.fake.calls.facts, [R.INST], "site facts read once per instance");
      const input = a.fake.calls.spawn[0];
      assert.deepStrictEqual([input.systemId, input.characterId, input.factionKey, input.specialKind,
        input.distanceMeters], [R.SYS, R.CHAR, "guristas", "commander", 30000]);
      const rows = a.rows();
      const day = Math.floor(R.T0 / 86400000);
      assert.deepStrictEqual(rows.map((r) => r.key), [`srf:${day}:${R.SYS}:${R.INST}:${R.CHAR}:0`]);
      assert.deepStrictEqual(JSON.parse(rows[0].payload), { v: 1, band: 3, count: input.count,
        specialKind: "commander" });
      const st = a.svc.getStatus();
      assert.deepStrictEqual([st.state, st.counters.spawned, st.counters.band3, st.counters.siteKills,
        st.counters.tooFewKills, st.counters.reserved, st.live], ["running", 1, 1, 3, 2, 1, input.count]);

      const fake = R.fakeSeam();
      const b = R.rig(opened, p, { journal: a.journal, clock: a.clock, fake });
      const again = [4, 5, 6].map((n) => b.svc.onNpcKill(R.kill({ atMs: R.T0 + n })));
      assert.deepStrictEqual(again.map((o) => o.outcome), ["SKIPPED", "SKIPPED", "DUPLICATE"]);
      assert.deepStrictEqual([fake.calls.spawn.length, fake.calls.reserve], [0, 1]);
      assert.strictEqual(b.rows().length, 1);
      assert.strictEqual(b.svc.onNpcKill(R.kill({ atMs: R.T0 + 7 })).outcome, "SPAWNED");
      assert.deepStrictEqual(b.rows().map((r) => r.key.split(":").pop()), ["0", "1"]);
      assert.strictEqual(b.svc.onNpcKill(R.kill({ atMs: R.T0 + 8 })).reason, "SITE_WAVES_MAX");
      assert.strictEqual(b.svc.getStatus().counters.duplicate, 1);

      const failing = R.rig(opened, p, { journal: a.journal, clock: a.clock, seam: { spawnFail: true } });
      for (const n of [1, 2]) failing.svc.onNpcKill(R.kill({ siteInstanceId: 7002, atMs: R.T0 + n }));
      const failed = failing.svc.onNpcKill(R.kill({ siteInstanceId: 7002, atMs: R.T0 + 3 }));
      assert.deepStrictEqual([failed.ok, failed.reason], [false, "SPAWN_FAILED"]);
      assert.strictEqual(failing.svc.getStatus().counters.spawnFailed, 1);
      assert.strictEqual(failing.rows().length, 3, "the key of a failed spawn stays");

      const thrower = { calls: {}, seam: { factionKeyOf: () => { throw new Error("boom"); },
        readCombatSiteFacts: () => ({ ok: true, combatAnomaly: true, excluded: false, factionId: null }),
        spawnRatGroupAtPilot: () => ({ ok: false }) } };
      const t = R.rig(opened, R.settings(), { journal: a.journal, clock: a.clock, fake: thrower });
      assert.deepStrictEqual(t.svc.onNpcKill(R.kill({ siteInstanceId: 7003 })), { ok: false, reason: "THREW",
        detail: "boom" });
      assert.strictEqual(t.svc.getStatus().counters.errors, 1);
    });
  });

  test("SRI2 the wave chance is rolled per kill: a later kill can call the wave after a miss, same seed same run", () => {
    withStore(driver, (opened) => {
      const p = R.settings({ band3Permille: 500, maxWavesPerSite: 5 });
      const runOf = (instanceId) => {
        const r = R.rig(opened, p);
        const letter = { SPAWNED: "S", DUPLICATE: "D" };
        return Array.from({ length: 16 }, (_v, n) => letter[r.svc.onNpcKill(R.kill({ siteInstanceId: instanceId,
          atMs: R.T0 + n })).outcome] || "M").join("");
      };
      const a = runOf(7101);
      assert.ok(/MS/.test(a), `a miss followed by a wave: ${a}`);
      assert.strictEqual(runOf(7101), a.replace(/S/g, "D"),
        "a restart over the same journal rolls the same chances and gets DUPLICATE for the spawned keys");
    });
  });
};
