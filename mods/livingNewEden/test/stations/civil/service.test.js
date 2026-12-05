"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../../config");
const { MIGRATIONS } = require("../../../lib/persistence/migrations");
const { openStore } = require("../../../lib/persistence/store");
const { createJournal } = require("../../../lib/persistence/journal");
const { TABLE_POLICY } = require("../../../lib/persistence/worldReset");
const { createManualClock } = require("../../../lib/util/clock");
const { createViewRegistry } = require("../../../lib/observer/views");
const { createCivilService } = require("../../../lib/stations/civil/service");
const { startCivilStructures, createUnavailableCivilStructures, CIVIL_METHODS } =
  require("../../../lib/stations/civil");
const repo = require("../../../lib/stations/civil/repository");
const S = require("../../../lib/stations/civil/schema");
const { loadDriver, withStore } = require("../../notices/storeHelper");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const CIVIL_VERSION = 133;

function rows(store) {
  const r = store.transaction("t", (db) => db.prepare(`SELECT civil_id, owner_faction_id, system_id, band, state, `
    + `state_until_at, version FROM ${S.TABLE_NAME} ORDER BY civil_id`).all().map((x) => ({ id: x.civil_id,
    f: Number(x.owner_faction_id), sys: Number(x.system_id), band: x.band, state: x.state,
    until: x.state_until_at === null ? null : Number(x.state_until_at), v: Number(x.version) })));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function rig(opened, clock, over = {}) {
  const journal = over.journal || createJournal({ clock, maxPayloadBytes: 4096, maxRows: 500 });
  const registry = F.fakeRegistry();
  const budget = over.budget || new Map();
  const metrics = [];
  const telemetry = { count: (n) => metrics.push(n), gauge: (n) => metrics.push(n), observe: (n) => metrics.push(n) };
  const svc = createCivilService({ store: opened.store, journal, registry, settings: F.settings(over.settings || {}),
    worldSeed: opened.worldSeed, getGraph: () => F.fakeGraph(), corporationOf: (f) => registry.getFaction(f).ownerCorporationId,
    getFaction: (f) => {
      const b = budget.get(f) || { unpaid: 0, res: 1000 };
      return { ok: true, record: { upkeepUnpaidPeriods: b.unpaid, resourceUnits: b.res } };
    }, telemetry, logger: { log() {} }, nowMs: () => 0 });
  return { svc, journal, budget, metrics };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => (driver.ok ? test(name, fn) : skip(name, `no sqlite driver: ${driver.detail}`));

  needsDriver("civil-migration creates the table on an empty base and on the previous version", () => {
    const m = MIGRATIONS.find((x) => x.version === CIVIL_VERSION);
    assert.deepStrictEqual([m && m.name, MIGRATIONS.indexOf(m)], ["civil-structures", CIVIL_VERSION - 1]);
    assert.ok(MIGRATIONS.every((x, i) => x.version === i + 1), "no gaps");
    assert.strictEqual(TABLE_POLICY[S.TABLE_NAME], "WIPE");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-civil-"));
    const open = (file, migrations) => {
      const o = openStore({ filePath: path.join(tmp, file), openDatabase: (f) => new driver.Database(f),
        exclusiveLock: true, busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5,
        randomSeed: () => 1, migrations });
      assert.ok(o.ok, JSON.stringify(o));
      return o;
    };
    const columns = (store) => store.transaction("t", (db) => db.prepare(`PRAGMA table_info(${S.TABLE_NAME})`).all()
      .map((c) => c.name)).value;
    try {
      const fresh = open("fresh.sqlite", MIGRATIONS.slice(0, CIVIL_VERSION));
      assert.strictEqual(fresh.schemaVersion, CIVIL_VERSION);
      assert.strictEqual(columns(fresh.store).length, 18);
      fresh.store.close("test_cleanup");
      const old = open("old.sqlite", MIGRATIONS.slice(0, CIVIL_VERSION - 1));
      assert.deepStrictEqual(columns(old.store), []);
      old.store.close("upgrade");
      const up = open("old.sqlite", MIGRATIONS.slice(0, CIVIL_VERSION));
      assert.deepStrictEqual([up.schemaVersion, up.applied], [CIVIL_VERSION, 1]);
      assert.ok(columns(up.store).includes("owner_faction_id"));
      const dup = up.store.transaction("t", (db) => {
        repo.insert(db, { factionId: F.EMPIRE_A, seq: 1, corporationId: F.CORP_A, systemId: 30000100, band: "highsec",
          role: "industry", family: "raitaru", typeId: 35825, state: "ONLINE", now: F.T0 });
        return repo.insert(db, { factionId: F.EMPIRE_A, seq: 1, corporationId: F.CORP_A, systemId: 30000101,
          band: "highsec", role: "industry", family: "raitaru", typeId: 35825, state: "ONLINE", now: F.T0 });
      });
      assert.strictEqual(dup.reason, "TX_CONSTRAINT", "UNIQUE (owner_faction_id, seq)");
      up.store.close("test_cleanup");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  needsDriver("civil-service bootstrap in batches once, pacing, anchoring to online, caps, budget and restart", () =>
    withStore(driver, (opened) => {
      const clock = createManualClock(F.T0);
      const { svc, journal, budget, metrics } = rig(opened, clock, { settings: { bootstrapMaxPerPass: 2 } });
      assert.strictEqual(svc.getMode(), "ready");
      const p1 = svc.runPass(F.T0);
      assert.deepStrictEqual([p1.bootstrapped, p1.planned], [2, 0]);
      svc.runPass(F.T0);
      const p3 = svc.runPass(F.T0);
      assert.deepStrictEqual([p3.bootstrapped, p3.planned], [2, 0]);
      const boot = rows(opened.store);
      assert.strictEqual(boot.length, 6);
      assert.ok(boot.every((r) => r.state === "ONLINE" && r.v === 1));
      assert.deepStrictEqual([F.EMPIRE_A, F.EMPIRE_B].map((f) => boot.filter((r) => r.f === f)
        .map((r) => r.band).sort()), [["highsec", "highsec", "lowsec"], ["highsec", "highsec", "lowsec"]]);
      assert.strictEqual(new Set(boot.map((r) => r.sys)).size, 6);
      assert.ok(!boot.some((r) => r.sys === F.HUB));
      const again = opened.store.transaction("t", (db) => svc.bootstrapInTx(db, F.EMPIRE_A, F.T0, 16));
      assert.deepStrictEqual([again.value.ok, again.value.duplicate, again.value.inserted], [true, true, 0]);

      assert.strictEqual(svc.runPass(F.T0).planned, 0, "bootstrap rows pace the first plan");
      const at1 = F.T0 + F.HOUR;
      assert.strictEqual(svc.runPass(at1).planned, 2);
      assert.strictEqual(svc.runPass(at1).planned, 0, "same state, no new rows");
      const anchoring = rows(opened.store).filter((r) => r.state === "ANCHORING");
      assert.deepStrictEqual(anchoring.map((r) => r.until), [at1 + 12 * F.HOUR, at1 + 12 * F.HOUR]);

      const restarted = rig(opened, clock, { journal }).svc;
      const r0 = restarted.runPass(at1);
      assert.deepStrictEqual([r0.bootstrapped, r0.planned], [0, 0], "restart: bootstrap duplicate, plan paced");
      assert.strictEqual(rows(opened.store).length, 8);

      const at2 = at1 + 12 * F.HOUR;
      const r1 = restarted.runPass(at2);
      assert.deepStrictEqual([r1.onlined, r1.planned], [2, 2]);
      const stale = opened.store.transaction("t", (db) => repo.transitionOnline(db, anchoring[0].id, anchoring[0].v,
        at2));
      assert.deepStrictEqual(stale.value, { ok: true, changed: false }, "repeated ANCHORING -> ONLINE is a no-op");
      const upkeep = opened.store.transaction("t", (db) => restarted.readForUpkeepInTx(db, F.EMPIRE_A));
      assert.deepStrictEqual([upkeep.value.ok, upkeep.value.online, upkeep.value.anchoring], [true, 4, 1]);

      const one = rig(opened, clock, { journal, settings: { maxBuildsPerPass: 1 } }).svc;
      const at3 = at2 + F.HOUR;
      const r2 = one.runPass(at3);
      assert.deepStrictEqual([r2.bootstrapped, r2.planned], [0, 1]);
      budget.set(F.EMPIRE_A, { unpaid: 1, res: 1000 });
      budget.set(F.EMPIRE_B, { unpaid: 0, res: 10 });
      const r3 = svc.runPass(at3 + F.HOUR);
      assert.deepStrictEqual([r3.planned, r3.skipped], [0, { BUDGET: 2 }]);
      assert.strictEqual(svc.getStatus().counters["skipped.BUDGET"], 2);
      budget.clear();
      const capped = rig(opened, clock, { journal, settings: { maxAnchoringPerFaction: 1 } }).svc;
      const r4 = capped.runPass(at3 + 2 * F.HOUR);
      assert.deepStrictEqual(r4.skipped, { FACTION_CAP: 2 });
      const total = rows(opened.store).length;
      const full = rig(opened, clock, { journal, settings: { maxTotal: total, maxAnchoringPerFaction: 32 } }).svc;
      assert.deepStrictEqual(full.runPass(at3 + 3 * F.HOUR).skipped, { TOTAL_CAP: 2 });
      assert.ok(metrics.length > 0 && metrics.every((n) => n.startsWith("civilStructures.")), metrics.join(","));
      svc.stop();
      assert.deepStrictEqual([svc.getMode(), svc.runPass(at3).reason], ["stopped", "STOPPED"]);
    }));

  needsDriver("civil-upkeep-roles countForUpkeep counts online refineries apart; anchoring and foreign rows "
    + "do not count", () => withStore(driver, (opened) => {
    const rec = (factionId, seq, role, state) => ({ factionId, seq, corporationId: 1000001, systemId: 30000001,
      band: "highsec", role, family: "athanor", typeId: 35835, state, now: F.T0,
      ...(state === S.ANCHORING ? { stateUntilAt: F.T0 + F.HOUR } : {}) });
    const r = opened.store.transaction("t", (db) => {
      for (const x of [rec(F.EMPIRE_A, 1, "refinery", S.ONLINE), rec(F.EMPIRE_A, 2, "refinery", S.ONLINE),
        rec(F.EMPIRE_A, 3, "industry", S.ONLINE), rec(F.EMPIRE_A, 4, "refinery", S.ANCHORING),
        rec(F.EMPIRE_B, 1, "refinery", S.ONLINE)]) {
        const ins = repo.insert(db, x);
        assert.ok(ins.ok, JSON.stringify(ins));
      }
      return repo.countForUpkeep(db, F.EMPIRE_A);
    });
    assert.deepStrictEqual(r.value, { ok: true, online: 3, anchoring: 1, refineries: 2 });
  }));

  needsDriver("civil-start disabled by default; enabled config starts the poller, registers the view, stops", () =>
    withStore(driver, (opened) => {
      const resolved = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
      const base = resolved.config;
      const clock = createManualClock(F.T0);
      const journal = createJournal({ clock, maxPayloadBytes: 4096, maxRows: 500 });
      const registry = F.fakeRegistry();
      const strategy = { registry, getFaction: () => ({ ok: true, record: { upkeepUnpaidPeriods: 0,
        resourceUnits: 1000 } }) };
      const timers = [];
      const deps = (cfg) => ({ config: cfg, clock, persistence: { ok: true, store: opened.store, journal,
        worldSeed: opened.worldSeed }, strategy, graph: { getGraph: () => ({ ok: true, graph: F.fakeGraph() }) },
      views: createViewRegistry(), setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return { cancel() {} };
      }, logger: { log() {} } });
      assert.deepStrictEqual(startCivilStructures(deps(base)), { ok: false, reason: "disabled_by_config" });
      const on = { ...base, civilStructures: { ...base.civilStructures, enabled: true } };
      const offStations = { ...on, stations: { ...base.stations, enabled: false } };
      assert.deepStrictEqual(startCivilStructures(deps(offStations)), { ok: false, reason: "disabled_by_config" });
      const d = deps(on);
      const started = startCivilStructures(d);
      assert.ok(started.ok, JSON.stringify(started));
      const civil = started.civilStructures;
      assert.deepStrictEqual(Object.keys(civil), CIVIL_METHODS);
      assert.deepStrictEqual(Object.keys(createUnavailableCivilStructures("x")), CIVIL_METHODS);
      assert.deepStrictEqual([civil.getMode(), timers.length, timers[0].ms], ["ready", 1, base.civilStructures.planMs]);
      timers[0].fn();
      const data = d.views.getView(S.VIEW_ID).getData();
      assert.deepStrictEqual([data.available, data.total, data.factions.map((x) => x.factionId)],
        [true, base.civilStructures.bootstrapMaxPerPass, [F.EMPIRE_A]]);
      civil.stop();
      assert.strictEqual(civil.getMode(), "stopped");
    }));
};
