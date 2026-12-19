"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../_support/configCache");
const structures = require("../../lib/adapter/structures");
const { createManualClock } = require("../../lib/util/clock");
const repo = require("../../lib/stations/civil/repository");
const S = require("../../lib/stations/civil/schema");
const { createCivilProjectionSource, LOST_NATIVE } = require("../../lib/stations/structures/civilSource");
const { startCivilProjection, projectionSettingsOf } =
  require("../../lib/stations/structures/civilProjection");
const { loadDriver, withStore } = require("../notices/storeHelper");
const { fakeVendor } = require("./civilStructuresSeam.test");
const { desiredStructure } = require("../../lib/stations/structures/projection");
const { DEFAULT_STATES, DEFAULT_UPKEEP } = require("../_support/fakeStructureSeam");

const STATES = Object.freeze({ states: DEFAULT_STATES, upkeep: DEFAULT_UPKEEP });

const MOD_DIR = path.resolve(__dirname, "..", "..");
const FULL_RECONCILE_MS = 600000;
const T0 = 1760000000000;
const HUB = 30000142;
const PLAYER_SYSTEM = 30000201;
const EMPIRE = 500001;
const PIRATE = 500011;
const CORP = 1000035;
const TYPE = 35832;

function seedRows(store) {
  const plan = [
    ["highsec-old", EMPIRE, 1, 30000101, "highsec", "ONLINE", 5],
    ["lowsec-player", EMPIRE, 2, PLAYER_SYSTEM, "lowsec", "ONLINE", 1],
    ["nullsec-pirate", PIRATE, 1, 30000501, "nullsec", "ONLINE", 0],
    ["highsec-anchoring", EMPIRE, 3, 30000102, "highsec", "ANCHORING", 3],
    ["hub", EMPIRE, 4, HUB, "highsec", "ONLINE", 0],
    ["projected", EMPIRE, 5, 30000202, "lowsec", "ONLINE", 9],
    ["destroyed-projected", EMPIRE, 6, 30000103, "highsec", "ONLINE", 2],
    ["destroyed-virtual", EMPIRE, 7, 30000104, "highsec", "ONLINE", 2],
  ];
  const ids = {};
  const tx = store.transaction("seed", (db) => {
    for (const [label, factionId, seq, systemId, band, state, at] of plan) {
      const r = repo.insert(db, { factionId, seq, corporationId: CORP, systemId, band, role: "citadel",
        family: "astrahus", typeId: TYPE, state, stateUntilAt: state === "ANCHORING" ? T0 + 1e9 : null, now: T0 + at });
      assert.ok(r.ok, JSON.stringify(r));
      ids[label] = r.civilId;
    }
    const set = db.prepare(`UPDATE ${S.TABLE_NAME} SET evejs_item_id = ?, state = ? WHERE civil_id = ?`);
    set.run(9001, "ONLINE", ids.projected);
    set.run(9002, "DESTROYED", ids["destroyed-projected"]);
    db.prepare(`UPDATE ${S.TABLE_NAME} SET state = 'DESTROYED' WHERE civil_id = ?`).run(ids["destroyed-virtual"]);
    return ids;
  });
  assert.ok(tx.ok, JSON.stringify(tx));
  return tx.value;
}

function readRow(store, civilId) {
  const r = store.transaction("t", (db) => db.prepare(`SELECT state, lost_reason, evejs_item_id, version, updated_at `
    + `FROM ${S.TABLE_NAME} WHERE civil_id = ?`).get(civilId));
  assert.ok(r.ok, JSON.stringify(r));
  const v = r.value;
  return { state: v.state, lost: v.lost_reason, item: v.evejs_item_id === null ? null : Number(v.evejs_item_id),
    version: Number(v.version), updatedAt: Number(v.updated_at) };
}

function sourceOf(store, over = {}) {
  return createCivilProjectionSource({ store, settings: { maxProjected: 4, excludeSystemIds: new Set([HUB]),
    dockingEmpire: "public", dockingPirate: "none", ...(over.settings || {}) },
  getPlayerSystemIds: over.getPlayerSystemIds || (() => [PLAYER_SYSTEM]) });
}

function listed(store, source) {
  const r = store.transaction("t", (db) => source.listLiveStations(db));
  assert.ok(r.ok && r.value.ok, JSON.stringify(r));
  return r.value.records;
}

