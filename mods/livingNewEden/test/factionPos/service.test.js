"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { openStore } = require("../../lib/persistence/store");
const { MIGRATIONS, LATEST_SCHEMA_VERSION } = require("../../lib/persistence/migrations");
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { createJournal } = require("../../lib/persistence/journal");
const { startScheduler } = require("../../lib/scheduler");
const { createTreasuryRepository } = require("../../lib/economy/treasury/treasuryRepository");
const { createTreasuryService } = require("../../lib/economy/treasury/treasuryService");
const F = require("../../lib/adapter/factionPosSeams");
const { startFactionPos, createUnavailableFactionPos, FACADE_METHODS } = require("../../lib/factionPos");
const { createFactionPosRepository } = require("../../lib/factionPos/repo");
const { createFactionPosService } = require("../../lib/factionPos/service");
const { layoutFor, towerTypeFor } = require("../../lib/factionPos/layouts");
const S = require("../../lib/factionPos/schema");
const { TOWER_BUILD_ROWS } = require("../../lib/strategy/reviewRows");
const seamsTest = require("./seams.test");
const { harness: H } = require("../battle/settlement.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const { FACTION, CORP, SYS } = seamsTest;
const COST = 1000;
const SEED_ISK = 5000;
const MOON = 40000001;
const MIGRATION_VERSION = 156;

function seamOf(v) {
  return { deployTower: (spec) => F.deployTowerFrom(v.vendor, spec),
    onlineTower: (id, opts) => F.onlineTowerFrom(v.vendor, id, opts),
    readTower: (id) => F.readTowerFrom(v.vendor, id),
    removeTower: (spec) => F.removeTowerFrom(v.vendor, spec),
    readFuelNeeds: (typeId, systemId) => F.readFuelNeedsFrom(v.vendor, typeId, systemId),
    readAnchors: (systemId, opts) => F.readAnchorsFrom(ANCHOR_VENDOR, systemId, opts) };
}

const SYS2 = 30002101;
const at = (x) => ({ x, y: 0, z: 0 });
const ANCHOR_VENDOR = {
  worldData: {
    getCelestialsForSystem: (id) => (id === SYS2 ? [{ itemID: 40000011, groupID: 8, position: at(3e6), radius: 900 },
      { itemID: 40000010, groupID: 7, position: at(1e6), radius: 5000 }] : []),
    getStargatesForSystem: (id) => (id === SYS2 ? [{ itemID: 50000001, position: at(-4e6), radius: 300,
      destinationSolarSystemID: SYS }] : []),
  },
  structures: {
    peekStructures: () => [{ structureID: 1030000001, solarSystemID: SYS2, position: at(6e6), radius: 2000,
      devFlags: { lneStationId: "st-x" } }, { structureID: 1030000002, solarSystemID: SYS2, position: at(7e6),
      radius: 2000, devFlags: {} }],
  },
};

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const src = seamsTest.srcDir();
  const access = src ? require(path.join(src, "services", "starbase", "starbaseAccessRuntime.js")) : null;
  const needs = (name, fn) => {
    if (!driver.ok) skip(name, `better-sqlite3 unavailable (${driver.detail})`);
    else if (!access) skip(name, "EveJS server/src not found above the mod");
    else test(name, fn);
  };

  function rig(reopen, extra = {}) {
    const opened = reopen();
    const shared = H.sharedOf();
    const clock = shared.clock;
    const cfg = { ...H.CONFIG, factionPos: { ...DEFAULTS.factionPos, enabled: true, buildCostIsk: COST, ...extra } };
    const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
    const sr = startScheduler({ config: cfg, persistence: { ok: true, store: opened.store }, clock, ids: shared.ids,
      nowMs: () => 0 });
    assert.ok(sr.ok, JSON.stringify(sr));
    const tx = (fn) => {
      const r = opened.store.transaction("test", fn);
      assert.ok(r.ok, JSON.stringify(r));
      return r.value;
    };
    const tRepo = createTreasuryRepository({ journal, clock });
    const treasury = createTreasuryService({ store: opened.store, repository: tRepo, clock, hullValues: { version: 1 },
      config: { treasury: { ...DEFAULTS.treasury, enabled: true }, strategy: {} } });
    tx((db) => assert.ok(tRepo.seedInTx(db, { factionId: FACTION, kind: "empire", initialIsk: SEED_ISK,
      at: clock.now() }, `test:seed:${FACTION}`).ok));
    const v = seamsTest.fakeVendor(access.normalizeStarbaseAccessState);
    let liveTreasury = treasury;
    const setTreasury = (t) => {
      liveTreasury = t === null ? treasury : t;
    };
    const timers = [];
    const setTimer = (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return { cancel: () => {
        t.cancelled = true;
      } };
    };
    const started = startFactionPos({ config: cfg, persistence: { ok: true, store: opened.store, journal }, clock,
      scheduler: sr.scheduler, adapter: { factionPosSeams: () => ({ ok: true, seam: seamOf(v) }) },
      getTreasury: () => liveTreasury, setTimer });
    assert.ok(started.ok, JSON.stringify(started));
    const row = (id) => tx((db) => db.prepare(`SELECT state, item_id, end_reason, cost_isk, version
      FROM ${S.TOWERS_TABLE} WHERE id = ?`).get(id)) || null;
    const balance = () => tx((db) => tRepo.getInDb(db, FACTION)).treasury.balanceIsk;
    const build = (ik, anchorId = MOON) => tx((db) => started.factionPos.requestBuildInTx(db, {
      factionId: FACTION, ownerCorpId: CORP, systemId: SYS, anchorKind: "moon", anchorId,
      position: { x: 1e6, y: 0, z: -2e6 }, size: "M", elite: false, at: clock.now() }, ik));
    const payloadOf = (towerId) => JSON.parse(tx((db) => db.prepare("SELECT payload AS p "
      + "FROM world_scheduled_events WHERE idempotency_key = ?").get(S.deployKey(towerId))).p);
    const commit = (r) => {
      const value = tx((db) => r.effect(db));
      r.onCommitted(value);
      return value;
    };
    return { opened, cfg, clock, journal, scheduler: sr.scheduler, tx, v, row, balance, build, payloadOf, commit,
      setTreasury, timers, service: started.service, factionPos: started.factionPos };
  }

  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("FPV1 migration faction-towers: three tables, partial unique anchor index, wiped on world reset", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fpos-"));
    const file = path.join(tmp, "world.sqlite");
    const open = (migrations) => {
      const o = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations });
      assert.ok(o.ok, JSON.stringify(o));
      return o;
    };
    try {
      assert.strictEqual(MIGRATIONS.find((m) => m.version === MIGRATION_VERSION).name, "faction-towers");
      assert.deepStrictEqual([S.TOWERS_TABLE, S.MODULES_TABLE, S.COOLDOWNS_TABLE].map((t) => TABLE_POLICY[t]),
        [ACTION.WIPE, ACTION.WIPE, ACTION.WIPE]);
      open(MIGRATIONS.filter((m) => m.version < MIGRATION_VERSION)).store.close("upgrade");
      const up = open(MIGRATIONS);
      assert.deepStrictEqual([up.schemaVersion, up.applied],
        [LATEST_SCHEMA_VERSION, LATEST_SCHEMA_VERSION - MIGRATION_VERSION + 1]);
      const tx = (fn) => up.store.transaction("test", fn);
      const names = tx((db) => db.prepare("SELECT name FROM sqlite_master WHERE tbl_name IN (?, ?, ?) "
        + "AND name NOT LIKE 'sqlite_%' ORDER BY name").all(S.TOWERS_TABLE, S.MODULES_TABLE, S.COOLDOWNS_TABLE)
        .map((r) => r.name)).value;
      assert.deepStrictEqual(names, [S.COOLDOWNS_TABLE, S.MODULES_TABLE, `${S.MODULES_TABLE}_item`, S.TOWERS_TABLE,
        `${S.TOWERS_TABLE}_anchor`, `${S.TOWERS_TABLE}_faction`, `${S.TOWERS_TABLE}_item`, `${S.TOWERS_TABLE}_system`]);
      const insert = (key, state, itemId) => tx((db) => db.prepare(`INSERT INTO ${S.TOWERS_TABLE}
        (request_key, faction_id, owner_corp_id, system_id, anchor_kind, anchor_id, pos_x, pos_y, pos_z,
         tower_type_id, size, elite, item_id, state, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'moon', ?, 0, 0, 0, ?, 'M', 0, ?, ?, 0, 0)`)
        .run(key, FACTION, CORP, SYS, MOON, towerTypeFor(FACTION), itemId, state));
      assert.strictEqual(insert("a", S.CANCELLED, null).ok, true);
      assert.strictEqual(insert("b", S.PENDING_DEPLOY, null).ok, true);
      assert.strictEqual(insert("c", S.PENDING_DEPLOY, null).ok, false, "one active tower per anchor");
      assert.strictEqual(insert("d", S.ONLINE, null).ok, false, "a standing tower has an item");
      up.store.close("test");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  needs("FPV10 the facade and its stub have every FACADE_METHODS; an unknown tower and a stopped service are refusals, "
    + "never an ended tower", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    assert.deepStrictEqual([env.factionPos, createUnavailableFactionPos("x")].map((f) => Object.keys(f).sort()),
      [[...FACADE_METHODS].sort(), [...FACADE_METHODS].sort()]);
    const { towerId } = env.build("strategy:fpos:facade");
    const ended = (id) => env.tx((db) => env.factionPos.readGuardAnchorEndedInTx(db, id));
    assert.deepStrictEqual([ended(towerId), ended(towerId + 1).reason,
      env.factionPos.closeEndedGuard(towerId, env.clock.now())],
    [{ ok: true, ended: false }, "TOWER_NOT_FOUND", { ok: true, closed: false }]);
    env.factionPos.stop();
    assert.deepStrictEqual([ended(towerId).reason, env.factionPos.closeEndedGuard(towerId, env.clock.now()).reason],
      ["FPOS_OFF", "FPOS_OFF"]);
  }));

  needs("FPV2 restart after the grant but before the ONLINE commit -> the replay keeps the same tower item, "
    + "reconcile moves a dark tower to OFFLINE and a missing one to DESTROYED VANISHED", () => H.withStore(driver,
    async (reopen) => {
    const env = rig(reopen);
    const a = env.build("strategy:fpos:1");
    const again = env.build("strategy:fpos:1");
    assert.deepStrictEqual([a.ok, again.duplicate, again.towerId, env.row(a.towerId).state, env.balance()],
      [true, true, a.towerId, S.PENDING_DEPLOY, SEED_ISK - COST], JSON.stringify([a, again]));
    const ev = { payload: env.payloadOf(a.towerId) };
    assert.deepStrictEqual(ev.payload, { towerId: a.towerId, fuelQty: 10 * 24 * DEFAULTS.factionPos.fuelDays,
      strontiumQty: 100 * DEFAULTS.factionPos.reinforceHours });
    const now = env.clock.now();
    const crashed = env.service.onDeploy(ev, { now });
    const items = env.v.items.size;
    const replay = env.service.onDeploy(ev, { now });
    env.commit(replay);
    const stale = env.service.onDeploy(ev, { now });
    const towers = [...env.v.items.values()].filter((i) => i.groupID === 365);
    const r = env.row(a.towerId);
    assert.deepStrictEqual([crashed.outcome, replay.outcome, stale.outcome, env.v.items.size, towers.length, r.state,
      r.item_id, layoutFor(towerTypeFor(FACTION)).modules.length], ["DEPLOYED", "DEPLOYED_REPLAY", "STALE", items, 1,
      S.ONLINE, towers[0].itemID, 6]);
    const modules = env.tx((db) => db.prepare(`SELECT item_id FROM ${S.MODULES_TABLE} WHERE tower_id = ?
      ORDER BY slot`).all(a.towerId).map((m) => m.item_id));
    assert.ok(modules.every((id) => env.v.items.get(id).spaceState.controlTowerID === r.item_id), "batteries bound");
    assert.deepStrictEqual([modules.length, modules.filter((id) => id !== null).length, new Set(modules).size],
      [6, 6, 6], JSON.stringify(modules));

    const tower = env.v.items.get(r.item_id);
    env.v.items.set(r.item_id, { ...tower, spaceState: { ...tower.spaceState, onlineState: "offline", online: 0 } });
    const dark = env.factionPos.reconcile();
    env.v.items.delete(r.item_id);
    const gone = env.factionPos.reconcile();
    const end = env.row(a.towerId);
    assert.deepStrictEqual([dark.offline, gone.vanished, end.state, end.end_reason, env.service.getStatus().counters
      .vanished], [1, 1, S.DESTROYED, "VANISHED", 1], JSON.stringify([dark, gone]));
    env.factionPos.stop();
  }));

  needs("FPV3 a permanent deploy refusal ends CANCELLED and refunds cost_isk exactly once across two handler runs",
    () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const a = env.build("strategy:fpos:2");
    for (const m of layoutFor(towerTypeFor(FACTION)).modules) {
      if (m.ammoTypeId !== null) env.v.incompatibleCharges.add(m.ammoTypeId);
    }
    const ev = { payload: env.payloadOf(a.towerId) };
    const now = env.clock.now();
    const first = env.service.onDeploy(ev, { now });
    const second = env.service.onDeploy(ev, { now });
    const v1 = env.commit(first);
    const v2 = env.commit(second);
    const r = env.row(a.towerId);
    const refunds = env.tx((db) => (env.journal.findByKey(db, S.refundKey(a.towerId)).found ? 1 : 0));
    assert.deepStrictEqual([first.outcome, second.outcome, v1.cancelled, v1.refunded, v2.skipped, r.state,
      r.end_reason, r.item_id, env.balance(), refunds, env.service.getStatus().counters.refunded, env.v.items.size],
    ["DEPLOY_FAILED", "DEPLOY_FAILED", true, true, true, S.CANCELLED, "DEPLOY_FAILED", null, SEED_ISK, 1, 1, 0]);
    const third = env.service.onDeploy(ev, { now });
    assert.strictEqual(third.outcome, "STALE");
    env.factionPos.stop();
  }));

  needs("FPV5 online refused until the deploy event is quarantined -> reconcile after pendingGraceMs removes the "
    + "granted items and cancels with one refund, held while the treasury is off, the system slot is free again",
  () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const a = env.build("strategy:fpos:5");
    const ev = { payload: env.payloadOf(a.towerId) };
    const now = env.clock.now();
    env.v.refuseOnline.add(env.v.nextId);
    const tries = [1, 2, 3].map(() => env.service.onDeploy(ev, { now }).reason);
    const granted = env.v.items.size;
    env.tx((db) => db.prepare("UPDATE world_scheduled_events SET state = 'QUARANTINED', last_error = ?, "
      + "finished_at = ? WHERE idempotency_key = ?").run(tries[0], now, S.deployKey(a.towerId)));
    const grace = env.cfg.factionPos.pendingGraceMs;
    const early = env.factionPos.reconcile(now);
    env.setTreasury({ creditIncomeInTx: () => ({ ok: false, reason: "TREASURY_OFF" }) });
    const off = env.factionPos.reconcile(now + grace);
    const heldRow = env.row(a.towerId);
    const heldBalance = env.balance();
    env.setTreasury(null);
    const done = env.factionPos.reconcile(now + grace);
    const again = env.factionPos.reconcile(now + grace);
    const r = env.row(a.towerId);
    const counts = env.tx((db) => createFactionPosRepository({ journal: env.journal })
      .countActive(db, { factionId: FACTION, systemId: SYS })).counts;
    const refunds = env.tx((db) => (env.journal.findByKey(db, S.refundKey(a.towerId)).found ? 1 : 0));
    assert.ok(granted > 0, "items granted before the online refusal");
    assert.deepStrictEqual([tries, early.abandoned, off.held, heldRow.state, heldBalance, done.abandoned,
      again.abandoned, r.state, r.end_reason, env.balance(), refunds, counts.system, env.v.items.size,
      env.service.getStatus().counters.refunded],
    [["POS_RUNTIME_SYNC_FAILED", "POS_RUNTIME_SYNC_FAILED", "POS_RUNTIME_SYNC_FAILED"], 0, 1, S.PENDING_DEPLOY,
      SEED_ISK - COST, 1, 0, S.CANCELLED, "DEPLOY_FAILED", SEED_ISK, 1, 0, 0, 1], JSON.stringify([off, done]));
    env.factionPos.stop();
  }));

  needs("FPV6 the abandoned-row scan pages past pending rows whose deploy event is still live", () => H.withStore(driver,
    async (reopen) => {
    const env = rig(reopen, { reviewBatch: 1, maxPerSystem: 2 });
    const live = env.build("strategy:fpos:6a", MOON + 1);
    const lost = env.build("strategy:fpos:6b");
    const now = env.clock.now();
    env.tx((db) => db.prepare("UPDATE world_scheduled_events SET state = 'QUARANTINED', last_error = ?, "
      + "finished_at = ? WHERE idempotency_key = ?").run("POS_RUNTIME_SYNC_FAILED", now, S.deployKey(lost.towerId)));
    const grace = env.cfg.factionPos.pendingGraceMs;
    const passes = [1, 2].map(() => env.factionPos.reconcile(now + grace).abandoned);
    assert.deepStrictEqual([live.ok, lost.ok, passes, env.row(live.towerId).state, env.row(lost.towerId).state],
      [true, true, [0, 1], S.PENDING_DEPLOY, S.CANCELLED]);
    env.factionPos.stop();
  }));

  needs("FPV7 a second tower on a taken anchor is refused before payment and leaves the caller transaction intact; "
    + "a build writes at most the review row allowance", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen, { maxPerSystem: 2 });
    const rows = (db) => Number(db.prepare("SELECT total_changes() AS n").get().n);
    const request = (db, ik) => env.factionPos.requestBuildInTx(db, { factionId: FACTION, ownerCorpId: CORP,
      systemId: SYS, anchorKind: "moon", anchorId: MOON, position: { x: 1e6, y: 0, z: -2e6 }, size: "M",
      elite: false, at: env.clock.now() }, ik);
    const first = env.tx((db) => {
      const before = rows(db);
      const r = request(db, "strategy:fpos:7a");
      const batteries = db.prepare(`SELECT count(*) AS n FROM ${S.MODULES_TABLE}`).get().n;
      return { r, written: rows(db) - before, batteries: Number(batteries) };
    });
    const second = env.tx((db) => {
      db.prepare("CREATE TEMP TABLE IF NOT EXISTS fpos_probe (n INTEGER)").run();
      db.prepare("INSERT INTO fpos_probe (n) VALUES (1)").run();
      return request(db, "strategy:fpos:7b");
    });
    const probe = env.tx((db) => db.prepare("SELECT count(*) AS n FROM fpos_probe").get().n);
    const counts = env.tx((db) => createFactionPosRepository({ journal: env.journal })
      .countActive(db, { factionId: FACTION, systemId: SYS })).counts;
    assert.deepStrictEqual([first.r.ok, second, Number(probe), env.balance(), counts.system],
      [true, { ok: false, reason: "FPOS_LIMIT", detail: "anchor" }, 1, SEED_ISK - COST, 1]);
    assert.ok(first.written <= TOWER_BUILD_ROWS - 1, `build wrote ${first.written} rows`);
    assert.strictEqual(first.batteries, 0);
    env.factionPos.stop();
  }));

  needs("FPV8 reconcile runs again every reconcileIntervalMs after boot; readForReview counts towers, skips anchor "
    + "reads of a full system and lists moons, gates and LNE stations of an open one", () => H.withStore(driver,
    async (reopen) => {
    const env = rig(reopen);
    const a = env.build("strategy:fpos:8");
    const armed = env.timers.filter((t) => !t.cancelled);
    const passes = env.service.getStatus().counters.reconcilePasses;
    armed[0].fn();
    const after = env.service.getStatus().counters.reconcilePasses;
    const review = env.tx((db) => env.factionPos.readForReview(db, FACTION, { systemIds: [SYS, SYS2, SYS] }));
    const open = review.systems[1];
    assert.deepStrictEqual([armed.length, armed[0].ms, after - passes, env.timers.length], [1,
      env.cfg.factionPos.reconcileIntervalMs, 1, 2]);
    assert.deepStrictEqual([review.mode, review.world, review.faction, review.systems.length,
      review.systems[0].live, review.systems[0].anchorsRead, review.systems[0].taken, open.anchorsRead,
      open.anchors.map((x) => [x.kind, x.anchorId, x.toSystemId, x.lneStationId]), review.tower.towerTypeId],
    ["ready", 1, 1, 2, 1, "skipped", [{ anchorKind: "moon", anchorId: MOON }], "ok",
      [["moon", 40000011, null, null], ["gate", 50000001, SYS, null], ["station", 1030000001, null, "st-x"]],
      towerTypeFor(FACTION)]);
    assert.strictEqual(a.ok, true);
    env.factionPos.stop();
    assert.ok(env.timers[env.timers.length - 1].cancelled, "stop cancels the reconcile timer");
  }));

  needs("FPV9 readForReview counts only open systems against maxCandidateSystems; an expired cooldown is open, a "
    + "running one is skipped", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen, { maxCandidateSystems: 1 });
    assert.ok(env.build("strategy:fpos:9").ok);
    const now = env.clock.now();
    const read = () => env.tx((db) => env.factionPos.readForReview(db, FACTION, { systemIds: [SYS, SYS2], at: now }))
      .systems.map((s) => [s.systemId, s.anchorsRead]);
    const cooldown = (untilMs) => env.tx((db) => db.prepare(`INSERT OR REPLACE INTO ${S.COOLDOWNS_TABLE}
      (system_id, faction_id, until_ms) VALUES (?, ?, ?)`).run(SYS2, FACTION, untilMs));
    const free = read();
    cooldown(now - 1);
    const expired = read();
    cooldown(now + 1);
    const running = read();
    assert.deepStrictEqual([free, expired, running], [[[SYS, "skipped"], [SYS2, "ok"]],
      [[SYS, "skipped"], [SYS2, "ok"]], [[SYS, "skipped"], [SYS2, "skipped"]]]);
    env.factionPos.stop();
  }));

  needs("FPV4 factionPos.enabled=false -> no handler, no reconcile, rows stay frozen", () => H.withStore(driver,
    async (reopen) => {
    const env = rig(reopen);
    const a = env.build("strategy:fpos:3");
    const ev = { payload: env.payloadOf(a.towerId) };
    env.commit(env.service.onDeploy(ev, { now: env.clock.now() }));
    env.factionPos.stop();
    const before = env.row(a.towerId);
    const off = { ...env.cfg, factionPos: { ...env.cfg.factionPos, enabled: false } };
    const calls = [];
    const spy = { getStatus: () => ({ state: "ready" }), enqueue: () => ({ ok: true }),
      registerHandler: (...args) => {
        calls.push(args);
        return { ok: true, unregister() {} };
      } };
    const reads = [];
    const seam = new Proxy(seamOf(env.v), { get: (t, k) => (...args) => {
      reads.push(k);
      return t[k](...args);
    } });
    const started = startFactionPos({ config: off, persistence: { ok: true, store: env.opened.store,
      journal: env.journal }, clock: env.clock, scheduler: spy, adapter: { factionPosSeams: () => ({ ok: true, seam }) } });
    const service = createFactionPosService({ store: env.opened.store,
      repository: createFactionPosRepository({ journal: env.journal }), seam, scheduler: spy, config: off,
      clock: env.clock });
    env.v.items.delete(before.item_id);
    const rec = service.reconcile(env.clock.now());
    const dep = service.onDeploy(ev, { now: env.clock.now() });
    assert.deepStrictEqual([started.reason, calls.length, reads.length, rec.reason, dep.ok, env.row(a.towerId)],
      ["disabled_by_config", 0, 0, "FPOS_OFF", false, before]);
  }));
};
