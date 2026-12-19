"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { createAdapter } = require("../../lib/adapter/index");
const { STATE_MODULE, STORE_MODULE, TABLE, registerStationTypes } = require("../../lib/adapter/structureTypes");
const { STATION_TYPE_IDS } = require("../../lib/stations/types");
const { createRuntime } = require("../../lib/runtime");
const { loadConfig } = require("../../config");
const { cfg } = require("../helpers");

const SRC = path.resolve("/srv/server/src");
const ASTRAHUS = Object.freeze({ typeID: 35832, structureFamily: "citadel", structureSize: "STRUCTURE_SIZE_MEDIUM",
  allowedServices: [1, 2, 3, 4, 5, 8, 9], defaultQuantumCoreTypeID: 56201, name: "Astrahus" });
const SIZES = Object.freeze({ 341700: "STRUCTURE_SIZE_MEDIUM", 341702: "STRUCTURE_SIZE_LARGE",
  341704: "STRUCTURE_SIZE_EXTRA_LARGE" });

function createWorld({ rows = [], mayMutate = true, seed = true } = {}) {
  const tables = { [TABLE]: { _meta: { seedVersion: 1 }, structureTypes: rows.map((row) => ({ ...row })) } };
  const calls = { writes: [], clears: 0, seeds: 0, getTypes: 0 };
  const store = {
    read: (table) => (tables[table] ? { success: true, errorMsg: null, data: tables[table] }
      : { success: false, errorMsg: "TABLE_NOT_FOUND", data: null }),
    write: (table, pth, data) => {
      if (!mayMutate) throw new Error("GAMESTORE_PROCESS_OWNERSHIP_VIOLATION");
      calls.writes.push({ table, pth, rows: data.structureTypes.map((row) => row.typeID) });
      tables[table] = data;
      return { success: true, errorMsg: null };
    },
    mayMutateTable: () => mayMutate,
  };
  let typeCache = null;
  const normalize = (entry) => ({ ...entry, structureFamily: entry.structureFamily || "citadel",
    structureSize: entry.structureSize || "STRUCTURE_SIZE_UNDEFINED" });
  const ensure = () => {
    if (typeCache) return typeCache;
    let list = tables[TABLE].structureTypes.map(normalize);
    if (list.length === 0 && seed) {
      calls.seeds += 1;
      list = [normalize(ASTRAHUS)];
      if (mayMutate) store.write(TABLE, "/", { _meta: { seedVersion: 1 }, structureTypes: list });
    }
    typeCache = new Map(list.map((row) => [row.typeID, row]));
    return typeCache;
  };
  const state = {
    getStructureTypes: () => {
      calls.getTypes += 1;
      return [...ensure().values()];
    },
    getStructureTypeByID: (typeID) => ensure().get(Number(typeID)) || null,
    clearStructureCaches: () => {
      calls.clears += 1;
      typeCache = null;
    },
  };
  const adapter = createAdapter({ moduleApi: { _cache: {
    [path.join(SRC, `${STATE_MODULE}.js`)]: { exports: state },
    [path.join(SRC, `${STORE_MODULE}.js`)]: { exports: store },
  } } });
  adapter.setServerSrc(SRC);
  adapter.markBooted();
  return { tables, calls, state, adapter };
}

function rowsOf(world) {
  return world.tables[TABLE].structureTypes;
}

function startRuntime(world, settings) {
  const lines = [];
  const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", ...settings }),
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } });
  runtime.start({
    runProbe: () => ({ passed: true, problems: [], pillars: { core: "ok", industrySpeed: "ok", stations: "ok" } }),
    moduleCount: 5,
    requireGame: world.adapter.requireGame,
    pillarState: () => "ok",
  });
  return { runtime, lines: lines.filter((line) => line.startsWith("stations")) };
}

