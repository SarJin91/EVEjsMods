"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const { openStore } = require("../../lib/persistence/store");
const { migratedMemoryDatabase } = require("../_support/memoryTemplate");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const virtualCorps = require("../../lib/virtualCorps");
const { OWNER_PREFIXES, identityKeyForOwnerCorporation } = require("../../lib/virtualCorps/schema");
const { createPopulationIdentities } = require("../../lib/population/identities/service");
const { identitySettingsOf } = require("../../lib/population/identities/schema");
const plan = require("../../lib/population/identities/plan");
const { CORP_STATE } = require("../../lib/population/corps/schema");
const { createPopulationService } = require("../../lib/population/service");
const { startAffiliation } = require("../../lib/affiliation");
const { createRegistry } = require("../../lib/affiliation/registry");
const { createPresenter } = require("../../lib/affiliation/present");
const { buildRegionFactions } = require("../../lib/affiliation/rules");
const { vcSpecs } = require("../../lib/affiliation/sources");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 4711;
const T0 = 1700000000000;
const STEP = 1000;
const MIN = 60000;
const HOUR = 3600000;
const REGION = 10000002;
const GRAPH = Object.freeze({ getSystem: (id) => ({ id, constellationId: 20000001, regionId: REGION }),
  getRegionName: () => "The Forge" });
const STATIONS = () => ({ ok: true, stations: [{ stationId: 60000004, corporationId: 1000002 }] });

const CORPS_RUN = Object.freeze({ enabled: true, targetCorps: 8, foundPerPass: 2, foundingIntervalMs: 1000,
  maxCorpsPerPass: 8, reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 50, maxNameAttempts: 8 });

function identityCfg(over) {
  return identitySettingsOf({ identity: { enabled: true, minMembers: 150, maxIdentities: 3, characters: 3,
    intervalMs: STEP, recheckMs: STEP, maxOpsPerTick: 4, retentionMs: HOUR, fallbackFactionId: 500001, ...over } });
}

function fakeCorps(list) {
  const recs = new Map(list.map((r) => [r.corpId, { state: CORP_STATE.ACTIVE, foundedAt: 1, homeId: 30000142,
    regionId: REGION, name: `Corp ${r.corpId}`, ticker: `C${r.corpId}`, ...r }]));
  return {
    recs,
    corp: (id) => (recs.has(id) ? Object.freeze({ ...recs.get(id) }) : null),
    scanOpen(_cursor, _limit, visit) {
      for (const r of recs.values()) if (r.state === CORP_STATE.ACTIVE) visit({ ...r });
      return { next: 0, scanned: recs.size };
    },
    size: () => recs.size,
    persistedTop: () => Math.max(...recs.keys()),
    isDirty: () => false,
    markDirty: () => {},
  };
}

function syncVc() {
  const vc = { owners: new Map(), ensures: [], next: 9100001, hold: new Set(), queued: new Set(), dead: new Set(),
    ensureOwnerIdentity(spec) {
      vc.ensures.push(spec);
      const offered = spec.ceoCharacterId === undefined ? []
        : [spec.ceoCharacterId, ...(spec.memberCharacterIds || [])];
      const missing = offered.filter((c) => vc.dead.has(c));
      if (missing.length === 0 && vc.owners.has(spec.ownerId) && spec.ceoCharacterId !== undefined) {
        return { ok: true, queued: false, ceoAdopted: false, ceoAdoptDuplicate: true, membersAdopted: 0,
          membersAdoptedIds: [] };
      }
      if (!vc.owners.has(spec.ownerId)) {
        const ids = [];
        for (let i = 0; i < spec.members; i += 1) ids.push(vc.next++);
        vc.owners.set(spec.ownerId, { corporationId: 98000000 + spec.ownerId, ids, name: spec.corporation.name,
          ticker: spec.corporation.ticker });
      }
      return missing.length === 0 ? { ok: true, queued: true } : { ok: true, queued: true, ceoAdopted: false,
        membersAdopted: 0, membersAdoptedIds: [], missingCharacterIds: missing };
    },
    getOwnerIdentity(kind, id) {
      const o = vc.owners.get(id);
      if (kind !== "population" || !o || vc.hold.has(id)) {
        return vc.queued.has(id) ? { ok: true, state: "PENDING", queued: true } : { ok: true, state: "PENDING" };
      }
      return { ok: true, state: "LINKED", corporationId: o.corporationId, ceoCharacterId: o.ids[0],
        characterIds: o.ids.slice(), memberNames: o.ids.map((c) => `Agent ${c}`), memberIndexes: o.ids.map((_c, i) => i),
        name: o.name, ticker: o.ticker, refusedMemberCount: 0 };
    },
    countOwnerCharacters: () => ({ ok: true, ready: true,
      total: [...vc.owners.values()].reduce((n, o) => n + o.ids.length, 0) }) };
  return vc;
}

