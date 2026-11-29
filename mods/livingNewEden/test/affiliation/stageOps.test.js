"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createRegistry } = require("../../lib/affiliation/registry");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { loadDriver } = require("../notices/storeHelper");

const T0 = 1760000000000;
const REGION = 10000002;
const CHAR = 91000001;

function withRegistry(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-affops-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  try {
    seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1,
      migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    store = opened.store;
    const registry = createRegistry({ store, settings: { maxOrgs: 100, maxPilots: 1000 }, clock: { now: () => T0 } });
    assert.strictEqual(registry.load().ok, true);
    return fn(store, registry);
  } finally {
    if (store) store.close("test_cleanup");
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

const freeOrg = (n, name) => ({ orgKey: `vc:i:${n}:corp:0`, kind: "corporation", origin: "free", name,
  allianceOrgKey: null, durable: true, homeRegionId: REGION, homeSystemId: 30000142 });

function dump(store) {
  const r = store.transaction("test.read", (tx) => ({
    orgs: tx.prepare("SELECT org_key, name_key, evejs_id, state, version FROM lne_aff_orgs ORDER BY org_id").all(),
    pilots: tx.prepare("SELECT identity_key, org_id, version FROM lne_aff_pilots ORDER BY pilot_id").all() }));
  assert.ok(r.ok, JSON.stringify(r));
  return JSON.parse(JSON.stringify(r.value, (_k, v) => (typeof v === "bigint" ? Number(v) : v)));
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("FW1 registry stage operations", `no SQLite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("FW1 stage create, assign, bind and close land with the caller transaction; a throw leaves SQL and RAM as before",
    () => {
      withRegistry(driver, (store, registry) => {
        assert.strictEqual(registry.createOrg(freeOrg(2, "Free Two")).ok, true);
        assert.strictEqual(registry.createOrg(freeOrg(3, "Free Three")).ok, true);
        assert.strictEqual(registry.createOrg({ ...freeOrg(4, "Taken Name"), state: "ACTIVE" }).ok, true);
        assert.strictEqual(registry.createPilot({ identityKey: "vc:i:1:corp:0:char:0", origin: "character",
          name: "Free Pilot", evejsCharacterId: CHAR, durable: true }).ok, true);
        const before = dump(store);
        const revBefore = registry.revision().characters;
        const ops = (st, tx) => ({
          create: st.createOrgInTx(tx, freeOrg(1, "Free One")),
          assign: st.assignInTx(tx, { characterId: CHAR }, { orgKey: "vc:i:1:corp:0" }),
          bind: st.bindEveInTx(tx, { orgKey: "vc:i:2:corp:0" }, 98000002),
          close: st.closeOrgInTx(tx, ["vc:i:3:corp:0"]),
        });
        let inner = null;
        const thrown = registry.withStage((st) => store.transaction("test.flush", (tx) => {
          inner = ops(st, tx);
          throw new Error("caller failed after the stage writes");
        }));
        assert.strictEqual(thrown.ok, false);
        assert.deepStrictEqual([inner.create.created, inner.assign.changed, inner.bind.changed, inner.close.closed],
          [true, true, true, 1]);
        assert.deepStrictEqual(dump(store), before, "no lne_aff_* change after the throw");
        assert.deepStrictEqual(registry.chainOf({ orgKey: "vc:i:1:corp:0" }), { ok: true, found: false });
        assert.strictEqual(registry.chainOf({ characterId: CHAR }).corp, null);
        assert.strictEqual(registry.revision().characters, revBefore);

        let done = null;
        const ok = registry.withStage((st) => store.transaction("test.flush", (tx) => {
          done = ops(st, tx);
          assert.strictEqual(st.orgNameTaken("free one"), true, "a name claimed in the stage is taken");
          assert.strictEqual(st.assignInTx(tx, { characterId: CHAR }, 0).reason, "DUPLICATE_IN_STAGE");
          return done;
        }));
        assert.strictEqual(ok.ok, true, JSON.stringify(ok));
        assert.strictEqual(done.create.ok, true);
        const one = registry.chainOf({ orgKey: "vc:i:1:corp:0" });
        assert.strictEqual(one.found, true);
        assert.strictEqual(registry.chainOf({ characterId: CHAR }).corp.orgId, one.corp.orgId);
        assert.strictEqual(registry.chainOf({ evejsCorporationId: 98000002 }).corp.orgKey, "vc:i:2:corp:0");
        assert.strictEqual(registry.chainOf({ orgKey: "vc:i:3:corp:0" }).corp.state, "CLOSED");
        const after = dump(store);
        const row = (key) => after.orgs.find((o) => o.org_key === key);
        assert.deepStrictEqual([row("vc:i:1:corp:0").state, row("vc:i:2:corp:0").evejs_id, row("vc:i:3:corp:0").state],
          ["ACTIVE", 98000002, "CLOSED"]);
        assert.strictEqual(after.pilots[0].org_id, one.corp.orgId, "SQL and RAM agree on the pilot's corporation");
        assert.ok(registry.revision().characters > revBefore);

        let names = null;
        assert.strictEqual(registry.withStage((st) => store.transaction("test.flush", (tx) => {
          names = { strict: st.createOrgInTx(tx, freeOrg(5, "Taken Name")),
            clash: st.createOrgInTx(tx, { ...freeOrg(6, "Taken Name"), allowNameClash: true }) };
          return names;
        })).ok, true);
        assert.deepStrictEqual([names.strict.ok, names.strict.reason], [false, "NAME_TAKEN"]);
        assert.deepStrictEqual([names.clash.ok, names.clash.created, names.clash.nameClash], [true, true, true]);
        assert.strictEqual(registry.chainOf({ orgKey: "vc:i:5:corp:0" }).found, false);

        const reader = registry.presentReader();
        const civ = reader.civilianCharactersByFaction();
        const rev = registry.revision().characters;
        assert.strictEqual(registry.withStage((st) => store.transaction("test.flush", (tx) => st.upsertPilotsInTx(tx,
          [{ identityKey: "pop:1", origin: "population", name: "Pop One", orgKey: null, durable: false,
            state: "ACTIVE", homeRegionId: REGION }]))).ok, true);
        assert.strictEqual(registry.chainOf({ identityKey: "pop:1" }).found, true);
        assert.strictEqual(registry.revision().characters, rev, "a population pilot keeps the character revision");
        assert.strictEqual(reader.civilianCharactersByFaction(), civ, "the cached map is reused");
      });
    });
};
