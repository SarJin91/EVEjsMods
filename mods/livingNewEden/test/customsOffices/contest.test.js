"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { upCustomsOfficeState, CUSTOMS_OFFICE_STATE_MIGRATION } = require("../../lib/customsOffices/schema");
const { createCustomsOfficesService } = require("../../lib/customsOffices/service");
const { normalizeCustomsConfig } = require("../../lib/customsOffices/policy");
const { exitAtOf, normalizeContestConfig } = require("../../lib/customsOffices/contest");
const { installCustomsOfficeDamage, checkDamageAnchors, DAMAGE_ANCHORS } =
  require("../../lib/adapter/customsOfficeDamage");
const { seedDbFile } = require("../_support/dbTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(MOD_DIR, "..", "..", "server", "src");

const T0 = 1_700_000_000_000;
const OFFSET = 1_200_000_000_000;
const GROUP = 1025;
const INTERBUS = 1000148;
const SYS_A = 30000001;
const SYS_B = 30000002;
const MIN_MS = 3_600_000;
const JITTER_MS = 600_000;
const REPAIR_MS = 120_000;
const GURISTAS = Object.freeze({ factionId: 500010, corporationId: 1000127, kind: "pirate" });
const ANGELS = Object.freeze({ factionId: 500011, corporationId: 1000124, kind: "pirate" });

const P_LNE = 40000001;
const P_POCO = 40000002;
const P_SKYHOOK = 40000003;
const P_OTHER = 40000004;
const LNE_ID = OFFSET + P_LNE;
const POCO_ID = 9000000001;
const SKYHOOK_ID = 9000000002;
const OTHER_ID = OFFSET + P_OTHER;

const CONTEST = Object.freeze({ enabled: true, reinforceShield: 0.25, reinforceMinMs: MIN_MS,
  reinforceJitterMs: JITTER_MS, repairMs: REPAIR_MS, flushMs: 5000, maxTrackedOffices: 10 });

const clampUnit = (v, fallback) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(1, Number(v))) : fallback);

function fakeOrbitalState() {
  const rows = new Map();
  const defaults = new Map();
  const calls = { apply: 0, destroy: 0 };
  const office = (itemID, planetID, solarSystemID, extra) => ({ itemID, planetID, solarSystemID, groupID: GROUP,
    typeID: 4318, ownerID: INTERBUS, corporationID: INTERBUS, ...extra });
  defaults.set(LNE_ID, office(LNE_ID, P_LNE, SYS_A));
  defaults.set(OTHER_ID, office(OTHER_ID, P_OTHER, SYS_B));
  rows.set(POCO_ID, office(POCO_ID, P_POCO, SYS_A, { typeID: 2233, ownerID: 98000001, corporationID: 98000001 }));
  rows.set(SKYHOOK_ID, office(SKYHOOK_ID, P_SKYHOOK, SYS_A, { groupID: 4736, typeID: 81080 }));
  const ex = {
    GROUP_PLANETARY_CUSTOMS_OFFICES: GROUP,
    DEFAULT_CUSTOMS_OFFICE_ITEM_ID_OFFSET: OFFSET,
    getOrbitalByID: (id) => rows.get(Number(id)) || null,
    resolveOrbitalOrDefaultByID: (id) => rows.get(Number(id)) || defaults.get(Number(id)) || null,
    normalizeOrbitalConditionState: (c) => ({ shieldCharge: clampUnit(c && c.shieldCharge, 1),
      armorDamage: clampUnit(c && c.armorDamage, 0), damage: clampUnit(c && c.damage, 0) }),
    applyRuntimeOrbitalDamage(id, damageResult) {
      calls.apply += 1;
      const rec = rows.get(Number(id)) || defaults.get(Number(id));
      const orbital = { ...rec, conditionState: { ...damageResult.data.afterConditionState } };
      rows.set(Number(id), orbital);
      return { success: true, data: { orbital, destroy: damageResult.data.destroyed === true, preventDestroy: false,
        changed: true } };
    },
    markOrbitalDestroyed(id, nowMs) {
      calls.destroy += 1;
      const rec = rows.get(Number(id)) || defaults.get(Number(id));
      if (!rec) return { success: false, errorMsg: "ORBITAL_NOT_FOUND" };
      const destroyed = { ...rec, destroyedAtMs: nowMs || T0 };
      rows.set(Number(id), destroyed);
      return { success: true, data: destroyed };
    },
  };
  return { ex, rows, calls };
}

