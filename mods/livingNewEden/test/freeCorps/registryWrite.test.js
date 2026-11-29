"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../../config");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { startFreeCorps } = require("../../lib/freeCorps");
const S = require("../../lib/freeCorps/schema");
const { createRegistryWrites, REPOSITORY_METHODS } = require("../../lib/freeCorps/registryWrites");
const { createFreeCorpRepository } = require("../../lib/freeCorps/repository");
const { createFreeCorpMembersRepository } = require("../../lib/freeCorps/membersRepository");
const { startAffiliation } = require("../../lib/affiliation");
const { buildImportRows } = require("../../lib/virtualCorps/ownerIndex");
const { loadDriver, withStore } = require("../notices/storeHelper");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 2000000000000;
const ON_ENV = Object.freeze({ EVEJS_LNE_FREE_CORPS_ENABLED: "1", EVEJS_LNE_VIRTUALCORPS_ENABLED: "1" });
const SYSTEMS = Object.freeze({ highsec: [30000001, 30000002], lowsec: [30000003], nullsec: [30000004] });
const REGION = 10000002;
const MAX_STEPS = 200;

function fcConfig(over = {}) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: ON_ENV });
  assert.deepStrictEqual(r.errors, []);
  return { ...r.config, freeCorps: { ...r.config.freeCorps, targetCorps: 1, ...over } };
}

function fakeGraph() {
  const all = Object.entries(SYSTEMS).flatMap(([band, ids]) => ids.map((id) => [id, band]));
  const byId = new Map(all.map(([id, band]) => [id, { id, name: `Sys${id}`, regionId: REGION,
    constellationId: 20000020, secClass: band }]));
  return { getSystem: (id) => byId.get(id) || null, getSystemsBySecClass: (c) => SYSTEMS[c] || [] };
}

function startAff(store, clock, { bindOnly = false, vc = null, freeCorps = () => null } = {}) {
  const h = { timers: [] };
  const r = startAffiliation({ config: { enabled: true, modules: { world: { enabled: true } },
    persistence: { maxRowsPerTransaction: 500 },
    affiliation: { enabled: true, maxPilots: 20000, maxOrgs: 1000, importEnabled: true, importBatch: 500,
      importEveryMs: 2000, resyncEveryMs: 300000, retiredRetentionMs: 21600000, sweepMaxRetirePermille: 500,
      closedRetentionMs: 0, presentTtlMs: 60000, presentMemory: 4096 },
    freeCorps: { enabled: true, registryWrite: bindOnly } },
  persistence: { ok: true, store }, clock, logger: { log() {} }, regionFactions: [],
  setTimer: (fn) => {
    h.timers.push(fn);
    return { cancel() {} };
  }, getVirtualCorps: () => vc, getPopulation: () => null, getFreeCorps: freeCorps });
  assert.ok(r.ok, JSON.stringify(r));
  h.aff = r.affiliation;
  h.cycle = () => {
    const before = h.aff.getStatus().sync.cycles;
    for (let i = 0; i < MAX_STEPS && h.aff.getStatus().sync.cycles === before; i += 1) h.timers.shift()();
    assert.ok(h.aff.getStatus().sync.cycles > before, "a full sync cycle");
  };
  return h;
}

function fakeVc() {
  const vc = { identities: new Map(),
    ensureOwnerIdentity: () => ({ ok: true, queued: true }),
    getOwnerIdentity: (_kind, id) => vc.identities.get(id) || { ok: true, state: "PENDING" },
    countOwnerCharacters: () => ({ ok: true, ready: true, total: 0, byKind: { capsuleer: 0, civilian: 0, free: 0 } }) };
  return vc;
}

