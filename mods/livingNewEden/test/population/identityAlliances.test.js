"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { loadDriver } = require("../notices/storeHelper");
const { openStore } = require("../../lib/persistence/store");
const { migratedMemoryDatabase } = require("../_support/memoryTemplate");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const virtualCorps = require("../../lib/virtualCorps");
const { createPopulationIdentities } = require("../../lib/population/identities/service");
const { identitySettingsOf } = require("../../lib/population/identities/schema");
const { CORP_STATE } = require("../../lib/population/corps/schema");
const { ALLIANCE_STATE } = require("../../lib/population/alliances/schema");
const { popAllianceSpec } = require("../../lib/affiliation/sources");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const T0 = 1700000000000;
const STEP = 1000;
const HOUR = 3600000;
const REGION = 10000002;
const GRAPH = Object.freeze({ getSystem: (id) => ({ id, constellationId: 20000001, regionId: REGION }),
  getRegionName: () => "The Forge" });
const STATIONS = () => ({ ok: true, stations: [{ stationId: 60000004, corporationId: 1000002 }] });

function functionBody(source, name) {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `function ${name} not found`);
  const next = source.indexOf("\nfunction ", start + 1);
  return source.slice(start, next < 0 ? source.length : next);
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

function fakeAlliances(list) {
  const recs = new Map(list.map((a) => [a.allianceId, { state: ALLIANCE_STATE.ACTIVE, foundedAt: 5,
    name: `Alliance ${a.allianceId}`, ticker: `A${a.allianceId}`, ...a }]));
  return {
    recs,
    view: (id) => (recs.has(id) ? Object.freeze({ ...recs.get(id), members: recs.get(id).members.slice() }) : null),
    activeIds: () => [...recs.values()].filter((a) => a.state === ALLIANCE_STATE.ACTIVE).map((a) => a.allianceId),
    persistedTop: () => Math.max(...recs.keys()),
    isDirty: () => false,
  };
}

function syncVc() {
  const vc = { owners: new Map(), allies: new Map(), corpAlly: new Map(), ensures: [], allyEnsures: [], sets: [],
    next: 9100001,
    ensureOwnerIdentity(spec) {
      vc.ensures.push(spec);
      if (!vc.owners.has(spec.ownerId)) {
        const ids = [];
        for (let i = 0; i < spec.members; i += 1) ids.push(vc.next++);
        vc.owners.set(spec.ownerId, { corporationId: 98000000 + spec.ownerId, ids, name: spec.corporation.name,
          ticker: spec.corporation.ticker });
      }
      return { ok: true, queued: true };
    },
    getOwnerIdentity(kind, id) {
      const o = vc.owners.get(id);
      if (kind !== "population" || !o) return { ok: true, state: "PENDING" };
      return { ok: true, state: "LINKED", corporationId: o.corporationId, ceoCharacterId: o.ids[0],
        characterIds: o.ids.slice(), memberNames: o.ids.map((c) => `Agent ${c}`), memberIndexes: o.ids.map((_c, i) => i),
        name: o.name, ticker: o.ticker, refusedMemberCount: 0 };
    },
    countOwnerCharacters: () => ({ ok: true, ready: true,
      total: [...vc.owners.values()].reduce((n, o) => n + o.ids.length, 0) }),
    ensureOwnerAlliance(spec) {
      vc.allyEnsures.push(spec);
      if (!vc.allies.has(spec.ownerId)) {
        const allianceId = 99000000 + spec.ownerId;
        vc.allies.set(spec.ownerId, { allianceId, executorCorporationId: spec.executorCorporationId,
          name: spec.alliance.name, ticker: spec.alliance.ticker });
        vc.corpAlly.set(spec.executorCorporationId, allianceId);
      }
      return { ok: true, queued: true };
    },
    getOwnerAlliance(kind, id) {
      const a = vc.allies.get(id);
      if (kind !== "population" || !a) return { ok: true, state: "PENDING" };
      return { ok: true, state: "LINKED", ...a };
    },
    corporationAllianceOf: (corporationId) => ({ ok: true, allianceId: vc.corpAlly.get(corporationId) || 0 }),
    setCorporationAllianceOf(corporationId, allianceId, onlyFrom) {
      const current = vc.corpAlly.get(corporationId) || 0;
      const next = allianceId || 0;
      if (current === next || (next === 0 && onlyFrom > 0 && current !== onlyFrom)) {
        return { ok: true, changed: false, allianceId: current };
      }
      vc.sets.push([corporationId, next]);
      if (next === 0) vc.corpAlly.delete(corporationId);
      else vc.corpAlly.set(corporationId, next);
      return { ok: true, changed: true, allianceId: next };
    } };
  return vc;
}