function rowsOf(store, sql, ...args) {
  const r = store.transaction("test.read", (tx) => tx.prepare(sql).all(...args)
    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

const bindings = (store) => rowsOf(store, "SELECT binding_id, pop_id, state, evejs_id, drained "
  + "FROM world_pop_identities ORDER BY binding_id");

function memoryStore(driver) {
  const opened = openStore({ filePath: ":memory:", openDatabase: () => migratedMemoryDatabase(driver),
    exclusiveLock: true, busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5,
    randomSeed: () => 1, migrations: MIGRATIONS });
  assert.ok(opened.ok, JSON.stringify(opened));
  return opened.store;
}

function vendorFake() {
  const characters = {};
  const corporations = {};
  const byOp = new Map();
  const calls = { reserve: 0, ensureCorporation: [] };
  let next = 0;
  const out = { calls, corporations, throwOnce: false };
  out.adapter = {
    peekCharacterRecord: (id) => ({ ok: true, record: characters[id] || null }),
    getProcessRole: () => "world",
    reserveCharacterId: () => {
      calls.reserve += 1;
      const id = 1000000 + (next += 1);
      characters[id] = { characterId: id, corporationID: 0, allianceID: 0 };
      return { ok: true, characterId: id };
    },
    writeCharacter: (record) => {
      characters[record.characterId] = { characterId: record.characterId, corporationID: record.corporationId,
        allianceID: 0, lneIdentityKey: record.lneIdentityKey, name: record.name };
      return { ok: true };
    },
    pickCharacterName: (raceId) => ({ ok: true, name: `Pilot_${raceId}_${next += 1}` }),
    ensureCorporation: (ceoId, spec) => {
      calls.ensureCorporation.push({ ceoId, op: spec.foundingOperationID });
      let id = byOp.get(spec.foundingOperationID);
      if (id === undefined) {
        id = 2000000 + byOp.size;
        byOp.set(spec.foundingOperationID, id);
        corporations[id] = { corporationID: id, name: spec.name, allianceID: 0 };
        if (out.throwOnce) {
          out.throwOnce = false;
          throw new Error("crash after the vendor write");
        }
      }
      return { ok: true, corporationId: id };
    },
    ensureAlliance: () => ({ ok: false, reason: "NOT_IN_TEST" }),
    markAllianceNpc: () => ({ ok: true, changed: false }),
    markCorporationNoWar: () => ({ ok: true, changed: false }),
    joinCorporation: (characterId, corporationId) => {
      if (characters[characterId]) characters[characterId].corporationID = corporationId;
      return { ok: true };
    },
    joinAlliance: () => ({ ok: true }),
    virtualIdentityExists: (kind, id) => ({ ok: true,
      found: Boolean((kind === "character" ? characters : kind === "corporation" ? corporations : {})[id]) }),
    scanVirtualCharacters: () => ({ ok: true,
      characters: Object.values(characters).filter((c) => typeof c.lneIdentityKey === "string") }),
    virtualIdentityFlush: () => ({ ok: true }),
    resolveCharacterCreationBloodlineProfile: () => ({ ok: true, raceId: 1, typeId: 101 }),
    checkCorporationAlliance: () => ({ ok: true, inAlliance: false, allianceId: 0 }),
    checkAllianceIsNpc: () => ({ ok: true, isNpc: true }),
  };
  return out;
}

function startVc(store, adapter, logs) {
  return virtualCorps.startVirtualCorps({
    config: { modules: { virtualCorps: { enabled: true } },
      virtualCorps: { corpsPerFaction: 2, membersPerCorp: 3, maxCharacters: 64, seedOpsPerSlice: 4 } },
    adapter, persistence: { ok: true, store }, logger: { log: (m) => logs.push(m) }, fail: () => ({ ok: false }),
    clock: { now: () => T0 }, telemetry: null, strategy: { registry: { isActive: () => false } },
  });
}

async function settle(n = 40) {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function until(fn) {
  for (let i = 0; i < 400; i += 1) {
    if (fn()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
}

function makeIdentities(store, corps, getVirtualCorps, over, counters = {}) {
  const made = createPopulationIdentities({ settings: identityCfg(over), store, corps, getVirtualCorps,
    bloodlinesOf: () => [1, 2], listStations: STATIONS, getGraph: () => GRAPH, ownerCharacterBudget: 100,
    bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; } });
  assert.strictEqual(made.ok, true, JSON.stringify(made));
  return made;
}

async function populationWithIdentity(store) {
  const clock = { t: T0, now() { return this.t; } };
  const started = startAffiliation({ config: { enabled: true, modules: { world: { enabled: true } },
    persistence: { maxRowsPerTransaction: 500 }, affiliation: { enabled: true, maxPilots: 20000, maxOrgs: 1000,
      importEnabled: true, importBatch: 500, importEveryMs: 2000, resyncEveryMs: 300000,
      retiredRetentionMs: 21600000, sweepMaxRetirePermille: 500, closedRetentionMs: 0, presentTtlMs: 60000,
      presentMemory: 4096 } }, persistence: { ok: true, store }, clock, logger: { log() {} }, regionFactions: [],
  setTimer: () => ({ cancel() {} }), getVirtualCorps: () => null, getPopulation: () => null });
  assert.ok(started.ok, JSON.stringify(started));
  const aff = started.affiliation;
  const vc = syncVc();
  const base = F.fakeGraph();
  const graph = { ...base, getSystem: (id) => {
    const s = base.getSystem(id);
    return s ? { ...s, constellationId: 20000001 } : null;
  }, getRegionName: () => "Kador" };
  const svc = createPopulationService({ store, worldSeed: SEED, clock,
    settings: F.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
      maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true },
      registryWrite: true, corps: { ...CORPS_RUN, identity: { enabled: true, minMembers: 2, maxIdentities: 1,
        characters: 3, intervalMs: STEP, recheckMs: STEP, maxOpsPerTick: 4, retentionMs: HOUR,
        fallbackFactionId: 500001 } } }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName, getAffiliation: () => aff, getVirtualCorps: () => vc, bloodlinesOf: () => [1],
    ownerCharacterBudget: 100 });
  assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
  for (let t = T0; t <= T0 + 2 * HOUR; t += 5 * MIN) {
    clock.t = t;
    assert.strictEqual(svc.runPass(t).ok, true);
  }
  return { svc, aff, vc, clock };
}

function presenterOf(store, clock) {
  const reg = createRegistry({ store, settings: { maxOrgs: 1000, maxPilots: 20000 }, clock,
    regionFactions: buildRegionFactions([]) });
  assert.ok(reg.load().ok);
  const reader = reg.presentReader();
  const presenter = createPresenter({ reader, ready: () => ({ virtualCorps: true, population: true }), clock,
    bump: () => {}, isStopped: () => false, settings: { presentTtlMs: 60000, presentMemory: 4096 } });
  return { reader, presenter };
}

module.exports = ({ test, skip }) => {
  test("I5 owner prefixes are unique and the population corporation key is p:<id>:corp:<slot>", () => {
    const prefixes = Object.values(OWNER_PREFIXES);
    assert.strictEqual(new Set(prefixes).size, prefixes.length, prefixes.join(","));
    assert.strictEqual(OWNER_PREFIXES.population, "p");
    assert.strictEqual(identityKeyForOwnerCorporation("p", 7, 0), "p:7:corp:0");
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("I1-I4 population identities", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("I1 60 corporations over the threshold, maxIdentities 3: three bindings in members desc / corpId asc order; "
    + "flag off = no virtualCorps call", async () => {
    const store = memoryStore(driver);
    try {
      const list = [];
      for (let i = 1; i <= 60; i += 1) list.push({ corpId: i, members: 150 + ((i * 37) % 20) });
      list.push({ corpId: 61, members: 149 });
      const corps = fakeCorps(list);
      const vc = syncVc();
      const ids = makeIdentities(store, corps, () => vc);
      for (let k = 0; k < 10; k += 1) ids.tick(T0 + k * STEP);
      const want = list.filter((c) => c.members >= 150)
        .sort((a, b) => b.members - a.members || a.corpId - b.corpId).slice(0, 3).map((c) => c.corpId);
      const rows = bindings(store);
      assert.deepStrictEqual(rows.map((r) => [r.pop_id, r.state]), want.map((id) => [id, "LINKED"]));
      assert.deepStrictEqual([ids.status().active, ids.status().linked, vc.ensures.length], [3, 3, 3]);
      assert.strictEqual(ids.identityCharacterIds().length, 9);
    } finally {
      store.close("I1");
    }

    await F.withStore(driver, async (fileStore) => {
      let calls = 0;
      const clock = { t: T0, now() { return this.t; } };
      const svc = createPopulationService({ store: fileStore, worldSeed: SEED, clock,
        settings: F.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true },
          corps: CORPS_RUN }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
        listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        generateName, getVirtualCorps: () => {
          calls += 1;
          return syncVc();
        }, bloodlinesOf: () => [1], ownerCharacterBudget: 100 });
      assert.strictEqual(await svc.boot(), "running");
      for (let t = T0; t <= T0 + HOUR; t += 5 * MIN) {
        clock.t = t;
        assert.strictEqual(svc.runPass(t).ok, true);
      }
      assert.strictEqual(calls, 0);
      assert.strictEqual(svc.getStatus().identities, undefined);
      assert.deepStrictEqual(svc.identityCharacterIds(), []);
      svc.stop();
    });
  });

  test("I2 crash after the vendor corporation write, restart on the same base: LINKED, one vendor corporation per "
    + "founding operation, one live binding", async () => {
    const store = memoryStore(driver);
    const logs = [];
    try {
      const fake = vendorFake();
      fake.throwOnce = true;
      const corps = fakeCorps([{ corpId: 1, members: 200, name: "Iron Wardens", ticker: "IROW" }]);
      const first = startVc(store, fake.adapter, logs);
      assert.strictEqual(first.ok, true, JSON.stringify(first));
      await first.whenReady();
      makeIdentities(store, corps, () => first).tick(T0);
      assert.ok(await until(() => fake.calls.ensureCorporation.length === 1), logs.join("|"));
      await settle();
      assert.ok(logs.some((l) => l.includes("owner saga population:1 failed")), logs.join("|"));
      virtualCorps.stopVirtualCorps();

      const again = startVc(store, fake.adapter, logs);
      assert.strictEqual(again.ok, true, JSON.stringify(again));
      await again.whenReady();
      const ids = makeIdentities(store, corps, () => again);
      let t = T0;
      for (let i = 0; i < 20 && bindings(store)[0].state !== "LINKED"; i += 1) {
        t += STEP;
        ids.tick(t);
        await settle();
      }
      const rows = bindings(store);
      const corpIds = Object.keys(fake.corporations).map(Number);
      assert.deepStrictEqual(rows.map((r) => [r.pop_id, r.state, r.evejs_id]), [[1, "LINKED", corpIds[0]]]);
      assert.strictEqual(corpIds.length, 1);
      assert.strictEqual(new Set(fake.calls.ensureCorporation.map((c) => c.op)).size, 1);
      assert.strictEqual(ids.status().characters, 3);
    } finally {
      virtualCorps.stopVirtualCorps();
      store.close("I2");
    }
  });

  test("I3 released identity A gives its characters to the next corporation B: CEO + 2 members adopted, no new "
    + "character, A rows released in virtualCorps, A drained", async () => {
    const store = memoryStore(driver);
    const logs = [];
    try {
      const fake = vendorFake();
      const corps = fakeCorps([{ corpId: 1, members: 200, name: "Iron Wardens", ticker: "IROW" },
        { corpId: 2, members: 100, name: "Void Reavers", ticker: "VOIR" }]);
      const vc = startVc(store, fake.adapter, logs);
      assert.strictEqual(vc.ok, true, JSON.stringify(vc));
      await vc.whenReady();
      const specs = [];
      const spy = { ...vc, ensureOwnerIdentity: (s) => {
        specs.push(s);
        return vc.ensureOwnerIdentity(s);
      } };
      const ids = makeIdentities(store, corps, () => spy, { maxIdentities: 1 });
      let t = T0;
      ids.tick(t);
      assert.deepStrictEqual(vc.getOwnerIdentity("population", 1), { ok: true, state: "PENDING", queued: true });
      assert.ok(await until(() => vc.getOwnerIdentity("population", 1).state === "LINKED"), logs.join("|"));
      ids.tick(t += STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.pop_id, r.state]), [[1, "LINKED"]]);
      const a = vc.getOwnerIdentity("population", 1).characterIds;
      assert.strictEqual(a.length, 3);
      const reserved = fake.calls.reserve;

      corps.recs.get(1).state = CORP_STATE.DISSOLVED;
      ids.onCorpEnded(1);
      corps.recs.get(2).members = 200;
      ids.tick(t += STEP);
      const last = specs[specs.length - 1];
      assert.deepStrictEqual([last.ownerId, last.ceoCharacterId, last.memberCharacterIds], [2, a[1], [a[2], a[0]]]);
      assert.ok(await until(() => vc.getOwnerIdentity("population", 2).state === "LINKED"), logs.join("|"));
      ids.tick(t += STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.pop_id, r.state, r.drained]),
        [[1, "RELEASED", 1], [2, "LINKED", 0]]);
      assert.deepStrictEqual(vc.getOwnerIdentity("population", 2).characterIds.slice().sort(), a.slice().sort());
      assert.strictEqual(fake.calls.reserve, reserved, "no new EveJS character");
      const aRows = rowsOf(store, "SELECT state FROM world_virtual_identities WHERE owner_kind = 'population' "
        + "AND owner_id = 1 AND kind = 'character'");
      assert.deepStrictEqual(aRows.map((r) => r.state), ["released", "released", "released"]);
    } finally {
      virtualCorps.stopVirtualCorps();
      store.close("I3");
    }
  });

  test("I6 a repeated ensure of a pending binding takes no released character: the released binding keeps its "
    + "characters and stays undrained", () => {
    const store = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }, { corpId: 2, members: 100 }]);
      const vc = syncVc();
      const ids = makeIdentities(store, corps, () => vc, { maxIdentities: 2 });
      let t = T0;
      ids.tick(t);
      ids.tick(t += STEP);
      vc.hold.add(2);
      corps.recs.get(2).members = 200;
      ids.tick(t += STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.pop_id, r.state]), [[1, "LINKED"], [2, "PENDING"]]);
      const c = vc.getOwnerIdentity("population", 1).characterIds;
      corps.recs.get(1).state = CORP_STATE.DISSOLVED;
      ids.onCorpEnded(1);
      ids.tick(t += STEP);
      ids.tick(t += STEP);
      ids.tick(t += STEP);
      const retry = vc.ensures.filter((s) => s.ownerId === 2 && s.ceoCharacterId !== undefined);
      assert.ok(retry.length >= 1, "the pending binding was ensured again with the released pool");
      assert.deepStrictEqual(bindings(store).map((r) => [r.pop_id, r.state, r.drained]),
        [[1, "RELEASED", 0], [2, "PENDING", 0]]);
      assert.deepStrictEqual(vc.getOwnerIdentity("population", 1).characterIds, c);
    } finally {
      store.close("I6");
    }
  });

  test("I7 binding released before LINK while its saga is queued stays undrained past recheckMs; the finished saga "
    + "gives its characters to the next bind", () => {
    const store = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }, { corpId: 2, members: 100 }, { corpId: 3, members: 100 }]);
      const vc = syncVc();
      vc.hold.add(1);
      vc.queued.add(1);
      const ids = makeIdentities(store, corps, () => vc);
      let t = T0;
      ids.tick(t);
      corps.recs.get(1).state = CORP_STATE.DISSOLVED;
      ids.onCorpEnded(1);
      ids.tick(t += STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.pop_id, r.state, r.evejs_id]), [[1, "RELEASED", null]]);
      t += 3 * STEP;
      corps.recs.get(2).members = 200;
      ids.tick(t += STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.pop_id, r.state, r.drained]),
        [[1, "RELEASED", 0], [2, "PENDING", 0]]);
      assert.strictEqual(vc.ensures[vc.ensures.length - 1].ceoCharacterId, undefined);

      vc.hold.delete(1);
      vc.queued.delete(1);
      const a = vc.getOwnerIdentity("population", 1).characterIds;
      corps.recs.get(3).members = 200;
      ids.tick(t += STEP);
      const last = vc.ensures.find((s) => s.ownerId === 3);
      assert.deepStrictEqual([last.ceoCharacterId, last.memberCharacterIds], [a[1], [a[2], a[0]]]);
    } finally {
      store.close("I7");
    }
  });

  test("I8 released characters deleted in the vendor are dropped from the pool and the binding is drained", () => {
    const store = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }, { corpId: 2, members: 100 }]);
      const vc = syncVc();
      const ids = makeIdentities(store, corps, () => vc, { maxIdentities: 1 });
      let t = T0;
      ids.tick(t);
      ids.tick(t += STEP);
      const a = vc.getOwnerIdentity("population", 1).characterIds;
      for (const c of a) vc.dead.add(c);
      corps.recs.get(1).state = CORP_STATE.DISSOLVED;
      ids.onCorpEnded(1);
      corps.recs.get(2).members = 200;
      ids.tick(t += STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.pop_id, r.state, r.drained]),
        [[1, "RELEASED", 1], [2, "PENDING", 0]]);
      assert.strictEqual(ids.status().releasedPool, 0);
    } finally {
      store.close("I8");
    }
  });

  test("I9 drainable: an unlinked released binding drains when refused or once its saga is no longer queued", () => {
    const row = { evejsId: 0, updatedAt: T0 };
    const later = T0 + STEP;
    assert.strictEqual(plan.drainable(row, { ok: true, state: "PENDING", queued: true }, 0, later + HOUR, STEP), false);
    assert.strictEqual(plan.drainable(row, { ok: true, state: "PENDING" }, 0, T0, STEP), false);
    assert.strictEqual(plan.drainable(row, { ok: true, state: "PENDING" }, 0, later, STEP), true);
    assert.strictEqual(plan.drainable(row, { ok: true, state: "REFUSED" }, 0, T0, STEP), true);
    assert.strictEqual(plan.drainable(row, { ok: true, state: "LINKED" }, 2, later, STEP), false);
    assert.strictEqual(plan.drainable(row, { ok: true, state: "LINKED" }, 0, T0, STEP), true);
    assert.strictEqual(plan.drainable({ evejsId: 98000001, updatedAt: T0 }, { ok: true, state: "PENDING" }, 0, T0,
      STEP), true);
  });

  test("I4 registry: the org pop:corp:N gets the EveJS corporation id, its pe: characters are the own-org "
    + "characters and present as exact; the virtualCorps import skips the population owner", async () => {
    const vcOut = vcSpecs({ corporations: [{ ownerKind: "population", identityKey: "p:1:corp:0", evejsId: 98000001,
      name: "X", ticker: "X" }], characters: [{ ownerKind: "population", identityKey: "p:1:corp:0:char:0",
      evejsId: 9100001, corpKey: "p:1:corp:0", name: "Y" }] });
    assert.deepStrictEqual([vcOut.corporations.length, vcOut.characters.length], [0, 0]);

    await F.withStore(driver, async (store) => {
      const { svc, aff, clock } = await populationWithIdentity(store);
      const charIds = svc.identityCharacterIds().slice();
      const linked = bindings(store).filter((r) => r.state === "LINKED");
      assert.strictEqual(linked.length, 1, JSON.stringify(svc.getStatus().identities));
      assert.strictEqual(charIds.length, 3);
      const orgKey = `pop:corp:${linked[0].pop_id}`;
      const org = rowsOf(store, "SELECT org_id, evejs_id FROM lne_aff_orgs WHERE org_key = ?", orgKey);
      assert.deepStrictEqual(org.map((o) => o.evejs_id), [98000000 + linked[0].binding_id],
        JSON.stringify(svc.getStatus().registry));
      const pe = rowsOf(store, "SELECT identity_key, org_id, evejs_character_id FROM lne_aff_pilots "
        + "WHERE identity_key LIKE 'pe:%' AND state = 'ACTIVE' ORDER BY evejs_character_id");
      assert.deepStrictEqual(pe.map((p) => [p.identity_key, p.org_id, p.evejs_character_id]),
        charIds.map((c) => [`pe:${c}`, org[0].org_id, c]));
      const member = rowsOf(store, "SELECT identity_key FROM lne_aff_pilots WHERE org_id = ? AND origin = 'population' "
        + "AND state = 'ACTIVE' ORDER BY pilot_id LIMIT 1", org[0].org_id);
      assert.strictEqual(member.length, 1);
      svc.stop();
      aff.stop();

      const { reader, presenter } = presenterOf(store, clock);
      assert.deepStrictEqual(reader.ownOrgCharacters(org[0].org_id), charIds);
      const populationKey = Number(member[0].identity_key.slice("pop:".length));
      const r = presenter.presentPilots({ demand: [{ systemId: 30000001, pilots: [{ pilotId: 1, populationKey }] }],
        poolIds: charIds, taken: [] });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.strictEqual(r.exact, 1);
      assert.ok(charIds.includes(r.leases.get(1)));
    });
  });
};
module.exports.harness = { populationWithIdentity, presenterOf };
