"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const structures = require("../../lib/adapter/structures");
const { createCivilSeamView } = require("../../lib/stations/structures/civilProjection");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const FILES = Object.freeze({
  state: path.join(SERVER_SRC, "services", "structure", "structureState.js"),
  tick: path.join(SERVER_SRC, "space", "runtime", "spaceRuntime", "tick.js"),
  crimewatch: path.join(SERVER_SRC, "services", "security", "crimewatchState.js"),
});
const TICK_LOOP_LINE = 3434;
const TICK_CALL_LINE = 53;
const WORLD = 42;
const CIVIL_TAG = Object.freeze({ civilId: "cv:500001:1", world: WORLD });
const STATION_TAG = Object.freeze({ stationId: "st-1", world: WORLD });

const textOf = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function bodyOf(source, name) {
  const start = source.search(new RegExp(`\\nfunction ${name}\\(`));
  assert.ok(start >= 0, `function ${name} not found`);
  const next = source.slice(start + 1).search(/\n(async )?function /);
  return source.slice(start, next < 0 ? source.length : start + 1 + next);
}

function fakeVendor() {
  let rows = [];
  let nextId = 1050000000000;
  const calls = { create: 0, update: 0, destroy: 0, remove: 0, flush: 0 };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const state = {
    STRUCTURES_TABLE: "structures",
    getStructureTypeByID: (id) => (id === 35832 ? { typeID: id } : null),
    listStructures: () => rows.map(clone),
    getStructureByID: (id) => {
      const row = rows.find((r) => r.structureID === id);
      return row ? clone(row) : null;
    },
    createStructure(record) {
      calls.create += 1;
      const row = { ...clone(record), structureID: nextId, destroyedAt: 0 };
      nextId += 1;
      rows.push(row);
      return { success: true, data: clone(row) };
    },
    updateStructureRecord(id, updater) {
      calls.update += 1;
      const cur = rows.find((r) => r.structureID === id);
      if (!cur) return { success: false, errorMsg: "STRUCTURE_NOT_FOUND" };
      const next = updater(clone(cur)) || cur;
      rows = rows.map((r) => (r.structureID === id ? next : r));
      return { success: true, data: clone(next) };
    },
    destroyStructure(id, o) {
      calls.destroy += 1;
      rows = rows.map((r) => (r.structureID === id ? { ...r, destroyedAt: o.nowMs } : r));
      return { success: true };
    },
    removeStructure(id) {
      calls.remove += 1;
      rows = rows.filter((r) => r.structureID !== id);
      return { success: true };
    },
    registerStructureChangeListener: () => () => {},
  };
  const constants = { STRUCTURE_STATE: { ANCHORING: 2, ONLINING_VULNERABLE: 102, SHIELD_VULNERABLE: 110,
    ARMOR_REINFORCE: 111, ARMOR_VULNERABLE: 112, HULL_REINFORCE: 113, HULL_VULNERABLE: 114, ANCHOR_VULNERABLE: 115 },
  STRUCTURE_UPKEEP_STATE: { FULL_POWER: 1, LOW_POWER: 2, ABANDONED: 3 } };
  const placement = { validateDeploymentPlacement: () => ({ success: true }) };
  const worldData = { getCelestialsForSystem: (systemId) => [{ itemID: systemId * 10, typeID: 6,
    position: { x: 0, y: 0, z: 0 }, radius: 1000 }] };
  const gameStore = { flushTableSync: () => {
    calls.flush += 1;
    return { success: true };
  } };
  const vendor = { state, constants, placement, worldData, gameStore };
  const modules = { [structures.PATHS.state]: state, [structures.PATHS.constants]: constants,
    [structures.PATHS.placement]: placement, [structures.PATHS.worldData]: worldData,
    [structures.PATHS.gameStore]: gameStore };
  const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "missing" });
  return { vendor, requireGame, calls, rows: () => rows,
    destroyForeign(id, at) {
      rows = rows.map((r) => (r.structureID === id ? { ...r, destroyedAt: at } : r));
    } };
}

const CREATE = Object.freeze({ typeId: 35832, systemId: 30000101, ownerCorpId: 1000035, name: null,
  position: { x: 1e7, y: 0, z: 0 }, state: 110, stateEndsAt: null, condition: { damage: 0 }, docking: "public",
  quantumCore: false, at: 5000 });

