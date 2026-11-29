"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { startAffiliation } = require("../../lib/affiliation");
const { VIEW_ID, LOOKUP_VIEW_ID, VIEW_ORDER } = require("../../lib/affiliation/view");
const { createViewRegistry } = require("../../lib/observer/views");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { loadDriver } = require("../notices/storeHelper");

const T0 = 1760000000000;

function withStoreFile(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-affview-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  try {
    seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1,
      migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    store = opened.store;
    return fn(store);
  } finally {
    if (store) store.close("test_cleanup");
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
      // The temp directory is left behind when Windows still holds the file.
    }
  }
}

const lookup = (views, params) => views.getView(LOOKUP_VIEW_ID).getData(Object.freeze({ nowMs: 0,
  params: Object.freeze(params) }));

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("AFP5 affiliation views", `no SQLite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("AFP5 the affiliation views register in the real view registry, show the status and look up a character "
    + "or a corporation; stop unregisters both", () => {
    withStoreFile(driver, (store) => {
      const views = createViewRegistry();
      const r = startAffiliation({ config: { enabled: true, modules: { world: { enabled: true } },
        affiliation: { enabled: true, maxPilots: 1000, maxOrgs: 100, presentTtlMs: 60000, presentMemory: 0 } },
      persistence: { ok: true, store }, clock: { now: () => T0 }, logger: { log() {} }, regionFactions: [], views });
      assert.ok(r.ok, JSON.stringify(r));
      const aff = r.affiliation;
      const status = views.getView(VIEW_ID);
      assert.ok(status, "the status view is registered");
      assert.deepStrictEqual([status.listed, status.order], [true, VIEW_ORDER]);
      assert.strictEqual(views.getView(LOOKUP_VIEW_ID).listed, false);

      const org = aff.createOrg({ orgKey: "vc:i:1:corp:0", kind: "corporation", origin: "free", name: "View Corp",
        durable: true, evejsId: 98000001 });
      assert.strictEqual(org.ok, true, JSON.stringify(org));
      assert.strictEqual(aff.createPilot({ identityKey: "vc:i:1:corp:0:char:1", origin: "character",
        name: "View Pilot", evejsCharacterId: 91000001, orgId: org.orgId, durable: true }).ok, true);

      assert.strictEqual(status.getData({ nowMs: 0 }).status.pilots, 1);
      const known = lookup(views, { character: 91000001 });
      assert.deepStrictEqual([known.lookup.found, known.lookup.corp.orgKey], [true, "vc:i:1:corp:0"]);
      assert.strictEqual(lookup(views, { character: 91000002 }).lookup.found, false);
      assert.deepStrictEqual(lookup(views, {}).lookup, { ok: false, reason: "BAD_PARAM" });
      assert.deepStrictEqual(lookup(views, { corp: 0 }).lookup, { ok: false, reason: "BAD_PARAM" });
      const byCorp = lookup(views, { corp: 98000001 });
      assert.deepStrictEqual([byCorp.lookup.corp.orgKey, byCorp.members.total, byCorp.members.characterIds],
        ["vc:i:1:corp:0", 1, [91000001]]);
      const both = lookup(views, { character: 91000001, corp: 98000002 });
      assert.strictEqual(both.lookup.pilot.evejsCharacterId, 91000001, "character wins");

      aff.stop();
      assert.deepStrictEqual([views.getView(VIEW_ID), views.getView(LOOKUP_VIEW_ID)], [null, null]);
    });
  });
};
