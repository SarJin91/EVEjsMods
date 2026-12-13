"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const structures = require("../../lib/adapter/structures");
const { desiredStructure, diffStructure } = require("../../lib/stations/structures/projection");
const { createStructuresService } = require("../../lib/stations/structures/structuresService");

const clone = (v) => JSON.parse(JSON.stringify(v));
const TAG = Object.freeze({ stationId: "st-caldari-1", world: 3 });
const OWNER = 1000035;
const HOUSING_CAN_DOCK = 19;
const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const VENDOR_FILES = Object.freeze({
  payloads: path.join(SERVER_SRC, "services", "structure", "structurePayloads.js"),
  authority: path.join(SERVER_SRC, "services", "structure", "structureServiceAuthority.js"),
  profiles: path.join(SERVER_SRC, "services", "structure", "structureProfilesState.js"),
  state: path.join(SERVER_SRC, "services", "structure", "structureState.js"),
  loot: path.join(SERVER_SRC, "services", "structure", "structureDestructionLootState.js"),
});

function fakeProfiles() {
  const calls = { list: 0, create: 0, save: 0, context: 0 };
  const byId = {};
  let nextId = 1;
  const ofCorp = (corp) => Object.values(byId).filter((p) => p.corporationID === corp);
  const make = (corp, name, description, isDefault) => {
    const p = { profileID: nextId, corporationID: corp, name, description, isDefault, settingsBySettingID: {} };
    nextId += 1;
    byId[String(p.profileID)] = p;
    return p;
  };
  const ensureDefault = (corp) => {
    if (ofCorp(corp).length === 0) make(corp, "Default Profile", "", true);
  };
  const profiles = {
    listProfilesForCorporation(corp) {
      calls.list += 1;
      ensureDefault(corp);
      return ofCorp(corp).map(clone);
    },
    createProfileForCorporation(corp, name, description) {
      calls.create += 1;
      ensureDefault(corp);
      return clone(make(corp, name, description, false));
    },
    saveProfileSettingsForCorporation(corp, profileId, settings) {
      calls.save += 1;
      const p = byId[String(profileId)];
      if (!p || p.corporationID !== corp) return null;
      p.settingsBySettingID = {};
      for (const s of settings) {
        const key = String(s.settingID);
        p.settingsBySettingID[key] = [...(p.settingsBySettingID[key] || []), { groupID: s.groupID, value: s.value }];
      }
      return clone(p);
    },
    getProfileContextForStructure(row) {
      calls.context += 1;
      const corp = Number(row.ownerCorpID);
      let profile = byId[String(row.profileID)] || null;
      if (!profile || profile.corporationID !== corp) profile = ofCorp(corp).find((p) => p.isDefault) || null;
      return { ownerCorpID: corp, requestedProfileID: Number(row.profileID), profile: profile ? clone(profile) : null,
        corporationProfiles: ofCorp(corp).map(clone) };
    },
  };
  return { profiles, calls, byId };
}

function fakeVendor() {
  const calls = [];
  const ticks = { n: 0 };
  let rows = [];
  let nextId = 1035000000000;
  const state = {
    STRUCTURES_TABLE: "structures",
    getStructureTypeByID: (id) => (id === 35832 ? { typeID: id } : null),
    listStructures: () => rows.map(clone),
    getStructureByID: (id, options = {}) => {
      if (!options || options.refresh !== false) ticks.n += 1;
      return clone(rows.find((r) => r.structureID === id) || null);
    },
    createStructure(record) {
      calls.push("createStructure");
      const row = { ...clone(record), profileID: record.profileID || 1, structureID: nextId, destroyedAt: null };
      nextId += 1;
      rows.push(row);
      return { success: true, data: clone(row) };
    },
    updateStructureRecord(id, updater) {
      calls.push("updateStructureRecord");
      const cur = rows.find((r) => r.structureID === id);
      if (!cur) return { success: false, errorMsg: "STRUCTURE_NOT_FOUND" };
      const next = updater(clone(cur)) || cur;
      rows = rows.map((r) => (r.structureID === id ? clone(next) : r));
      return { success: true, data: clone(next) };
    },
    destroyStructure(id, o) {
      calls.push(`destroyStructure:core=${rows.find((r) => r.structureID === id).hasQuantumCore}`);
      rows = rows.map((r) => (r.structureID === id ? { ...r, destroyedAt: o.nowMs } : r));
      return { success: true };
    },
    removeStructure: () => ({ success: true }),
    registerStructureChangeListener: () => () => {},
  };
  const vendor = {
    state,
    constants: { STRUCTURE_STATE: { ANCHORING: 2, SHIELD_VULNERABLE: 110, ARMOR_REINFORCE: 111, ARMOR_VULNERABLE: 112,
      HULL_REINFORCE: 113, HULL_VULNERABLE: 114, ANCHOR_VULNERABLE: 115 }, STRUCTURE_UPKEEP_STATE: { FULL_POWER: 1 },
    STRUCTURE_SERVICE_STATE: { ONLINE: 1, OFFLINE: 0 } },
    placement: { validateDeploymentPlacement: () => ({ success: true }) },
    worldData: { getCelestialsForSystem: () => [] },
    gameStore: { flushTableSync: () => ({ success: true }) },
  };
  return { vendor, calls, ticks, rows: () => rows, seed: (row) => rows.push(clone(row)) };
}