function rowsOf(store, sql, ...args) {
  const r = store.transaction("test.read", (tx) => tx.prepare(sql).all(...args)
    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

const bindings = (store) => rowsOf(store, "SELECT binding_id, kind, pop_id, state, evejs_id, drained "
  + "FROM world_pop_identities ORDER BY binding_id");

function memoryStore(driver) {
  const opened = openStore({ filePath: ":memory:", openDatabase: () => migratedMemoryDatabase(driver),
    exclusiveLock: true, busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5,
    randomSeed: () => 1, migrations: MIGRATIONS });
  assert.ok(opened.ok, JSON.stringify(opened));
  return opened.store;
}

function makeIdentities(store, corps, getVirtualCorps, alliances, over, extra = {}) {
  const counters = extra.counters || {};
  const made = createPopulationIdentities({ store, corps, getVirtualCorps,
    settings: identitySettingsOf({ identity: { enabled: true, minMembers: 150, maxIdentities: 3, characters: 3,
      intervalMs: STEP, recheckMs: STEP, maxOpsPerTick: 4, retentionMs: HOUR, fallbackFactionId: 500001, ...over } }),
    bloodlinesOf: () => [1, 2], listStations: STATIONS, getGraph: () => GRAPH, ownerCharacterBudget: 100,
    bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; },
    allianceIdentity: true, getAlliances: () => alliances, onAllianceChanged: extra.onAllianceChanged });
  assert.strictEqual(made.ok, true, JSON.stringify(made));
  return made;
}

function vendorFake() {
  const characters = {};
  const corporations = {};
  const alliances = {};
  const corpOps = new Map();
  const allyOps = new Map();
  const calls = { ensureAlliance: [] };
  let next = 0;
  const out = { calls, corporations, alliances, throwOnce: false };
  out.adapter = {
    peekCharacterRecord: (id) => ({ ok: true, record: characters[id] || null }),
    getProcessRole: () => "world",
    reserveCharacterId: () => {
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
    ensureCorporation: (_ceoId, spec) => {
      let id = corpOps.get(spec.foundingOperationID);
      if (id === undefined) {
        id = 2000000 + corpOps.size;
        corpOps.set(spec.foundingOperationID, id);
        corporations[id] = { corporationID: id, name: spec.name, allianceID: 0 };
      }
      return { ok: true, corporationId: id };
    },
    ensureAlliance: (_ceoId, corporationId, spec) => {
      calls.ensureAlliance.push(spec.foundingOperationID);
      if (out.failWith) return { ok: false, reason: out.failWith };
      let id = allyOps.get(spec.foundingOperationID);
      if (id === undefined) {
        id = 99500000 + allyOps.size;
        allyOps.set(spec.foundingOperationID, id);
        alliances[id] = { allianceID: id, executorCorporationID: corporationId, isNPC: false };
      }
      corporations[corporationId].allianceID = id;
      if (out.throwOnce) {
        out.throwOnce = false;
        throw new Error("crash after the vendor write");
      }
      return { ok: true, allianceId: id };
    },
    markAllianceNpc: (id) => {
      alliances[id].isNPC = true;
      return { ok: true, changed: true };
    },
    markCorporationNoWar: () => ({ ok: true, changed: false }),
    joinCorporation: (characterId, corporationId) => {
      if (characters[characterId]) characters[characterId].corporationID = corporationId;
      return { ok: true };
    },
    joinAlliance: (corporationId, allianceId) => {
      corporations[corporationId].allianceID = allianceId;
      return { ok: true };
    },
    leaveAlliance: (corporationId) => {
      corporations[corporationId].allianceID = 0;
      return { ok: true };
    },
    virtualIdentityExists: (kind, id, foundingOp) => {
      if (kind === "alliance" && !(id > 0) && foundingOp) {
        return allyOps.has(foundingOp) ? { ok: true, found: true, allianceId: allyOps.get(foundingOp) }
          : { ok: true, found: false };
      }
      return { ok: true,
        found: Boolean((kind === "character" ? characters : kind === "corporation" ? corporations : alliances)[id]) };
    },
    scanVirtualCharacters: () => ({ ok: true,
      characters: Object.values(characters).filter((c) => typeof c.lneIdentityKey === "string") }),
    virtualIdentityFlush: () => ({ ok: true }),
    resolveCharacterCreationBloodlineProfile: () => ({ ok: true, raceId: 1, typeId: 101 }),
    checkCorporationAlliance: (id) => {
      const a = corporations[id] ? corporations[id].allianceID : 0;
      return { ok: true, inAlliance: a > 0, allianceId: a };
    },
    checkAllianceIsNpc: (id) => ({ ok: true, isNpc: Boolean(alliances[id] && alliances[id].isNPC),
      executorCorporationId: alliances[id] ? alliances[id].executorCorporationID : 0 }),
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

module.exports = ({ test, skip }) => {
  test("A4 vendor: a custom alliance refuses a corporation already in an alliance and resumes by founding "
    + "operation", () => {
    const state = fs.readFileSync(path.join(SERVER_SRC, "services/corporation/corporationState.js"), "utf8");
    const create = functionBody(state, "createCustomAllianceForCorporation");
    const resume = create.indexOf("findAllianceByFoundingOperationID(foundingOperationID)");
    const refuse = create.indexOf("normalizePositiveInteger(corporationRecord.allianceID, null)", resume);
    assert.ok(resume > 0 && refuse > resume, "resume check comes before the already-in-alliance check");
    assert.ok(create.slice(refuse).includes("errorMsg: \"CORPORATION_ALREADY_IN_ALLIANCE\""));
    assert.ok(create.slice(resume, refuse).includes("setCorporationAlliance("));
    const runtime = fs.readFileSync(path.join(SERVER_SRC, "services/corporation/corporationRuntimeState.js"), "utf8");
    const withRuntime = functionBody(runtime, "createAllianceWithRuntime");
    assert.ok(withRuntime.includes("findAllianceByFoundingOperationID(foundingOperationID)"));
    assert.ok(/createCustomAllianceForCorporation\([\s\S]*foundingOperationID,/.test(withRuntime));
    const leave = functionBody(state, "setCorporationAlliance");
    assert.ok(leave.length > 0);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("A1-A3 population alliance identities", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("A1 maxIdentities 2 with one linked corporation: one alliance binding, the second corporation gets no "
    + "identity; an alliance without a linked corporation ranks its largest corporation first", () => {
    const store = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }, { corpId: 2, members: 200 }, { corpId: 3, members: 50 }]);
      const allies = fakeAlliances([{ allianceId: 1, members: [1, 3] }]);
      const vc = syncVc();
      const counters = {};
      const ids = makeIdentities(store, corps, () => vc, allies, { maxIdentities: 2 }, { counters });
      for (let k = 0; k < 8; k += 1) ids.tick(T0 + k * STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.kind, r.pop_id, r.state]),
        [["corp", 1, "LINKED"], ["alliance", 1, "LINKED"]]);
      assert.deepStrictEqual([counters["identity.allianceBound"], counters["identity.allianceLinked"]], [1, 1]);
      assert.strictEqual(vc.ensures.filter((s) => s.ownerId !== 1).length, 0);
      assert.strictEqual(ids.status().alliances.linked, 1);
    } finally {
      store.close("A1");
    }

    const store2 = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 300 }, { corpId: 2, members: 160 }, { corpId: 3, members: 155 }]);
      const allies = fakeAlliances([{ allianceId: 1, members: [2, 3] }]);
      const vc = syncVc();
      const ids = makeIdentities(store2, corps, () => vc, allies, { maxIdentities: 1 });
      ids.tick(T0);
      assert.deepStrictEqual(bindings(store2).map((r) => [r.kind, r.pop_id]), [["corp", 2]]);
    } finally {
      store2.close("A1b");
    }

    const store3 = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }]);
      const allies = fakeAlliances([{ allianceId: 1, members: [1] }]);
      const vc = syncVc();
      let peeks = 0;
      const spy = { ...vc, corporationAllianceOf: (id) => {
        peeks += 1;
        return vc.corporationAllianceOf(id);
      }, getOwnerAlliance: (kind, id) => {
        peeks += 1;
        return vc.getOwnerAlliance(kind, id);
      } };
      const off = createPopulationIdentities({ store: store3, corps, getVirtualCorps: () => spy,
        settings: identitySettingsOf({ identity: { enabled: true, minMembers: 150, maxIdentities: 3, characters: 3,
          intervalMs: STEP, recheckMs: STEP } }),
        bloodlinesOf: () => [1], listStations: STATIONS, getGraph: () => GRAPH, ownerCharacterBudget: 100,
        getAlliances: () => allies });
      for (let k = 0; k < 5; k += 1) off.tick(T0 + k * STEP);
      assert.deepStrictEqual([vc.allyEnsures.length, vc.sets.length, peeks], [0, 0, 0]);
      assert.deepStrictEqual(bindings(store3).map((r) => r.kind), ["corp"]);
    } finally {
      store3.close("A1c");
    }
  });

  test("A2 crash after the vendor alliance write, restart on the same base: one EveJS alliance per founding "
    + "operation and the binding is LINKED", async () => {
    const store = memoryStore(driver);
    const logs = [];
    try {
      const fake = vendorFake();
      const corps = fakeCorps([{ corpId: 1, members: 200, name: "Iron Wardens", ticker: "IROW" }]);
      const allies = fakeAlliances([{ allianceId: 1, members: [1], name: "Iron Pact", ticker: "IRPA" }]);
      const first = startVc(store, fake.adapter, logs);
      assert.strictEqual(first.ok, true, JSON.stringify(first));
      await first.whenReady();
      const ids1 = makeIdentities(store, corps, () => first, allies);
      fake.throwOnce = true;
      let t = T0;
      for (let i = 0; i < 20 && fake.calls.ensureAlliance.length === 0; i += 1) {
        ids1.tick(t += STEP);
        await settle();
      }
      await settle();
      assert.ok(logs.some((l) => l.includes("owner alliance saga population:")), logs.join("|"));
      virtualCorps.stopVirtualCorps();

      const again = startVc(store, fake.adapter, logs);
      assert.strictEqual(again.ok, true, JSON.stringify(again));
      await again.whenReady();
      const ids = makeIdentities(store, corps, () => again, allies);
      const allyRow = () => bindings(store).find((r) => r.kind === "alliance");
      for (let i = 0; i < 20 && allyRow().state !== "LINKED"; i += 1) {
        ids.tick(t += STEP);
        await settle();
      }
      const allianceIds = Object.keys(fake.alliances).map(Number);
      assert.strictEqual(allianceIds.length, 1);
      assert.strictEqual(new Set(fake.calls.ensureAlliance).size, 1);
      assert.deepStrictEqual([allyRow().state, allyRow().evejs_id], ["LINKED", allianceIds[0]]);
      assert.strictEqual(fake.alliances[allianceIds[0]].isNPC, true);
    } finally {
      virtualCorps.stopVirtualCorps();
      store.close("A2");
    }
  });

  test("A3 members join once, a corporation leaving the alliance leaves the EveJS alliance, dissolving releases "
    + "the binding after every member left; the alliance org gets the EveJS id", () => {
    const store = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }, { corpId: 2, members: 180 }]);
      const allies = fakeAlliances([{ allianceId: 7, members: [1, 2], name: "Iron Pact", ticker: "IRPA" }]);
      const vc = syncVc();
      const changed = [];
      const counters = {};
      const ids = makeIdentities(store, corps, () => vc, allies, {},
        { counters, onAllianceChanged: (id) => changed.push(id) });
      let t = T0;
      for (let k = 0; k < 6; k += 1) ids.tick(t += STEP);
      assert.deepStrictEqual(bindings(store).map((r) => [r.kind, r.pop_id, r.state]),
        [["corp", 1, "LINKED"], ["alliance", 7, "LINKED"], ["corp", 2, "LINKED"]], JSON.stringify(ids.status()));
      const ally = bindings(store).find((r) => r.kind === "alliance");
      const eveAlliance = ally.evejs_id;
      const corpOf = (popId) => vc.owners.get(bindings(store)
        .find((r) => r.kind === "corp" && r.pop_id === popId).binding_id).corporationId;
      const c1 = corpOf(1);
      const c2 = corpOf(2);
      assert.deepStrictEqual([vc.corpAlly.get(c1), vc.corpAlly.get(c2)], [eveAlliance, eveAlliance]);
      assert.deepStrictEqual(vc.sets, [[c2, eveAlliance]]);
      const before = vc.sets.length;
      ids.tick(t += STEP);
      assert.strictEqual(vc.sets.length, before, "no call on the next tick");

      assert.strictEqual(ids.allianceIdentityOf(7), eveAlliance);
      assert.deepStrictEqual(changed, [7]);
      const spec = popAllianceSpec({ allianceId: 7, name: "Iron Pact", ticker: "IRPA", state: "ACTIVE",
        evejsId: ids.allianceIdentityOf(7) });
      assert.deepStrictEqual([spec.orgKey, spec.evejsId], ["pop:ally:7", eveAlliance]);

      allies.recs.get(7).members = [1];
      ids.tick(t += STEP);
      assert.deepStrictEqual(vc.sets.slice(before), [[c2, 0]]);

      allies.recs.get(7).state = ALLIANCE_STATE.DISSOLVED;
      ids.tick(t += STEP);
      assert.deepStrictEqual(vc.sets.slice(before + 1), [[c1, 0]]);
      const released = bindings(store).find((r) => r.kind === "alliance");
      assert.deepStrictEqual([released.state, released.drained], ["RELEASED", 1]);
      assert.strictEqual(ids.allianceIdentityOf(7), 0);
      assert.deepStrictEqual(changed, [7, 7]);
      assert.deepStrictEqual([counters["identity.allianceJoin"], counters["identity.allianceLeave"],
        counters["identity.allianceReleased"]], [1, 2, 1]);
    } finally {
      store.close("A3");
    }
  });

  test("A5 the executor leaves the population alliance between the vendor create and the link: the release "
    + "takes its corporation out of the EveJS alliance", () => {
    const store = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }, { corpId: 2, members: 180 }]);
      const allies = fakeAlliances([{ allianceId: 7, members: [1, 2] }]);
      const vc = syncVc();
      const ids = makeIdentities(store, corps, () => vc, allies);
      let t = T0;
      for (let k = 0; k < 10 && vc.allyEnsures.length === 0; k += 1) ids.tick(t += STEP);
      assert.strictEqual(vc.allyEnsures.length, 1);
      const c1 = vc.allyEnsures[0].executorCorporationId;
      assert.ok(vc.corpAlly.get(c1) > 0);
      allies.recs.get(7).members = [2];
      for (let k = 0; k < 4; k += 1) ids.tick(t += STEP);
      const ally = rowsOf(store, "SELECT state, reason FROM world_pop_identities WHERE kind = 'alliance'")[0];
      assert.deepStrictEqual([ally.state, ally.reason], ["RELEASED", "EXECUTOR_LEFT"]);
      assert.strictEqual(vc.corpAlly.get(c1) || 0, 0);
    } finally {
      store.close("A5");
    }
  });

  async function crashedVendorAlliance(store, logs) {
    const fake = vendorFake();
    const corps = fakeCorps([{ corpId: 1, members: 200, name: "Iron Wardens", ticker: "IROW" }]);
    const allies = fakeAlliances([{ allianceId: 1, members: [1], name: "Iron Pact", ticker: "IRPA" }]);
    const vc = startVc(store, fake.adapter, logs);
    assert.strictEqual(vc.ok, true, JSON.stringify(vc));
    await vc.whenReady();
    const ids = makeIdentities(store, corps, () => vc, allies);
    fake.throwOnce = true;
    let t = T0;
    for (let i = 0; i < 20 && fake.calls.ensureAlliance.length === 0; i += 1) {
      ids.tick(t += STEP);
      await settle();
    }
    await settle();
    const exec = Object.values(fake.corporations).find((c) => c.allianceID > 0);
    assert.ok(exec, "the executor sits in the vendor alliance after the crash");
    return { fake, allies, ids, exec, tick: async () => {
      ids.tick(t += STEP);
      await settle();
    } };
  }

  const allyRowOf = (store) => rowsOf(store,
    "SELECT state, reason FROM world_pop_identities WHERE kind = 'alliance'")[0];

  test("A6 a pending binding whose vendor alliance exists without a saga id leaves it on release, and a refused "
    + "binding leaves the alliance the vendor already created", async () => {
    const store = memoryStore(driver);
    const logs = [];
    try {
      const s = await crashedVendorAlliance(store, logs);
      s.allies.recs.get(1).state = ALLIANCE_STATE.DISSOLVED;
      await s.tick();
      assert.deepStrictEqual(allyRowOf(store), { state: "RELEASED", reason: "DISSOLVED" });
      assert.strictEqual(s.exec.allianceID, 0);
    } finally {
      virtualCorps.stopVirtualCorps();
      store.close("A6");
    }

    const store2 = memoryStore(driver);
    try {
      const s = await crashedVendorAlliance(store2, logs);
      s.fake.failWith = "VENDOR_BROKEN";
      for (let i = 0; i < 4 && allyRowOf(store2).state === "PENDING"; i += 1) await s.tick();
      assert.deepStrictEqual(allyRowOf(store2), { state: "REFUSED", reason: "VENDOR_BROKEN" });
      assert.strictEqual(s.exec.allianceID, 0);
    } finally {
      virtualCorps.stopVirtualCorps();
      store2.close("A6b");
    }
  });

  test("A7 a vanished EveJS alliance releases its binding as EVEJS_GONE, a refused join backs off per "
    + "corporation, and the other binding still gets its join", () => {
    const store = memoryStore(driver);
    try {
      const corps = fakeCorps([{ corpId: 1, members: 200 }, { corpId: 2, members: 190 },
        { corpId: 3, members: 180 }, { corpId: 4, members: 170 }]);
      const allies = fakeAlliances([{ allianceId: 7, members: [1, 2] }, { allianceId: 8, members: [3, 4] }]);
      const vc = syncVc();
      const dead = new Set();
      const joins = [];
      let busy = 0;
      const ensure = vc.ensureOwnerAlliance;
      vc.ensureOwnerAlliance = (spec) => {
        const r = ensure(spec);
        if (spec.alliance.name === "Alliance 7") dead.add(vc.allies.get(spec.ownerId).allianceId);
        return r;
      };
      const set = vc.setCorporationAllianceOf;
      vc.setCorporationAllianceOf = (corporationId, allianceId, onlyFrom) => {
        if (allianceId > 0) joins.push([tick, corporationId, allianceId]);
        if (allianceId > 0 && dead.has(allianceId)) return { ok: false, reason: "ALLIANCE_NOT_FOUND" };
        if (allianceId > 0 && busy > 0) {
          busy -= 1;
          return { ok: false, reason: "VENDOR_BUSY" };
        }
        return set(corporationId, allianceId, onlyFrom);
      };
      const ids = makeIdentities(store, corps, () => vc, allies, { maxIdentities: 6, recheckMs: 3 * STEP });
      let tick = 0;
      busy = 2;
      for (; tick < 40; tick += 1) ids.tick(T0 + tick * STEP);
      const rows = rowsOf(store, "SELECT pop_id, state, reason FROM world_pop_identities WHERE kind = 'alliance' "
        + "ORDER BY pop_id");
      assert.deepStrictEqual(rows, [{ pop_id: 7, state: "RELEASED", reason: "EVEJS_GONE" },
        { pop_id: 8, state: "LINKED", reason: null }], JSON.stringify(ids.status()));
      const deadJoins = joins.filter(([, , a]) => dead.has(a));
      assert.strictEqual(deadJoins.length, 1);
      const eight = ids.allianceIdentityOf(8);
      const members8 = [...vc.corpAlly.entries()].filter(([, a]) => a === eight).map(([c]) => c);
      assert.strictEqual(members8.length, 2);
      const busyJoins = joins.filter(([, , a]) => a === eight);
      assert.strictEqual(busyJoins.length, 3, JSON.stringify(busyJoins));
      for (let i = 1; i < busyJoins.length; i += 1) {
        assert.ok(busyJoins[i][0] - busyJoins[i - 1][0] >= 3, JSON.stringify(busyJoins));
      }
    } finally {
      store.close("A7");
    }
  });
};
