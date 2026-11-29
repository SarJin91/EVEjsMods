"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const { identityKey } = require("../../lib/population/lifecycle/schema");
const { startAffiliation } = require("../../lib/affiliation");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 91;
const T0 = 1700000000000;
const MIN = 60000;
const HOUR = 3600000;
const DAY = 24 * HOUR;

function affConfig() {
  return { enabled: true, modules: { world: { enabled: true } }, persistence: { maxRowsPerTransaction: 500 },
    affiliation: { enabled: true, maxPilots: 20000, maxOrgs: 1000, importEnabled: true, importBatch: 500,
      importEveryMs: 2000, resyncEveryMs: 300000, retiredRetentionMs: 21600000, sweepMaxRetirePermille: 500,
      closedRetentionMs: 0, presentTtlMs: 60000, presentMemory: 4096 } };
}

function startAff(store, clock) {
  const h = { timers: [], txNames: [] };
  const spy = { ...store, transaction: (name, fn) => {
    h.txNames.push(name);
    return store.transaction(name, fn);
  } };
  const r = startAffiliation({ config: affConfig(), persistence: { ok: true, store: spy }, clock,
    logger: { log() {} }, regionFactions: [], setTimer: (fn) => {
      h.timers.push(fn);
      return { cancel() {} };
    }, getVirtualCorps: () => null, getPopulation: () => null });
  assert.ok(r.ok, JSON.stringify(r));
  h.aff = r.affiliation;
  return h;
}

const fakeName = ({ corpId, attempt }) => ({ name: `Corp ${corpId}${attempt > 0 ? ` v${attempt}` : ""}`, ticker: "CRP" });

const corpsOn = (over) => ({ enabled: true, targetCorps: 1, foundPerPass: 1, foundingIntervalMs: 1000,
  maxCorpsPerPass: 4, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 5, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: HOUR, flushRowsPerSlice: 10, maxNameAttempts: 8, ...over });

function makePop(store, o) {
  const settings = F.settings({ enabled: true, size: o.size, seedRowsPerSlice: 400,
    flushRowsPerSlice: o.flushRowsPerSlice || 400, maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000,
    standings: { enabled: true }, corps: o.corps || { enabled: false }, ...(o.lifecycle ? { lifecycle: o.lifecycle } : {}),
    registryWrite: o.registryWrite === true });
  return createPopulationService({ store, worldSeed: SEED, clock: o.clock, settings,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName: o.generateName || fakeName, ...(o.getAffiliation ? { getAffiliation: o.getAffiliation } : {}) });
}

async function booted(store, o) {
  const svc = makePop(store, o);
  assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
  return svc;
}

function failingStore(store, fail) {
  return { limits: store.limits, labelTx: (label) => store.labelTx(label),
    transaction: (name, fn) => store.transaction(name, (tx) => {
      const value = fn(tx);
      if (fail.on && name === "population.flush") throw new Error("injected failure after the registry writes");
      return value;
    }) };
}

function read(store, fn) {
  const r = store.transaction("test.read", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

const plain = (rows) => rows.map((row) => Object.fromEntries(Object.entries(row)
  .map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v])));

function popDump(store) {
  return read(store, (tx) => ({
    pilots: plain(tx.prepare("SELECT * FROM world_npc_pilots ORDER BY pilot_id").all()),
    corps: plain(tx.prepare("SELECT * FROM world_npc_corps ORDER BY corp_id").all()) }));
}

function affDump(store) {
  return read(store, (tx) => ({
    orgs: plain(tx.prepare("SELECT org_id, org_key, name, name_key, state, version FROM lne_aff_orgs "
      + "ORDER BY org_id").all()),
    pilots: plain(tx.prepare("SELECT pilot_id, identity_key, name, name_key, org_id, state, version "
      + "FROM lne_aff_pilots ORDER BY pilot_id").all()) }));
}

