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

function withRegistry(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-affstage-"));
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

const corpSpec = (n, name) => ({ orgKey: `pop:corp:${n}`, kind: "corporation", origin: "population", name,
  allianceOrgKey: null, durable: false, state: "ACTIVE", homeRegionId: REGION });
const pilotSpec = (n, orgKey, name) => ({ identityKey: `pop:${n}`, origin: "population", name, orgKey,
  durable: false, state: "ACTIVE", homeRegionId: REGION });

function counts(store) {
  const r = store.transaction("test.read", (tx) => ({
    orgs: Number(tx.prepare("SELECT COUNT(*) AS n FROM lne_aff_orgs").get().n),
    pilots: Number(tx.prepare("SELECT COUNT(*) AS n FROM lne_aff_pilots").get().n) }));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("PW1 registry stage", `no SQLite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("PW1 stage writes in the caller transaction, RAM changes only after its commit, STAGE_OPEN for sync", () => {
    withRegistry(driver, (store, registry) => {
      const pilotsBefore = registry.getStatus().pilots;
      let inner = null;
      const thrown = registry.withStage((st) => store.transaction("test.flush", (tx) => {
        const o = st.upsertOrgsInTx(tx, [corpSpec(1, "Forge Miners")]);
        const p = st.upsertPilotsInTx(tx, [pilotSpec(11, "pop:corp:1", "Aru Vel")]);
        inner = { o, p, sync: registry.syncPilots([pilotSpec(12, null, "Ish Tor")]),
          close: registry.closeBatch({ pilotKeys: ["pop:11"] }) };
        throw new Error("caller failed after the stage writes");
      }));
      assert.strictEqual(thrown.ok, false);
      assert.deepStrictEqual([inner.o.ok, inner.o.inserted, inner.p.ok, inner.p.inserted], [true, 1, true, 1]);
      assert.deepStrictEqual([inner.sync.reason, inner.close.reason], ["STAGE_OPEN", "STAGE_OPEN"]);
      assert.deepStrictEqual(counts(store), { orgs: 0, pilots: 0 });
      assert.deepStrictEqual(registry.chainOf({ identityKey: "pop:11" }), { ok: true, found: false });
      assert.deepStrictEqual(registry.chainOf({ orgKey: "pop:corp:1" }), { ok: true, found: false });
      assert.strictEqual(registry.getStatus().pilots, pilotsBefore);
      assert.strictEqual(registry.getStatus().counters["stage.discards"], 1);
      assert.strictEqual(registry.getStatus().stage.open, false);

      const ok = registry.withStage((st) => store.transaction("test.flush", (tx) => {
        const o = st.upsertOrgsInTx(tx, [corpSpec(1, "Forge Miners")]);
        const p = st.upsertPilotsInTx(tx, [pilotSpec(11, "pop:corp:1", "Aru Vel")]);
        assert.deepStrictEqual(registry.chainOf({ identityKey: "pop:11" }), { ok: true, found: false }, "no RAM yet");
        return { o, p };
      }));
      assert.strictEqual(ok.ok, true, JSON.stringify(ok));
      const chain = registry.chainOf({ identityKey: "pop:11" });
      const corp = registry.chainOf({ orgKey: "pop:corp:1" });
      assert.strictEqual(chain.found, true);
      assert.strictEqual(chain.pilot.orgId, corp.corp.orgId, "the pilot joined the corporation of the same stage");
      const db = store.transaction("test.read", (tx) => tx.prepare("SELECT p.org_id AS pilotOrg, o.org_id AS orgId "
        + "FROM lne_aff_pilots p JOIN lne_aff_orgs o ON o.org_key = 'pop:corp:1' WHERE p.identity_key = 'pop:11'").get());
      assert.deepStrictEqual([Number(db.value.pilotOrg), Number(db.value.orgId)], [corp.corp.orgId, corp.corp.orgId]);
      assert.deepStrictEqual(counts(store), { orgs: 1, pilots: 1 });

      const raw = store.transaction("test.raw", (tx) => tx.prepare("INSERT INTO lne_aff_orgs (org_key, kind, origin, "
        + "name, name_key, relation, durable, state, created_at, updated_at, version) VALUES ('vc:i:7:corp:0', "
        + "'corporation', 'free', 'Free Seven', 'free seven', 'NONE', 1, 'ACTIVE', 1, 1, 1)").run());
      assert.ok(raw.ok, JSON.stringify(raw));
      let parts = null;
      const mixed = registry.withStage((st) => store.transaction("test.flush", (tx) => {
        parts = { o: st.upsertOrgsInTx(tx, [corpSpec(2, "Rens Traders"), corpSpec(3, "Free Seven")]),
          p: st.upsertPilotsInTx(tx, [pilotSpec(12, null, "Ish Tor")]) };
        return parts;
      }));
      assert.strictEqual(mixed.ok, true, JSON.stringify(mixed));
      assert.deepStrictEqual([parts.o.ok, parts.o.reason, parts.p.ok, parts.p.inserted],
        [false, "TX_FAILED", true, 1]);
      assert.strictEqual(mixed.rows >= 2, true, `rolled back savepoint rows still count: ${mixed.rows}`);
      assert.deepStrictEqual(counts(store), { orgs: 2, pilots: 2 }, "the failed savepoint rolled back both orgs");
      assert.strictEqual(registry.chainOf({ orgKey: "pop:corp:2" }).found, false);
      assert.strictEqual(registry.chainOf({ orgKey: "pop:corp:3" }).found, false);
      assert.strictEqual(registry.chainOf({ identityKey: "pop:12" }).found, true);
      const c = registry.getStatus().counters;
      assert.deepStrictEqual([c["stage.commits"], c["stage.opFailed"]], [2, 1]);
      console.log(`     PW1 caller tx rows with a rolled back savepoint of 2 inserts: ${mixed.rows}`);
    });
  });
};