module.exports = ({ test }) => {
  test("station types added after the evejs seed of a fresh world", () => {
    const world = createWorld();
    const result = registerStationTypes(world.adapter);
    assert.deepEqual(result, { ok: true, action: "added", typeIds: STATION_TYPE_IDS, added: 3, updated: 0 });
    assert.equal(world.calls.seeds, 1);
    assert.deepEqual(world.calls.writes.map((w) => w.rows), [[35832], [35832, 341700, 341702, 341704]]);
    const rows = rowsOf(world);
    assert.equal(rows.length, 4);
    assert.deepEqual(rows[0], { ...ASTRAHUS, allowedServices: [...ASTRAHUS.allowedServices] });
    assert.deepEqual(rows[1], { typeID: 341700, structureFamily: "citadel", structureSize: "STRUCTURE_SIZE_MEDIUM",
      allowedServices: [1, 2, 8, 9], defaultQuantumCoreTypeID: null });
    assert.deepEqual(world.tables[TABLE]._meta, { seedVersion: 1 });
    assert.ok(world.calls.clears >= 1);
    for (const typeID of STATION_TYPE_IDS) {
      const record = world.state.getStructureTypeByID(typeID);
      assert.deepEqual([record.structureFamily, record.structureSize], ["citadel", SIZES[typeID]]);
    }
  });

  test("station types second start writes nothing", () => {
    const world = createWorld();
    registerStationTypes(world.adapter);
    const writes = world.calls.writes.length;
    const result = registerStationTypes(world.adapter);
    assert.deepEqual(result, { ok: true, action: "unchanged", typeIds: [], added: 0, updated: 0 });
    assert.equal(world.calls.writes.length, writes);
    const started = startRuntime(world, {});
    assert.deepEqual(started.lines, ["stations: types unchanged"]);
    assert.equal(world.calls.writes.length, writes);
  });

  test("station types correct a row with an undefined size", () => {
    const world = createWorld({ rows: [ASTRAHUS, { typeID: 341700, name: "Outlands Shelter", structureFamily: "citadel",
      structureSize: "STRUCTURE_SIZE_UNDEFINED", allowedServices: [1, 2, 3, 5, 8, 9], defaultQuantumCoreTypeID: null }] });
    const result = registerStationTypes(world.adapter);
    assert.deepEqual(result, { ok: true, action: "added", typeIds: STATION_TYPE_IDS, added: 2, updated: 1 });
    const shelter = rowsOf(world).find((row) => row.typeID === 341700);
    assert.deepEqual(shelter, { typeID: 341700, name: "Outlands Shelter", structureFamily: "citadel",
      structureSize: "STRUCTURE_SIZE_MEDIUM", allowedServices: [1, 2, 8, 9], defaultQuantumCoreTypeID: null });
    assert.equal(world.calls.seeds, 0);

    const onlyFix = createWorld({ rows: [...rowsOf(world).filter((row) => row.typeID !== 341702),
      { typeID: 341702, structureFamily: "citadel", structureSize: "STRUCTURE_SIZE_UNDEFINED",
        allowedServices: [1, 2, 8, 9], defaultQuantumCoreTypeID: null }] });
    const { lines } = startRuntime(onlyFix, {});
    assert.deepEqual(lines, ["stations: types updated 1"]);
    assert.equal(onlyFix.state.getStructureTypeByID(341702).structureSize, "STRUCTURE_SIZE_LARGE");
  });

  test("station types disabled leaves structure types untouched", () => {
    const world = createWorld({ rows: [ASTRAHUS] });
    const before = JSON.stringify(world.tables);
    const { runtime, lines } = startRuntime(world, { stationsEnabled: false });
    assert.deepEqual(lines, []);
    assert.equal(runtime.stations, null);
    assert.deepEqual([world.calls.writes.length, world.calls.clears, world.calls.getTypes], [0, 0, 0]);
    assert.equal(JSON.stringify(world.tables), before);
    const offByEnv = loadConfig({ env: { EVEJS_OUTLANDS_STATIONS_ENABLED: "0" },
      overrideFilePath: path.join(SRC, "none") });
    assert.equal(offByEnv.settings.stationsEnabled, false);

    const enabled = startRuntime(createWorld(), {});
    assert.deepEqual(enabled.lines, ["stations: types added 3"]);
  });

  test("station types refused when the evejs seed did not run", () => {
    for (const rows of [[], [{ typeID: 341700, structureFamily: "citadel", structureSize: "STRUCTURE_SIZE_MEDIUM",
      allowedServices: [1, 2, 8, 9], defaultQuantumCoreTypeID: null }]]) {
      const world = createWorld({ rows, seed: false });
      const before = JSON.stringify(world.tables);
      assert.deepEqual(registerStationTypes(world.adapter), { ok: false, reason: "VENDOR_NOT_SEEDED" });
      assert.equal(world.calls.writes.length, 0);
      assert.equal(JSON.stringify(world.tables), before);
    }
    const { lines } = startRuntime(createWorld({ seed: false }), {});
    assert.deepEqual(lines, ["stations: types not registered - VENDOR_NOT_SEEDED; outlands stations off"]);
  });

  test("station types correct a row differing only in services or quantum core", () => {
    const good = { structureFamily: "citadel", structureSize: "STRUCTURE_SIZE_MEDIUM", allowedServices: [1, 2, 8, 9],
      defaultQuantumCoreTypeID: null };
    const others = [{ typeID: 341702, ...good, structureSize: "STRUCTURE_SIZE_LARGE" },
      { typeID: 341704, ...good, structureSize: "STRUCTURE_SIZE_EXTRA_LARGE" }];
    for (const change of [{ allowedServices: [1, 2, 3, 8, 9] }, { defaultQuantumCoreTypeID: 56201 }]) {
      const world = createWorld({ rows: [ASTRAHUS, { typeID: 341700, ...good, ...change }, ...others] });
      const result = registerStationTypes(world.adapter);
      assert.deepEqual(result, { ok: true, action: "updated", typeIds: [341700], added: 0, updated: 1 });
      assert.deepEqual(rowsOf(world).find((row) => row.typeID === 341700), { typeID: 341700, ...good });
    }
  });

  test("station types refused in a read-only process", () => {
    const world = createWorld({ rows: [ASTRAHUS], mayMutate: false });
    assert.deepEqual(registerStationTypes(world.adapter), { ok: false, reason: "READ_ONLY_PROCESS" });
    assert.equal(world.calls.writes.length, 0);
    const { lines } = startRuntime(createWorld({ rows: [ASTRAHUS], mayMutate: false }), {});
    assert.deepEqual(lines, ["stations: types not registered - READ_ONLY_PROCESS; outlands stations off"]);
  });
};
