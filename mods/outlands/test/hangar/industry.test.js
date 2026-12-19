"use strict";

const assert = require("node:assert/strict");
const { MODULES: GUARD_MODULES, TARGETS } = require("../../lib/hangar/guards");
const { MODULES, installIndustryGuard } = require("../../lib/hangar/industryGuard");
const { outputVolumeOf } = require("../../lib/hangar/jobOutput");
const { startHangarLimits, describeHangarLimits } = require("../../lib/stations/index");
const { cfg } = require("../helpers");

const CHAR = 90000001;
const CORP = 98000001;
const SHELTER = 1001;
const ASTRAHUS = 2002;
const HANGAR = 4;
const MINERAL = 34;
const PRODUCT = 600;
const BIG_PRODUCT = 601;
const BLUEPRINT = 700;
const COPY_BLUEPRINT = 701;
const VOLUMES = { [MINERAL]: 0.01, [PRODUCT]: 200, [BIG_PRODUCT]: 300, [BLUEPRINT]: 0.01, [COPY_BLUEPRINT]: 0.01 };
const ACTIVITY = Object.freeze({ MANUFACTURING: 1, RESEARCH_TIME: 3, RESEARCH_MATERIAL: 4, COPYING: 5, INVENTION: 8,
  REACTION: 9 });
const STATUS = Object.freeze({ INSTALLED: 1, READY: 3, DELIVERED: 101, CANCELLED: 102, REVERTED: 103 });
const DEFINITIONS = {
  [BLUEPRINT]: { activities: { manufacturing: { products: [{ typeID: PRODUCT, quantity: 1 }] },
    invention: { products: [{ typeID: COPY_BLUEPRINT, quantity: 1 }, { typeID: PRODUCT, quantity: 2 }] } } },
  [COPY_BLUEPRINT]: { activities: { manufacturing: { products: [{ typeID: BIG_PRODUCT, quantity: 1 }] } } },
};
const NOTICE = "Outlands Shelter hangar: 1,000 m3 per pilot. Job output counts too.";

function createIndustryWorld({ items = [], jobs = [], quote = {} } = {}) {
  const calls = { list: 0, quotes: 0, originals: [] };
  const state = { items: new Map(items.map((item) => [item.itemID, { flagID: HANGAR, ownerID: CHAR, singleton: 0,
    ...item }])), jobs: [...jobs], pending: null, quote: null };
  state.quote = { success: true, quote: { activityID: ACTIVITY.MANUFACTURING, ownerID: CHAR, runs: 2,
    blueprint: { typeID: BLUEPRINT }, productTypeID: PRODUCT, outputLocation: { itemID: SHELTER, flagID: HANGAR },
    inputLocation: { itemID: 5555, flagID: HANGAR }, materialMap: {}, ...quote } };
  const itemStore = {
    listOwnedItems(ownerID, options) {
      calls.list += 1;
      return [...state.items.values()].filter((item) => item.ownerID === ownerID
        && item.locationID === options.locationID).map((item) => ({ ...item }));
    },
    findItemById: (id) => (state.items.has(Number(id)) ? { ...state.items.get(Number(id)) } : null),
    getInventoryItemUnitVolume: (item) => VOLUMES[item.typeID] || 0,
    isCargoContainerInventoryItem: () => false,
  };
  class Manager {
    async Handle_InstallJob(args, session) {
      calls.originals.push([args[0], session.characterID]);
      if (state.quote.success !== true) throw new Error("vendor validation");
      return 777;
    }
  }
  const original = Manager.prototype.Handle_InstallJob;
  const exportsByPath = {
    [MODULES.manager]: Manager,
    [MODULES.runtime]: {
      quoteIndustryJob: () => {
        calls.quotes += 1;
        return state.quote;
      },
      listJobsByOwner: (ownerID) => state.jobs.filter((job) => job.ownerID === ownerID),
    },
    [MODULES.payloads]: { parseIndustryRequest: (raw) => ({ ...raw }) },
    [MODULES.staticData]: { getBlueprintDefinitionByTypeID: (typeID) => DEFINITIONS[typeID] || null },
    [MODULES.constants]: { INDUSTRY_ACTIVITY: ACTIVITY, INDUSTRY_STATUS: STATUS },
    [MODULES.settlements]: { getPendingIndustryInstallSettlement: () => state.pending },
    [MODULES.items]: itemStore,
    [MODULES.errors]: {
      throwWrappedUserError: (name, values) => {
        const err = new Error(name);
        err.values = values;
        throw err;
      },
    },
  };
  const requireGame = (relPath) => (exportsByPath[relPath] ? { ok: true, exports: exportsByPath[relPath] }
    : { ok: false, reason: "file_not_found" });
  const logs = [];
  const logger = { log: (line) => logs.push(line), debug: (line) => logs.push(`debug ${line}`) };
  const stationSizeOf = (id) => (Number(id) === SHELTER ? "mini" : null);
  return { calls, state, Manager, original, exportsByPath, requireGame, logger, logs, stationSizeOf };
}