function seamOn(vendor, access, loot = null, lines = []) {
  return structures.createStructureSeam({ logger: { log: (line) => lines.push(line) }, requireGame: (p) => {
    if (p === structures.PROFILES_PATH) return access ? { ok: true, exports: access.profiles } : { ok: false };
    if (p === structures.AUTHORITY_PATH) return access ? { ok: true, exports: access.authority } : { ok: false };
    if (p === structures.LOOT_PATH) return loot ? { ok: true, exports: loot } : { ok: false };
    const key = Object.keys(structures.PATHS).find((k) => structures.PATHS[k] === p);
    return { ok: true, exports: vendor[key] };
  } });
}

function fakeLoot() {
  const seen = [];
  const loot = {
    handleStructureDestroyedLoot(structure, options = {}) {
      const includeQuantumCore = options.includeQuantumCore !== false;
      seen.push(includeQuantumCore && structure.hasQuantumCore === true);
      return { success: true };
    },
  };
  return { loot, seen };
}

const AUTHORITY = Object.freeze({ STRUCTURE_SETTING_ID: Object.freeze({ NONE: 0, HOUSING_CAN_DOCK }) });
const CREATE = Object.freeze({ tag: TAG, typeId: 35832, systemId: 30001273, ownerCorpId: OWNER, name: null,
  position: { x: 1e7, y: 0, z: 0 }, state: 110, stateEndsAt: null, condition: { damage: 0 }, docking: "public",
  quantumCore: true, at: 5000 });

const textOf = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

const PASS_STATES = Object.freeze({ states: { ANCHOR_VULNERABLE: 115, SHIELD_VULNERABLE: 110, ARMOR_REINFORCE: 111,
  ARMOR_VULNERABLE: 112, HULL_REINFORCE: 113, HULL_VULNERABLE: 114 }, upkeep: { FULL_POWER: 1 } });
const PASS_MS = 10000;
const WRITES_PER_PASS = 2;

function projectedScene(count) {
  const f = fakeVendor();
  const p = fakeProfiles();
  const records = [];
  for (let i = 0; i < count; i += 1) {
    const structureID = 1035000001000 + i;
    const corp = OWNER + (i % 3);
    const stationId = `st-cost-${i}`;
    f.seed({ structureID, typeID: 35832, solarSystemID: 30001273, ownerCorpID: corp, allianceID: null, state: 110,
      stateEndsAt: null, upkeepState: 1, hasQuantumCore: false, profileID: 1, destroyedAt: null,
      position: { x: 1e7, y: 0, z: 0 }, accessProfile: { docking: "public", tethering: "none" },
      devFlags: { lneStationId: stationId, lneWorld: 3 } });
    records.push({ stationId, kind: "upwell", typeId: 35832, systemId: 30001273, ownerCorporationId: corp,
      state: "ONLINE", stateUntilAt: null, name: null, position: { x: 1e7, y: 0, z: 0 }, evejsItemId: structureID,
      version: 1 });
  }
  const seam = seamOn(f.vendor, { profiles: p.profiles, authority: AUTHORITY });
  const repository = { listLiveStations: () => ({ ok: true, records }),
    getStation: (_db, id) => ({ ok: true, record: records.find((r) => r.stationId === id) || null }),
    recordProjection: () => ({ ok: true }) };
  let now = 1800000000000;
  const timer = { fn: null };
  const svc = createStructuresService({ seam, states: PASS_STATES, clock: { now: () => now }, worldSeed: 3,
    settings: { passMs: PASS_MS, fullReconcileMs: 3600000, maxWritesPerPass: WRITES_PER_PASS, maxProjected: 500,
      placementAttempts: 4, placementChecksPerPass: 4, placementClearanceM: 1e6, dockingAccess: "public",
      quantumCore: true, nativeDestructionEnabled: false },
    mode: "project", store: { transaction: (_n, fn) => ({ ok: true, value: fn({}) }) },
    getStations: () => ({ getMode: () => "ready", repository }),
    setTimer: (fn) => {
      timer.fn = fn;
      return { cancel() { if (timer.fn === fn) timer.fn = null; }, hasRef: () => false };
    } });
  assert.deepStrictEqual(svc.start(), { ok: true });
  const pass = () => {
    const before = p.calls.context;
    const fn = timer.fn;
    timer.fn = null;
    fn();
    now += PASS_MS;
    return p.calls.context - before;
  };
  return { f, p, seam, svc, pass };
}

