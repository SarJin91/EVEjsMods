"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { MODULES } = require("../../lib/founding/seams");
const { installCorporationRefund, refundKeyOf } = require("../../lib/founding/corporation");
const { installFreeAlliance, foundingOperationIdOf } = require("../../lib/founding/alliance");
const { installSkillGrant, createSkillGrant, FOUNDING_SKILL_TYPE_IDS } = require("../../lib/founding/skills");
const { STATE_MODULE, STORE_MODULE } = require("../../lib/adapter/structureTypes");
const { STATION_TYPES } = require("../../lib/stations/types");
const { createRuntime } = require("../../lib/runtime");
const { cfg, SERVER_SRC } = require("../helpers");

const vendorCodec = require(path.join(SERVER_SRC, "network", "tcp", "utils", "marshal.js"));

const CHAR = 90000001;
const NPC_CORP = 1000044;
const PLAYER_CORP = 98000001;
const NEW_CORP = 98000002;
const ACCOUNT = 7;
const FEE = 1599800;
const ALLIANCE = 99000001;
const STARTER_SKILL = 3300;
const ALLIANCE_ARGS =Object.freeze(["  Free Folk ", "frf", "desc", "http://x"]);

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createVendor(opts = {}) {
  const calls = { original: [], wallet: [], create: [], notify: [], bills: [], grants: [], reads: 0, ensures: 0,
    logs: [] };
  const characters = { [CHAR]: { corporationID: NPC_CORP, accountId: ACCOUNT } };
  const corporations = { [NPC_CORP]: { ceoID: 3000001 }, [PLAYER_CORP]: { ceoID: CHAR } };
  const receipts = new Set();
  const skillLevels = new Map(opts.skills || [[STARTER_SKILL, 3]]);
  const wallet = { balance: 0 };

  class Registry {
    Handle_AddCorporation(args, session) {
      calls.original.push(["AddCorporation", args, session]);
      if (opts.addResult !== undefined) return opts.addResult;
      characters[CHAR].corporationID = NEW_CORP;
      corporations[NEW_CORP] = { ceoID: CHAR };
      return Promise.resolve({ corporationID: NEW_CORP });
    }

    async Handle_CreateAlliance(args, session) {
      calls.original.push(["CreateAlliance", args, session]);
      return "vendor alliance";
    }
  }

  class CharService {
    Handle_SelectCharacterID(args, session, kwargs) {
      calls.original.push(["SelectCharacterID", args, session, kwargs]);
      return "selected";
    }
  }

  const structureRows = [{ typeID: 35832, structureFamily: "citadel", structureSize: "STRUCTURE_SIZE_MEDIUM" }];
  const exportsByPath = {
    [MODULES.registry]: Registry,
    [MODULES.charService]: CharService,
    [MODULES.runtimeState]: {
      normalizeText: (value, fallback) => (value === undefined || value === null ? fallback : String(value)),
      createAllianceWithRuntime: (characterID, corporationID, options) => {
        calls.create.push({ characterID, corporationID, options });
        if (opts.createFails) {
          return { success: false, errorMsg: typeof opts.createFails === "string" ? opts.createFails
            : "ALLIANCE_NAME_TAKEN" };
        }
        return { success: true, data: { allianceID: ALLIANCE, allianceRecord: { createdAt: "133000000000000000" } } };
      },
    },
    [MODULES.eligibility]: {
      normalizeAllianceFormationOptions: (o) => ({ name: o.name.trim(), shortName: o.shortName.trim().toUpperCase(),
        description: o.description, url: o.url }),
      checkAllianceFormationEligibility: () => opts.eligibility || { success: true },
    },
    [MODULES.foundingState]: { getPendingAllianceFounding: () => opts.pending || null },
    [MODULES.authority]: {
      getPersistedCorporationAuthority: () => (opts.authority !== undefined ? opts.authority
        : { characterID: CHAR, corporationID: PLAYER_CORP, isCEO: true }),
    },
    [MODULES.notifications]: {
      buildCorporationSnapshot: (id) => ({ snapshotOf: id }),
      notifyAllianceChanged: (...args) => calls.notify.push(["alliance", ...args]),
      notifyAllianceMemberChanged: (...args) => calls.notify.push(["member", ...args]),
      notifyCorporationChanged: (...args) => calls.notify.push(["corporation", ...args]),
    },
    [MODULES.maintenance]: {
      ensureAllianceMaintenanceBill: (id, options) => {
        calls.bills.push([id, options]);
        return { success: true, data: { billID: 1 } };
      },
    },
    [MODULES.corporationFounding]: { CORPORATION_FOUNDING_COST: FEE },
    [MODULES.corporations]: { getCorporationRecord: (id) => corporations[id] || null },
    [MODULES.characters]: { getCharacterRecord: (id) => characters[id] || null },
    [MODULES.wallet]: {
      JOURNAL_ENTRY_TYPE: { CORPORATION_REGISTRATION_FEE: 39 },
      adjustCharacterBalanceAsync: (charId, amount, options, metadata) => {
        calls.wallet.push({ charId, amount, options, metadata });
        const duplicate = receipts.has(options.idempotencyKey);
        if (!duplicate) {
          receipts.add(options.idempotencyKey);
          wallet.balance += amount;
        }
        return Promise.resolve({ success: true, duplicate });
      },
    },
    [MODULES.skills]: {
      getCharacterSkillMap: () => {
        calls.reads += 1;
        return new Map([...skillLevels].map(([typeID, level]) => [typeID, { typeID, trainedSkillLevel: level }]));
      },
      grantCharacterSkillLevels: (charId, list) => {
        calls.grants.push({ charId, list });
        if (opts.grantThrows) throw new Error("store locked");
        for (const entry of list) skillLevels.set(entry.typeID, entry.level);
        return list;
      },
      ensureCharacterSkills: () => {
        calls.ensures += 1;
        if (skillLevels.size === 0 && opts.suppressed !== true) {
          for (const [typeID, level] of opts.bootstrap || []) skillLevels.set(typeID, level);
        }
        return [];
      },
      getSkillTypeByID: (typeID) => ((opts.unknownSkills || []).includes(typeID) ? null : { typeID }),
    },
    [MODULES.errors]: {
      throwWrappedUserError: (name, values) => {
        const err = new Error(name);
        err.values = values;
        throw err;
      },
    },
    [MODULES.codec]: vendorCodec,
    [STATE_MODULE]: {
      getStructureTypes: () => structureRows,
      getStructureTypeByID: (id) => (STATION_TYPES[id] ? { structureFamily: "citadel",
        structureSize: STATION_TYPES[id].structureSize } : null),
      clearStructureCaches() {},
    },
    [STORE_MODULE]: {
      mayMutateTable: () => opts.stationsWritable !== false,
      read: () => ({ success: true, data: { structureTypes: structureRows } }),
      write: () => ({ success: true }),
    },
  };
  const requireGame = (relPath) => (exportsByPath[relPath] ? { ok: true, exports: exportsByPath[relPath] }
    : { ok: false, reason: "file_not_found" });
  const logger = { log: (line) => calls.logs.push(line), logError: (line) => calls.logs.push(line),
    debug: (line) => calls.logs.push(`debug ${line}`) };
  const originals = {
    add: Registry.prototype.Handle_AddCorporation,
    alliance: Registry.prototype.Handle_CreateAlliance,
    select: CharService.prototype.Handle_SelectCharacterID,
  };
  const grants = [{ name: "founding", grant: createSkillGrant({ requireGame }) }];
  return { calls, characters, wallet, skillLevels, Registry, CharService, requireGame, logger, originals,
    deps: { requireGame, logger, grants } };
}

