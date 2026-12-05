"use strict";

const assert = require("node:assert");

const structures = require("../../lib/adapter/structures");
const { createManualClock } = require("../../lib/util/clock");
const { createStructuresService } = require("../../lib/stations/structures/structuresService");
const { createCivilSeamView } = require("../../lib/stations/structures/civilProjection");
const { fakeVendor } = require("./civilStructuresSeam.test");

const T0 = 1760000000000;
const WORLD = 42;
const FULL_MS = 600000;
const DB = Object.freeze({ prepare() {} });
const STORE = Object.freeze({ transaction: (_name, fn) => ({ ok: true, value: fn(DB) }) });
const SETTINGS = Object.freeze({ passMs: 30000, fullReconcileMs: FULL_MS, maxWritesPerPass: 4, maxProjected: 8,
  placementAttempts: 4, placementChecksPerPass: 4, placementClearanceM: 2500000, dockingAccess: "public",
  quantumCore: false });

function memRepo(records, tracksPosition) {
  const map = new Map(records.map((r) => [r.stationId, { ...r }]));
  const writes = [];
  return {
    map,
    writes,
    listLiveStations: () => ({ ok: true, records: [...map.values()].map((r) => Object.freeze({ ...r })),
      truncated: false }),
    getStation: (_db, id) => ({ ok: true, record: map.has(id) ? Object.freeze({ ...map.get(id) }) : null }),
    recordProjection(_db, p) {
      const r = map.get(p.stationId);
      if (!r) return { ok: false, reason: "ROW_NOT_FOUND" };
      writes.push(p.stationId);
      r.evejsItemId = p.evejsItemId;
      if (tracksPosition) r.position = { ...p.position };
      return { ok: true };
    },
  };
}

const record = (stationId, systemId) => ({ stationId, kind: "upwell", typeId: 35832, systemId,
  ownerCorporationId: 1000035, state: "ONLINE", stateUntilAt: null, name: null, evejsItemId: null, position: null });

function metricsSink() {
  const names = new Set();
  return { names, count: (n) => names.add(n), observe: (n) => names.add(n), gauge: (n) => names.add(n) };
}

module.exports = ({ test }) => {
  test("structures-two-instances station and civil projections share one vendor table, full reconcile on both, "
    + "zero mutual removes, separate metric prefixes", () => {
    const f = fakeVendor();
    const seam = structures.createStructureSeam({ requireGame: f.requireGame });
    const states = seam.readStructureStates();
    assert.strictEqual(states.ok, true, JSON.stringify(states));
    const clock = createManualClock(T0);
    const stationRepo = memRepo([record("st-1", 30000101)], true);
    const civilRepo = memRepo([record("cv:500001:1", 30000102), record("cv:500003:1", 30000103)], false);
    const stationMetrics = metricsSink();
    const civilMetrics = metricsSink();
    const stationSvc = createStructuresService({ seam, states, store: STORE, clock, worldSeed: WORLD,
      settings: SETTINGS, mode: "project", telemetry: stationMetrics, nowMs: () => 0,
      getStations: () => ({ getMode: () => "ready", repository: stationRepo }) });
    const civilSvc = createStructuresService({ seam: createCivilSeamView(seam), states, store: STORE, clock,
      worldSeed: WORLD, settings: { ...SETTINGS, nativeDestructionEnabled: true }, mode: "project",
      telemetry: civilMetrics, nowMs: () => 0, metricPrefix: "civilStructures.projection",
      logTag: "civilStructures.projection", tracksPosition: false, gaugeProjected: true,
      getStations: () => ({ getMode: () => "ready", repository: civilRepo }) });

    stationSvc.runPass();
    civilSvc.runPass();
    assert.strictEqual(f.calls.create, 3);
    assert.strictEqual(structures.listTaggedStructuresFrom(f.vendor).rows.length, 1);
    assert.strictEqual(structures.listCivilTaggedStructuresFrom(f.vendor).rows.length, 2);

    for (let round = 0; round < 3; round += 1) {
      clock.advance(FULL_MS);
      stationSvc.runPass();
      civilSvc.runPass();
      clock.advance(FULL_MS);
      civilSvc.runPass();
      stationSvc.runPass();
    }
    assert.deepStrictEqual([f.calls.create, f.calls.remove, f.calls.destroy], [3, 0, 0]);
    const s = stationSvc.getStatus();
    const c = civilSvc.getStatus();
    assert.deepStrictEqual([s.counters.removed, s.counters.destroyed, c.counters.removed, c.counters.destroyed],
      [0, 0, 0, 0]);
    assert.deepStrictEqual([s.projected, c.projected], [1, 2]);
    assert.ok(s.lastFullAt >= T0 + 5 * FULL_MS && c.lastFullAt >= T0 + 5 * FULL_MS, "both ran full reconciles");
    assert.strictEqual(c.counters.adopted, 0, "civil rows without a stored position are not re-adopted");
    assert.deepStrictEqual(civilRepo.writes.sort(), ["cv:500001:1", "cv:500003:1"]);

    assert.ok(stationMetrics.names.has("structures.created"));
    assert.ok(stationMetrics.names.has("structures.passMs"));
    assert.ok(![...stationMetrics.names].some((n) => !n.startsWith("structures.")));
    assert.ok(!stationMetrics.names.has("structures.projected"), "the station instance has no new gauge");
    assert.ok(civilMetrics.names.has("civilStructures.projection.created"));
    assert.ok(civilMetrics.names.has("civilStructures.projection.passMs"));
    assert.ok(civilMetrics.names.has("civilStructures.projection.projected"));
    assert.ok(![...civilMetrics.names].some((n) => !n.startsWith("civilStructures.projection.")));

    civilRepo.map.delete("cv:500003:1");
    clock.advance(FULL_MS);
    civilSvc.runPass();
    stationSvc.runPass();
    assert.deepStrictEqual([f.calls.remove, structures.listTaggedStructuresFrom(f.vendor).rows.length,
      structures.listCivilTaggedStructuresFrom(f.vendor).rows.length], [1, 1, 1], "only the civil orphan is removed");
  });
};
