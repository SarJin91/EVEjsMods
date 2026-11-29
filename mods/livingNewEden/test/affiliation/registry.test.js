"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { startAffiliation, createUnavailableAffiliation, AFFILIATION_METHODS } = require("../../lib/affiliation");
const { buildRegionFactions, factionFor } = require("../../lib/affiliation/rules");
const { createRegistry } = require("../../lib/affiliation/registry");
const { settingsOf } = require("../../lib/affiliation/schema");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { ACTION, planReset, applyReset } = require("../../lib/persistence/worldReset");
const { seedDbFile } = require("../_support/dbTemplate");
const { loadDriver } = require("../notices/storeHelper");

const CALDARI = 500001;
const MINMATAR = 500002;
const GURISTAS = 500010;
const CAPSULEERS = 500018;
const REGION_FORGE = 10000002;
const REGION_HEIMATAR = 10000030;
const REGION_VENAL = 10000015;
const REGION_EMPTY = 10000099;
const T0 = 1760000000000;

const FACTIONS = Object.freeze([
  { factionId: MINMATAR, kind: "empire", homeRegionIds: [REGION_HEIMATAR] },
  { factionId: GURISTAS, kind: "pirate", homeRegionIds: [REGION_VENAL, REGION_FORGE] },
  { factionId: CALDARI, kind: "empire", homeRegionIds: [REGION_FORGE] },
]);

function cfg(extra = {}) {
  return { enabled: true, modules: { world: { enabled: true } },
    affiliation: { enabled: true, maxPilots: 1000, maxOrgs: 100, presentTtlMs: 60000, presentMemory: 4096, ...extra } };
}

function withFile(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-aff-"));
  try {
    return fn(path.join(tmp, "world.sqlite"));
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

function open(driver, file, seed = true) {
  if (seed) seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
  const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
    busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1,
    migrations: MIGRATIONS });
  assert.ok(opened.ok, JSON.stringify(opened));
  return opened;
}

function boot(opened, conf = cfg(), clock = { now: () => T0 }) {
  const r = startAffiliation({ config: conf, persistence: opened, clock, logger: { log() {} },
    regionFactions: FACTIONS, capsuleerFactionId: CAPSULEERS });
  assert.ok(r.ok, JSON.stringify(r));
  return r.affiliation;
}

function created(r) {
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  return r.orgId || r.pilotId;
}

