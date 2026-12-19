"use strict";

const assert = require("node:assert/strict");
const { MEDICAL_CLONE_NOTICE, CLONE_BAY_NOTICE, createClonePolicy, makeSetHomeGuard, markCandidates,
  makeCandidatesFilter } = require("../../lib/lossRisk/medicalClone");
const { createMarketPolicy } = require("../../lib/market/policy");
const { MODULES, CLONE_BAY_MODULES, loadMedicalCloneSeams, loadCloneBaySeams,
  installMedicalCloneRule } = require("../../lib/adapter/medicalCloneWrap");
const { createRuntime } = require("../../lib/runtime");
const { cfg } = require("../helpers");

const CALDARI_FACTION = 500001;
const GURISTAS_FACTION = 500010;
const CALDARI_CORP = 1000035;
const GURISTAS_CORP = 1000127;
const CALDARI_STATION = 60003760;
const GURISTAS_STATION = 60001234;
const STRUCTURE_ID = 1030000000001;
const STRUCTURE_NO_BAY = 1030000000002;
const MEDICAL_SERVICE = 6;
const SERVICE_ONLINE = 1;
const SERVICE_OFFLINE = 0;
const PIRATE_FACTIONS = Object.freeze([GURISTAS_FACTION]);
const QUIET_SETTINGS = Object.freeze({ industrySpeedOverride: "off", stationsEnabled: false, gateTollEnabled: false,
  empireMarketEnabled: false, sellTypeGuardEnabled: false, fogOfWarEnabled: false,
  iceAnomaliesEnabled: false, repairCostEnabled: false, insuranceBlockEnabled: false, fullLootEnabled: false,
  empireMarketFreeFactionIds: PIRATE_FACTIONS });

function capture() {
  const lines = [];
  const errors = [];
  const debug = [];
  return { lines, errors, debug, logger: { log: (line) => lines.push(line), logError: (line) => errors.push(line),
    debug: (line) => debug.push(line) } };
}

const FACTION_OF = Object.freeze({ [CALDARI_CORP]: CALDARI_FACTION, [GURISTAS_CORP]: GURISTAS_FACTION });

function fakeWorld() {
  return {
    stations: [{ stationID: CALDARI_STATION, corporationID: CALDARI_CORP },
      { stationID: GURISTAS_STATION, corporationID: GURISTAS_CORP }],
    factionOfCorporation: (corporationID) => FACTION_OF[corporationID] || null,
  };
}

function clonePolicy(structures) {
  const stations = createMarketPolicy({ freeFactionIds: PIRATE_FACTIONS, restrictStructures: false }, fakeWorld());
  return createClonePolicy(stations.stationKind, structures);
}

function fakeStructureModules() {
  const reads = [];
  const records = {
    [STRUCTURE_ID]: { structureID: STRUCTURE_ID, serviceStates: { [MEDICAL_SERVICE]: SERVICE_ONLINE } },
    [STRUCTURE_NO_BAY]: { structureID: STRUCTURE_NO_BAY, serviceStates: { [MEDICAL_SERVICE]: SERVICE_OFFLINE } },
  };
  return {
    reads,
    [CLONE_BAY_MODULES.structures]: { getStructureByID: (id, options) => {
      reads.push(options);
      return records[id] || null;
    } },
    [CLONE_BAY_MODULES.authority]: { structureHasOnlineService: (structure, serviceID) =>
      structure.serviceStates[String(serviceID)] === SERVICE_ONLINE },
    [CLONE_BAY_MODULES.constants]: { STRUCTURE_SERVICE_ID: { MEDICAL: MEDICAL_SERVICE } },
  };
}

function requireFrom(exportsOf) {
  return (relPath) => (exportsOf[relPath] ? { ok: true, exports: exportsOf[relPath] }
    : { ok: false, reason: "file_not_found" });
}

function cloneBayStructures() {
  const modules = fakeStructureModules();
  const loaded = loadCloneBaySeams(requireFrom(modules));
  assert.equal(loaded.ok, true);
  return { reads: modules.reads, structures: loaded.structures };
}

function candidate(stationID, errors) {
  return {
    type: "objectex2",
    header: [[{ type: "token", value: "homestation.types.StationCandidateData" }], { type: "dict", entries: [
      ["errors", { type: "list", items: errors }],
      ["solar_system_id", 30000142],
      ["type_id", 1529],
      ["is_current_station", false],
      ["is_school_hq", false],
      ["id", stationID],
    ] }],
    list: [],
    dict: [],
  };
}

