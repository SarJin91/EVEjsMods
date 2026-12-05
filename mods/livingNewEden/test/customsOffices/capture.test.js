"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { planCapture, normalizeCaptureConfig } = require("../../lib/customsOffices/capture");
const repo = require("../../lib/customsOffices/captureRepository");
const { upCustomsSystemOwners, CUSTOMS_SYSTEM_OWNERS_MIGRATION } = require("../../lib/customsOffices/schema");
const { createCustomsOfficesService } = require("../../lib/customsOffices/service");
const { normalizeCustomsConfig } = require("../../lib/customsOffices/policy");
const { buildCustomsOfficesStatusView } = require("../../lib/customsOffices/statusView");
const { seedDbFile } = require("../_support/dbTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1_700_000_000_000;
const HOLD = 86400000;
const SYS_A = 30000001;
const SYS_B = 30000002;
const SYS_C = 30000003;
const GURISTAS = Object.freeze({ factionId: 500010, corporationId: 1000127, kind: "pirate" });
const ANGELS = Object.freeze({ factionId: 500011, corporationId: 1000124, kind: "pirate" });
const SERPENTIS = Object.freeze({ factionId: 500020, corporationId: 1000135, kind: "pirate" });

const owner = (systemId, f) => Object.freeze({ systemId, factionId: f.factionId, corporationId: f.corporationId,
  allianceId: 0, ownerKind: f.kind, source: "WORLD_ROW" });
const derivedOf = (pairs) => new Map(pairs.map(([id, f]) => [id, owner(id, f)]));
const cfgOf = (over) => ({ holdMs: HOLD, claimMs: 0, maxWrites: 500, ...over });

function applyLocal(rows, writes) {
  const next = new Map(rows);
  for (const w of writes) {
    if (w.op === "DELETE") next.delete(w.row.systemId);
    else next.set(w.row.systemId, w.row);
  }
  return next;
}

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  assert.ok(found.ok, found.reason);
  return resolveSqliteDriver(found.srcDir);
}

function openCaptureStore(maxRowsPerTransaction = 500) {
  const driver = loadDriver();
  const owned = MIGRATIONS.find((m) => m.name === CUSTOMS_SYSTEM_OWNERS_MIGRATION);
  assert.deepStrictEqual([owned && owned.version, owned && owned.up], [137, upCustomsSystemOwners]);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lne-customs-capture-")), "world.sqlite");
  seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
  const open = () => {
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    return opened.store;
  };
  return { open };
}