function boot(opened, { cfg, clock, getAffiliation, store } = {}) {
  const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const vc = fakeVc();
  const r = startFreeCorps({ config: cfg, clock, logger: { log() {} }, telemetry: null,
    persistence: { store: store || opened.store, journal, worldSeed: opened.worldSeed }, views: null,
    getGraph: () => ({ ok: true, graph: fakeGraph() }), getVirtualCorps: () => vc, getGovernor: () => null,
    listStations: (systemId) => ({ ok: true, stations: [{ stationId: 60000000 + (systemId % 1000),
      corporationId: 1000100 }] }),
    bloodlinesOf: () => [1, 2], raceSourceFactionIds: [500001, 500002, 500003, 500004],
    excludedRegionIds: [10000070], reservedNames: () => ({ names: new Set(), tickers: new Set() }),
    setTimer: () => ({ cancel() {}, hasRef: () => false }), nowMs: () => 0,
    ...(getAffiliation ? { getAffiliation } : {}) });
  assert.ok(r.ok, JSON.stringify(r));
  return { fc: r.freeCorps, vc, clock, journal };
}

function pass(env) {
  const r = env.fc.runPassNow();
  assert.deepStrictEqual(r, { ok: true, ran: true }, JSON.stringify(env.fc.getStatus().lastError));
  return env.fc.getStatus();
}

const all = (opened, sql, ...args) => {
  const r = opened.store.transaction("t.all", (db) => db.prepare(sql).all(...args));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k,
    typeof v === "bigint" ? Number(v) : v])));
};
const exec = (opened, sql, ...args) => {
  const r = opened.store.transaction("t.exec", (db) => db.prepare(sql).run(...args));
  assert.ok(r.ok, JSON.stringify(r));
};
const orgRow = (opened, key) => all(opened, "SELECT * FROM lne_aff_orgs WHERE org_key = ?", key)[0] || null;
const pilotOrg = (opened, characterId) => all(opened, "SELECT org_id FROM lne_aff_pilots WHERE evejs_character_id = ?",
  characterId)[0].org_id;
const fcDump = (opened) => ({ corps: all(opened, "SELECT * FROM world_free_corps ORDER BY corp_id"),
  members: all(opened, "SELECT * FROM world_free_corp_members ORDER BY character_id") });

function seedCorp(opened, corpId, corporationId) {
  exec(opened, "INSERT INTO world_free_corps (corp_id, archetype, state, open, name, ticker, sec_band, home_system_id, "
    + "home_station_id, home_station_corp_id, race_faction_id, members_target, corporation_id, isk, struggle_count, "
    + "seed, name_attempt, venture_seq, next_at, founded_at, updated_at, version) VALUES (?, 'miner', 'ACTIVE', 1, ?, "
    + "?, 'highsec', 30000001, 60000001, 1000100, 500001, 8, ?, 1000, 0, 1, 0, 0, ?, ?, ?, 1)", corpId,
  `Seeded Corp ${corpId}`, `SC${corpId}`, corporationId, T0 + 3600000, T0 - 1000, T0 - 1000);
}

const foundingRow = (corpId) => ({ corp_id: corpId, archetype: "miner", name: `Test Corp ${corpId}`,
  ticker: `T${corpId}`, sec_band: "highsec", home_system_id: 30000001, home_station_id: 60000001,
  home_station_corp_id: 1000100, race_faction_id: 500001, members_target: 5, isk: 1000, seed: 1, name_attempt: 0,
  next_at: T0, founded_at: T0 });