function mismatches(store, onlyKeys) {
  return read(store, (tx) => {
    const orgKey = new Map(tx.prepare("SELECT org_id, org_key FROM lne_aff_orgs").all()
      .map((o) => [Number(o.org_id), String(o.org_key)]));
    const aff = new Map(tx.prepare("SELECT identity_key, org_id, state FROM lne_aff_pilots").all()
      .map((p) => [String(p.identity_key), { orgKey: p.org_id === null ? null : orgKey.get(Number(p.org_id)) || null,
        state: String(p.state) }]));
    const out = [];
    for (const p of tx.prepare("SELECT pilot_id, corp_id, gen FROM world_npc_pilots ORDER BY pilot_id").all()) {
      const key = `pop:${identityKey(Number(p.pilot_id), Number(p.gen))}`;
      if (onlyKeys && !onlyKeys.has(key)) continue;
      const a = aff.get(key);
      const want = Number(p.corp_id) > 0 ? `pop:corp:${Number(p.corp_id)}` : null;
      if (!a || a.state !== "ACTIVE" || a.orgKey !== want) out.push({ key, want, got: a || null });
    }
    return out;
  });
}

function ramCorps(aff, n) {
  return Array.from({ length: n }, (_, i) => {
    const c = aff.chainOf({ identityKey: `pop:${i + 1}` });
    return c.found ? (c.corp ? c.corp.orgKey : null) : "missing";
  });
}