function install(world, settings = {}) {
  const result = installIndustryGuard({ requireGame: world.requireGame,
    settings: cfg({ stationMiniHangarVolumeLimit: 1000, ...settings }), logger: world.logger,
    stationSizeOf: world.stationSizeOf });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function installJob(world) {
  return new world.Manager().Handle_InstallJob([{ blueprintID: 1 }], { characterID: CHAR });
}

function minerals(itemID, quantity, locationID = SHELTER) {
  return { itemID, locationID, typeID: MINERAL, quantity };
}

function runningJob(extra = {}) {
  return { jobID: 1, ownerID: CHAR, activityID: ACTIVITY.MANUFACTURING, runs: 1, blueprintTypeID: COPY_BLUEPRINT,
    productTypeID: BIG_PRODUCT, status: STATUS.INSTALLED, outputInventoryLocationID: SHELTER,
    outputInventoryFlagID: HANGAR, ...extra };
}

function withGuardModules(world) {
  const itemStore = world.exportsByPath[MODULES.items];
  const classes = {};
  for (const target of TARGETS) {
    classes[target.module] = classes[target.module] || class {};
    classes[target.module].prototype[target.method] = function original() {
      return true;
    };
  }
  Object.assign(world.exportsByPath, Object.fromEntries(Object.entries(classes)
    .map(([key, Class]) => [GUARD_MODULES[key], Class])), {
    [GUARD_MODULES.items]: itemStore,
    [GUARD_MODULES.deposit]: { isDepositableHold: () => false },
    [GUARD_MODULES.helpers]: { unwrapMarshalValue: (value) => value },
    [GUARD_MODULES.fitting]: { SLOT_FAMILY_FLAGS: { rig: [] } },
    [GUARD_MODULES.structures]: { getStructureByID: () => null, canCharacterDockAtStructure: () => null },
  });
  return world;
}

module.exports = ({ test }) => {
  test("industry job output volume by activity", () => {
    const deps = { activity: ACTIVITY, unitVolumeOf: (typeID) => VOLUMES[typeID] || 0,
      definitionOf: (typeID) => DEFINITIONS[typeID] || null };
    const job = (activityID, extra = {}) => outputVolumeOf({ activityID, runs: 3, blueprintTypeID: BLUEPRINT,
      productTypeID: PRODUCT, ...extra }, deps);
    assert.equal(job(ACTIVITY.MANUFACTURING), 600);
    assert.equal(job(ACTIVITY.INVENTION), 3 * 0.01 + 3 * 2 * 200);
    assert.equal(job(ACTIVITY.COPYING), 3 * 0.01);
    assert.equal(job(ACTIVITY.RESEARCH_MATERIAL), 0);
    assert.equal(job(ACTIVITY.REACTION, { blueprintTypeID: 999, productTypeID: BIG_PRODUCT }), 900);
  });

  test("industry job over the volume limit with a running job is refused before the vendor", async () => {
    const world = createIndustryWorld({ items: [minerals(10, 40000)], jobs: [runningJob(),
      runningJob({ jobID: 2, outputInventoryLocationID: ASTRAHUS }),
      runningJob({ jobID: 3, status: STATUS.DELIVERED })] });
    install(world);
    await assert.rejects(installJob(world), (err) => err.message === "CustomNotify" && err.values.notify === NOTICE);
    assert.deepEqual(world.calls.originals, []);
    assert.ok(world.logs.includes(`debug hangar: install job refused for ${CHAR} at ${SHELTER} - VOLUME_LIMIT `
      + "(400+700-0 > 1000)"));

    world.state.jobs = [];
    assert.equal(await installJob(world), 777);
    assert.deepEqual(world.calls.originals, [[{ blueprintID: 1 }, CHAR]]);
  });

  test("industry job materials from the same hangar are subtracted", async () => {
    const world = createIndustryWorld({ items: [minerals(10, 100000)],
      quote: { materialMap: { [MINERAL]: 50000 }, inputLocation: { itemID: SHELTER, flagID: HANGAR } } });
    install(world);
    assert.equal(await installJob(world), 777);

    world.state.quote.quote.inputLocation = { itemID: ASTRAHUS, flagID: HANGAR };
    await assert.rejects(installJob(world), /CustomNotify/);
    assert.equal(world.calls.originals.length, 1);
  });

  test("industry corporation job, other output and failed quote go to the vendor unchecked", async () => {
    const world = createIndustryWorld({ items: [minerals(10, 100000)], quote: { ownerID: CORP } });
    install(world);
    assert.equal(await installJob(world), 777);
    world.state.quote.quote.ownerID = CHAR;
    world.state.quote.quote.outputLocation = { itemID: ASTRAHUS, flagID: HANGAR };
    assert.equal(await installJob(world), 777);
    world.state.quote = { success: false, errors: [[1]] };
    await assert.rejects(installJob(world), /vendor validation/);
    world.state.quote = { success: true, quote: { ownerID: CHAR, outputLocation: { itemID: SHELTER, flagID: HANGAR },
      activityID: ACTIVITY.MANUFACTURING, runs: 50, blueprint: { typeID: BLUEPRINT } } };
    world.state.pending = { jobID: 9 };
    assert.equal(await installJob(world), 777);
    assert.equal(world.calls.list, 0);
    assert.equal(world.calls.originals.length, 4);
  });

  test("industry check follows its settings and restores the vendor method", () => {
    const world = withGuardModules(createIndustryWorld());
    const adapter = { requireGame: world.requireGame };
    const vendor = { getStructureByID: () => null };

    const off = startHangarLimits(adapter, cfg({ hangarIndustryCheck: false }), world.logger, vendor);
    assert.equal(world.Manager.prototype.Handle_InstallJob, world.original);
    assert.equal(describeHangarLimits(off), `hangar limits: on (${TARGETS.length} handlers, industry check off)`);
    off.restore();

    assert.deepEqual(startHangarLimits(adapter, cfg({ hangarLimitsEnabled: false }), world.logger, vendor),
      { ok: false, reason: "DISABLED" });
    assert.equal(world.Manager.prototype.Handle_InstallJob, world.original);

    const on = startHangarLimits(adapter, cfg(), world.logger, vendor);
    assert.notEqual(world.Manager.prototype.Handle_InstallJob, world.original);
    assert.equal(describeHangarLimits(on), `hangar limits: on (${TARGETS.length + 1} handlers, industry check on)`);
    on.restore();
    assert.equal(world.Manager.prototype.Handle_InstallJob, world.original);
  });
};