function world(aff) {
  const allianceId = created(aff.createOrg({ orgKey: "vc:f:500001:all", kind: "alliance", origin: "faction",
    name: "Caldari Alliance", ownerFactionId: CALDARI, durable: true }));
  const factionCorp = created(aff.createOrg({ orgKey: "vc:f:500001:corp:0", kind: "corporation", origin: "faction",
    name: "Caldari Corp", ownerFactionId: CALDARI, allianceOrgId: allianceId, durable: true }));
  const popCorp = created(aff.createOrg({ orgKey: "pop:corp:4", kind: "corporation", origin: "population",
    name: "Forge Haulers", homeRegionId: REGION_HEIMATAR, durable: false }));
  const loneCorp = created(aff.createOrg({ orgKey: "pop:corp:5", kind: "corporation", origin: "population",
    name: "Nowhere Inc", homeRegionId: REGION_EMPTY, durable: false }));
  const factionPilot = created(aff.createPilot({ identityKey: "vc:f:500001:corp:0:char:1", origin: "character",
    name: "Kaido Tanaka", orgId: factionCorp, durable: true }));
  const popPilot = created(aff.createPilot({ identityKey: "pop:11", origin: "population", name: "Aru Vel",
    orgId: popCorp, homeRegionId: REGION_FORGE, durable: false }));
  const lonePilot = created(aff.createPilot({ identityKey: "pop:12", origin: "population", name: "Ish Tor",
    orgId: loneCorp, homeRegionId: REGION_EMPTY, durable: false }));
  return { allianceId, factionCorp, popCorp, loneCorp, factionPilot, popPilot, lonePilot };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `no SQLite driver: ${driver.detail}`);
  };

  needsDriver("AR1 chain and faction rule: faction member, population aligned, empty region none", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const aff = boot(opened);
        const w = world(aff);
        assert.strictEqual(aff.factionOfRegion(REGION_FORGE), CALDARI, "lowest factionId wins the region");
        const member = aff.chainOf({ pilotId: w.factionPilot });
        assert.strictEqual(member.found, true);
        assert.strictEqual(member.corp.orgId, w.factionCorp);
        assert.strictEqual(member.alliance.orgId, w.allianceId);
        assert.strictEqual(member.factionId, CALDARI);
        assert.strictEqual(member.relation, "MEMBER");
        const aligned = aff.chainOf({ identityKey: "pop:11" });
        assert.strictEqual(aligned.corp.orgId, w.popCorp);
        assert.strictEqual(aligned.factionId, MINMATAR, "the corporation faction wins over the pilot home region");
        assert.strictEqual(aligned.relation, "ALIGNED");
        assert.strictEqual(aligned.pilot.factionId, CALDARI);
        const none = aff.chainOf({ pilotId: w.lonePilot });
        assert.strictEqual(none.factionId, 0);
        assert.strictEqual(none.relation, "NONE");
        assert.deepStrictEqual(aff.bindEve({ pilotId: w.factionPilot }, 91000001), { ok: true, changed: true });
        assert.strictEqual(aff.chainOf({ characterId: 91000001 }).pilot.pilotId, w.factionPilot);
        assert.deepStrictEqual(aff.bindEve({ orgId: w.factionCorp }, 98000001), { ok: true, changed: true });
        const byEve = aff.chainOf({ evejsCorporationId: 98000001 });
        assert.strictEqual(byEve.corp.orgId, w.factionCorp);
        assert.strictEqual(byEve.pilot, null);
        assert.strictEqual(byEve.factionId, CALDARI);
        assert.deepStrictEqual(aff.chainOf({ characterId: 91000002 }), { ok: true, found: false });
        assert.deepStrictEqual(aff.chainOf({ pilotId: -1 }), { ok: false, reason: "BAD_REF" });
        assert.deepStrictEqual(aff.membersOf(w.factionCorp), { ok: true, total: 1, ids: [w.factionPilot] });
        assert.deepStrictEqual(aff.membersOf(w.allianceId), { ok: true, total: 1, ids: [w.factionCorp] });
        assert.deepStrictEqual(aff.membersOf(999999), { ok: false, reason: "ORG_NOT_FOUND" });
        const ctx = { regionFaction: buildRegionFactions(FACTIONS), capsuleerFactionId: CAPSULEERS };
        assert.deepStrictEqual(factionFor({ origin: "capsuleer" }, ctx), { factionId: CAPSULEERS, relation: "MEMBER" });
        assert.deepStrictEqual(factionFor({ origin: "outlaw", ownerFactionId: GURISTAS }, ctx),
          { factionId: GURISTAS, relation: "MEMBER" });
        assert.deepStrictEqual(factionFor({ origin: "outlaw" }, ctx), { factionId: 0, relation: "NONE" });
        assert.deepStrictEqual(factionFor({ origin: "civilian", homeRegionId: REGION_VENAL }, ctx),
          { factionId: GURISTAS, relation: "ALIGNED" });
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AR2 idempotency, names, version checks and EveJS ids", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const aff = boot(opened);
        const w = world(aff);
        const again = aff.createPilot({ identityKey: "pop:11", origin: "population", name: "Other Name",
          durable: false });
        assert.deepStrictEqual(again, { ok: true, pilotId: w.popPilot, created: false });
        const before = aff.chainOf({ pilotId: w.popPilot }).pilot.version;
        assert.deepStrictEqual(aff.assign({ pilotId: w.popPilot }, w.popCorp),
          { ok: true, changed: false, version: before });
        const moved = aff.assign({ pilotId: w.popPilot }, w.loneCorp, { expectedVersion: before });
        assert.deepStrictEqual(moved, { ok: true, changed: true, version: before + 1 });
        assert.deepStrictEqual(aff.assign({ pilotId: w.popPilot }, w.popCorp, { expectedVersion: before }),
          { ok: false, reason: "CAS_CONFLICT" });
        assert.deepStrictEqual(aff.assign({ pilotId: w.popPilot }, w.allianceId), { ok: false, reason: "WRONG_KIND" });
        assert.deepStrictEqual(aff.assign({ orgId: w.popCorp }, w.loneCorp), { ok: false, reason: "WRONG_KIND" });
        const taken = aff.createOrg({ orgKey: "pop:corp:6", kind: "corporation", origin: "population",
          name: "  forge   HAULERS ", durable: false });
        assert.deepStrictEqual(taken, { ok: false, reason: "NAME_TAKEN" });
        const clash = aff.createOrg({ orgKey: "pop:corp:6", kind: "corporation", origin: "population",
          name: "Forge Haulers", durable: false, allowNameClash: true });
        assert.strictEqual(clash.nameClash, true);
        assert.strictEqual(clash.created, true);
        const nameKey = opened.store.transaction("test.read", (db) => db.prepare(
          "SELECT name_key FROM lne_aff_orgs WHERE org_id = ?").pluck().get(clash.orgId));
        assert.strictEqual(nameKey.value, null);
        assert.deepStrictEqual(aff.createPilot({ identityKey: "pop:13", origin: "population", name: "aru vel",
          durable: false }), { ok: false, reason: "NAME_TAKEN" });
        assert.strictEqual(aff.bindEve({ pilotId: w.popPilot }, 91000005).ok, true);
        assert.deepStrictEqual(aff.bindEve({ pilotId: w.popPilot }, 91000005), { ok: true, changed: false });
        assert.deepStrictEqual(aff.bindEve({ pilotId: w.popPilot }, 91000006), { ok: false, reason: "EVE_ID_FIXED" });
        assert.deepStrictEqual(aff.bindEve({ pilotId: w.lonePilot }, 91000005), { ok: false, reason: "EVE_ID_TAKEN" });
        assert.strictEqual(aff.createOrg({ orgKey: "BAD", kind: "corporation", origin: "free", name: "X",
          durable: true }).reason, "BAD_SPEC");
        const rows = opened.store.transaction("test.read", (db) => db.prepare(
          "SELECT COUNT(*) FROM lne_aff_pilots WHERE identity_key = 'pop:11'").pluck().get());
        assert.strictEqual(rows.value, 1);
        const c = aff.getStatus().counters;
        assert.strictEqual(c.existing, 1);
        assert.strictEqual(c.assignNoop, 1);
        assert.strictEqual(c.nameTaken, 2);
        assert.strictEqual(c.nameClash, 1);
        assert.strictEqual(c.casConflict, 1);
        assert.strictEqual(c.badSpec, 1);
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AR3 restart rebuilds chains, members and faction counts; a low cap truncates the load", () => {
    withFile((file) => {
      let first = open(driver, file);
      let w;
      let snapshot;
      try {
        const aff = boot(first);
        w = world(aff);
        aff.assign({ orgId: w.factionCorp }, 0);
        aff.assign({ orgId: w.factionCorp }, w.allianceId);
        aff.assign({ pilotId: w.lonePilot }, w.popCorp);
        aff.bindEve({ pilotId: w.factionPilot }, 91000001);
        const read = (a) => ({ chains: [w.factionPilot, w.popPilot, w.lonePilot].map((id) => a.chainOf({ pilotId: id })),
          corp: a.chainOf({ orgKey: "pop:corp:4" }), members: [w.allianceId, w.factionCorp, w.popCorp]
            .map((id) => a.membersOf(id)), byFaction: a.getStatus().byFaction, char: a.chainOf({ characterId: 91000001 }) });
        snapshot = read(aff);
        aff.stop();
        assert.deepStrictEqual(aff.chainOf({ pilotId: w.popPilot }), { ok: false, reason: "STOPPED" });
        first.store.close("test_cleanup");
        first = open(driver, file, false);
        const again = boot(first);
        assert.deepStrictEqual(read(again), snapshot);
        assert.strictEqual(snapshot.byFaction[String(MINMATAR)].aligned, 2);
        assert.strictEqual(snapshot.byFaction[String(CALDARI)].members, 1);
        first.store.close("test_cleanup");
        first = open(driver, file, false);
        const capped = boot(first, cfg({ maxPilots: 2 }));
        assert.strictEqual(capped.getStatus().pilots, 2);
        assert.strictEqual(capped.getStatus().counters.loadTruncated, 1);
        assert.deepStrictEqual(capped.createPilot({ identityKey: "pop:20", origin: "population", name: "New One",
          durable: false }), { ok: false, reason: "PILOT_CAP" });
      } finally {
        first.store.close("test_cleanup");
      }
    });
  });

  test("AR4 affiliation off: disabled_by_config, the stub refuses every method, no transaction", () => {
    let txs = 0;
    const persistence = { ok: true, store: { transaction: () => {
      txs += 1;
      return { ok: false, reason: "TX_FAILED" };
    } } };
    const off = startAffiliation({ config: cfg({ enabled: false }), persistence, clock: { now: () => T0 },
      regionFactions: FACTIONS, capsuleerFactionId: CAPSULEERS });
    assert.deepStrictEqual(off, { ok: false, reason: "disabled_by_config" });
    assert.strictEqual(startAffiliation({ config: {} }).reason, "disabled_by_config");
    assert.strictEqual(startAffiliation({ config: cfg(), clock: { now: () => T0 } }).reason,
      "dependency_disabled:persistence");
    assert.strictEqual(txs, 0);
    const stub = createUnavailableAffiliation("AFFILIATION_DISABLED", "disabled_by_config");
    assert.deepStrictEqual(Object.keys(stub).sort(), AFFILIATION_METHODS.slice().sort());
    const refusal = { ok: false, reason: "AFFILIATION_DISABLED" };
    assert.deepStrictEqual(stub.createOrg({}), refusal);
    assert.deepStrictEqual(stub.createPilot({}), refusal);
    assert.deepStrictEqual(stub.assign({ pilotId: 1 }, 2), refusal);
    assert.deepStrictEqual(stub.bindEve({ pilotId: 1 }, 2), refusal);
    assert.deepStrictEqual(stub.chainOf({ pilotId: 1 }), refusal);
    assert.deepStrictEqual(stub.membersOf(1), refusal);
    assert.strictEqual(stub.factionOfRegion(REGION_FORGE), 0);
    assert.strictEqual(stub.getStatus().state, "disabled_by_config");
    stub.stop();
    assert.strictEqual(txs, 0);
  });

  needsDriver("AR5 world reset keeps durable rows, deletes the rest and clears orphaned links", () => {
    withFile((file) => {
      let opened = open(driver, file);
      let w;
      let maxOrg;
      try {
        const aff = boot(opened);
        w = world(aff);
        const popAlliance = created(aff.createOrg({ orgKey: "pop:all:1", kind: "alliance", origin: "population",
          name: "Pop Alliance", durable: false }));
        const freeCorp = created(aff.createOrg({ orgKey: "fc:12", kind: "corporation", origin: "free",
          name: "Free Twelve", allianceOrgId: popAlliance, durable: true }));
        created(aff.createPilot({ identityKey: "vc:f:12:char:1", origin: "character", name: "Free Pilot",
          orgId: w.popCorp, durable: true }));
        maxOrg = freeCorp;
        opened.store.close("test_cleanup");
        opened = null;
        const db = new driver.Database(file);
        try {
          const plan = planReset(db);
          assert.ok(plan.ok, JSON.stringify(plan));
          const of = (name) => plan.tables.find((t) => t.name === name);
          assert.strictEqual(of("lne_aff_orgs").action, ACTION.PARTIAL_AFFILIATION);
          assert.strictEqual(of("lne_aff_orgs").toDelete, 3);
          assert.strictEqual(of("lne_aff_pilots").toDelete, 2);
          const reset = applyReset(db, plan, { now: T0 });
          assert.ok(reset.ok, JSON.stringify(reset));
          assert.deepStrictEqual(db.prepare("SELECT org_key, alliance_org_id FROM lne_aff_orgs ORDER BY org_id").all()
            .map((r) => [r.org_key, r.alliance_org_id]), [["vc:f:500001:all", null],
            ["vc:f:500001:corp:0", w.allianceId], ["fc:12", null]]);
          assert.deepStrictEqual(db.prepare("SELECT identity_key, org_id FROM lne_aff_pilots ORDER BY pilot_id").all()
            .map((r) => [r.identity_key, r.org_id]), [["vc:f:500001:corp:0:char:1", w.factionCorp],
            ["vc:f:12:char:1", null]]);
        } finally {
          db.close();
        }
        opened = open(driver, file, false);
        const after = boot(opened);
        assert.strictEqual(after.chainOf({ orgKey: "fc:12" }).alliance, null);
        const fresh = created(after.createOrg({ orgKey: "pop:corp:4", kind: "corporation", origin: "population",
          name: "Forge Haulers", durable: false }));
        assert.ok(fresh > maxOrg, `new id ${fresh} > ${maxOrg}`);
      } finally {
        if (opened) opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AR6 members with characters: ascending EveJS ids of active character pilots, same limit", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const parsed = settingsOf(cfg());
        assert.ok(parsed.ok, JSON.stringify(parsed));
        const reg = createRegistry({ store: opened.store, settings: parsed.settings, clock: { now: () => T0 },
          regionFaction: buildRegionFactions(FACTIONS), capsuleerFactionId: CAPSULEERS });
        assert.ok(reg.load().ok);
        const alliance = created(reg.createOrg({ orgKey: "vc:o:all", kind: "alliance", origin: "outlaw",
          name: "Gang Alliance", durable: true }));
        const corp = created(reg.createOrg({ orgKey: "vc:o:gang", kind: "corporation", origin: "outlaw",
          name: "Gang Corp", allianceOrgId: alliance, durable: true }));
        const pilot = (key, name, origin, charId) => {
          const id = created(reg.createPilot({ identityKey: key, origin, name, orgId: corp, durable: true }));
          if (charId) assert.strictEqual(reg.bindEve({ pilotId: id }, charId).ok, true);
          return id;
        };
        const a = pilot("vc:o:gang:char:1", "Char Five", "character", 91000005);
        const b = pilot("vc:o:gang:char:2", "Char Two", "character", 91000002);
        const c = pilot("pop:31", "Pop Pilot", "population", 0);
        pilot("vc:o:gang:char:3", "Char Closed", "character", 91000009);
        assert.deepStrictEqual(reg.closeBatch({ pilotKeys: ["vc:o:gang:char:3"] }),
          { ok: true, closed: 0, retired: 1 });
        const ids = [a, b, c].sort((x, y) => x - y);
        assert.deepStrictEqual(reg.membersOf(corp, { characters: true }),
          { ok: true, total: 3, ids, characterIds: [91000002, 91000005] });
        assert.deepStrictEqual(reg.membersOf(corp), { ok: true, total: 3, ids });
        assert.deepStrictEqual(reg.membersOf(alliance, { characters: true }),
          { ok: true, total: 1, ids: [corp], characterIds: [] });
        assert.deepStrictEqual(reg.membersOf(corp, { characters: true, limit: 1 }),
          { ok: true, total: 3, ids: [ids[0]], characterIds: [91000002] });
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });
};