function writes(opened, aff, over = {}, extra = {}) {
  const counters = {};
  const logs = [];
  const claim = aff.freeCorpsWriter();
  assert.strictEqual(claim.ok, true, JSON.stringify(claim));
  const writer = extra.wrap ? extra.wrap(claim.writer) : claim.writer;
  const rw = createRegistryWrites({ store: opened.store, repo: extra.repo || createFreeCorpRepository(),
    members: createFreeCorpMembersRepository(), writer,
    settings: { maxRowsPerTransaction: 500, rowsPerTx: 128, drainPerPass: 64, pendingMax: 20000, ...over },
    regionOf: () => REGION, bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; },
    log: (line) => logs.push(line), nowMs: () => 0 });
  return { ...rw, counters, logs, pass: () => {
    const r = rw.store.transaction("freeCorps.pass", () => ({ ok: true }));
    assert.ok(r.ok, JSON.stringify(r));
  } };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("FW2 founding writes the registry org in the pass transaction; a throw or a refused journal savepoint "
    + "leaves no org; activation binds the EveJS id; a closed corporation stays closed under bind-only sync", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const holder = { fc: null };
      const linkedRows = [];
      const vc = { listImportRows: () => ({ ok: true, version: 1, ...buildImportRows(linkedRows) }) };
      const h = startAff(opened.store, clock, { bindOnly: true, vc, freeCorps: () => holder.fc });
      const env = boot(opened, { cfg: fcConfig({ registryWrite: true }), clock, getAffiliation: () => h.aff });
      holder.fc = env.fc;
      assert.deepStrictEqual([env.fc.getStatus().registry.attached, env.fc.getStatus().registry.reconciled],
        [true, { corps: 0, members: 0, orgs: 0 }]);
      pass(env);
      const corp = fcDump(opened).corps[0];
      assert.strictEqual(corp.state, "FOUNDING");
      const org = h.aff.chainOf({ orgKey: "vc:i:1:corp:0" });
      assert.deepStrictEqual([org.found, org.corp.name, org.corp.origin, org.corp.durable, org.corp.evejsId],
        [true, corp.name, "free", true, 0]);
      assert.strictEqual(orgRow(opened, "vc:i:1:corp:0").state, "ACTIVE");
      assert.strictEqual(env.fc.getStatus().counters["registry.written"], 1);

      env.vc.identities.set(1, { ok: true, state: "LINKED", corporationId: 98000001, ceoCharacterId: 91000001,
        characterIds: [91000001, 91000002, 91000003], refusedMemberCount: 0 });
      clock.advance(60000);
      pass(env);
      assert.strictEqual(fcDump(opened).corps[0].state, "ACTIVE");
      assert.strictEqual(orgRow(opened, "vc:i:1:corp:0").evejs_id, 98000001);
      assert.strictEqual(h.aff.chainOf({ evejsCorporationId: 98000001 }).corp.orgKey, "vc:i:1:corp:0");

      const rw = writes(opened, h.aff);
      const thrown = rw.store.transaction("freeCorps.pass", (tx) => {
        assert.strictEqual(rw.repo.insertFoundingInTx(tx, foundingRow(50), T0).ok, true);
        throw new Error("pass failed after the founding");
      });
      assert.strictEqual(thrown.ok, false);
      assert.deepStrictEqual(all(opened, "SELECT corp_id FROM world_free_corps WHERE corp_id = 50"), []);
      assert.strictEqual(orgRow(opened, "vc:i:50:corp:0"), null);
      assert.deepStrictEqual(h.aff.chainOf({ orgKey: "vc:i:50:corp:0" }), { ok: true, found: false });

      const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
      const refused = rw.store.transaction("freeCorps.pass", (tx) => {
        const r = journal.applyOnce(tx, { key: S.keyFound(51), aggregate: { type: S.AGGREGATE, id: 51 },
          eventType: S.EVENT_FOUNDED, payload: { corpId: 51 } }, (db) => {
          assert.strictEqual(rw.repo.insertFoundingInTx(db, foundingRow(51), T0).ok, true);
          return { ok: false, reason: "WH_HOME_TAKEN" };
        });
        assert.strictEqual(r.reason, "APPLY_REFUSED");
        return { ok: true };
      });
      assert.strictEqual(refused.ok, true, JSON.stringify(refused));
      assert.deepStrictEqual(all(opened, "SELECT corp_id FROM world_free_corps WHERE corp_id = 51"), []);
      assert.strictEqual(orgRow(opened, "vc:i:51:corp:0"), null);
      assert.strictEqual(h.aff.chainOf({ orgKey: "vc:i:51:corp:0" }).found, false, "no org in RAM either");

      const row = fcDump(opened).corps[0];
      const advanced = rw.store.transaction("freeCorps.structures.review", (tx) => rw.repo.advanceCorpInTx(tx, {
        corpId: 1, expectedVersion: row.version, expectedState: "ACTIVE", at: clock.now(),
        row: { ...row, state: "DISSOLVED", open: 0, ended_at: clock.now(), end_reason: "BROKE",
          recover_until: row.recover_until || 0, recover_crew: row.recover_crew || 0,
          last_review_at: row.last_review_at || 0 } }));
      assert.strictEqual(advanced.ok && advanced.value.ok, true, JSON.stringify(advanced));
      assert.strictEqual(orgRow(opened, "vc:i:1:corp:0").state, "CLOSED");
      linkedRows.push({ kind: "corporation", owner_kind: "free", owner_id: 1, evejs_id: 98000001,
        identity_key: "i:1:corp:0", name: row.name, ticker: row.ticker });
      h.cycle();
      assert.strictEqual(h.aff.chainOf({ orgKey: "vc:i:1:corp:0" }).corp.state, "CLOSED", "bind-only keeps it closed");
      assert.strictEqual(h.aff.getStatus().counters["sync.reopened"], 0);
      env.fc.stop();
      h.aff.stop();
    });
  });

  needsDriver("FW3 MEMBER sits in the org of its corporation, FREE and LOST have none; an unknown character is "
    + "assigned once imported; a row budget of 1 spreads two corporations over two passes", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      seedCorp(opened, 1, 98000001);
      seedCorp(opened, 2, 98000002);
      const rw = writes(opened, h.aff);
      assert.deepStrictEqual(rw.reconcile(), { ok: true, corps: 2, members: 0, orgs: 0 });
      rw.pass();
      const org1 = h.aff.chainOf({ orgKey: "vc:i:1:corp:0" }).corp;
      const org2 = h.aff.chainOf({ orgKey: "vc:i:2:corp:0" }).corp;
      assert.deepStrictEqual([org1.evejsId, org2.evejsId], [98000001, 98000002]);
      const pilot = (n, orgId) => assert.strictEqual(h.aff.createPilot({ identityKey: `vc:i:1:corp:0:char:${n}`,
        origin: "character", name: `Free Pilot ${n}`, evejsCharacterId: 91000010 + n, durable: true,
        ...(orgId ? { orgId } : {}) }).ok, true);
      pilot(1);
      pilot(2);
      pilot(3, org1.orgId);
      const join = (tx, characterId, state) => {
        assert.strictEqual(rw.members.insertInTx(tx, { character_id: characterId, origin_corp_id: 1, corp_id: 2,
          state: S.MEMBER_STATES.JOINING, vendor_corporation_id: 98000001 }, T0).ok, true);
        assert.strictEqual(rw.members.settleInTx(tx, { characterId, expectedVersion: 1, state,
          vendorCorporationId: 98000002, now: T0 }).ok, true);
      };
      const moved = rw.store.transaction("freeCorps.recycle.settle", (tx) => {
        join(tx, 91000011, S.MEMBER_STATES.MEMBER);
        join(tx, 91000012, S.MEMBER_STATES.MEMBER);
        join(tx, 91000013, S.MEMBER_STATES.LOST);
        join(tx, 91000014, S.MEMBER_STATES.MEMBER);
        return { ok: true };
      });
      assert.ok(moved.ok, JSON.stringify(moved));
      assert.deepStrictEqual([pilotOrg(opened, 91000011), pilotOrg(opened, 91000012), pilotOrg(opened, 91000013)],
        [org2.orgId, org2.orgId, null]);
      assert.strictEqual(rw.counters["registry.unknown"], 1);
      assert.strictEqual(rw.status().pending, 1, "the unknown character waits");
      const freed = rw.store.transaction("freeCorps.recycle.claim", (tx) => rw.members.moveInTx(tx,
        { characterId: 91000012, expectedVersion: 2, corpId: null, state: S.MEMBER_STATES.FREE, now: T0, moves: 1 }));
      assert.ok(freed.ok && freed.value.ok, JSON.stringify(freed));
      assert.strictEqual(pilotOrg(opened, 91000012), null);
      assert.strictEqual(h.aff.chainOf({ characterId: 91000011 }).corp.orgKey, "vc:i:2:corp:0", "RAM agrees");
      rw.pass();
      assert.strictEqual(rw.status().pending, 1, "an unknown character is not read again");
      pilot(4);
      rw.pass();
      assert.strictEqual(pilotOrg(opened, 91000014), org2.orgId);
      assert.strictEqual(rw.status().pending, 0);
      h.aff.stop();
    });
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      seedCorp(opened, 3, 98000003);
      seedCorp(opened, 4, 98000004);
      const rw = writes(opened, h.aff, { rowsPerTx: 1 });
      rw.reconcile();
      rw.pass();
      const count = () => all(opened, "SELECT COUNT(*) AS n FROM lne_aff_orgs WHERE org_key LIKE 'vc:i:%'")[0].n;
      assert.strictEqual(count(), 1);
      assert.strictEqual(rw.status().lastRows, 1);
      rw.pass();
      assert.strictEqual(count(), 2);
      h.aff.stop();
    });
  });

  needsDriver("FW4 a new free corporation skips a name taken by a registry org or a population reservation", () => {
    const founded = (setup) => withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      if (setup) setup(h.aff);
      const env = boot(opened, { cfg: fcConfig({ registryWrite: setup !== null }), clock,
        getAffiliation: () => h.aff });
      pass(env);
      const row = fcDump(opened).corps[0];
      const out = { name: row.name, attempt: row.name_attempt,
        taken: env.fc.getStatus().counters["registry.nameTaken"] };
      env.fc.stop();
      h.aff.stop();
      return out;
    });
    const plain = founded(null);
    const byOrg = founded((aff) => assert.strictEqual(aff.createOrg({ orgKey: "pop:corp:77", kind: "corporation",
      origin: "population", name: plain.name, durable: false }).ok, true));
    const byReservation = founded((aff) => assert.strictEqual(aff.populationWriter().writer
      .reserveCorpName(plain.name, 77), true));
    for (const r of [byOrg, byReservation]) {
      assert.notStrictEqual(r.name, plain.name);
      assert.ok(r.attempt > plain.attempt, JSON.stringify({ plain, r }));
      assert.ok(r.taken >= 1, JSON.stringify(r));
    }
  });

  needsDriver("AFP2 an empty stage keeps the last stage rows; a throwing writer logs once and keeps the error; a "
    + "throwing name check is counted", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      seedCorp(opened, 1, 98000001);
      const rw = writes(opened, h.aff);
      rw.reconcile();
      rw.pass();
      const stage = h.aff.getStatus().stage;
      assert.ok(stage.lastRows > 0, JSON.stringify(stage));
      const rows = rw.status().lastRows;
      const empty = h.aff.getStatus().counters["stage.empty"];
      const read = rw.store.transaction("freeCorps.view", () => ({ ok: true }));
      assert.ok(read.ok, JSON.stringify(read));
      assert.strictEqual(h.aff.getStatus().counters["stage.empty"], empty + 1);
      assert.strictEqual(h.aff.getStatus().stage.lastRows, stage.lastRows);
      assert.strictEqual(rw.status().lastRows, rows);
      assert.strictEqual(rw.status().lastError, null);
      h.aff.stop();
    });
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      seedCorp(opened, 1, 98000001);
      const rw = writes(opened, h.aff, {}, { wrap: (w) => ({ ...w,
        writeInTx: () => { throw new Error("writer broke"); },
        corpNameTaken: () => { throw new Error("name check broke"); } }) });
      rw.reconcile();
      rw.pass();
      rw.pass();
      assert.deepStrictEqual(rw.logs.filter((l) => l.startsWith("registry write failed")),
        ["registry write failed - writer broke"]);
      assert.strictEqual(rw.status().lastError, "writer broke");
      assert.strictEqual(rw.counters["registry.refused"], 2);
      assert.strictEqual(rw.nameTaken("Any Name"), false);
      assert.strictEqual(rw.counters["registry.nameTakenFailed"], 1);
      h.aff.stop();
    });
  });

  needsDriver("AFP3 a corporation whose CEO the registry does not know waits without reads and is assigned once the "
    + "CEO is imported", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      seedCorp(opened, 1, 98000001);
      exec(opened, "UPDATE world_free_corps SET ceo_character_id = ? WHERE corp_id = 1", 91000001);
      const base = createFreeCorpRepository();
      const reads = [];
      const repo = { ...base, getInTx: (tx, corpId) => {
        reads.push(corpId);
        return base.getInTx(tx, corpId);
      } };
      const rw = writes(opened, h.aff, {}, { repo });
      rw.reconcile();
      rw.pass();
      assert.strictEqual(rw.counters["registry.unknownCeo"], 1);
      assert.strictEqual(rw.counters["registry.deferred"] || 0, 0);
      assert.strictEqual(rw.status().pending, 1);
      reads.length = 0;
      rw.pass();
      rw.pass();
      assert.deepStrictEqual(reads, [], "no read while the CEO is unknown");
      const org = h.aff.chainOf({ orgKey: "vc:i:1:corp:0" }).corp;
      assert.strictEqual(h.aff.createPilot({ identityKey: "vc:i:1:corp:0:char:1", origin: "character",
        name: "Free Ceo", evejsCharacterId: 91000001, durable: true }).ok, true);
      rw.pass();
      assert.strictEqual(pilotOrg(opened, 91000001), org.orgId);
      assert.strictEqual(rw.status().pending, 0);
      h.aff.stop();
    });
  });

  needsDriver("AFP4 a failed reconcile at start is retried once in the next pass", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      let failed = false;
      const store = { ...opened.store, transaction: (name, fn) => {
        if (name === "freeCorps.registry.reconcile" && !failed) {
          failed = true;
          return { ok: false, reason: "DB_LOCKED" };
        }
        return opened.store.transaction(name, fn);
      } };
      const env = boot(opened, { cfg: fcConfig({ registryWrite: true }), clock, getAffiliation: () => h.aff, store });
      assert.strictEqual(env.fc.getStatus().registry.reconciled, null);
      pass(env);
      assert.notStrictEqual(env.fc.getStatus().registry.reconciled, null);
      assert.strictEqual(env.fc.getStatus().counters["registry.reconcileRetry"], 1);
      clock.advance(60000);
      pass(env);
      assert.strictEqual(env.fc.getStatus().counters["registry.reconcileRetry"], 1);
      env.fc.stop();
      h.aff.stop();
    });
  });

  needsDriver("FW6 flag off: free corporation rows equal to flag on, no getAffiliation call; repository methods "
    + "are all classified", () => {
    const run = (flag) => withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const h = startAff(opened.store, clock);
      let calls = 0;
      const env = boot(opened, { cfg: fcConfig({ registryWrite: flag }), clock, getAffiliation: () => {
        calls += 1;
        return h.aff;
      } });
      pass(env);
      env.vc.identities.set(1, { ok: true, state: "LINKED", corporationId: 98000001, ceoCharacterId: 91000001,
        characterIds: [91000001, 91000002, 91000003], refusedMemberCount: 0 });
      clock.advance(60000);
      pass(env);
      const out = { dump: fcDump(opened), calls, registry: env.fc.getStatus().registry,
        orgs: all(opened, "SELECT COUNT(*) AS n FROM lne_aff_orgs")[0].n };
      env.fc.stop();
      h.aff.stop();
      return out;
    });
    const off = run(false);
    const on = run(true);
    assert.deepStrictEqual([off.calls, off.registry, off.orgs], [0, undefined, 0]);
    assert.ok(on.calls >= 1 && on.orgs >= 1, JSON.stringify({ calls: on.calls, orgs: on.orgs }));
    assert.deepStrictEqual(off.dump, on.dump);
    const classified = (c) => [...c.decorated, ...c.read, ...c.neutral].sort();
    assert.deepStrictEqual(Object.keys(createFreeCorpRepository()).sort(), classified(REPOSITORY_METHODS.corps));
    assert.deepStrictEqual(Object.keys(createFreeCorpMembersRepository()).sort(),
      classified(REPOSITORY_METHODS.members));
  });
};