module.exports = ({ test, skip }) => {
  test("civil-structures-seam civil tag isolated from the station, sov and free corp tags; civil view maps civilId "
    + "to stationId and back", () => {
    const f = fakeVendor();
    const st = structures.createTaggedStructureFrom(f.vendor, { ...CREATE, tag: STATION_TAG });
    const cv = structures.createCivilTaggedStructureFrom(f.vendor, { ...CREATE, systemId: 30000102, tag: CIVIL_TAG });
    assert.deepStrictEqual([st.ok, cv.ok], [true, true], JSON.stringify([st, cv]));
    const civilRow = f.rows().find((r) => r.structureID === cv.structureId);
    assert.deepStrictEqual(civilRow.devFlags, { lneCivilId: CIVIL_TAG.civilId, lneWorld: WORLD });
    assert.strictEqual(structures.CIVIL_TAG_KEY, "lneCivilId");
    assert.deepStrictEqual([structures.tagOfRow(civilRow), structures.sovTagOfRow(civilRow),
      structures.fcTagOfRow(civilRow)], [null, null, null]);
    assert.deepStrictEqual(structures.civilTagOfRow(civilRow), CIVIL_TAG);
    const stationRow = f.rows().find((r) => r.structureID === st.structureId);
    assert.strictEqual(structures.civilTagOfRow(stationRow), null);

    assert.deepStrictEqual(structures.listTaggedStructuresFrom(f.vendor).rows.map((r) => r.structureId),
      [st.structureId], "the station list does not see civil structures");
    assert.deepStrictEqual(structures.listCivilTaggedStructuresFrom(f.vendor).rows.map((r) => r.structureId),
      [cv.structureId], "the civil list does not see stations");
    assert.strictEqual(structures.listFcTaggedStructuresFrom(f.vendor).rows.length, 0);
    assert.strictEqual(structures.getCivilStructureFrom(f.vendor, cv.structureId).row.tag.civilId, CIVIL_TAG.civilId);
    assert.strictEqual(structures.getCivilStructureFrom(f.vendor, st.structureId).row.tag, null);

    assert.deepStrictEqual(structures.createCivilTaggedStructureFrom(f.vendor, { ...CREATE, tag: CIVIL_TAG }),
      { ok: false, reason: "ALREADY_TAGGED", structureId: cv.structureId });
    for (const civilId of ["cv:0:1", "cv:500001", "st-1", "cv:500001:1:2", ""]) {
      assert.deepStrictEqual(structures.createCivilTaggedStructureFrom(f.vendor, { ...CREATE,
        tag: { civilId, world: WORLD } }), { ok: false, reason: "TAG_REQUIRED" }, civilId);
    }
    assert.strictEqual(structures.updateCivilTaggedStructureFrom(f.vendor, st.structureId, CIVIL_TAG,
      { upkeepState: 1, at: 6000 }).reason, "TAG_MISMATCH");
    assert.strictEqual(structures.updateTaggedStructureFrom(f.vendor, cv.structureId, STATION_TAG,
      { upkeepState: 1, at: 6000 }).reason, "TAG_MISMATCH");
    assert.strictEqual(structures.updateCivilTaggedStructureFrom(f.vendor, cv.structureId, { ...CIVIL_TAG, world: 43 },
      { upkeepState: 1, at: 6000 }).reason, "TAG_MISMATCH");
    assert.strictEqual(structures.removeTaggedStructureFrom(f.vendor, cv.structureId, STATION_TAG).reason,
      "TAG_MISMATCH");
    assert.deepStrictEqual(structures.destroyCivilTaggedStructureFrom(f.vendor, cv.structureId, CIVIL_TAG, 7000),
      { ok: true, alreadyDestroyed: false });
    const destroyed = structures.getCivilStructureFrom(f.vendor, cv.structureId).row;
    assert.deepStrictEqual([destroyed.destroyedAt, destroyed.modDestroyed], [7000, true]);
    assert.deepStrictEqual(structures.removeCivilTaggedStructureFrom(f.vendor, cv.structureId, CIVIL_TAG),
      { ok: true });

    assert.deepStrictEqual(structures.CIVIL_SEAM_METHODS.filter((m) => !structures.SEAM_METHODS.includes(m)), []);
    const real = structures.createStructureSeam({ requireGame: f.requireGame });
    for (const m of structures.CIVIL_SEAM_METHODS) assert.strictEqual(typeof real[m], "function", m);
    const blind = structures.createStructureSeam({ requireGame: () => ({ ok: false, reason: "not_booted" }) });
    assert.strictEqual(blind.listCivilTaggedStructures().reason, "STRUCTURES_SEAM_UNAVAILABLE");

    const view = createCivilSeamView(real);
    const made = view.createTaggedStructure({ ...CREATE, systemId: 30000103,
      tag: { stationId: "cv:500001:2", world: WORLD } });
    assert.strictEqual(made.ok, true, JSON.stringify(made));
    const listed = view.listTaggedStructures();
    assert.deepStrictEqual(listed.rows.map((r) => r.tag), [{ stationId: "cv:500001:2", world: WORLD }]);
    assert.deepStrictEqual(view.getStructure(made.structureId).row.tag, { stationId: "cv:500001:2", world: WORLD });
    assert.strictEqual(view.updateTaggedStructure(made.structureId, { stationId: "cv:500001:2", world: WORLD },
      { docking: "none", at: 8000 }).ok, true);
    assert.strictEqual(structures.getCivilStructureFrom(f.vendor, made.structureId).row.docking, "none");
    assert.strictEqual(view.subscribeStructureChanges(() => {}).ok, false);
    assert.strictEqual(real.listTaggedStructures().rows.some((r) => r.structureId === made.structureId), false);
  });

  test("civil-structures-consumer GAME_MODULES lists the civil projection on every structure symbol it uses, "
    + "never as a wrap or first-load symbol", () => {
    const { GAME_MODULES } = require("../../lib/adapter/gameModules");
    const want = [["services/structure/structureState", ["createStructure", "updateStructureRecord",
      "destroyStructure", "removeStructure", "listStructures", "getStructureTypeByID", "getStructureByID",
      "STRUCTURES_TABLE"]], ["services/structure/structureConstants", ["STRUCTURE_STATE", "STRUCTURE_UPKEEP_STATE",
      "STRUCTURE_SERVICE_STATE"]],
    ["services/structure/structureDeploymentPlacement", ["validateDeploymentPlacement"]],
    ["services/inventory/itemStore", ["grantItemToOwnerLocationIdempotent", "listContainerItems",
      "getIdempotentGrantReceipt", "removeInventoryItem", "retireIdempotentGrantReceipts"]],
    ["space/worldData", ["getCelestialsForSystem"]], ["gameStore/index", ["flushTableSync"]]];
    for (const [p, names] of want) {
      for (const name of names) {
        const syms = GAME_MODULES.filter((e) => e.path === p).flatMap((e) => e.symbols)
          .filter((s) => s.name === name && s.consumers.includes("civilStructures"));
        assert.strictEqual(syms.length, 1, `${p}.${name}`);
        assert.ok(syms[0].wrap !== true && syms[0].firstLoad !== true, name);
      }
    }
  });

  const missing = Object.values(FILES).filter((file) => !fs.existsSync(file));
  const factsName = "civil-structures-vendor-facts tickStructures iterates every structure and runs from the space "
    + "tick; an NPC corporation upwell structure is neither CONCORD authority nor protected player property";
  if (missing.length > 0) {
    skip(factsName, `vendor file not found: ${missing.map((file) => path.basename(file)).join(", ")}`);
    return;
  }
  test(factsName, () => {
    const state = textOf(FILES.state);
    const lines = state.split("\n");
    const tick = bodyOf(state, "tickStructures");
    assert.ok(tick.includes("for (const structure of cache.rows) {"), "loop over every cached structure");
    assert.strictEqual(lines[TICK_LOOP_LINE - 1].trim(), "for (const structure of cache.rows) {",
      `structureState.js:${TICK_LOOP_LINE}`);
    const tickLines = textOf(FILES.tick).split("\n");
    assert.strictEqual(tickLines[TICK_CALL_LINE - 1].trim(), "structureState.tickStructures(now);",
      `tick.js:${TICK_CALL_LINE}`);

    const cw = textOf(FILES.crimewatch);
    assert.match(cw, /\nconst GROUP_STARGATE = 10;\n/);
    assert.match(cw, /\nconst GROUP_STATION = 15;\n/);
    assert.match(cw, /\nconst CATEGORY_STRUCTURE = 65;\n/);
    const authority = bodyOf(cw, "isNpcAuthorityStructure");
    assert.ok(authority.includes("return (groupID === GROUP_STATION || groupID === GROUP_STARGATE) &&"),
      "only NPC stations and stargates are CONCORD authority");
    const property = bodyOf(cw, "resolveEntityProtectedPropertyCorporationID");
    assert.ok(property.includes("[CATEGORY_ORBITAL, CATEGORY_STRUCTURE].includes(Number(entity.categoryID))"));
    assert.ok(property.includes("return resolveProtectedPlayerCorporationID(entity.ownerID, entity.ownerID);"));
    const player = bodyOf(cw, "resolveProtectedPlayerCorporationID");
    assert.match(player, /corporationState\.isNpcCorporationID\(corporationID\)\s*\)\s*\{\s*return 0;/,
      "an NPC owner is not protected property");
  });
};

module.exports.fakeVendor = fakeVendor;
module.exports.CREATE = CREATE;
