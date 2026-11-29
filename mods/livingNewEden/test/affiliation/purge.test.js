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
const HOUR = 3600000;
const DAY = 24 * HOUR;
const LIMIT = 100;

function withStoreFile(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-affpurge-"));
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

function registryOf(store, clock) {
  const registry = createRegistry({ store, settings: { maxOrgs: 100, maxPilots: 1000 }, clock });
  assert.strictEqual(registry.load().ok, true);
  return registry;
}

const corp = (n, durable, state = "ACTIVE") => ({ orgKey: durable ? `vc:i:${n}:corp:0` : `pop:corp:${n}`,
  kind: "corporation", origin: durable ? "free" : "population", name: `Purge Corp ${n}`, durable, state });

function created(r) {
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  return r.orgId || r.pilotId;
}

function keys(store) {
  const r = store.transaction("test.read", (tx) => ({
    orgs: tx.prepare("SELECT org_key FROM lne_aff_orgs ORDER BY org_key").all().map((x) => x.org_key),
    pilots: tx.prepare("SELECT identity_key FROM lne_aff_pilots ORDER BY identity_key").all()
      .map((x) => x.identity_key) }));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("AFP1 closed durable purge", `no SQLite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("AFP1 closed durable rows without members are purged after closedBefore; null keeps every durable row and "
    + "purges non-durable rows as before; a reload sees no purged row", () => {
    withStoreFile(driver, (store) => {
      const clock = { t: T0, now: () => clock.t };
      const reg = registryOf(store, clock);
      created(reg.createOrg(corp(1, true, "CLOSED")));
      const busy = created(reg.createOrg(corp(3, true)));
      created(reg.createPilot({ identityKey: "vc:i:3:corp:0:char:1", origin: "character", name: "Busy Pilot",
        orgId: busy, durable: true }));
      assert.strictEqual(reg.closeBatch({ orgKeys: ["vc:i:3:corp:0"] }).ok, true);
      const quit = created(reg.createOrg(corp(4, true)));
      created(reg.createPilot({ identityKey: "vc:i:4:corp:0:char:1", origin: "character", name: "Quit Pilot",
        orgId: quit, durable: true }));
      assert.strictEqual(reg.closeBatch({ orgKeys: ["vc:i:4:corp:0"], pilotKeys: ["vc:i:4:corp:0:char:1"] }).ok, true);
      const pop = created(reg.createOrg(corp(9, false)));
      created(reg.createPilot({ identityKey: "pop:9", origin: "population", name: "Pop Pilot", orgId: pop,
        durable: false }));
      assert.strictEqual(reg.closeBatch({ orgKeys: ["pop:corp:9"], pilotKeys: ["pop:9"] }).ok, true);
      const late = created(reg.createOrg(corp(5, true)));
      created(reg.createPilot({ identityKey: "vc:i:5:corp:0:char:1", origin: "character", name: "Late Pilot",
        orgId: late, durable: true }));
      assert.strictEqual(reg.closeBatch({ orgKeys: ["vc:i:5:corp:0"] }).ok, true);
      clock.t = T0 + DAY;
      created(reg.createOrg(corp(2, true, "CLOSED")));
      assert.strictEqual(reg.closeBatch({ pilotKeys: ["vc:i:5:corp:0:char:1"] }).ok, true);
      clock.t = T0 + 2 * DAY;

      const kept = reg.purgeBatch({ before: clock.t - HOUR, limit: LIMIT, closedBefore: null });
      assert.deepStrictEqual(kept, { ok: true, pilots: 1, orgs: 1 });
      assert.deepStrictEqual(keys(store), { orgs: ["vc:i:1:corp:0", "vc:i:2:corp:0", "vc:i:3:corp:0",
        "vc:i:4:corp:0", "vc:i:5:corp:0"], pilots: ["vc:i:3:corp:0:char:1", "vc:i:4:corp:0:char:1",
        "vc:i:5:corp:0:char:1"] });
      assert.strictEqual(reg.getStatus().counters["sync.purgedClosed"], 0);
      assert.deepStrictEqual(reg.purgeBatch({ before: clock.t - HOUR, limit: LIMIT }), { ok: true, pilots: 0, orgs: 0 });

      assert.strictEqual(reg.purgeBatch({ before: clock.t, limit: LIMIT, closedBefore: "x" }).reason, "BAD_SPEC");
      const purged = reg.purgeBatch({ before: clock.t - HOUR, limit: LIMIT, closedBefore: T0 + HOUR });
      assert.deepStrictEqual(purged, { ok: true, pilots: 1, orgs: 2 });
      assert.strictEqual(reg.getStatus().counters["sync.purgedClosed"], 3);
      const expect = { orgs: ["vc:i:2:corp:0", "vc:i:3:corp:0", "vc:i:5:corp:0"],
        pilots: ["vc:i:3:corp:0:char:1", "vc:i:5:corp:0:char:1"] };
      assert.deepStrictEqual(keys(store), expect);
      assert.strictEqual(reg.chainOf({ orgKey: "vc:i:5:corp:0" }).found, true, "a younger retired member keeps it");
      assert.deepStrictEqual(reg.chainOf({ orgKey: "vc:i:1:corp:0" }), { ok: true, found: false });
      assert.strictEqual(reg.chainOf({ orgKey: "vc:i:4:corp:0" }).found, false);
      assert.strictEqual(reg.chainOf({ orgKey: "vc:i:3:corp:0" }).corp.state, "CLOSED", "an active member keeps it");
      assert.strictEqual(reg.chainOf({ orgKey: "vc:i:2:corp:0" }).found, true, "a younger row stays");
      reg.stop();

      const again = registryOf(store, clock);
      assert.strictEqual(again.chainOf({ orgKey: "vc:i:1:corp:0" }).found, false);
      assert.strictEqual(again.chainOf({ identityKey: "vc:i:4:corp:0:char:1" }).found, false);
      assert.strictEqual(again.getStatus().orgs, 3);
      again.stop();
    });
  });

  test("AFP6 a load truncated by maxPilots purges no durable row; non-durable rows are purged as before", () => {
    withStoreFile(driver, (store) => {
      const clock = { t: T0, now: () => clock.t };
      const full = registryOf(store, clock);
      const filler = created(full.createOrg(corp(8, true)));
      created(full.createPilot({ identityKey: "vc:i:8:corp:0:char:1", origin: "character", name: "Filler Pilot",
        orgId: filler, durable: true }));
      const hidden = created(full.createOrg(corp(1, true)));
      created(full.createPilot({ identityKey: "vc:i:1:corp:0:char:1", origin: "character", name: "Hidden Pilot",
        orgId: hidden, durable: true }));
      assert.strictEqual(full.closeBatch({ orgKeys: ["vc:i:1:corp:0"] }).ok, true);
      created(full.createOrg(corp(9, false, "CLOSED")));
      full.stop();
      clock.t = T0 + 2 * DAY;

      const cut = createRegistry({ store, settings: { maxOrgs: 100, maxPilots: 1 }, clock });
      assert.deepStrictEqual(cut.load(), { ok: true, truncated: true });
      assert.strictEqual(cut.chainOf({ identityKey: "vc:i:1:corp:0:char:1" }).found, false);
      const r = cut.purgeBatch({ before: clock.t - HOUR, limit: LIMIT, closedBefore: T0 + HOUR });
      assert.deepStrictEqual(r, { ok: true, pilots: 0, orgs: 1 });
      const status = cut.getStatus();
      assert.strictEqual(status.loadTruncated, true);
      assert.strictEqual(status.counters["sync.purgeClosedSkipped"], 1);
      assert.strictEqual(status.counters["sync.purgedClosed"], 0);
      assert.deepStrictEqual(keys(store), { orgs: ["vc:i:1:corp:0", "vc:i:8:corp:0"],
        pilots: ["vc:i:1:corp:0:char:1", "vc:i:8:corp:0:char:1"] });
      cut.stop();
    });
  });
};