const hit = (shieldCharge, destroyed = false) => ({ success: true,
  data: { destroyed, afterConditionState: { shieldCharge, armorDamage: 0, damage: 0 } } });

function openContestStore() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  assert.ok(found.ok, found.reason);
  const driver = resolveSqliteDriver(found.srcDir);
  const state = MIGRATIONS.find((m) => m.name === CUSTOMS_OFFICE_STATE_MIGRATION);
  assert.deepStrictEqual([state && state.version, state && state.up], [138, upCustomsOfficeState]);
  const migrations = MIGRATIONS;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lne-customs-contest-")), "world.sqlite");
  seedDbFile(driver, file, { migrations, seed: 1 });
  return (maxRowsPerTransaction = 500) => {
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations });
    assert.ok(opened.ok, JSON.stringify(opened));
    return opened.store;
  };
}

function makeWorld() {
  const world = { systems: [{ systemId: SYS_A, controllerFactionId: GURISTAS.factionId }] };
  const graph = { getSystem: (id) => (id === SYS_A || id === SYS_B ? { secClass: "nullsec", factionId: 0 } : null) };
  const factions = new Map([GURISTAS, ANGELS].map((f) => [f.factionId,
    { kind: f.kind, ownerCorporationId: f.corporationId }]));
  return { world, graph, factionById: (id) => factions.get(id) || null,
    worldRepository: { listSystems: () => ({ ok: true, systems: world.systems, nextAfterSystemId: null }) } };
}

function makeService(opts) {
  const o = opts || {};
  const env = o.env || makeWorld();
  const vendor = o.vendor || fakeOrbitalState();
  const clock = o.clock || { t: T0 };
  const log = [];
  const installs = [];
  const svc = createCustomsOfficesService({ cfg: normalizeCustomsConfig({ enabled: true }), contestCfg: CONTEST,
    store: o.store, worldRepository: env.worldRepository, graph: env.graph, factionById: env.factionById,
    now: () => clock.t, setTimer: () => ({}), logger: { log: (line) => log.push(line) },
    installOverlay: o.installOverlay,
    installDamage: o.installDamage || ((api) => {
      installs.push(svc.listContestOffices().map((s) => s.officeId));
      return installCustomsOfficeDamage(vendor.ex, api, {});
    }) });
  svc.start();
  return { svc, env, vendor, clock, log, installs };
}