async function recruitRun(driver, o) {
  return F.withStore(driver, async (store) => {
    const clock = { t: T0, now() { return this.t; } };
    const h = o.registry ? startAff(store, clock) : null;
    const fail = { on: false };
    const svc = await booted(failingStore(store, fail), { clock, size: o.size, corps: corpsOn(),
      registryWrite: o.registryWrite, getAffiliation: o.registry ? () => h.aff : o.getAffiliation });
    const out = { svc, h, store, clock, fail, n: o.size };
    if (o.during) await o.during(out);
    else {
      for (const at of [T0 + MIN, T0 + 3 * MIN, T0 + 4 * MIN]) {
        clock.t = at;
        svc.runPass(at);
      }
    }
    svc.stop();
    out.pop = popDump(store);
    out.affRows = affDump(store);
    return out;
  });
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    for (const id of ["PW2", "PW6"]) skip(`${id} population registry write`, `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("PW2 recruitment moves the registry and corp_id in one transaction; a failed flush changes neither", async () => {
    const N = 40;
    await recruitRun(driver, { size: N, registry: true, registryWrite: true, during: async (x) => {
      const { svc, h, store, clock, fail } = x;
      assert.strictEqual(svc.getStatus().registry.attached, true, JSON.stringify(svc.getStatus().registry));
      assert.strictEqual(svc.getStatus().registry.pendingPilots, N);
      clock.t = T0 + MIN;
      svc.runPass(clock.t);
      const corps = svc.corps();
      assert.strictEqual(corps.getStatus().open, 1);
      assert.deepStrictEqual(mismatches(store), []);
      assert.deepStrictEqual([h.aff.getStatus().pilots, h.aff.getStatus().orgs], [N, 1]);
      assert.strictEqual(svc.getStatus().registry.reconciled, true);
      const corpId = corps.getStatus().maxIdSeen;
      const before = { pop: popDump(store), aff: affDump(store), ram: ramCorps(h.aff, N),
        status: h.aff.getStatus().pilots };
      fail.on = true;
      clock.t = T0 + 3 * MIN;
      svc.runPass(clock.t);
      assert.ok(corps.membersOf(corpId).length > 1, `recruits ${corps.membersOf(corpId).length}`);
      assert.strictEqual(svc.getStatus().counters.flushFailed, 1);
      assert.deepStrictEqual(popDump(store), before.pop, "population rows unchanged");
      assert.deepStrictEqual(affDump(store), before.aff, "registry rows unchanged");
      assert.deepStrictEqual(ramCorps(h.aff, N), before.ram, "registry RAM unchanged");
      assert.strictEqual(h.aff.getStatus().pilots, before.status);
      assert.ok(svc.getStatus().dirty > 0, "the rows are dirty again");
      fail.on = false;
      clock.t = T0 + 4 * MIN;
      svc.runPass(clock.t);
      assert.deepStrictEqual(mismatches(store), []);
      const members = corps.membersOf(corpId);
      assert.ok(members.every((id) => ramCorps(h.aff, N)[id - 1] === `pop:corp:${corpId}`), "RAM follows the commit");
      assert.ok(svc.getStatus().counters["registry.written"] > 0);
    } });
  });

  test("PW2 rebirth retires the old key and inserts the new one in the flush; a failed flush keeps the old key",
    async () => {
      const N = 40;
      await F.withStore(driver, async (store) => {
        const clock = { t: T0, now() { return this.t; } };
        const h = startAff(store, clock);
        const fail = { on: false };
        const svc = await booted(failingStore(store, fail), { clock, size: N, registryWrite: true,
          getAffiliation: () => h.aff, lifecycle: { enabled: true, awayPerDayPermille: 1000, maxAwayPermille: 1000,
            awayMinMs: HOUR, awayMaxMs: HOUR, quitOnReturnPermille: 1000, rookieSystemIds: String(F.sid(6)) } });
        clock.t = T0 + MIN;
        svc.runPass(clock.t);
        assert.deepStrictEqual(mismatches(store), []);
        fail.on = true;
        for (const at of [T0 + DAY + HOUR, T0 + DAY + 2 * HOUR]) {
          clock.t = at;
          svc.runPass(at);
        }
        const reborn = Array.from({ length: N }, (_, i) => i + 1).filter((id) => svc.pilot(id).gen > 0);
        const R = reborn.length;
        assert.ok(R > N / 2, `reborn ${R}`);
        assert.ok(svc.getStatus().counters.flushFailed >= 1);
        const rows = affDump(store).pilots;
        assert.deepStrictEqual([rows.length, rows.every((p) => p.state === "ACTIVE" && Number(p.identity_key.slice(4)) <= N)],
          [N, true], "the old keys stay ACTIVE");
        const newKey = (id) => `pop:${identityKey(id, svc.pilot(id).gen)}`;
        assert.ok(reborn.every((id) => h.aff.chainOf({ identityKey: newKey(id) }).found === false),
          "no new key in RAM");
        assert.ok(reborn.every((id) => h.aff.chainOf({ identityKey: `pop:${id}` }).pilot.state === "ACTIVE"));
        fail.on = false;
        svc.stop();
        const after = affDump(store).pilots;
        const byState = (state, gen0) => after.filter((p) => p.state === state
          && (Number(p.identity_key.slice(4)) <= N) === gen0).length;
        assert.deepStrictEqual([byState("RETIRED", true), byState("ACTIVE", false), after.length], [R, R, N + R]);
        assert.deepStrictEqual(mismatches(store), []);
        assert.ok(reborn.every((id) => h.aff.chainOf({ identityKey: `pop:${id}` }).pilot.state === "RETIRED"));
        assert.ok(reborn.every((id) => h.aff.chainOf({ identityKey: newKey(id) }).pilot.state === "ACTIVE"));
      });
    });

  test("PW6 flag off: population rows equal a run without the registry, zero writer calls, no registry rows",
    async () => {
      const N = 40;
      const bare = await recruitRun(driver, { size: N, registryWrite: false });
      let calls = 0;
      const fake = { populationWriter() {
        calls += 1;
        return { ok: false, reason: "IMPORT_DISABLED" };
      } };
      const off = await recruitRun(driver, { size: N, registryWrite: false, getAffiliation: () => fake });
      assert.ok(bare.pop.corps.length > 0 && bare.pop.pilots.some((p) => p.corp_id > 0), "the scenario recruits");
      assert.deepStrictEqual(off.pop, bare.pop);
      assert.strictEqual(calls, 0);
      assert.deepStrictEqual(off.affRows, { orgs: [], pilots: [] });
      assert.strictEqual(off.svc.getStatus().registry, undefined);
    });
};

module.exports.harness = { SEED, T0, MIN, HOUR, startAff, makePop, booted, corpsOn, fakeName, failingStore, popDump,
  affDump, mismatches, read };