function incrementalCost(count) {
  const s = projectedScene(count);
  s.pass();
  const perPass = [];
  for (let i = 0; i < count; i += 1) perPass.push(s.pass());
  return { ...s, perPass };
}

module.exports = ({ test, skip }) => {
  test("structure-access the public record is one docking row for group 0, nothing without the vendor setting id",
    () => {
      assert.deepStrictEqual(clone(structures.publicAccessSettings(AUTHORITY)),
        [{ settingID: HOUSING_CAN_DOCK, value: 0, groupID: 0 }]);
      assert.strictEqual(structures.publicAccessSettings({ STRUCTURE_SETTING_ID: {} }), null);
      assert.strictEqual(structures.publicAccessSettings(null), null);
    });

  const factsName = "structure-access-vendor-facts fitting, repair and insurance check the docking setting, fitting "
    + "and repair need a quantum core, the group 0 row is the fallback match, profile 1 of a corp without profiles "
    + "admits only its members, a structure record never keeps profile 0, destroy loot is called through the module "
    + "object and honours includeQuantumCore false";
  const missing = Object.values(VENDOR_FILES).filter((file) => !fs.existsSync(file));
  if (missing.length > 0) skip(factsName, `vendor file not found: ${missing.map((f) => path.basename(f)).join(", ")}`);
  else {
    test(factsName, () => {
      const authority = textOf(VENDOR_FILES.authority);
      for (const service of ["FITTING", "DOCKING", "INSURANCE", "REPAIR"]) {
        assert.ok(authority.includes(`[STRUCTURE_SERVICE_ID.${service}]: STRUCTURE_SETTING_ID.HOUSING_CAN_DOCK,`),
          service);
      }
      assert.ok(authority.includes(`HOUSING_CAN_DOCK: ${HOUSING_CAN_DOCK},`));
      const payloads = textOf(VENDOR_FILES.payloads);
      assert.ok(/CORE_REQUIRED_SERVICE_IDS = new Set\(\[\s*STRUCTURE_SERVICE_ID\.FITTING,\s*STRUCTURE_SERVICE_ID\.REPAIR,/
        .test(payloads));
      assert.ok(payloads.includes("structure.hasQuantumCore !== true"));
      const profiles = textOf(VENDOR_FILES.profiles);
      assert.ok(profiles.includes("return findProfileSettingGroup(settingGroups, 0);"));
      assert.ok(profiles.includes("return corporationProfiles.length === 0 && toPositiveInt(context && "
        + "context.requestedProfileID, 0) === 1;"));
      const state = textOf(VENDOR_FILES.state);
      assert.ok(state.includes("profileID: toPositiveInt(entry.profileID, 1),"));
      assert.ok(state.includes("lootResult = structureDestructionLootState.handleStructureDestroyedLoot("));
      assert.ok(textOf(VENDOR_FILES.loot).includes("const includeQuantumCore = options.includeQuantumCore !== false;"));
    });
  }

  test("structure-access a public structure gets the public profile of its owner, a closed one keeps profile 1",
    () => {
      const f = fakeVendor();
      const p = fakeProfiles();
      const seam = seamOn(f.vendor, { profiles: p.profiles, authority: AUTHORITY });
      const open = seam.createTaggedStructure(CREATE);
      const closed = seam.createTaggedStructure({ ...CREATE, tag: { stationId: "st-caldari-2", world: 3 },
        docking: "none" });
      assert.deepStrictEqual([open.ok, closed.ok], [true, true]);
      const row = (id) => f.rows().find((r) => r.structureID === id);
      const pub = Object.values(p.byId).find((x) => x.name === structures.PUBLIC_PROFILE.name);
      assert.deepStrictEqual([row(open.structureId).profileID, row(closed.structureId).profileID], [pub.profileID, 1]);
      assert.deepStrictEqual(pub.settingsBySettingID, { [HOUSING_CAN_DOCK]: [{ groupID: 0, value: 0 }] });
      assert.deepStrictEqual([seam.getStructure(open.structureId).row.accessApplied,
        seam.getStructure(closed.structureId).row.accessApplied], [true, true]);
      assert.deepStrictEqual([p.calls.create, p.calls.save], [1, 1]);

      const bare = fakeVendor();
      const plain = seamOn(bare.vendor, null);
      const made = plain.createTaggedStructure(CREATE);
      assert.strictEqual(bare.rows()[0].profileID, 1);
      assert.strictEqual("accessApplied" in plain.getStructure(made.structureId).row, false);
    });

  test("structure-access an existing public structure on profile 1 is repaired by one reconcile update, once, "
    + "and a restart reuses the profile", () => {
    const f = fakeVendor();
    const p = fakeProfiles();
    const access = { profiles: p.profiles, authority: AUTHORITY };
    const id = 1035000000999;
    f.seed({ structureID: id, typeID: 35832, solarSystemID: 30001273, ownerCorpID: OWNER, allianceID: null,
      state: 110, stateEndsAt: null, upkeepState: 1, hasQuantumCore: true, profileID: 1, destroyedAt: null,
      accessProfile: { docking: "public", tethering: "none" }, devFlags: { lneStationId: TAG.stationId, lneWorld: 3 } });

    const station = { stationId: TAG.stationId, kind: "upwell", typeId: 35832, systemId: 30001273,
      ownerCorporationId: OWNER, state: "ONLINE" };
    const reconcile = (seam) => {
      const states = seam.readStructureStates();
      const desired = desiredStructure(station, 6000, { dockingAccess: "public", quantumCore: true }, states);
      const diff = diffStructure(desired, seam.getStructure(id).row, null);
      if (diff.op === "UPDATE") assert.deepStrictEqual(seam.updateTaggedStructure(id, TAG, { ...diff.patch, at: 6000 }),
        { ok: true });
      return diff;
    };

    const seam = seamOn(f.vendor, access);
    assert.strictEqual(seam.getStructure(id).row.accessApplied, false);
    const first = reconcile(seam);
    assert.deepStrictEqual([first.op, first.patch], ["UPDATE", { docking: "public" }]);
    const pub = Object.values(p.byId).find((x) => x.name === structures.PUBLIC_PROFILE.name);
    assert.strictEqual(f.rows()[0].profileID, pub.profileID);
    assert.strictEqual(seam.getStructure(id).row.accessApplied, true);
    assert.strictEqual(reconcile(seam).op, "NOOP");

    const restarted = seamOn(f.vendor, access);
    assert.strictEqual(reconcile(restarted).op, "NOOP");
    assert.deepStrictEqual(restarted.updateTaggedStructure(id, TAG, { docking: "public", at: 7000 }), { ok: true });
    assert.deepStrictEqual([p.calls.create, p.calls.save, f.rows()[0].profileID], [1, 1, pub.profileID]);
  });

  test("structure-access a mod destroy takes the quantum core out before the vendor destroy, so no core drops", () => {
    const f = fakeVendor();
    const seam = seamOn(f.vendor, null);
    const made = seam.createTaggedStructure(CREATE);
    f.calls.length = 0;
    assert.deepStrictEqual(seam.destroyTaggedStructure(made.structureId, TAG, 9000),
      { ok: true, alreadyDestroyed: false });
    assert.deepStrictEqual(f.calls.slice(0, 2), ["updateStructureRecord", "destroyStructure:core=false"]);
  });

  test("structure-access a player kill of an LNE structure drops no quantum core, a player structure still drops it, "
    + "and a second seam does not wrap twice", () => {
    const f = fakeVendor();
    const l = fakeLoot();
    const original = l.loot.handleStructureDestroyedLoot;
    seamOn(f.vendor, null, l.loot).readStructureStates();
    const wrapped = l.loot.handleStructureDestroyedLoot;
    seamOn(f.vendor, null, l.loot).readStructureStates();
    assert.notStrictEqual(wrapped, original);
    assert.strictEqual(l.loot.handleStructureDestroyedLoot, wrapped);
    const tagged = { structureID: 1, hasQuantumCore: true, devFlags: { lneCivilId: "cv:1:2", lneWorld: 3 } };
    const sov = { structureID: 2, hasQuantumCore: true, devFlags: { lneSovStructureId: "sov-1", lneWorld: 3 } };
    const player = { structureID: 3, hasQuantumCore: true, devFlags: {} };
    for (const row of [tagged, sov, player]) l.loot.handleStructureDestroyedLoot(row, { includeQuantumCore: true });
    assert.deepStrictEqual(l.seen, [false, false, true]);
    assert.strictEqual(tagged.hasQuantumCore, true);
  });

  test("structure-access a profile that cannot be written costs one repair update, then the structure is left on "
    + "owner-only access with one counted and logged failure; a stale cached profile is dropped and re-ensured", () => {
    const f = fakeVendor();
    const p = fakeProfiles();
    const saveOk = p.profiles.saveProfileSettingsForCorporation;
    p.profiles.saveProfileSettingsForCorporation = () => null;
    const lines = [];
    const seam = seamOn(f.vendor, { profiles: p.profiles, authority: AUTHORITY }, null, lines);
    const made = seam.createTaggedStructure(CREATE);
    assert.strictEqual(f.rows()[0].profileID, 1);
    assert.strictEqual(seam.getStructure(made.structureId).row.accessApplied, false);
    assert.deepStrictEqual(seam.updateTaggedStructure(made.structureId, TAG, { docking: "public", at: 6000 }),
      { ok: true });
    assert.strictEqual("accessApplied" in seam.getStructure(made.structureId).row, false);
    assert.strictEqual(lines.filter((line) => line.includes("public access profile not applied")).length, 1);

    p.profiles.saveProfileSettingsForCorporation = saveOk;
    const other = { ...CREATE, tag: { stationId: "st-caldari-3", world: 3 } };
    const ok = seam.createTaggedStructure(other);
    assert.strictEqual(seam.getStructure(ok.structureId).row.accessApplied, true);
    const pub = Object.values(p.byId).find((x) => x.name === structures.PUBLIC_PROFILE.name);
    pub.settingsBySettingID = {};
    assert.strictEqual(seam.getStructure(ok.structureId).row.accessApplied, false);
    assert.deepStrictEqual(seam.updateTaggedStructure(ok.structureId, other.tag, { docking: "public", at: 7000 }),
      { ok: true });
    assert.strictEqual(seam.getStructure(ok.structureId).row.accessApplied, true);
  });

  test("structure-access an incremental pass reads vendor profiles a bounded number of times however many "
    + "structures wait for repair, never ticks the vendor, and still repairs every structure", () => {
    const small = incrementalCost(8);
    const large = incrementalCost(40);
    const bound = 2 * WRITES_PER_PASS;
    assert.ok(Math.max(...small.perPass) <= bound, JSON.stringify(small.perPass));
    assert.ok(Math.max(...large.perPass) <= bound, JSON.stringify(large.perPass));
    assert.deepStrictEqual([small.f.ticks.n, large.f.ticks.n], [0, 0]);
    for (const s of [small, large]) {
      const pub = new Set(Object.values(s.p.byId).filter((x) => x.name === structures.PUBLIC_PROFILE.name)
        .map((x) => x.profileID));
      assert.ok(s.f.rows().every((r) => pub.has(r.profileID) && r.hasQuantumCore === true));
      assert.ok(s.f.rows().every((r) => s.seam.getStructure(r.structureID).row.accessApplied === true));
      const updated = s.svc.getStatus().counters.updated;
      assert.strictEqual(updated, s.f.rows().length);
      s.pass();
      assert.strictEqual(s.svc.getStatus().counters.updated, updated);
    }
  });
};
