"use strict";

const assert = require("node:assert");

const structures = require("../../lib/adapter/structures");
const { CIVIL_ROLES } = require("../../lib/stations/civil/data/roles");
const { createCivilSeamView } = require("../../lib/stations/structures/civilProjection");
const { createCivilFitOut, serviceStatesOfRole, fitOutSettingsOf } =
  require("../../lib/stations/structures/civilFitOut");
const RIGS = require("../../lib/stations/civil/data/rigs");
const path = require("node:path");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const { createManualClock } = require("../../lib/util/clock");
const { fakeVendor } = require("../stations/civilStructuresSeam.test");

const WORLD = 42;
const SERVICE_STATE = Object.freeze({ ONLINE: 1, OFFLINE: 2, CLEANUP: 3 });
const CREATE = Object.freeze({ typeId: 35832, systemId: 30000101, ownerCorpId: 1000035, name: null,
  position: { x: 1e7, y: 0, z: 0 }, state: 110, stateEndsAt: null, condition: { damage: 0 }, docking: "public",
  quantumCore: false, at: 5000 });

function vendorWithServices() {
  const f = fakeVendor();
  f.vendor.constants.STRUCTURE_SERVICE_STATE = SERVICE_STATE;
  return f;
}

const viewTag = (civilId) => ({ stationId: civilId, world: WORLD });

function fakeStore(rows) {
  const db = { prepare: () => ({ all: () => rows.map((r) => ({ ...r })) }) };
  return { transaction: (name, fn) => ({ ok: true, value: fn(db) }) };
}