module.exports = ({ test, skip }) => {
  test("COC1 a hit that takes the shield to the threshold reinforces: preventDestroy, shield held at the threshold",
    () => {
      const open = openContestStore();
      const store = open();
      try {
        const { svc, vendor } = makeService({ store });
        assert.strictEqual(svc.rebuild().ok, true);
        const pass = vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.6));
        assert.deepStrictEqual([pass.data.preventDestroy, pass.data.orbital.conditionState.shieldCharge,
          svc.getStatus().contest.tracked], [false, 0.6, 0]);
        const strike = hit(0.1, true);
        const r = vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, strike);
        assert.deepStrictEqual([r.success, r.data.destroy, r.data.preventDestroy], [true, false, true]);
        assert.deepStrictEqual(r.data.orbital.conditionState, { shieldCharge: 0.25, armorDamage: 0, damage: 0 });
        assert.deepStrictEqual(vendor.rows.get(LNE_ID).conditionState,
          { shieldCharge: 0.25, armorDamage: 0, damage: 0 });
        assert.deepStrictEqual(strike, hit(0.1, true));
        assert.strictEqual(vendor.calls.apply, 2);
        const [st] = svc.listContestOffices();
        assert.deepStrictEqual([st.officeId, st.planetId, st.systemId, st.phase, st.ownerCorporationId],
          [LNE_ID, P_LNE, SYS_A, "REINFORCED", GURISTAS.corporationId]);
        assert.strictEqual(st.phaseEndsAt, exitAtOf(LNE_ID, 1, T0, CONTEST));
        assert.ok(st.phaseEndsAt >= T0 + MIN_MS && st.phaseEndsAt <= T0 + MIN_MS + JITTER_MS);
        assert.deepStrictEqual([svc.getStatus().contest.installed, svc.getStatus().contest.pendingWrites], [true, 1]);
        svc.stop();
      } finally {
        store.close("test");
      }
    });

  test("COC2 reinforced office is held without calling the vendor; after the timer hits go to the vendor", () => {
    const open = openContestStore();
    const store = open();
    try {
      const { svc, vendor, clock } = makeService({ store });
      svc.rebuild();
      vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.2));
      const callsAfterReinforce = vendor.calls.apply;
      const held = vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0, true));
      assert.strictEqual(vendor.calls.apply - callsAfterReinforce, 0);
      assert.deepStrictEqual([held.data.destroy, held.data.preventDestroy, held.data.changed,
        held.data.orbital.conditionState.shieldCharge], [false, true, false, 0.25]);
      clock.t = svc.listContestOffices()[0].phaseEndsAt;
      const open2 = vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0, true));
      assert.strictEqual(vendor.calls.apply - callsAfterReinforce, 1);
      assert.deepStrictEqual([open2.data.destroy, open2.data.preventDestroy], [true, false]);
      assert.deepStrictEqual([svc.listContestOffices()[0].phase, svc.listContestOffices()[0].lastDamageAt],
        ["VULNERABLE", clock.t]);
      clock.t += REPAIR_MS;
      assert.strictEqual(svc.contestPass().ok, true);
      assert.deepStrictEqual([svc.listContestOffices().length, svc.getStatus().contest.pendingWrites], [0, 0]);
      svc.stop();
    } finally {
      store.close("test");
    }
  });

  test("COC3 destroyed LNE office becomes LOST; player office, skyhook and plain InterBus office are untouched", () => {
    const open = openContestStore();
    const store = open();
    try {
      const { svc, vendor } = makeService({ store });
      svc.rebuild();
      for (const id of [POCO_ID, SKYHOOK_ID, OTHER_ID]) {
        const r = vendor.ex.applyRuntimeOrbitalDamage(id, hit(0.1, true));
        assert.deepStrictEqual([r.data.destroy, r.data.preventDestroy], [true, false], String(id));
        assert.strictEqual(vendor.ex.markOrbitalDestroyed(id, T0).success, true);
      }
      assert.deepStrictEqual([svc.listContestOffices().length, vendor.calls.destroy], [0, 3]);
      const r = vendor.ex.markOrbitalDestroyed(LNE_ID, T0);
      assert.strictEqual(r.success, true);
      const [st] = svc.listContestOffices();
      assert.deepStrictEqual([st.officeId, st.phase, svc.getStatus().contest.tracked], [LNE_ID, "LOST", 0]);
      const after = vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.1, true));
      assert.deepStrictEqual([after.data.preventDestroy, svc.listContestOffices()[0].phase], [false, "LOST"]);
      svc.stop();
    } finally {
      store.close("test");
    }
  });

  test("COC4 restart: rows load before the wrap is installed; an entry of a former owner is removed by the sweep",
    () => {
      const open = openContestStore();
      let store = open();
      const env = makeWorld();
      const clock = { t: T0 };
      try {
        const first = makeService({ store, env, clock });
        first.svc.rebuild();
        first.vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.2));
        const before = first.svc.listContestOffices();
        first.svc.stop();
        store.close("test");

        store = open();
        const second = makeService({ store, env, clock });
        assert.deepStrictEqual(second.installs, [[LNE_ID]]);
        assert.deepStrictEqual(second.svc.listContestOffices(), before);
        env.world.systems = [{ systemId: SYS_A, controllerFactionId: ANGELS.factionId }];
        second.svc.rebuild();
        assert.strictEqual(second.svc.contestPass().ok, true);
        assert.deepStrictEqual([second.svc.listContestOffices().length, second.svc.getStatus().contest.pendingWrites],
          [0, 0]);
        const r = second.vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.9));
        assert.strictEqual(r.data.preventDestroy, false);
        second.svc.stop();
        store.close("test");

        store = open();
        const third = makeService({ store, env, clock });
        assert.deepStrictEqual(third.installs, [[]]);
        third.svc.stop();

        const failing = makeService({ store: { transaction: () => ({ ok: false, reason: "TX_FAILED" }) } });
        assert.deepStrictEqual([failing.installs.length, failing.svc.getStatus().contest.reason],
          [0, "LOAD_FAILED: TX_FAILED"]);
        assert.ok(failing.log.some((line) => line.includes("contest load failed")));
        const plain = failing.vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.1, true));
        assert.strictEqual(plain.data.preventDestroy, false);
      } finally {
        store.close("test");
      }
    });

  test("COC6 before the first rebuild a loaded office keeps its stored owner: held, then LOST on destroy", () => {
    const open = openContestStore();
    let store = open();
    const env = makeWorld();
    const clock = { t: T0 };
    try {
      const first = makeService({ store, env, clock });
      first.svc.rebuild();
      first.vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.2));
      first.svc.stop();
      store.close("test");

      store = open();
      const second = makeService({ store, env, clock });
      assert.strictEqual(second.svc.getStatus().lastRebuildAt, null);
      const held = second.vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0, true));
      assert.deepStrictEqual([second.vendor.calls.apply, held.data.destroy, held.data.preventDestroy], [0, false, true]);
      assert.strictEqual(second.vendor.ex.markOrbitalDestroyed(LNE_ID, T0).success, true);
      const [st] = second.svc.listContestOffices();
      assert.deepStrictEqual([st.phase, st.ownerCorporationId], ["LOST", GURISTAS.corporationId]);
      const plain = second.vendor.ex.applyRuntimeOrbitalDamage(OTHER_ID, hit(0.1, true));
      assert.strictEqual(plain.data.preventDestroy, false);
      second.svc.stop();
    } finally {
      store.close("test");
    }
  });

  test("COC7 stop writes the whole contest queue in batches of maxRowsPerTransaction", () => {
    const open = openContestStore();
    let store = open(1);
    const env = makeWorld();
    env.world.systems = [{ systemId: SYS_A, controllerFactionId: GURISTAS.factionId },
      { systemId: SYS_B, controllerFactionId: ANGELS.factionId }];
    const clock = { t: T0 };
    try {
      const first = makeService({ store, env, clock });
      first.svc.rebuild();
      for (const id of [LNE_ID, OTHER_ID]) {
        assert.strictEqual(first.vendor.ex.applyRuntimeOrbitalDamage(id, hit(0.2)).data.preventDestroy, true);
      }
      assert.strictEqual(first.svc.getStatus().contest.pendingWrites, 2);
      first.svc.stop();
      assert.strictEqual(first.svc.getStatus().contest.pendingWrites, 0);
      store.close("test");

      store = open();
      const second = makeService({ store, env, clock });
      assert.deepStrictEqual(second.installs, [[LNE_ID, OTHER_ID]]);
      second.svc.stop();
    } finally {
      store.close("test");
    }
  });

  test("COC5 vendor anchors: each present once; one drifted anchor gives DRIFT and the owner overlay stays", () => {
    const texts = new Map();
    for (const a of DAMAGE_ANCHORS) texts.set(a.file, `${texts.get(a.file) || ""}\r\n${a.text}\r\n`);
    assert.deepStrictEqual(checkDamageAnchors((file) => texts.get(file)), { ok: true });
    const drifted = new Map(texts);
    const victim = DAMAGE_ANCHORS[2];
    drifted.set(victim.file, drifted.get(victim.file).replace(victim.text, victim.text.replace("(", " (")));
    const drift = checkDamageAnchors((file) => drifted.get(file));
    assert.deepStrictEqual([drift.ok, drift.reason], [false, "DRIFT"]);
    assert.ok(drift.detail.includes(victim.file));

    const { svc, vendor } = makeService({ store: { transaction: (_n, fn) => ({ ok: true, value: fn({
      inTransaction: true, prepare: () => ({ all: () => [] }) }) }) },
    installOverlay: () => ({ ok: true, uninstall() {} }), installDamage: () => drift });
    const st = svc.getStatus();
    assert.deepStrictEqual([st.overlayInstalled, st.contest.installed, st.contest.reason], [true, false, "DRIFT"]);
    assert.strictEqual(vendor.ex.applyRuntimeOrbitalDamage(LNE_ID, hit(0.1)).data.preventDestroy, false);
    assert.strictEqual(normalizeContestConfig({}).enabled, false);
    svc.stop();

    if (!fs.existsSync(SERVER_SRC)) return skip("COC5 customs damage vendor facts", "server/src not found");
    const real = checkDamageAnchors((file) => fs.readFileSync(path.join(SERVER_SRC, file), "utf8"));
    assert.deepStrictEqual(real, { ok: true });
    return undefined;
  });
};
