"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const { createAlliancesService } = require("../../lib/population/alliances/service");
const { alliancesSettingsOf, ALLIANCE_STATE } = require("../../lib/population/alliances/schema");
const { identityKey } = require("../../lib/population/lifecycle/schema");
const { startAffiliation } = require("../../lib/affiliation");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 4711;
const T0 = 1700000000000;
const MIN = 60000;
const HOUR = 3600000;
const MAX_ROWS = 40;

const CORPS_RUN = Object.freeze({ enabled: true, targetCorps: 8, foundPerPass: 2, foundingIntervalMs: 1000,
  maxCorpsPerPass: 8, reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 50, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 4, maxNameAttempts: 8 });

const ALLY_RUN = Object.freeze({ enabled: true, maxAlliances: 3, minCorps: 2, founderMinMembers: 1,
  foundingIntervalMs: MIN, reviewMs: 10 * MIN, joinMaxDistance: 200, leaveMinDistance: 200, nearRegionHops: 3,
  retentionMs: 31536000000, taxPermille: 0, upkeepIskPerCorp: 0, relationDwellMs: 0, flushRowsPerSlice: 2 });

const UNIT_BASE = Object.freeze({ maxAlliances: 1, corpsPerAllianceMax: 4, minCorps: 2, founderMinMembers: 10,
  foundingIntervalMs: MIN, foundScanPerPass: 64, reviewMs: MIN, maxAlliancesPerPass: 8, scanPerReview: 64,
  recruitsPerReview: 2, leavePermille: 0, joinMaxDistance: 40, leaveMinDistance: 60, nearRegionHops: 0,
  dissolveAfterMs: 5 * MIN, retentionMs: HOUR, relationChangesPerReview: 0, upkeepIskPerCorp: 0 });

function affConfig() {
  return { enabled: true, modules: { world: { enabled: true } }, persistence: { maxRowsPerTransaction: MAX_ROWS },
    affiliation: { enabled: true, maxPilots: 20000, maxOrgs: 1000, importEnabled: true, importBatch: 500,
      importEveryMs: 2000, resyncEveryMs: 300000, retiredRetentionMs: 21600000, sweepMaxRetirePermille: 500,
      closedRetentionMs: 0, presentTtlMs: 60000, presentMemory: 4096 } };
}

function startAff(store, clock) {
  const r = startAffiliation({ config: affConfig(), persistence: { ok: true, store }, clock, logger: { log() {} },
    regionFactions: [], setTimer: () => ({ cancel() {} }), getVirtualCorps: () => null, getPopulation: () => null });
  assert.ok(r.ok, JSON.stringify(r));
  return r.affiliation;
}

function withRowsStore(driver, maxRows, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-pally-reg-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  const open = () => {
    if (store) store.close("test_reopen");
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: maxRows, maxWriteMsPerPass: 5, randomSeed: () => 1,
      migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    store = opened.store;
    return store;
  };
  return (async () => {
    try {
      seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
      return await fn(open(), open);
    } finally {
      if (store) store.close("test_cleanup");
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch (_err) {
      }
    }
  })();
}

function makeService(store, o) {
  const settings = F.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
    maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps: CORPS_RUN,
    ...(o.alliances ? { alliances: o.alliances } : {}), registryWrite: o.registryWrite === true });
  return createPopulationService({ store, worldSeed: SEED, clock: o.clock, settings,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName, ...(o.aff ? { getAffiliation: () => o.aff } : {}) });
}

async function simulate(store, o) {
  const clock = { t: o.from || T0, now() { return this.t; } };
  const aff = o.registry === false ? null : startAff(store, clock);
  const svc = makeService(store, { ...o, clock, aff: aff !== null && o.affOf ? o.affOf(aff) : aff });
  assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
  const attached = svc.getStatus().registry;
  for (let t = clock.t; t <= (o.from || T0) + o.hours * HOUR; t += 5 * MIN) {
    clock.t = t;
    assert.strictEqual(svc.runPass(t).ok, true);
  }
  const status = svc.getStatus();
  svc.stop();
  return { svc, aff, clock, attached, status, after: svc.getStatus() };
}