function baseConfig(projection) {
  const base = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
  return { ...base, civilStructures: { ...base.civilStructures, enabled: true,
    projection: { ...base.civilStructures.projection, ...projection } } };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => (driver.ok ? test(name, fn) : skip(name, `no sqlite driver: ${driver.detail}`));

  needsDriver("civil-projection-source order player system then band then age, limit kept, projected rows always "
    + "listed, destroyed projected rows listed, hub never", () => withStore(driver, (opened) => {
    const store = opened.store;
    const ids = seedRows(store);
    const order = (records) => records.map((r) => Object.keys(ids).find((k) => ids[k] === r.stationId));

    const first = listed(store, sourceOf(store));
    assert.deepStrictEqual(order(first), ["projected", "destroyed-projected", "lowsec-player", "highsec-anchoring",
      "highsec-old"]);
    assert.ok(first.every((r) => r.kind === "upwell" && r.position === null));
    assert.strictEqual(first.filter((r) => r.state !== "DESTROYED").length, 4, "maxProjected 4");
    assert.deepStrictEqual(first.find((r) => r.stationId === ids.projected).evejsItemId, 9001);
    assert.strictEqual(first.find((r) => r.stationId === ids["highsec-old"]).docking, "public");

    const noPlayers = listed(store, sourceOf(store, { getPlayerSystemIds: () => [] }));
    assert.deepStrictEqual(order(noPlayers), ["projected", "destroyed-projected", "highsec-anchoring", "highsec-old",
      "lowsec-player"]);
    const wide = listed(store, sourceOf(store, { settings: { maxProjected: 20 }, getPlayerSystemIds: () => {
      throw new Error("presence down");
    } }));
    assert.deepStrictEqual(order(wide), ["projected", "destroyed-projected", "highsec-anchoring", "highsec-old",
      "lowsec-player", "nullsec-pirate"], "hub and destroyed rows without an item never listed");
    assert.strictEqual(wide.find((r) => r.stationId === ids["nullsec-pirate"]).docking, "none");
    const dockingIn = (label) => desiredStructure(wide.find((r) => r.stationId === ids[label]), T0,
      { dockingAccess: "corp" }, STATES).docking;
    assert.deepStrictEqual([dockingIn("nullsec-pirate"), dockingIn("highsec-old")], ["none", "public"],
      "the record docking wins over the service docking");
    assert.strictEqual(desiredStructure({ ...wide[0], docking: undefined }, T0, { dockingAccess: "corp" }, STATES)
      .docking, "corp");
    assert.deepStrictEqual(order(listed(store, sourceOf(store, { settings: { maxProjected: 1 } }))),
      ["projected", "destroyed-projected"]);
    assert.deepStrictEqual(order(listed(store, sourceOf(store, { settings: { maxProjected: 0 } }))), ["projected"],
      "a projected structure stays above the limit");

    const source = sourceOf(store);
    const rec = (stationId, evejsItemId) => store.transaction("t", (db) => source.recordProjection(db,
      { stationId, evejsItemId, position: { x: 1, y: 2, z: 3 }, key: "k", at: T0 + 100 })).value;
    assert.deepStrictEqual(rec(ids["highsec-old"], 9100), { ok: true });
    assert.deepStrictEqual(readRow(store, ids["highsec-old"]).item, 9100);
    assert.deepStrictEqual(rec(ids["highsec-old"], 9100), { ok: true, duplicate: true });
    assert.deepStrictEqual(rec(ids["lowsec-player"], 9100), { ok: false, reason: "ITEM_TAKEN" });
    assert.deepStrictEqual(rec(ids["destroyed-virtual"], 9200), { ok: false, reason: "DESTROYED" });
    assert.deepStrictEqual(rec("cv:1:999", 9300), { ok: false, reason: "ROW_NOT_FOUND" });
    const got = store.transaction("t", (db) => source.getStation(db, ids.hub)).value;
    assert.deepStrictEqual([got.ok, got.record.systemId], [true, HUB]);
  }));

  needsDriver("civil-projection-native-loss a foreign destroyed projected structure becomes DESTROYED LOST_NATIVE "
    + "once, with the version condition, and is not recreated", () => withStore(driver, (opened) => {
    const store = opened.store;
    const ids = seedRows(store);
    assert.ok(S.LOST_REASONS.includes(LOST_NATIVE));
    const f = fakeVendor();
    const seam = structures.createStructureSeam({ requireGame: f.requireGame });
    const clock = createManualClock(T0 + 1000);
    const adapter = { getStructureSeam: () => seam };
    const persistence = { ok: true, store, worldSeed: opened.worldSeed };
    const logs = [];
    const metrics = [];
    const started = startCivilProjection({ config: baseConfig({ enabled: true, maxProjected: 2 }), persistence,
      clock, adapter, logger: { log: (l) => logs.push(l) }, nowMs: () => 0, setTimer: () => ({ unref() {} }),
      telemetry: { count: (n) => metrics.push(n), observe() {}, gauge() {} },
      getPresence: () => ({ observedSystems: () => [PLAYER_SYSTEM] }) });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    const cp = started.civilProjection;
    try {
      cp.runPass();
      const created = structures.listCivilTaggedStructuresFrom(f.vendor).rows;
      assert.deepStrictEqual(created.map((r) => r.tag.civilId).sort(), [ids["lowsec-player"], ids.projected].sort(),
        "a recorded structure missing in the vendor is recreated; one free slot goes to the player system");
      const target = created.find((r) => r.tag.civilId === ids["lowsec-player"]).structureId;
      assert.strictEqual(readRow(store, ids["lowsec-player"]).item, target);
      assert.ok(logs.some((l) => l.startsWith("civilStructures.projection: running mode=project")), logs.join("\n"));

      f.destroyForeign(target, T0 + 1500);
      const before = readRow(store, ids["lowsec-player"]);
      clock.advance(FULL_RECONCILE_MS);
      cp.runPass();
      const after = readRow(store, ids["lowsec-player"]);
      assert.deepStrictEqual([after.state, after.lost, after.item, after.version],
        ["DESTROYED", LOST_NATIVE, target, before.version + 1]);
      assert.strictEqual(cp.getStatus().counters.nativeDestroyed, 1);
      assert.ok(metrics.includes("civilStructures.projection.nativeDestroyed"));

      clock.advance(FULL_RECONCILE_MS);
      cp.runPass();
      assert.deepStrictEqual(readRow(store, ids["lowsec-player"]), after, "second pass changes nothing");
      const createsAfter = f.calls.create;
      assert.strictEqual(structures.listCivilTaggedStructuresFrom(f.vendor).rows
        .filter((r) => r.tag.civilId === ids["lowsec-player"] && r.destroyedAt === null).length, 0, "not recreated");

      const source = sourceOf(store);
      assert.deepStrictEqual(source.applyNativeDestruction({ stationId: ids["lowsec-player"], structureId: target,
        destroyedAt: T0 + 1500, at: T0 + 9999 }), { ok: true, outcome: "DUPLICATE" });
      assert.deepStrictEqual(source.applyNativeDestruction({ stationId: ids.projected, structureId: 1,
        destroyedAt: T0, at: T0 + 9999 }), { ok: true, outcome: "STALE_DESTRUCTION" });
      assert.strictEqual(readRow(store, ids.projected).state, "ONLINE");
      assert.deepStrictEqual(readRow(store, ids["lowsec-player"]), after);
      assert.strictEqual(f.calls.create, createsAfter);
    } finally {
      cp.stop();
    }
  }));

  test("civil-projection-start flag off or civil model off -> zero seam calls; settings defaults and ranges; "
    + "tick warning above 150 structures", () => {
    let seamCalls = 0;
    const adapter = { getStructureSeam() {
      seamCalls += 1;
      return null;
    } };
    const base = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
    assert.deepStrictEqual(startCivilProjection({ config: base, adapter }), { ok: false, reason: "disabled_by_config" });
    assert.deepStrictEqual(startCivilProjection({ config: baseConfig({ enabled: false }), adapter }),
      { ok: false, reason: "disabled_by_config" });
    assert.deepStrictEqual(startCivilProjection({ config: { ...base, civilStructures: { ...base.civilStructures,
      enabled: false, projection: { enabled: true } } }, adapter }), { ok: false, reason: "disabled_by_config" });
    assert.strictEqual(seamCalls, 0);

    const d = projectionSettingsOf(base);
    assert.deepStrictEqual(d.settings, { enabled: false, quantumCore: true, mode: "project", maxProjected: 48,
      passMs: 30000, fullReconcileMs: 600000, maxWritesPerPass: 2, placementChecksPerPass: 2, placementAttempts: 8,
      placementClearanceM: 2500000, dockingEmpire: "public", dockingPirate: "none" });
    for (const [key, bad] of [["maxProjected", 1001], ["passMs", 4999], ["mode", "off"], ["dockingPirate", "x"]]) {
      assert.strictEqual(projectionSettingsOf(baseConfig({ [key]: bad })).detail, `civilStructures.projection.${key}`);
    }

    const f = fakeVendor();
    const seam = structures.createStructureSeam({ requireGame: f.requireGame });
    const logs = [];
    const cfg = baseConfig({ enabled: true, maxProjected: 120 });
    const fakeStore = { transaction: () => ({ ok: false, reason: "TEST" }) };
    const r = startCivilProjection({ config: { ...cfg, structures: { ...cfg.structures, maxProjected: 64 } },
      persistence: { ok: true, store: fakeStore, worldSeed: 7 }, clock: createManualClock(T0),
      adapter: { getStructureSeam: () => seam }, logger: { log: (l) => logs.push(l) },
      setTimer: () => ({ unref() {} }), nowMs: () => 0 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    r.civilProjection.stop();
    assert.ok(logs.some((l) => l.includes("vendor structure tick grows linearly; measure first")), logs.join("\n"));

    const warningsOf = (env) => (config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_CIVIL_STRUCTURES_ENABLED: "1",
      EVEJS_LNE_CIVIL_STRUCTURES_PROJECTION_ENABLED: "1", ...env } }).warnings || [])
      .filter((w) => w.startsWith("civilStructures.projection"));
    assert.deepStrictEqual(warningsOf({}), [], "48 + 64 stays under 150");
    assert.deepStrictEqual(warningsOf({ EVEJS_LNE_CIVIL_STRUCTURES_PROJECTION_MAX_PROJECTED: "90" }).length, 1);
    assert.ok(warningsOf({ EVEJS_LNE_CIVIL_STRUCTURES_ENABLED: "0" })[0].includes("without civilStructures.enabled"));
  });
};