function errorsOf(payloadItem) {
  return payloadItem.header[1].entries.find((entry) => entry[0] === "errors")[1].items;
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

function fakeVendor() {
  const seen = { sets: [], refusals: [] };
  class HomeStationServiceBase {
    Handle_set_home_station(args, session) {
      seen.sets.push({ self: this, args, session });
      return null;
    }

    Handle_get_home_station_candidates() {
      return [candidate(CALDARI_STATION, []), candidate(GURISTAS_STATION, []), candidate(STRUCTURE_ID, [])];
    }
  }
  class HomeStationService extends HomeStationServiceBase {}
  const worldData = {
    getSolarSystems: () => [{ solarSystemID: 30000142, regionID: 10000002 }],
    getStationsForSystem: () => [{ stationID: CALDARI_STATION, corporationID: CALDARI_CORP },
      { stationID: GURISTAS_STATION, corporationID: GURISTAS_CORP }],
  };
  const factionState = { getFactionIDForCorporation: (corporationID) => FACTION_OF[corporationID] || null };
  const machoErrors = {
    throwWrappedUserError(message, values) {
      seen.refusals.push({ message, values });
      throw new Error(message);
    },
  };
  return { seen, HomeStationServiceBase, seams: { HomeStationService, factionState, worldData, machoErrors } };
}

function liveStarter(live) {
  const structureModules = fakeStructureModules();
  const requireGame = requireFrom({ ...structureModules,
    [MODULES.service]: { HomeStationService: live.seams.HomeStationService },
    [MODULES.faction]: live.seams.factionState, [MODULES.world]: live.seams.worldData,
    [MODULES.errors]: live.seams.machoErrors });
  return (settings, pillarState) => {
    const run = capture();
    const runtime = createRuntime({ settings: cfg({ ...QUIET_SETTINGS, ...settings }), logger: run.logger });
    runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1, pillarState,
      requireGame });
    return { runtime, lines: run.lines.filter((line) => line.startsWith("medical clone")) };
  };
}

function trackingGuard(policy) {
  const calls = [];
  const notices = [];
  const guard = makeSetHomeGuard(function original() {
    calls.push({ self: this, args: Array.from(arguments) });
    return "set";
  }, { policy, logger: capture().logger, refuse: (notice) => {
    notices.push(notice);
    throw new Error("refused");
  } });
  return { guard, calls, notices };
}

