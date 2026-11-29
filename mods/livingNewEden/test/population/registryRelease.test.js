"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const { startAffiliation } = require("../../lib/affiliation");
const { displayNameOf } = require("../../lib/population/near");
const F = require("./fixture");
const { harness: H } = require("./registryWrite.test");

const N = 40;

function affWith(store, clock, getPopulation) {
  const timers = [];
  const cfg = { enabled: true, modules: { world: { enabled: true } }, persistence: { maxRowsPerTransaction: 500 },
    affiliation: { enabled: true, maxPilots: 20000, maxOrgs: 1000, importEnabled: true, importBatch: 500,
      importEveryMs: 2000, resyncEveryMs: 300000, retiredRetentionMs: 21600000, sweepMaxRetirePermille: 500,
      closedRetentionMs: 0, presentTtlMs: 60000, presentMemory: 4096 } };
  const r = startAffiliation({ config: cfg, persistence: { ok: true, store }, clock, logger: { log() {} },
    regionFactions: [], setTimer: (fn) => {
      timers.push(fn);
      return { cancel() {} };
    }, getVirtualCorps: () => null, getPopulation });
  assert.ok(r.ok, JSON.stringify(r));
  return { aff: r.affiliation, timers };
}

function limitStore(store, fail) {
  return { limits: store.limits, labelTx: (label) => store.labelTx(label),
    transaction: (name, fn) => {
      if (!fail.on || name !== "population.flush") return store.transaction(name, fn);
      if (fail.once) fail.on = false;
      store.transaction(name, (tx) => {
        fn(tx);
        throw new Error("row limit");
      });
      return { ok: false, reason: "TX_ROW_LIMIT" };
    } };
}

function throwingWriter(aff, fail) {
  return { populationWriter() {
    const claimed = aff.populationWriter();
    if (!claimed.ok) return claimed;
    const w = claimed.writer;
    return { ok: true, writer: { ...w, writeInTx: (tx, input) => {
      if (fail.on) throw new Error("writer failure");
      return w.writeInTx(tx, input);
    } } };
  } };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("population registry writer release", `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("PR1 a row-limit flush releases the writer; the sync takes back the POP phases and waits for its cycle",
    async () => {
      await F.withStore(driver, async (store) => {
        const clock = { t: H.T0, now() { return this.t; } };
        const holder = { svc: null };
        const a = affWith(store, clock, () => holder.svc);
        const fail = { on: false, once: false };
        holder.svc = await H.booted(limitStore(store, fail), { clock, size: N, registryWrite: true,
          getAffiliation: () => a.aff });
        const svc = holder.svc;
        clock.t = H.T0 + H.MIN;
        svc.runPass(clock.t);
        assert.strictEqual(svc.getStatus().registry.reconciled, true);
        assert.strictEqual(a.aff.importReady().population, true);
        const writer = a.aff.populationWriter().writer;

        fail.on = true;
        for (let i = 2; i < 40 && svc.getStatus().registry.attached === true; i += 1) {
          clock.t = H.T0 + i * H.HOUR;
          svc.runPass(clock.t);
        }
        fail.on = false;
        const reg = svc.getStatus().registry;
        assert.deepStrictEqual([reg.attached, reg.reason], [false, "TX_ROW_LIMIT"]);
        assert.deepStrictEqual([writer.owns(), writer.reconciled(), writer.status().released],
          [false, false, "TX_ROW_LIMIT"]);
        assert.strictEqual(a.aff.importReady().population, false);

        const phases = [];
        for (let i = 0; i < 20 && a.timers.length > 0; i += 1) {
          a.timers.shift()();
          const st = a.aff.getStatus();
          phases.push(st.sync.phase);
          if (st.sync.cycles > 0) break;
          assert.strictEqual(a.aff.importReady().population, false, `ready during ${st.sync.phase}`);
        }
        assert.ok(phases.some((p) => p.startsWith("POP_")), phases.join(","));
        assert.strictEqual(a.aff.getStatus().sync.cycles, 1);
        assert.strictEqual(a.aff.importReady().population, true);
        assert.strictEqual(a.aff.getStatus().import.population, "done");
        svc.stop();
        assert.deepStrictEqual(H.mismatches(store), []);
      });
    });

  test("PR2 stop retries the final flush without the writer after a row-limit refusal", async () => {
    await F.withStore(driver, async (store) => {
      const clock = { t: H.T0, now() { return this.t; } };
      const a = affWith(store, clock, () => null);
      const fail = { on: false, once: true };
      const svc = await H.booted(limitStore(store, fail), { clock, size: N, registryWrite: true,
        getAffiliation: () => a.aff });
      assert.strictEqual(svc.getStatus().dirty, N);
      fail.on = true;
      const r = svc.stop();
      assert.deepStrictEqual([r.ok, r.flushed], [true, N]);
      assert.strictEqual(svc.getStatus().dirty, 0);
      assert.strictEqual(svc.getStatus().counters["registry.detached"], 1);
      assert.strictEqual(H.affDump(store).pilots.length, 0);
    });
  });

  test("PR3 a refused registry write puts the batch back to the writer's pending set", async () => {
    await F.withStore(driver, async (store) => {
      const clock = { t: H.T0, now() { return this.t; } };
      const a = affWith(store, clock, () => null);
      const fail = { on: false };
      const svc = await H.booted(store, { clock, size: N, registryWrite: true, corps: H.corpsOn(),
        getAffiliation: () => throwingWriter(a.aff, fail) });
      const writer = a.aff.populationWriter().writer;
      clock.t = H.T0 + H.MIN;
      svc.runPass(clock.t);
      assert.strictEqual(writer.reconciled(), true);
      const before = H.affDump(store);
      fail.on = true;
      const refused = () => svc.getStatus().counters["registry.refused"] || 0;
      clock.t = H.T0 + 3 * H.MIN;
      svc.runPass(clock.t);
      assert.ok(refused() >= 1, "a registry write was refused");
      assert.ok(svc.corps().membersOf(svc.corps().getStatus().maxIdSeen).length > 1, "the pass recruits");
      assert.strictEqual(svc.getStatus().dirty, 0, "population rows are committed");
      assert.deepStrictEqual(H.affDump(store), before);
      assert.strictEqual(writer.reconciled(), false);
      assert.ok(writer.status().pendingPilots > 0);
      fail.on = false;
      svc.stop();
    });
  });

  test("PR4 the first reconcile keeps the attempt-0 name of an existing pilot whose name is taken", async () => {
    await F.withStore(driver, async (store) => {
      const clock = { t: H.T0, now() { return this.t; } };
      const a = affWith(store, clock, () => null);
      const taken = displayNameOf(H.SEED, 5);
      const org = a.aff.createOrg({ orgKey: "vc:i:7:corp:0", kind: "corporation", origin: "free", name: "Free Seven",
        durable: true });
      assert.ok(org.ok, JSON.stringify(org));
      const p = a.aff.createPilot({ identityKey: "vc:i:7:corp:0:char:0", origin: "character", name: taken,
        orgId: org.orgId, durable: true });
      assert.ok(p.ok, JSON.stringify(p));
      const svc = await H.booted(store, { clock, size: N, registryWrite: true, getAffiliation: () => a.aff });
      clock.t = H.T0 + H.MIN;
      svc.runPass(clock.t);
      const pilot = a.aff.chainOf({ identityKey: "pop:5" }).pilot;
      assert.deepStrictEqual([pilot.name, pilot.nameKey], [taken, null]);
      assert.strictEqual(svc.getStatus().counters["registry.nameRetry"] || 0, 0);
      svc.stop();
    });
  });
};