function grantWith(vendor, name, levels) {
  return { requireGame: vendor.requireGame, logger: vendor.logger,
    grants: [{ name, grant: createSkillGrant({ requireGame: vendor.requireGame, levels }) }] };
}

function startRuntime(vendor, settings) {
  const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", ...settings }), logger: vendor.logger });
  runtime.start({
    runProbe: () => ({ passed: true, problems: [], pillars: {} }),
    moduleCount: 1,
    requireGame: vendor.requireGame,
    pillarState: () => "ok",
  });
  return runtime;
}

function methodsAreVendor(vendor) {
  assert.equal(vendor.Registry.prototype.Handle_AddCorporation, vendor.originals.add);
  assert.equal(vendor.Registry.prototype.Handle_CreateAlliance, vendor.originals.alliance);
  assert.equal(vendor.CharService.prototype.Handle_SelectCharacterID, vendor.originals.select);
}

module.exports = ({ test }) => {
  test("founding corporation fee refunded once after a successful founding", async () => {
    const vendor = createVendor();
    assert.equal(installCorporationRefund(vendor.deps).ok, true);
    const service = new vendor.Registry();
    const session = { characterID: CHAR, corporationID: NPC_CORP };
    const args = ["Corp", "TICK"];
    const value = await service.Handle_AddCorporation(args, session);
    await tick();
    assert.deepEqual(value, { corporationID: NEW_CORP });
    assert.equal(vendor.calls.original[0][1], args);
    assert.equal(vendor.calls.wallet.length, 1);
    const call = vendor.calls.wallet[0];
    assert.deepEqual([call.charId, call.amount, call.options.idempotencyKey, call.options.entryTypeID,
      call.options.referenceID], [CHAR, FEE, `outlands:corp-founding-refund:${NEW_CORP}`, 39, NEW_CORP]);
    assert.equal(refundKeyOf(NEW_CORP), call.options.idempotencyKey);
    assert.ok(vendor.calls.logs.includes(`founding: corporation ${NEW_CORP} fee refunded`));

    await service.Handle_AddCorporation(args, { characterID: CHAR, corporationID: NPC_CORP });
    await tick();
    assert.equal(vendor.wallet.balance, FEE);
    assert.equal(vendor.calls.logs.filter((line) => line.endsWith("fee refunded")).length, 1);

    const deferred = createVendor({ addResult: Promise.resolve(null) });
    installCorporationRefund(deferred.deps);
    assert.equal(await new deferred.Registry().Handle_AddCorporation([], session), null);
    await tick();
    assert.equal(deferred.calls.wallet.length, 0);
    assert.ok(deferred.calls.logs.includes("founding: corporation founding deferred - no refund"));

    const refused = createVendor({ addResult: Promise.reject(new Error("NotEnoughMoney")) });
    installCorporationRefund(refused.deps);
    await assert.rejects(new refused.Registry().Handle_AddCorporation([], session), /NotEnoughMoney/);
    assert.equal(refused.calls.wallet.length, 0);
    assert.deepEqual(installCorporationRefund(vendor.deps), { ok: false, reason: "already_wrapped",
      detail: "already_wrapped" });
  });

  test("founding alliance created free by an eligible ceo", async () => {
    const vendor = createVendor();
    assert.equal(installFreeAlliance(vendor.deps).ok, true);
    const session = { characterID: CHAR, corporationID: PLAYER_CORP };
    const result = await new vendor.Registry().Handle_CreateAlliance([...ALLIANCE_ARGS], session);
    assert.equal(result, ALLIANCE);
    assert.equal(vendor.calls.original.length, 0);
    assert.equal(vendor.calls.wallet.length, 0);
    assert.deepEqual(vendor.calls.create, [{ characterID: CHAR, corporationID: PLAYER_CORP, options: {
      name: "Free Folk", shortName: "FRF", description: "desc", url: "http://x",
      foundingOperationID: `outlands-alliance:${PLAYER_CORP}:free folk` } }]);
    assert.equal(foundingOperationIdOf(PLAYER_CORP, "Free Folk"), `outlands-alliance:${PLAYER_CORP}:free folk`);
    assert.deepEqual(vendor.calls.bills, [[ALLIANCE, { baseFileTime: "133000000000000000" }]]);
    assert.deepEqual(vendor.calls.notify, [["alliance", ALLIANCE, null], ["member", ALLIANCE, PLAYER_CORP, null],
      ["corporation", PLAYER_CORP, { snapshotOf: PLAYER_CORP }]]);
    assert.ok(vendor.calls.logs.includes(`founding: alliance ${ALLIANCE} created free`));

    const failing = createVendor({ createFails: true });
    installFreeAlliance(failing.deps);
    assert.throws(() => new failing.Registry().Handle_CreateAlliance([...ALLIANCE_ARGS], session),
      (err) => err.message === "CustomNotify" && err.values.notify === "That alliance name is already taken.");
    assert.deepEqual([failing.calls.notify.length, failing.calls.wallet.length], [0, 0]);
    assert.ok(failing.calls.logs.includes(`founding: alliance for ${PLAYER_CORP} failed - ALLIANCE_NAME_TAKEN`));

    const unknown = createVendor({ createFails: "ALLIANCE_RUNTIME_FAILED" });
    installFreeAlliance(unknown.deps);
    assert.throws(() => new unknown.Registry().Handle_CreateAlliance([...ALLIANCE_ARGS], session),
      (err) => err.values.notify === "The alliance could not be created. Please try again later.");
  });

  test("founding alliance falls back to evejs when conditions fail", async () => {
    const cases = [
      { authority: null },
      { authority: { characterID: CHAR, corporationID: PLAYER_CORP, isCEO: false } },
      { pending: { corporationID: PLAYER_CORP } },
      { eligibility: { success: false, errorMsg: "EMPIRE_CONTROL_LEVEL_REQUIRED" } },
    ];
    for (const opts of cases) {
      const vendor = createVendor(opts);
      installFreeAlliance(vendor.deps);
      const args = [...ALLIANCE_ARGS];
      const session = { characterID: CHAR, corporationID: PLAYER_CORP };
      assert.equal(await new vendor.Registry().Handle_CreateAlliance(args, session), "vendor alliance");
      assert.equal(vendor.calls.original.length, 1, JSON.stringify(opts));
      assert.equal(vendor.calls.original[0][1], args);
      assert.equal(vendor.calls.original[0][2], session);
      assert.deepEqual([vendor.calls.create.length, vendor.calls.wallet.length, vendor.calls.notify.length], [0, 0, 0]);
    }
  });

  test("founding skills granted before character selection", () => {
    const vendor = createVendor();
    assert.equal(installSkillGrant(vendor.deps).ok, true);
    const service = new vendor.CharService();
    const session = { userid: ACCOUNT };
    assert.equal(service.Handle_SelectCharacterID([CHAR], session, null), "selected");
    assert.deepEqual(vendor.calls.grants, [{ charId: CHAR,
      list: FOUNDING_SKILL_TYPE_IDS.map((typeID) => ({ typeID, level: 5 })) }]);
    assert.deepEqual(FOUNDING_SKILL_TYPE_IDS, [3363, 3731, 3732]);
    assert.ok(vendor.calls.logs.includes(`debug skills: founding granted 3 to ${CHAR}`));
    const reads = vendor.calls.reads;
    service.Handle_SelectCharacterID([], session, { type: "dict", entries: [[Buffer.from("charID"), CHAR]] });
    assert.deepEqual([vendor.calls.grants.length, vendor.calls.reads, vendor.calls.original.length], [1, reads, 2]);

    const foreign = createVendor();
    installSkillGrant(foreign.deps);
    new foreign.CharService().Handle_SelectCharacterID([CHAR], { userid: ACCOUNT + 1 }, null);
    assert.deepEqual([foreign.calls.grants.length, foreign.calls.original.length], [0, 1]);

    const broken = createVendor({ grantThrows: true });
    installSkillGrant(broken.deps);
    const args = [CHAR];
    assert.equal(new broken.CharService().Handle_SelectCharacterID(args, session, null), "selected");
    assert.equal(broken.calls.original[0][1], args);
    assert.ok(broken.calls.logs.some((line) => line.startsWith("skills: founding failed - GRANT_FAILED")));
    assert.deepEqual(installSkillGrant({ ...vendor.deps, grants: [] }), { ok: false, reason: "NO_GRANTS" });
  });

  test("starter skills only raise levels", () => {
    const vendor = createVendor({ skills: [[3386, 5], [32918, 1]] });
    const deps = grantWith(vendor, "starter", [{ typeID: 3386, level: 3 }, { typeID: 32918, level: 3 }]);
    assert.equal(installSkillGrant(deps).ok, true);
    assert.equal(new vendor.CharService().Handle_SelectCharacterID([CHAR], { userid: ACCOUNT }, null), "selected");
    assert.deepEqual(vendor.calls.grants, [{ charId: CHAR, list: [{ typeID: 32918, level: 3 }] }]);
    assert.deepEqual([vendor.skillLevels.get(3386), vendor.skillLevels.get(32918)], [5, 3]);
    assert.ok(vendor.calls.logs.includes(`debug skills: starter granted 1 to ${CHAR}`));
  });

  test("starter skills bootstrap a new character before the grant", () => {
    const vendor = createVendor({ skills: [], bootstrap: [[STARTER_SKILL, 1]] });
    assert.equal(installSkillGrant(vendor.deps).ok, true);
    const service = new vendor.CharService();
    const session = { userid: ACCOUNT };
    assert.equal(service.Handle_SelectCharacterID([CHAR], session, null), "selected");
    assert.equal(vendor.calls.ensures, 1);
    assert.deepEqual(vendor.calls.grants, [{ charId: CHAR,
      list: FOUNDING_SKILL_TYPE_IDS.map((typeID) => ({ typeID, level: 5 })) }]);

    const suppressed = createVendor({ skills: [], bootstrap: [[STARTER_SKILL, 1]], suppressed: true });
    installSkillGrant(suppressed.deps);
    const blocked = new suppressed.CharService();
    assert.equal(blocked.Handle_SelectCharacterID([CHAR], session, null), "selected");
    assert.deepEqual([suppressed.calls.ensures, suppressed.calls.grants.length], [1, 0]);
    assert.ok(suppressed.calls.logs.includes(`debug skills: founding deferred - ${CHAR} has no skills yet`));
    suppressed.skillLevels.set(STARTER_SKILL, 1);
    blocked.Handle_SelectCharacterID([CHAR], session, null);
    assert.equal(suppressed.calls.grants.length, 1);
  });

  test("one select wrap serves founding and starter grants", () => {
    const session = { userid: ACCOUNT };
    const both = createVendor();
    const runtime = startRuntime(both, {});
    assert.equal(runtime.skillGrants.ok, true);
    assert.ok(both.calls.logs.includes("skills: founding on, starter on (7 skills)"));
    const service = new both.CharService();
    assert.equal(service.Handle_SelectCharacterID([CHAR], session, null), "selected");
    assert.deepEqual(both.calls.grants.map((grant) => grant.list.map((entry) => `${entry.typeID}:${entry.level}`)), [
      ["3363:5", "3731:5", "3732:5"],
      ["3386:3", "3393:2", "3416:2", "3436:2", "3438:2", "24241:2", "32918:3"]]);
    service.Handle_SelectCharacterID([CHAR], session, null);
    assert.deepEqual([both.calls.grants.length, both.calls.original.length], [2, 2]);

    const starterOnly = createVendor();
    const alone = startRuntime(starterOnly, { stationsEnabled: false });
    assert.equal(alone.skillGrants.ok, true);
    assert.notEqual(starterOnly.CharService.prototype.Handle_SelectCharacterID, starterOnly.originals.select);
    assert.ok(starterOnly.calls.logs.includes("skills: founding off, starter on (7 skills)"));
    new starterOnly.CharService().Handle_SelectCharacterID([CHAR], session, null);
    assert.equal(starterOnly.calls.grants.length, 1);

    const none = createVendor();
    const off = startRuntime(none, { stationGrantSkills: false, starterSkillsEnabled: false });
    assert.deepEqual(off.skillGrants, { ok: false, reason: "DISABLED" });
    assert.equal(none.CharService.prototype.Handle_SelectCharacterID, none.originals.select);
    assert.ok(none.calls.logs.includes("skills: off"));
  });

  test("unknown starter skill is skipped once", () => {
    const vendor = createVendor({ unknownSkills: [99999] });
    const runtime = startRuntime(vendor, { stationGrantSkills: false, starterKitMiningEnabled: false,
      starterSurvivalSkillLevels: ["99999:2", "3393:2"] });
    assert.equal(runtime.skillGrants.ok, true);
    const service = new vendor.CharService();
    service.Handle_SelectCharacterID([CHAR], { userid: ACCOUNT }, null);
    service.Handle_SelectCharacterID([CHAR], { userid: ACCOUNT }, null);
    assert.deepEqual(vendor.calls.grants, [{ charId: CHAR, list: [{ typeID: 3393, level: 2 }] }]);
    assert.equal(vendor.calls.logs.filter((line) => line === "skills: type 99999 is not a skill - skipped").length, 1);
    assert.equal(vendor.calls.logs.filter((line) => /skills: .*failed/.test(line)).length, 0);
    assert.ok(vendor.calls.logs.includes("skills: founding off, starter on (1 skill)"));
  });

  test("founding skills read the character id from a keyword with a buffer key", () => {
    const session = { userid: ACCOUNT };
    for (const kwargs of [
      { type: "dict", entries: [[Buffer.from("charID"), CHAR]] },
      { type: "dict", entries: [[Buffer.from("characterID"), BigInt(CHAR)]] },
      { type: "dict", entries: [[{ type: "wstring", value: "charID" }, { type: "wstring", value: String(CHAR) }]] },
      { characterID: CHAR },
    ]) {
      const vendor = createVendor();
      assert.equal(installSkillGrant(vendor.deps).ok, true);
      assert.equal(new vendor.CharService().Handle_SelectCharacterID([], session, kwargs), "selected");
      assert.deepEqual(vendor.calls.grants.map((grant) => grant.charId), [CHAR], JSON.stringify(Object.keys(kwargs)));
    }

    for (const [args, kwargs] of [[[String(CHAR)], null], [[], { charID: String(CHAR) }]]) {
      const plain = createVendor();
      assert.equal(installSkillGrant(plain.deps).ok, true);
      assert.equal(new plain.CharService().Handle_SelectCharacterID(args, session, kwargs), "selected");
      assert.deepEqual(plain.calls.grants.map((grant) => grant.charId), [CHAR], "plain string id");
    }

    const vendor = createVendor();
    installSkillGrant(vendor.deps);
    const service = new vendor.CharService();
    for (const [args, kwargs] of [
      [[], null],
      [[{ type: "list", items: [] }], { type: "dict", entries: [[Buffer.from("other"), CHAR]] }],
      [["12abc"], { type: "dict", entries: "broken" }],
      [[-CHAR], { charID: 1.5 }],
      [undefined, { type: "dict", entries: [7] }],
    ]) {
      assert.equal(service.Handle_SelectCharacterID(args, session, kwargs), "selected");
    }
    assert.deepEqual([vendor.calls.grants.length, vendor.calls.original.length], [0, 5]);
    assert.equal(vendor.calls.logs.filter((line) => line.startsWith("skills: ")).length, 5);
  });

  test("founding skills read every supported character id shape", () => {
    const session = { userid: ACCOUNT };
    for (const [args, kwargs] of [
      [[Buffer.from(String(CHAR))], null],
      [[{ type: "wstring", value: String(CHAR) }], null],
      [[BigInt(CHAR)], null],
      [[], { type: "dict", entries: [["charID", CHAR]] }],
      [[], { type: "dict", entries: [["characterID", Buffer.from(String(CHAR))]] }],
      [[0], { charID: CHAR }],
      [["abc"], { type: "dict", entries: [[Buffer.from("charID"), "x"], [Buffer.from("characterID"), CHAR]] }],
    ]) {
      const vendor = createVendor();
      assert.equal(installSkillGrant(vendor.deps).ok, true);
      assert.equal(new vendor.CharService().Handle_SelectCharacterID(args, session, kwargs), "selected");
      assert.deepEqual(vendor.calls.grants.map((grant) => grant.charId), [CHAR], String(args && args[0]));
    }

    const vendor = createVendor();
    installSkillGrant(vendor.deps);
    const service = new vendor.CharService();
    for (const args of [[BigInt(Number.MAX_SAFE_INTEGER) + 1n], [0n], [Buffer.from("0")], [true], [{ value: CHAR }]]) {
      assert.equal(service.Handle_SelectCharacterID(args, session, null), "selected");
    }
    assert.deepEqual([vendor.calls.grants.length, vendor.calls.original.length], [0, 5]);
  });

  test("founding disabled leaves evejs handlers untouched", async () => {
    for (const settings of [{ stationsEnabled: false }, { stationFreeCorporation: false, stationFreeAlliance: false,
      stationGrantSkills: false }]) {
      const vendor = createVendor();
      startRuntime(vendor, { ...settings, starterSkillsEnabled: false });
      methodsAreVendor(vendor);
    }
    const noStations = createVendor({ stationsWritable: false });
    const runtime = startRuntime(noStations, { starterSkillsEnabled: false });
    assert.equal(runtime.stations.ok, false);
    assert.deepEqual(runtime.founding, { ok: false, reason: "STATIONS_OFF" });
    methodsAreVendor(noStations);
    await new noStations.Registry().Handle_AddCorporation([], { characterID: CHAR, corporationID: NPC_CORP });
    new noStations.CharService().Handle_SelectCharacterID([CHAR], { userid: ACCOUNT }, null);
    await tick();
    assert.deepEqual([noStations.calls.wallet.length, noStations.calls.grants.length], [0, 0]);

    for (const [setting, key] of [["stationFreeCorporation", "add"], ["stationFreeAlliance", "alliance"],
      ["stationGrantSkills", "select"]]) {
      const vendor = createVendor();
      const started = startRuntime(vendor, { [setting]: false, starterSkillsEnabled: false });
      assert.equal(started.founding.ok, true);
      const current = { add: vendor.Registry.prototype.Handle_AddCorporation,
        alliance: vendor.Registry.prototype.Handle_CreateAlliance,
        select: vendor.CharService.prototype.Handle_SelectCharacterID };
      for (const name of Object.keys(current)) {
        assert.equal(current[name] === vendor.originals[name], name === key, `${setting} ${name}`);
      }
    }
  });
};