module.exports = ({ test }) => {
  test("medical clone policy with structures needs an online clone bay in a structure only", () => {
    const { structures, reads } = cloneBayStructures();
    const policy = clonePolicy(structures);
    assert.equal(policy.allows(STRUCTURE_ID), true);
    assert.equal(policy.reasonOf(STRUCTURE_ID), null);
    assert.equal(policy.allows(STRUCTURE_NO_BAY), false);
    assert.equal(policy.reasonOf(STRUCTURE_NO_BAY), "NO_CLONE_BAY");
    assert.equal(policy.allows(GURISTAS_STATION), true);
    assert.equal(policy.allows(CALDARI_STATION), false);
    assert.equal(policy.reasonOf(CALDARI_STATION), "EMPIRE_STATION");
    assert.ok(reads.length > 0 && reads.every((options) => options.refresh === false));
  });

  test("medical clone guard refuses a structure without a clone bay and passes one with it", () => {
    const { guard, calls, notices } = trackingGuard(clonePolicy(cloneBayStructures().structures));
    const service = { name: "home_station" };
    const session = { characterID: 90000001 };
    assert.throws(() => guard.call(service, [STRUCTURE_NO_BAY, false], session), /refused/);
    assert.deepEqual(notices, [CLONE_BAY_NOTICE]);
    assert.equal(calls.length, 0);
    assert.throws(() => guard.call(service, [CALDARI_STATION], session), /refused/);
    assert.deepEqual(notices, [CLONE_BAY_NOTICE, MEDICAL_CLONE_NOTICE]);
    const args = [STRUCTURE_ID, false];
    assert.equal(guard.call(service, args, session, "kw"), "set");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].self, service);
    assert.equal(calls[0].args[0], args);
    assert.deepEqual(calls[0].args, [args, session, "kw"]);
  });

  test("medical clone candidates mark a structure without a clone bay", () => {
    const policy = clonePolicy(cloneBayStructures().structures);
    const payload = deepFreeze([candidate(STRUCTURE_NO_BAY, []), candidate(STRUCTURE_ID, [])]);
    const marked = markCandidates(payload, policy);
    assert.deepEqual(errorsOf(marked[0]), [5]);
    assert.equal(marked[1], payload[1]);
    const withBay = deepFreeze([candidate(STRUCTURE_ID, [])]);
    assert.equal(markCandidates(withBay, policy), withBay);
  });

  test("medical clone without the clone bay switch or seam allows any structure", () => {
    const offVendor = fakeVendor();
    const installed = installMedicalCloneRule({ ...offVendor.seams, structures: cloneBayStructures().structures },
      { settings: cfg({ ...QUIET_SETTINGS, medicalCloneNeedsCloneBay: false }), logger: capture().logger });
    assert.equal(installed.cloneBay, "off");
    new offVendor.seams.HomeStationService().Handle_set_home_station([STRUCTURE_NO_BAY], {});
    assert.equal(offVendor.seen.sets.length, 1);
    installed.restore();

    const live = fakeVendor();
    const startWith = liveStarter(live);
    const service = new live.seams.HomeStationService();
    const off = startWith({ medicalCloneNeedsCloneBay: false }, () => "ok");
    assert.deepEqual(off.lines, ["medical clone: player structures and 1 pirate stations only, "
      + "clone bay check off - disabled"]);
    off.runtime.medicalClone.restore();
    const drift = startWith({}, (pillar) => (pillar === "medicalCloneBay" ? "drift" : "ok"));
    assert.deepEqual(drift.lines, ["medical clone: player structures and 1 pirate stations only, "
      + "clone bay check off - SEAM_UNAVAILABLE: probe"]);
    assert.equal(drift.runtime.medicalClone.cloneBay, "SEAM_UNAVAILABLE");
    service.Handle_set_home_station([STRUCTURE_NO_BAY], {});
    assert.equal(live.seen.sets.length, 1);
    assert.throws(() => service.Handle_set_home_station([CALDARI_STATION], {}), /CustomNotify/);
    assert.deepEqual(service.Handle_get_home_station_candidates([], {}).map(errorsOf), [[5], [], []]);
    drift.runtime.medicalClone.restore();
    const on = startWith({}, () => "ok");
    assert.equal(on.runtime.medicalClone.cloneBay, "on");
    assert.throws(() => service.Handle_set_home_station([STRUCTURE_NO_BAY], {}), /CustomNotify/);
    assert.deepEqual(live.seen.refusals.at(-1), { message: "CustomNotify", values: { notify: CLONE_BAY_NOTICE } });
    on.runtime.medicalClone.restore();
    assert.deepEqual(loadCloneBaySeams(requireFrom({})),
      { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${CLONE_BAY_MODULES.structures}: file_not_found` });
  });

  test("medical clone policy: empire station restricted, pirate station and structure free", () => {
    const policy = clonePolicy();
    assert.equal(policy.allows(CALDARI_STATION), false);
    assert.equal(policy.allows(GURISTAS_STATION), true);
    assert.equal(policy.allows(STRUCTURE_ID), true);
  });

  test("medical clone set guard refuses empire stations and passes the rest unchanged", () => {
    const calls = [];
    const notices = [];
    const { logger, debug } = capture();
    const guard = makeSetHomeGuard(function original() {
      calls.push({ self: this, args: Array.from(arguments) });
      return null;
    }, { policy: clonePolicy(), logger, refuse: (notice) => {
      notices.push(notice);
      throw new Error("refused");
    } });
    const service = { name: "home_station" };
    const session = { characterID: 90000001 };
    assert.throws(() => guard.call(service, [CALDARI_STATION, false], session), /refused/);
    assert.deepEqual(notices, [MEDICAL_CLONE_NOTICE]);
    assert.equal(calls.length, 0);
    assert.deepEqual(debug, [`medical clone: refused station=${CALDARI_STATION} char=90000001 reason=EMPIRE_STATION`]);
    const pirateArgs = [GURISTAS_STATION, true];
    const structureArgs = [STRUCTURE_ID, false];
    assert.equal(guard.call(service, pirateArgs, session, "kw"), null);
    assert.equal(guard.call(service, structureArgs, session), null);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].self, service);
    assert.equal(calls[0].args[0], pirateArgs);
    assert.deepEqual(calls[0].args, [pirateArgs, session, "kw"]);
    assert.equal(calls[1].args[0], structureArgs);
    assert.equal(notices.length, 1);
  });

  test("medical clone candidates get the invalid candidate error only at empire stations", () => {
    const policy = clonePolicy();
    const payload = deepFreeze([candidate(CALDARI_STATION, []), candidate(GURISTAS_STATION, [2]),
      candidate(STRUCTURE_ID, []), candidate(CALDARI_STATION + 1, [5])]);
    const marked = markCandidates(payload, policy);
    assert.notEqual(marked, payload);
    assert.deepEqual(errorsOf(marked[0]), [5]);
    assert.equal(marked[1], payload[1]);
    assert.equal(marked[2], payload[2]);
    assert.equal(marked[3], payload[3]);
    assert.deepEqual(errorsOf(payload[0]), []);
    const empireTwice = deepFreeze([candidate(CALDARI_STATION, [5])]);
    assert.equal(markCandidates(empireTwice, policy), empireTwice);
    assert.deepEqual(errorsOf(markCandidates(empireTwice, policy)[0]), [5]);
    const allowed = deepFreeze([candidate(GURISTAS_STATION, [])]);
    assert.equal(markCandidates(allowed, policy), allowed);
    const strange = { type: "list", items: [] };
    assert.equal(markCandidates(strange, policy), strange);
    const odd = [{ type: "objectex2", header: [] }, null];
    assert.equal(markCandidates(odd, policy), odd);

    const { logger, errors } = capture();
    const filter = makeCandidatesFilter(() => payload, { policy: { allows: () => {
      throw new Error("policy broken");
    } }, logger });
    assert.equal(filter([], {}), payload);
    assert.equal(errors.length, 1);
  });

  test("medical clone install wraps the subclass, restores the base methods and follows the switch", () => {
    const vendor = fakeVendor();
    const { HomeStationService } = vendor.seams;
    const baseSet = vendor.HomeStationServiceBase.prototype.Handle_set_home_station;
    const baseCandidates = vendor.HomeStationServiceBase.prototype.Handle_get_home_station_candidates;
    const installed = installMedicalCloneRule(vendor.seams, { settings: cfg(QUIET_SETTINGS), logger: capture().logger });
    assert.equal(installed.ok, true);
    assert.equal(installed.pirateStations, 1);
    assert.ok(Object.prototype.hasOwnProperty.call(HomeStationService.prototype, "Handle_set_home_station"));
    assert.equal(vendor.HomeStationServiceBase.prototype.Handle_set_home_station, baseSet);
    const service = new HomeStationService();
    assert.throws(() => service.Handle_set_home_station([CALDARI_STATION], {}), /CustomNotify/);
    assert.deepEqual(vendor.seen.refusals, [{ message: "CustomNotify", values: { notify: MEDICAL_CLONE_NOTICE } }]);
    service.Handle_set_home_station([GURISTAS_STATION, true], {});
    assert.equal(vendor.seen.sets.length, 1);
    assert.deepEqual(service.Handle_get_home_station_candidates([], {}).map(errorsOf), [[5], [], []]);
    assert.equal(installMedicalCloneRule(vendor.seams, { settings: cfg(QUIET_SETTINGS) }).reason, "already_wrapped");
    assert.equal(installed.restore(), true);
    assert.ok(!Object.prototype.hasOwnProperty.call(HomeStationService.prototype, "Handle_set_home_station"));
    assert.ok(!Object.prototype.hasOwnProperty.call(HomeStationService.prototype, "Handle_get_home_station_candidates"));
    assert.equal(HomeStationService.prototype.Handle_set_home_station, baseSet);
    assert.equal(HomeStationService.prototype.Handle_get_home_station_candidates, baseCandidates);

    const live = fakeVendor();
    const startWith = liveStarter(live);
    const own = () => Object.prototype.hasOwnProperty.call(live.seams.HomeStationService.prototype,
      "Handle_set_home_station");
    const disabled = startWith({ medicalCloneRuleEnabled: false }, () => "ok");
    assert.deepEqual(disabled.lines, ["medical clone: off - disabled"]);
    assert.equal(own(), false);
    const drift = startWith({}, (pillar) => (pillar === "medicalClone" ? "drift" : "ok"));
    assert.deepEqual(drift.lines, ["medical clone: off - SEAM_UNAVAILABLE: probe"]);
    assert.equal(own(), false);
    const on = startWith({}, () => "ok");
    assert.deepEqual(on.lines, ["medical clone: player structures and 1 pirate stations only, clone bay required"]);
    assert.equal(own(), true);
    on.runtime.medicalClone.restore();
    assert.equal(own(), false);
    const none = startWith({ empireMarketFreeFactionIds: [500099] }, () => "ok");
    assert.deepEqual(none.lines, ["medical clone: player structures and 0 pirate stations only, clone bay required",
      "medical clone: warning - no NPC station belongs to a free faction, homes only in player structures with an "
        + "online clone bay"]);
    none.runtime.medicalClone.restore();
    const noBayCheck = startWith({ empireMarketFreeFactionIds: [500099], medicalCloneNeedsCloneBay: false }, () => "ok");
    assert.equal(noBayCheck.lines[1],
      "medical clone: warning - no NPC station belongs to a free faction, homes only in player structures");
    noBayCheck.runtime.medicalClone.restore();
    const empty = startWith({ empireMarketFreeFactionIds: [] }, () => "ok");
    assert.deepEqual(empty.lines, ["medical clone: player structures and 0 pirate stations only, clone bay required"]);
    empty.runtime.medicalClone.restore();
    assert.deepEqual(loadMedicalCloneSeams(() => ({ ok: false, reason: "file_not_found" })),
      { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${MODULES.service}: file_not_found` });
  });
};
