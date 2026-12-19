"use strict";

const assert = require("node:assert/strict");
const { buildHooks, installModuleHook } = require("../../loader");
const { wrapDeployExport } = require("../../lib/adapter/deploymentWrap");
const { MODULES, startStations } = require("../../lib/stations/index");
const { WORMHOLE_NOTICE } = require("../../lib/stations/deployPolicy");
const { PROFILE_NAME, groupNameOf } = require("../../lib/stations/publicProfile");
const { createRuntime } = require("../../lib/runtime");
const { cfg } = require("../helpers");
const F = require("./stationFakes");

function startPolicy(world, settings = {}) {
  let policy = null;
  const result = startStations(world.adapter, cfg(settings), world.logger, (p) => { policy = p; }, world.timers);
  assert.equal(result.ok, true, JSON.stringify(result));
  const wrapped = wrapDeployExport(world.deployExports, () => policy);
  assert.equal(wrapped.ok, true);
  return { deploy: world.deployExports.deployStructureFromInventoryItem, policy: () => policy, result };
}

function miniOf(structureID, characterID = F.CHAR) {
  return { structureID, typeID: 341700, upkeepState: F.LOW_POWER, hasQuantumCore: true,
    devFlags: { outlandsDeployerID: characterID, outlandsSize: "mini" } };
}

function refusedWith(notify) {
  return (err) => err.message === "CustomNotify" && err.values.notify === notify;
}

function hookNames(settings) {
  return buildHooks({ settings: cfg(settings), logger: { log() {}, debug() {}, logError() {} } })
    .map((hook) => hook.name);
}

