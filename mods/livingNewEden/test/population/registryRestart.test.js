"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const F = require("./fixture");
const { harness: H } = require("./registryWrite.test");

const N = 120;
const SLICE = 50;

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("PW5 population registry restart", `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("PW5 a restart mid run: reconcile marks only the unflushed slots, the mirror agrees, the sync skips POP",
    async () => {
      await F.withStore(driver, async (storeA, reopen) => {
        const clock = { t: H.T0, now() { return this.t; } };
        const a = H.startAff(storeA, clock);
        const svcA = await H.booted(storeA, { clock, size: N, flushRowsPerSlice: SLICE, registryWrite: true,
          getAffiliation: () => a.aff });
        clock.t = H.T0 + H.MIN;
        svcA.runPass(clock.t);
        const persisted = new Set(H.affDump(storeA).pilots.map((p) => p.identity_key));
        assert.ok(persisted.size > 0 && persisted.size < N, `persisted ${persisted.size}`);
        assert.strictEqual(svcA.getStatus().dirty, N - persisted.size);

        const storeB = reopen();
        clock.t = H.T0 + 2 * H.MIN;
        const b = H.startAff(storeB, clock);
        assert.strictEqual(b.aff.getStatus().pilots, persisted.size);
        const svcB = await H.booted(storeB, { clock, size: N, flushRowsPerSlice: 400, registryWrite: true,
          getAffiliation: () => b.aff });
        const reg = svcB.getStatus().registry;
        assert.deepStrictEqual([reg.attached, reg.pendingPilots, reg.retireQueue, reg.closeQueue],
          [true, N - persisted.size, 0, 0]);
        assert.strictEqual(svcB.getStatus().dirty, N - persisted.size, "only the unflushed slots are dirty");
        assert.deepStrictEqual(H.mismatches(storeB, persisted), [], "persisted rows agree with the mirror");

        const syncTx = () => b.txNames.filter((n) => n === "affiliation.sync").length;
        const txBefore = syncTx();
        assert.ok(b.timers.length > 0, "the sync timer is armed");
        b.timers.shift()();
        const st = b.aff.getStatus();
        assert.deepStrictEqual([st.sync.cycles, st.sync.phase, syncTx() - txBefore], [1, "IDLE", 0]);
        assert.strictEqual(st.pilots, persisted.size, "the sync wrote no pop: key");
        assert.strictEqual(b.aff.importReady().population, false);

        clock.t = H.T0 + 3 * H.MIN;
        svcB.runPass(clock.t);
        assert.deepStrictEqual(H.mismatches(storeB), []);
        assert.strictEqual(svcB.getStatus().registry.pendingPilots, 0);
        assert.strictEqual(b.aff.importReady().population, true);
        assert.strictEqual(b.aff.getStatus().import.population, "done");
        svcB.stop();
      });
    });
};