function readAll(store, sql) {
  const r = store.transaction("test.read", (tx) => tx.prepare(sql).all()
    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

const allyOrgs = (store) => readAll(store, "SELECT org_key, state FROM lne_aff_orgs WHERE org_key LIKE 'pop:ally:%' "
  + "ORDER BY org_key");

function chainMismatches(store, aff) {
  const corpAlly = new Map(readAll(store, "SELECT corp_id, alliance_id FROM world_npc_corps WHERE state = 1")
    .map((r) => [r.corp_id, r.alliance_id]));
  const out = [];
  let members = 0;
  for (const p of readAll(store, "SELECT pilot_id, gen, corp_id FROM world_npc_pilots WHERE corp_id > 0")) {
    const allianceId = corpAlly.get(p.corp_id) || 0;
    const c = aff.chainOf({ identityKey: `pop:${identityKey(p.pilot_id, p.gen)}` });
    const got = c.found && c.alliance ? c.alliance.orgKey : null;
    const want = allianceId > 0 ? `pop:ally:${allianceId}` : null;
    if (allianceId > 0) members += 1;
    if (got !== want) out.push({ pilotId: p.pilot_id, want, got });
  }
  return { out, members };
}

function fakeCorps(list) {
  const recs = new Map(list.map((c) => [c.corpId, { ...c }]));
  const dirty = new Set();
  const openIds = () => [...recs.keys()].filter((id) => recs.get(id).state === 1).sort((a, b) => a - b);
  return { recs, dirty,
    allianceOf: (id) => (recs.has(id) && recs.get(id).state === 1 ? recs.get(id).allianceId : 0),
    setAlliance(id, allianceId) {
      const r = recs.get(id);
      if (!r || r.state !== 1) return { ok: false, reason: "NOT_ACTIVE" };
      if (allianceId > 0 && r.allianceId > 0) return { ok: false, reason: "HAS_ALLIANCE" };
      r.allianceId = allianceId;
      dirty.add(id);
      return { ok: true };
    },
    scanOpen(cursor, limit, visit) {
      const ids = openIds();
      const n = Math.min(limit, ids.length);
      for (let k = 0; k < n; k += 1) visit({ ...recs.get(ids[k]), homeId: recs.get(ids[k]).regionId });
      return { next: 0, scanned: n };
    },
    isDirty: (id) => dirty.has(id),
    corp: (id) => (recs.has(id) ? Object.freeze({ ...recs.get(id), homeId: recs.get(id).regionId }) : null),
    size: () => recs.size };
}

function unitAlliances(rows, corpList) {
  const S = Object.freeze({ alliances: alliancesSettingsOf({ alliances: { enabled: true, ...UNIT_BASE } }) });
  const corps = fakeCorps(corpList);
  const counters = {};
  const svc = createAlliancesService({ S, worldSeed: SEED, corps, standings: { distance: (a, b) => Math.abs(a - b) },
    getGraph: () => null, bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; }, nowMs: () => 0 });
  svc.load(rows, [], T0);
  return { svc, corps, counters };
}

function allianceRow(allianceId, over = {}) {
  return { allianceId, name: `Test Alliance ${allianceId}`, ticker: `TA${allianceId}`, state: ALLIANCE_STATE.ACTIVE,
    executorCorpId: 0, profile: 0, corps: 0, pilots: 0, seq: 0, foundedAt: T0, nextAt: T0, lowSince: 0, endedAt: 0,
    relChangedAt: 0, isk: 0, iskReceived: 0, iskSpent: 0, version: 1, ...over };
}

const corpOf = (corpId, allianceId = 0) => ({ corpId, regionId: 10, profile: 0, members: 30, allianceId, state: 1 });

module.exports = ({ test, skip }) => {
  test("AR3 hwm: the dissolved alliance with the highest persisted id is never expired, also while a newer alliance "
    + "is unwritten, and a crash before its write reuses only the unwritten id; "
    + "an owed corporation removed behind the facade keeps the alliance waiting", () => {
    const old = T0 - 2 * HOUR;
    const h = unitAlliances([allianceRow(1, { state: ALLIANCE_STATE.DISSOLVED, endedAt: old }),
      allianceRow(2, { state: ALLIANCE_STATE.DISSOLVED, endedAt: old + 1 })], [corpOf(1), corpOf(2)]);
    assert.deepStrictEqual(h.svc.expiredIds(T0, 10), [1]);
    h.svc.forget([1]);
    assert.deepStrictEqual(h.svc.expiredIds(T0, 10), []);
    h.svc.step(T0);
    assert.strictEqual(h.counters["alliances.founded"], 1);
    assert.deepStrictEqual(h.svc.view(3).members, [1, 2]);
    assert.deepStrictEqual(h.svc.affiliationRows().map((r) => [r.allianceId, r.state]),
      [[2, "DISSOLVED"], [3, "ACTIVE"]]);
    assert.deepStrictEqual(h.svc.expiredIds(T0, 10), [], "alliance 3 is not written yet, 2 stays the persisted top");
    const crashed = unitAlliances([allianceRow(2, { state: ALLIANCE_STATE.DISSOLVED, endedAt: old + 1 })],
      [corpOf(1), corpOf(2)]);
    crashed.svc.step(T0);
    assert.deepStrictEqual([crashed.svc.getStatus().maxIdSeen, crashed.svc.view(3).members], [3, [1, 2]]);
    h.svc.written(h.svc.takeDirty(10, () => false));
    assert.deepStrictEqual(h.svc.expiredIds(T0, 10), [2]);

    const w = unitAlliances([allianceRow(1)], [corpOf(1, 1), corpOf(2, 1)]);
    w.svc.takeDirty(10, () => false);
    assert.strictEqual(w.svc.credit(1, 1, 100), true);
    Object.assign(w.corps.recs.get(1), { allianceId: 0, profile: 100 });
    w.corps.dirty.add(1);
    w.svc.step(T0);
    assert.deepStrictEqual(w.svc.view(1).members, [2]);
    const batch = w.svc.takeDirty(10, (id) => w.corps.isDirty(id));
    assert.deepStrictEqual([batch.alliances.length, w.counters["alliances.flushDeferred"]], [0, 1]);
    w.corps.dirty.clear();
    assert.strictEqual(w.svc.takeDirty(10, (id) => w.corps.isDirty(id)).alliances.length, 1);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    for (const id of ["AR1", "AR2", "AR4"]) skip(`${id} population alliance registry`, `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("AR1 writer: alliance before corporation in one stage, a corporation ahead of its alliance waits for "
    + "takeRefRetry, a dissolved alliance closes its org", async () => {
    await F.withStore(driver, async (store) => {
      const clock = { t: T0, now() { return this.t; } };
      const aff = startAff(store, clock);
      const w = aff.populationWriter().writer;
      assert.strictEqual(w.reconcile({ corps: [], alliances: [] }).ok, true);
      const write = (input) => {
        const r = w.withStage(() => store.transaction("test.write", (tx) => w.writeInTx(tx,
          { nameOf: (key) => `Pilot ${key}`, rowBudget: 50, ...input })));
        assert.ok(r.ok && r.value.ok, JSON.stringify(r));
        return r.value;
      };
      const ally = (id, state = "ACTIVE") => ({ allianceId: id, name: `Pop Alliance ${id}`, ticker: `PA${id}`, state });
      const corp = (id, allianceId) => ({ corpId: id, name: `Pop Corp ${id}`, ticker: `PC${id}`, state: "ACTIVE",
        allianceId });
      const pilot = (id, corpId) => ({ pilotId: id, identityKey: String(id), corpId, homeRegionId: 0 });
      const chain = (id) => aff.chainOf({ identityKey: `pop:${id}` });

      const r1 = write({ alliances: [ally(1)], corps: [corp(1, 1)], pilots: [pilot(1, 1)] });
      assert.deepStrictEqual([r1.alliances, r1.corps, r1.pilots], [1, 1, 1]);
      assert.strictEqual(chain(1).alliance.orgKey, "pop:ally:1");

      write({ corps: [corp(2, 2)], pilots: [pilot(2, 2)] });
      assert.deepStrictEqual([chain(2).corp.orgKey, chain(2).corp.allianceOrgId, chain(2).alliance], ["pop:corp:2", 0, null]);
      assert.deepStrictEqual([w.takeRefRetry(10), w.status().refRetry], [[], 1]);
      write({ alliances: [ally(2)] });
      assert.deepStrictEqual(w.takeRefRetry(10), [2]);
      write({ corps: [corp(2, 2)] });
      assert.strictEqual(chain(2).alliance.orgKey, "pop:ally:2");
      assert.deepStrictEqual([w.status().refRetry, w.status().pendingCorps, w.status().pendingAlliances], [0, 0, 0]);

      write({ alliances: [ally(2, "DISSOLVED")], corps: [corp(2, 0)] });
      assert.strictEqual(aff.chainOf({ orgKey: "pop:ally:2" }).alliance.state, "CLOSED");
      assert.strictEqual(chain(2).alliance, null);
      assert.strictEqual(chain(1).alliance.state, "ACTIVE");
    });
  });

  test("AR2 full population with alliances and registryWrite at 40 rows per transaction: every member pilot chains "
    + "to its alliance, no failed flush; restart keeps one org per alliance", async () => {
    await withRowsStore(driver, MAX_ROWS, async (store, reopen) => {
      const a = await simulate(store, { alliances: ALLY_RUN, registryWrite: true, hours: 3 });
      assert.strictEqual(a.attached && a.attached.attached, true, JSON.stringify(a.attached));
      const c = a.after.counters;
      assert.ok(c["alliances.founded"] > 0, JSON.stringify(a.status.alliances));
      assert.deepStrictEqual([c.flushFailed, c["registry.detached"], a.after.dirty], [0, 0, 0]);
      const stage = a.aff.getStatus().stage;
      assert.ok(stage.maxRows > 0 && stage.maxRows <= MAX_ROWS, JSON.stringify(stage));
      const m = chainMismatches(store, a.aff);
      assert.ok(m.members > 0, "some pilots belong to an alliance");
      assert.deepStrictEqual(m.out, []);
      const before = allyOrgs(store);
      const dbAllies = readAll(store, "SELECT alliance_id, state FROM world_npc_alliances ORDER BY alliance_id");
      assert.deepStrictEqual(before.map((o) => o.org_key).sort(),
        dbAllies.map((r) => `pop:ally:${r.alliance_id}`).sort());
      assert.ok(dbAllies.every((r) => before.find((o) => o.org_key === `pop:ally:${r.alliance_id}`).state
        === (r.state === ALLIANCE_STATE.ACTIVE ? "ACTIVE" : "CLOSED")));

      const fresh = reopen();
      const b = await simulate(fresh, { alliances: ALLY_RUN, registryWrite: true, hours: 0, from: a.clock.t });
      assert.strictEqual(b.attached.attached, true);
      assert.deepStrictEqual(allyOrgs(fresh), before);
      assert.deepStrictEqual(chainMismatches(fresh, b.aff).out, []);
    });
  });

  test("AR4 flags off: no pop:ally orgs and corporations without an alliance in the registry; writer numbers "
    + "unchanged without alliances", async () => {
    await withRowsStore(driver, MAX_ROWS, async (store) => {
      const a = await simulate(store, { registryWrite: true, hours: 1 });
      assert.strictEqual(a.attached.attached, true);
      assert.deepStrictEqual(allyOrgs(store), []);
      const corpsRows = readAll(store, "SELECT alliance_org_id FROM lne_aff_orgs WHERE org_key LIKE 'pop:corp:%'");
      assert.ok(corpsRows.length > 0 && corpsRows.every((r) => !(r.alliance_org_id > 0)), JSON.stringify(corpsRows));
    });
    await withRowsStore(driver, MAX_ROWS, async (store) => {
      let claims = 0;
      const affOf = (aff) => ({ ...aff, populationWriter() {
        claims += 1;
        return aff.populationWriter();
      } });
      const a = await simulate(store, { alliances: ALLY_RUN, registryWrite: false, hours: 1, affOf });
      assert.ok(a.after.counters["alliances.founded"] > 0);
      const members = readAll(store, "SELECT count(*) AS n FROM world_npc_corps WHERE alliance_id > 0")[0].n;
      assert.ok(members > 0, "corporations joined alliances");
      assert.deepStrictEqual([claims, a.after.registry, a.after.counters["registry.allianceRefRetry"],
        a.after.counters["alliances.nameReserveRefused"]], [0, undefined, 0, 0]);
      assert.deepStrictEqual(allyOrgs(store), []);
      assert.ok(a.svc.corps().affiliationRows().every((r) => !("allianceId" in r)), "no alliance in corporation rows");
      assert.deepStrictEqual(a.aff.getStatus().counters["sync.refPending"] || 0, 0);
    });
    const counts = [];
    for (const withField of [false, true]) {
      await F.withStore(driver, async (store) => {
        const aff = startAff(store, { now: () => T0 });
        const w = aff.populationWriter().writer;
        w.reconcile({ corps: [] });
        const input = { corps: [{ corpId: 1, name: "Pop Corp 1", ticker: "PC1", state: "ACTIVE" }],
          pilots: [{ pilotId: 1, identityKey: "1", corpId: 1, homeRegionId: 0 }], ...(withField ? { alliances: [] } : {}) };
        const cost = w.costOf(input, 50);
        const r = w.withStage(() => store.transaction("test.write", (tx) => w.writeInTx(tx,
          { ...input, nameOf: (key) => `Pilot ${key}`, rowBudget: 50 })));
        assert.ok(r.ok, JSON.stringify(r));
        counts.push({ cost, rows: r.value.rows, corps: r.value.corps, pilots: r.value.pilots });
      });
    }
    assert.deepStrictEqual(counts[1], counts[0]);
  });
};