module.exports = ({ test }) => {
  test("stations deploy sets deployer, core, offline offices and public docking", () => {
    const world = F.createStationWorld({ structures: [miniOf(1), miniOf(2, F.CHAR + 1)] });
    const { deploy } = startPolicy(world);
    const options = { profileID: F.DEFAULT_PROFILE, structureName: "Home",
      devFlags: { outlandsDeployerID: 7, keep: 1 } };
    const self = { service: true };
    const result = deploy.call(self, F.session(), 1, options);

    assert.equal(world.calls.deploy.length, 1);
    const call = world.calls.deploy[0];
    assert.equal(call.self, self);
    assert.deepEqual(call.options.devFlags, { outlandsDeployerID: F.CHAR, outlandsSize: "mini", keep: 1 });
    assert.equal(call.options.structureName, "Home");
    assert.deepEqual(options.devFlags, { outlandsDeployerID: 7, keep: 1 });
    const structureID = result.data.structureID;
    assert.deepEqual(world.calls.cores, [[structureID, true]]);
    assert.deepEqual(world.calls.services, [[structureID, F.OFFICES, F.OFFLINE]]);
    assert.ok(world.calls.logs.includes(`stations: mini ${structureID} deployed by ${F.CHAR}`));

    const [group] = world.calls.groups;
    assert.deepEqual([group.creatorID, group.name], [F.CHAR, groupNameOf(F.CORP)]);
    assert.deepEqual(world.calls.members, [[group.groupID, { 0: 0 }]]);
    const [profile] = world.calls.profiles;
    assert.equal(profile.name, PROFILE_NAME);
    assert.deepEqual(world.calls.settings, [[F.CORP, profile.profileID, [[19, 0, group.groupID]]]]);
    assert.equal(call.options.profileID, F.DEFAULT_PROFILE);
    assert.deepEqual(world.calls.assigned, [[F.CORP, profile.profileID, [structureID]]]);

    world.items[1].typeID = 341702;
    deploy(F.session(), 1, {});
    assert.equal("timerScale" in world.calls.deploy[1].options.devFlags, false);
    assert.equal(world.calls.deploy[1].options.profileID, profile.profileID);
    assert.deepEqual([world.calls.groups.length, world.calls.profiles.length, world.calls.assigned.length], [1, 1, 1]);

    world.items[1].typeID = 341704;
    deploy(F.session(), 1, { profileID: 77 });
    assert.equal(world.calls.deploy[2].options.profileID, 77);
    const noPublic = F.createStationWorld({ typeID: 341704 });
    const plain = startPolicy(noPublic, { stationPublicDocking: false }).deploy;
    plain(F.session(), 1, {});
    assert.equal(noPublic.calls.deploy[0].options.profileID, undefined);
    assert.equal("timerScale" in noPublic.calls.deploy[0].options.devFlags, false);
    assert.equal(noPublic.calls.profiles.length, 0);
  });

  test("stations deploy refused over the pilot limit or without asset safety", () => {
    const full = F.createStationWorld({ structures: [miniOf(1), miniOf(2), { ...miniOf(3), destroyedAt: 1 }] });
    const limited = startPolicy(full);
    assert.throws(() => limited.deploy(F.session(), 1, {}), refusedWith("Outlands Shelter: 2 per pilot."));
    assert.equal(limited.policy().countFor(F.CHAR, "mini"), 2);
    assert.deepEqual([full.calls.deploy.length, full.calls.cores.length, full.calls.profiles.length], [0, 0, 0]);

    const off = F.createStationWorld();
    const disabled = startPolicy(off, { stationMiniPerPilot: 0 });
    assert.throws(() => disabled.deploy(F.session(), 1, {}), refusedWith("Outlands Shelter: 0 per pilot."));
    assert.equal(off.calls.deploy.length, 0);

    const wormhole = F.createStationWorld();
    const wh = startPolicy(wormhole);
    assert.throws(() => wh.deploy(F.session(F.WORMHOLE), 1, {}), refusedWith(WORMHOLE_NOTICE));
    assert.deepEqual([wormhole.calls.deploy.length, wormhole.calls.groups.length], [0, 0]);
  });

  test("stations public docking profile written only after a successful deploy", () => {
    const failing = F.createStationWorld({ deployThrows: "CantDeployInHighSec" });
    assert.throws(() => startPolicy(failing).deploy(F.session(), 1, {}), /CantDeployInHighSec/);
    assert.deepEqual([failing.calls.groups.length, failing.calls.members.length, failing.calls.profiles.length,
      failing.calls.settings.length, failing.calls.assigned.length], [0, 0, 0, 0, 0]);
  });

  test("stations public docking profile without settings is repaired and a failed member add is refused", () => {
    const world = F.createStationWorld();
    world.profiles.push({ profileID: 40, corporationID: F.CORP, name: PROFILE_NAME, isDefault: false });
    world.groups.push({ groupID: 7, creatorID: F.CHAR, name: groupNameOf(F.CORP), members: [] });
    const { deploy } = startPolicy(world);
    const result = deploy(F.session(), 1, {});
    assert.equal(world.calls.deploy[0].options.profileID, undefined);
    assert.deepEqual([world.calls.groups.length, world.calls.profiles.length], [0, 0]);
    assert.deepEqual(world.calls.members, [[7, { 0: 0 }]]);
    assert.deepEqual(world.calls.settings, [[F.CORP, 40, [[19, 0, 7]]]]);
    assert.deepEqual(world.calls.assigned, [[F.CORP, 40, [result.data.structureID]]]);

    const broken = F.createStationWorld();
    broken.requireGame(MODULES.groups).exports.addMembers = () => [[0, "GROUP_NOT_FOUND"]];
    startPolicy(broken).deploy(F.session(), 1, {});
    assert.deepEqual([broken.calls.profiles.length, broken.calls.settings.length, broken.calls.assigned.length],
      [0, 0, 0]);
    assert.ok(broken.calls.logs.includes("stations: public docking profile failed - CREATE_FAILED: access group"));
  });

  test("stations deploy leaves other structure types to evejs", () => {
    const world = F.createStationWorld({ typeID: F.ASTRAHUS, structures: [miniOf(1), miniOf(2)] });
    const { deploy } = startPolicy(world);
    const options = { profileID: F.DEFAULT_PROFILE, devFlags: { a: 1 } };
    const session = F.session(F.WORMHOLE);
    deploy(session, 1, options);
    assert.equal(world.calls.deploy.length, 1);
    assert.equal(world.calls.deploy[0].options, options);
    assert.equal(world.calls.deploy[0].session, session);
    assert.deepEqual([world.calls.cores.length, world.calls.services.length, world.calls.profiles.length], [0, 0, 0]);

    const failing = F.createStationWorld({ deployThrows: "CantDeployBlocked" });
    const vendorError = startPolicy(failing);
    assert.throws(() => vendorError.deploy(F.session(), 1, {}), /CantDeployBlocked/);
    assert.equal(failing.calls.cores.length, 0);
  });

  test("stations disabled installs no deployment hook, service guard or timer", () => {
    assert.ok(hookNames({}).includes("stationDeployment"));
    assert.ok(!hookNames({ stationsEnabled: false }).includes("stationDeployment"));

    for (const stationsEnabled of [true, false]) {
      const world = F.createStationWorld();
      const ctx = { settings: cfg({ stationsEnabled }), logger: world.logger, stationPolicy: null };
      const moduleApi = { _load: (request) => (request.endsWith("sovPlayerDeployment") ? world.deployExports : {}) };
      installModuleHook(moduleApi, buildHooks(ctx), world.logger);
      moduleApi._load("../sovereignty/sovPlayerDeployment", { filename: "/srv/server/src/x.js" });
      const exported = world.deployExports.deployStructureFromInventoryItem;
      assert.equal(exported === world.deployOriginal, !stationsEnabled);
      const options = {};
      exported(F.session(), 1, options);
      assert.equal(world.calls.deploy[0].options, options);
    }

    for (const [settings, pillar] of [[{ stationsEnabled: false }, "ok"], [{}, "drift"]]) {
      const world = F.createStationWorld();
      const policies = [];
      const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", ...settings }),
        logger: world.logger, timers: world.timers, setStationPolicy: (p) => policies.push(p) });
      runtime.start({ runProbe: () => ({ passed: true, problems: [], pillars: {} }), moduleCount: 1,
        requireGame: world.requireGame, pillarState: () => pillar });
      assert.equal(world.state.setStructureServiceState, world.serviceOriginal);
      assert.deepEqual([world.timers.started.length, runtime.stationRules], [0, null]);
      assert.ok(policies.every((p) => p === null));
    }
  });
};