module.exports = ({ test }) => {
  test("civil-services-adapter serviceStates only from the role list, vendor ONLINE value; flag off keeps the record "
    + "bit for bit; patch merges for civil only; bad maps refused", () => {
    for (const role of CIVIL_ROLES) {
      const s = serviceStatesOfRole(role.role);
      if (role.services.length === 0) assert.strictEqual(s, null, role.role);
      else assert.deepStrictEqual(s, Object.fromEntries(role.services.map((id) => [String(id), "ONLINE"])), role.role);
    }
    assert.strictEqual(serviceStatesOfRole("unknown"), null);

    const plain = vendorWithServices();
    const off = vendorWithServices();
    const on = vendorWithServices();
    const viewOf = (f, servicesFor) => createCivilSeamView(
      structures.createStructureSeam({ requireGame: f.requireGame }), servicesFor);
    assert.strictEqual(structures.createCivilTaggedStructureFrom(plain.vendor, { ...CREATE,
      tag: { civilId: "cv:500001:1", world: WORLD } }).ok, true);
    assert.strictEqual(viewOf(off).createTaggedStructure({ ...CREATE, tag: viewTag("cv:500001:1") }).ok, true);
    assert.deepStrictEqual(off.rows(), plain.rows(), "services off: the record is the record without services");
    assert.strictEqual(off.rows()[0].serviceStates, undefined);

    const made = viewOf(on, () => serviceStatesOfRole("industry")).createTaggedStructure({ ...CREATE,
      tag: viewTag("cv:500001:1") });
    assert.strictEqual(made.ok, true, JSON.stringify(made));
    const { serviceStates, ...rest } = on.rows()[0];
    assert.deepStrictEqual(serviceStates, { 21: SERVICE_STATE.ONLINE, 22: SERVICE_STATE.ONLINE });
    assert.deepStrictEqual(rest, plain.rows()[0]);
    assert.deepStrictEqual(structures.getCivilStructureFrom(on.vendor, made.structureId).row.onlineServiceIds,
      [21, 22]);

    const tag = { civilId: "cv:500001:1", world: WORLD };
    assert.deepStrictEqual(structures.updateCivilTaggedStructureFrom(on.vendor, made.structureId, tag,
      { serviceStates: { 31: "ONLINE", 21: "OFFLINE" }, docking: "corp", at: 6000 }), { ok: true });
    assert.deepStrictEqual(on.rows()[0].serviceStates, { 21: 2, 22: 1, 31: 1 });
    assert.strictEqual(on.rows()[0].accessProfile.docking, "corp");
    assert.deepStrictEqual(structures.getCivilStructureFrom(on.vendor, made.structureId).row.onlineServiceIds,
      [22, 31]);

    for (const bad of [{}, { 0: "ONLINE" }, { x: "ONLINE" }, { 21: "CLEANUP" }, { 21: 1 }, ["ONLINE"], null]) {
      assert.deepStrictEqual(structures.createCivilTaggedStructureFrom(on.vendor, { ...CREATE, systemId: 30000102,
        tag: { civilId: "cv:500001:9", world: WORLD }, serviceStates: bad }),
      { ok: false, reason: "INVALID_INPUT", detail: "serviceStates" }, JSON.stringify(bad));
      assert.deepStrictEqual(structures.updateCivilTaggedStructureFrom(on.vendor, made.structureId, tag,
        { serviceStates: bad, at: 7000 }), { ok: false, reason: "INVALID_INPUT", detail: "serviceStates" });
    }
    assert.deepStrictEqual(structures.createTaggedStructureFrom(on.vendor, { ...CREATE, systemId: 30000103,
      tag: { stationId: "st-1", world: WORLD }, serviceStates: { 21: "ONLINE" } }),
    { ok: false, reason: "INVALID_INPUT", detail: "serviceStates" }, "stations never take services");
    const noTable = fakeVendor();
    assert.strictEqual(structures.createCivilTaggedStructureFrom(noTable.vendor, { ...CREATE,
      tag, serviceStates: { 21: "ONLINE" } }).reason, "STRUCTURES_SEAM_UNAVAILABLE");
    assert.strictEqual(structures.getCivilStructureFrom(noTable.vendor, 1).row, null);
  });

  test("civil-services-fit-out a projected structure without its role services gets one patch, budget per pass, "
    + "then stays done; settings defaults and ranges", () => {
    const resolved = resolveConfig({ modDir: MOD_DIR, env: {} }).config;
    assert.deepStrictEqual(fitOutSettingsOf(resolved).settings, {
      rigs: { enabled: false, maxFitsPerPass: 2, perStructure: 2 },
      services: { enabled: false, maxPatchesPerPass: 2 } });
    const set = resolveConfig({ modDir: MOD_DIR, env: {
      EVEJS_LNE_CIVIL_STRUCTURES_RIGS_ENABLED: "1", EVEJS_LNE_CIVIL_STRUCTURES_RIGS_PER_STRUCTURE: "9",
      EVEJS_LNE_CIVIL_STRUCTURES_SERVICES_MAX_PATCHES_PER_PASS: "5" } }).config;
    assert.deepStrictEqual(fitOutSettingsOf(set).settings.rigs, { enabled: true, maxFitsPerPass: 2,
      perStructure: RIGS.RIG_SLOT_FLAGS.length });
    assert.strictEqual(fitOutSettingsOf(set).settings.services.maxPatchesPerPass, 5);
    assert.strictEqual(fitOutSettingsOf({}).detail, "civilStructures.rigs.maxFitsPerPass");
    const civil = resolved.civilStructures;
    const withGroup = (group, patch) => ({ civilStructures: { ...civil, [group]: { ...civil[group], ...patch } } });
    assert.strictEqual(fitOutSettingsOf(withGroup("rigs", { perStructure: 4 })).detail,
      "civilStructures.rigs.perStructure");
    assert.strictEqual(fitOutSettingsOf(withGroup("services", { maxPatchesPerPass: 0 })).detail,
      "civilStructures.services.maxPatchesPerPass");

    const f = vendorWithServices();
    const seam = structures.createStructureSeam({ requireGame: f.requireGame });
    const ids = [];
    const rows = [];
    for (const [seq, role] of [[1, "industry"], [2, "research"], [3, "citadel"]]) {
      const civilId = `cv:500001:${seq}`;
      const r = structures.createCivilTaggedStructureFrom(f.vendor, { ...CREATE, systemId: 30000100 + seq,
        tag: { civilId, world: WORLD } });
      ids.push(r.structureId);
      rows.push({ civil_id: civilId, role, evejs_item_id: r.structureId });
    }
    const fitOut = createCivilFitOut({ store: fakeStore(rows), seam, clock: createManualClock(9000), worldSeed: WORLD,
      passMs: 5000, setTimer: () => ({ cancel() {} }),
      settings: { rigs: { enabled: false, maxFitsPerPass: 2, perStructure: 2 },
        services: { enabled: true, maxPatchesPerPass: 1 } } });
    assert.deepStrictEqual(fitOut.start(), { ok: true });
    try {
      const online = (id) => structures.getCivilStructureFrom(f.vendor, id).row.onlineServiceIds;
      fitOut.runPass();
      assert.deepStrictEqual([online(ids[0]), online(ids[1])], [[21, 22], []], "one patch per pass");
      fitOut.runPass();
      assert.deepStrictEqual([online(ids[0]), online(ids[1]), online(ids[2])], [[21, 22], [31, 32], []]);
      const updates = f.calls.update;
      const flushes = f.calls.flush;
      fitOut.runPass();
      assert.deepStrictEqual([f.calls.update, f.calls.flush], [updates, flushes], "done structures stay done");
      assert.strictEqual(fitOut.getStatus().servicesPatched, 2);
    } finally {
      fitOut.stop();
    }
  });
};