function inTx(store, fn) {
  const r = store.transaction("test.capture", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

module.exports = ({ test }) => {
  test("CPT1 controller change: old owner holds with pending until switchAt, then the new owner takes over", () => {
    const cfg = cfgOf();
    const first = planCapture({ derived: derivedOf([[SYS_A, GURISTAS]]), rows: new Map(), now: T0, cfg });
    assert.strictEqual(first.writes.length, 1);
    assert.strictEqual(first.effective.get(SYS_A).corporationId, GURISTAS.corporationId);
    let rows = applyLocal(new Map(), first.writes);

    const flip = derivedOf([[SYS_A, ANGELS]]);
    const started = planCapture({ derived: flip, rows, now: T0 + 1000, cfg });
    const held = started.effective.get(SYS_A);
    assert.deepStrictEqual([held.corporationId, held.pending.corporationId, held.pending.switchAt],
      [GURISTAS.corporationId, ANGELS.corporationId, T0 + 1000 + HOLD]);
    assert.strictEqual(started.counts.started, 1);
    assert.strictEqual(started.pendingSystems, 1);
    rows = applyLocal(rows, started.writes);

    const before = planCapture({ derived: flip, rows, now: T0 + HOLD, cfg });
    assert.deepStrictEqual([before.writes.length, before.effective.get(SYS_A).corporationId],
      [0, GURISTAS.corporationId]);
    const after = planCapture({ derived: flip, rows, now: T0 + 1000 + HOLD, cfg });
    const taken = after.effective.get(SYS_A);
    assert.deepStrictEqual([taken.corporationId, taken.pending, after.counts.completed, after.pendingSystems],
      [ANGELS.corporationId, undefined, 1, 0]);

    const lost = planCapture({ derived: new Map(), rows: applyLocal(rows, after.writes), now: T0 + 2 * HOLD, cfg });
    assert.deepStrictEqual([lost.effective.get(SYS_A).pending.corporationId, lost.counts.started], [0, 1]);
  });

  test("CPT2 controller returns in the window cancels; a third owner restarts the clock", () => {
    const cfg = cfgOf();
    let rows = applyLocal(new Map(), planCapture({ derived: derivedOf([[SYS_A, GURISTAS]]), rows: new Map(),
      now: T0, cfg }).writes);
    const started = planCapture({ derived: derivedOf([[SYS_A, ANGELS]]), rows, now: T0 + 10, cfg });
    rows = applyLocal(rows, started.writes);

    const restarted = planCapture({ derived: derivedOf([[SYS_A, SERPENTIS]]), rows, now: T0 + 500, cfg });
    const r = restarted.effective.get(SYS_A);
    assert.deepStrictEqual([restarted.counts.restarted, r.corporationId, r.pending.corporationId, r.pending.switchAt],
      [1, GURISTAS.corporationId, SERPENTIS.corporationId, T0 + 500 + HOLD]);
    rows = applyLocal(rows, restarted.writes);

    const cancelled = planCapture({ derived: derivedOf([[SYS_A, GURISTAS]]), rows, now: T0 + 600, cfg });
    const c = cancelled.effective.get(SYS_A);
    assert.deepStrictEqual([cancelled.counts.cancelled, c.corporationId, c.pending, cancelled.pendingSystems],
      [1, GURISTAS.corporationId, undefined, 0]);

    const instant = planCapture({ derived: derivedOf([[SYS_A, ANGELS]]), rows, now: T0 + 700,
      cfg: cfgOf({ holdMs: 0 }) });
    assert.deepStrictEqual([instant.effective.get(SYS_A).corporationId, instant.effective.get(SYS_A).pending],
      [ANGELS.corporationId, undefined]);
  });

  test("CPT3 repository round trip: same rows and same now plan nothing; an overdue switch completes after reopen",
    () => {
      const cfg = cfgOf();
      const env = openCaptureStore();
      let store = env.open();
      try {
        inTx(store, (db) => {
          const plan = planCapture({ derived: derivedOf([[SYS_A, GURISTAS], [SYS_B, ANGELS]]), rows: new Map(),
            now: T0, cfg });
          assert.deepStrictEqual(repo.applyWritesInTx(db, plan.writes, T0), { ok: true, applied: 2, conflicts: 0 });
        });
        const flip = derivedOf([[SYS_A, ANGELS]]);
        const planned = inTx(store, (db) => {
          const listed = repo.listInTx(db);
          const plan = planCapture({ derived: flip, rows: listed.rows, now: T0 + 100, cfg });
          assert.deepStrictEqual(repo.applyWritesInTx(db, plan.writes, T0 + 100).applied, 2);
          return plan;
        });
        const again = inTx(store, (db) => planCapture({ derived: flip, rows: repo.listInTx(db).rows, now: T0 + 100,
          cfg }));
        assert.strictEqual(again.writes.length, 0);
        assert.deepStrictEqual([...again.effective.entries()], [...planned.effective.entries()]);
        const stale = inTx(store, (db) => repo.applyWritesInTx(db, planned.writes.slice(0, 1), T0 + 100));
        assert.deepStrictEqual(stale, { ok: true, applied: 0, conflicts: 1 });

        store.close("test");
        store = env.open();
        const late = T0 + 100 + HOLD;
        const done = inTx(store, (db) => {
          const plan = planCapture({ derived: flip, rows: repo.listInTx(db).rows, now: late, cfg });
          repo.applyWritesInTx(db, plan.writes, late);
          return { plan, rows: repo.listInTx(db).rows };
        });
        assert.deepStrictEqual([done.plan.counts.completed, done.plan.effective.get(SYS_A).corporationId],
          [2, ANGELS.corporationId]);
        assert.strictEqual(done.plan.effective.has(SYS_B), false);
        assert.deepStrictEqual([...done.rows.keys()], [SYS_A]);
        assert.deepStrictEqual([done.rows.get(SYS_A).switchAt, done.rows.get(SYS_A).version], [null, 3]);
      } finally {
        store.close("test");
      }
    });

  test("CPT4 write limit trims writes in system order; the rest is deferred to the next rebuild", () => {
    const cfg = cfgOf({ maxWrites: 2 });
    const derived = derivedOf([[SYS_C, GURISTAS], [SYS_A, GURISTAS], [SYS_B, GURISTAS]]);
    const first = planCapture({ derived, rows: new Map(), now: T0, cfg });
    assert.deepStrictEqual(first.writes.map((w) => w.row.systemId), [SYS_A, SYS_B]);
    assert.strictEqual(first.counts.deferred, 1);
    assert.strictEqual(first.effective.get(SYS_C).corporationId, GURISTAS.corporationId);
    let rows = applyLocal(new Map(), first.writes);
    const second = planCapture({ derived, rows, now: T0 + 1, cfg });
    assert.deepStrictEqual([second.writes.map((w) => w.row.systemId), second.counts.deferred], [[SYS_C], 0]);
    rows = applyLocal(rows, second.writes);

    const flip = derivedOf([[SYS_A, ANGELS], [SYS_B, ANGELS], [SYS_C, ANGELS]]);
    const trimmed = planCapture({ derived: flip, rows, now: T0 + 2, cfg: cfgOf({ maxWrites: 1, holdMs: 0 }) });
    assert.deepStrictEqual([trimmed.writes.length, trimmed.counts.completed, trimmed.counts.deferred], [1, 1, 2]);
    assert.deepStrictEqual([SYS_A, SYS_B, SYS_C].map((id) => trimmed.effective.get(id).corporationId),
      [ANGELS.corporationId, GURISTAS.corporationId, GURISTAS.corporationId]);
  });

  test("CPT5 capture disabled keeps the plain snapshot with no owner rows; enabled holds the old owner", () => {
    assert.strictEqual(normalizeCaptureConfig({}).enabled, false);
    const graph = { getSystem: (id) => (id === SYS_A || id === SYS_B ? { secClass: "nullsec", factionId: 0 } : null) };
    const factions = new Map([[GURISTAS.factionId, { kind: "pirate", ownerCorporationId: GURISTAS.corporationId }]]);
    let systems = [{ systemId: SYS_A, controllerFactionId: GURISTAS.factionId }];
    const worldRepository = { listSystems: () => ({ ok: true, systems, nextAfterSystemId: null }) };
    const env = openCaptureStore();
    const store = env.open();
    try {
      const svc = createCustomsOfficesService({ cfg: normalizeCustomsConfig({ enabled: true }), store,
        worldRepository, graph, factionById: (id) => factions.get(id) || null, now: () => T0,
        setTimer: () => ({}) });
      svc.start();
      assert.strictEqual(svc.rebuild().ok, true);
      assert.strictEqual(svc.lookupSystem(SYS_A).corporationId, GURISTAS.corporationId);
      systems = [{ systemId: SYS_B, controllerFactionId: GURISTAS.factionId }];
      assert.strictEqual(svc.rebuild().ok, true);
      assert.deepStrictEqual([svc.lookupSystem(SYS_A), svc.lookupSystem(SYS_B).pending],
        [null, undefined]);
      assert.strictEqual(svc.getStatus().capture.enabled, false);
      assert.strictEqual(inTx(store, (db) => repo.listInTx(db).rows.size), 0);
      svc.stop();

      let clock = T0;
      const on = createCustomsOfficesService({ cfg: normalizeCustomsConfig({ enabled: true }),
        captureCfg: { enabled: true, holdMs: HOLD }, store, worldRepository, graph,
        factionById: (id) => factions.get(id) || null, now: () => clock, setTimer: () => ({}) });
      on.start();
      assert.strictEqual(on.rebuild().ok, true);
      systems = [];
      clock += 1;
      assert.strictEqual(on.rebuild().ok, true);
      assert.deepStrictEqual([on.lookupSystem(SYS_B).corporationId, on.lookupSystem(SYS_B).pending.switchAt],
        [GURISTAS.corporationId, T0 + 1 + HOLD]);
      assert.deepStrictEqual([on.getStatus().capture.pendingSystems, inTx(store, (db) => repo.listInTx(db).rows.size)],
        [1, 1]);
      on.stop();
    } finally {
      store.close("test");
    }
  });

  test("CPT6 writes are capped by the store row limit so a large wave drains; failed writes keep the old owner", () => {
    const ids = [SYS_A, SYS_B, SYS_C, 30000004, 30000005];
    const graph = { getSystem: (id) => (ids.includes(id) ? { secClass: "nullsec", factionId: 0 } : null) };
    const factions = new Map([GURISTAS, ANGELS].map((f) => [f.factionId,
      { kind: f.kind, ownerCorporationId: f.corporationId }]));
    let systems = ids.map((systemId) => ({ systemId, controllerFactionId: GURISTAS.factionId }));
    const worldRepository = { listSystems: () => ({ ok: true, systems, nextAfterSystemId: null }) };
    const mode = { list: true, apply: true };
    const flaky = {
      listInTx: (db) => (mode.list ? repo.listInTx(db) : { ok: false, reason: "LIST_BROKEN" }),
      applyWritesInTx: (db, w, t) => (mode.apply ? repo.applyWritesInTx(db, w, t)
        : { ok: false, reason: "APPLY_BROKEN" }),
    };
    const env = openCaptureStore(2);
    const store = env.open();
    try {
      let clock = T0;
      const svc = createCustomsOfficesService({ cfg: normalizeCustomsConfig({ enabled: true }),
        captureCfg: { enabled: true, holdMs: HOLD, maxWritesPerRebuild: 5 }, captureRepository: flaky, store,
        worldRepository, graph, factionById: (id) => factions.get(id) || null, now: () => clock,
        setTimer: () => ({}) });
      svc.start();
      assert.deepStrictEqual([svc.getStatus().capture.maxWritesPerRebuild, svc.getStatus().capture.effectiveMaxWrites],
        [5, 2]);
      const sizes = [];
      for (let i = 0; i < 3; i += 1) {
        assert.strictEqual(svc.rebuild().ok, true);
        sizes.push(inTx(store, (db) => repo.listInTx(db).rows.size));
      }
      assert.deepStrictEqual([sizes, svc.getStatus().capture.writeFailed], [[2, 4, 5], 0]);

      systems = ids.map((systemId) => ({ systemId, controllerFactionId: ANGELS.factionId }));
      mode.apply = false;
      clock += 1;
      assert.strictEqual(svc.rebuild().ok, true);
      const held = svc.lookupSystem(SYS_A);
      assert.deepStrictEqual([held.corporationId, held.pending, svc.getStatus().capture.writeFailed,
        svc.getStatus().capture.lastError], [GURISTAS.corporationId, undefined, 1, "APPLY_BROKEN"]);
      assert.strictEqual(inTx(store, (db) => repo.listInTx(db).rows.get(SYS_A).version), 1);

      mode.list = false;
      assert.strictEqual(svc.rebuild().ok, true);
      assert.deepStrictEqual([svc.lookupSystem(SYS_A).corporationId, svc.getStatus().capture.writeFailed,
        svc.getStatus().capture.lastError], [GURISTAS.corporationId, 2, "LIST_BROKEN"]);
      svc.stop();
    } finally {
      store.close("test");
    }
  });

  test("CPT7 a claim of an office with no LNE owner is listed in the status transitions", () => {
    const graph = { getSystem: (id) => (id === SYS_A ? { secClass: "nullsec", factionId: 0 } : null) };
    const factions = new Map([[GURISTAS.factionId, { kind: "pirate", ownerCorporationId: GURISTAS.corporationId }]]);
    const worldRepository = { listSystems: () => ({ ok: true, nextAfterSystemId: null,
      systems: [{ systemId: SYS_A, controllerFactionId: GURISTAS.factionId }] }) };
    const env = openCaptureStore();
    const store = env.open();
    try {
      const svc = createCustomsOfficesService({ cfg: normalizeCustomsConfig({ enabled: true }),
        captureCfg: { enabled: true, holdMs: HOLD, claimMs: 1000 }, store, worldRepository, graph,
        factionById: (id) => factions.get(id) || null, now: () => T0, setTimer: () => ({}) });
      svc.start();
      assert.strictEqual(svc.rebuild().ok, true);
      assert.strictEqual(svc.lookupSystem(SYS_A), null);
      const view = buildCustomsOfficesStatusView({ getStatus: svc.getStatus, listOwners: svc.listOwners,
        listClaims: svc.listClaims });
      const data = view.getData();
      assert.strictEqual(data.transitions.length, data.capture.pendingSystems);
      assert.deepStrictEqual(data.transitions.map((t) => [t.systemId, t.factionId, t.toCorporationId, t.switchAt]),
        [[SYS_A, 0, GURISTAS.corporationId, T0 + 1000]]);
      svc.stop();
    } finally {
      store.close("test");
    }
  });
};
