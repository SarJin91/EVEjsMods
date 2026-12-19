"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fuelBayCapacityM3 } = require("../../lib/travel/fuelBay");
const { createFuelBayHook, FUEL_BAY_ATTRIBUTE_ID } = require("../../lib/adapter/fuelBayHook");
const { createFuelBayPlanner } = require("../../lib/adapter/fuelBayPlanner");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createRuntime } = require("../../lib/runtime");
const loader = require("../../loader");
const { cfg } = require("../helpers");

const SMB_HOOKS = path.resolve(__dirname, "..", "..", "..", "smbForEveryShip", "lib", "hooks.js");
const SRC = path.resolve("/srv/server/src");
const LIVE_FITTING = path.join(SRC, "services", "fitting", "liveFittingState.js");
const GM_DOGMA = path.join(SRC, "services", "dogma", "gmDogmaOverrides.js");
const GM_REQUEST = "../dogma/gmDogmaOverrides";
const ISOTOPE_VOLUME = 0.03;
const VENTURE = 32880;
const DRAKE = 24698;
const HEL = 22852;
const CAPSULE = 670;
const SHIP_TYPES = new Map([
  [VENTURE, { mass: 1200000, groupID: 25, categoryID: 6 }],
  [DRAKE, { mass: 13500000, groupID: 419, categoryID: 6 }],
  [HEL, { mass: 1650000000, groupID: 659, categoryID: 6 }],
  [CAPSULE, { mass: 32000, groupID: 29, categoryID: 6 }],
  [16274, { mass: 0, groupID: 423, categoryID: 4, volume: ISOTOPE_VOLUME }],
]);
const SILENT = Object.freeze({ log() {}, logError() {}, debug() {} });

function ship(typeID, extra = {}) {
  const type = SHIP_TYPES.get(typeID);
  return { massKg: type.mass, groupID: type.groupID, categoryID: type.categoryID, capsule: typeID === CAPSULE,
    ownCapacityM3: 0, ...extra };
}

function fakeGame(ownFuelBay = new Map()) {
  return {
    types: { resolveItemByTypeID: (typeID) => SHIP_TYPES.get(Number(typeID)) || null },
    items: { isCapsuleTypeID: (typeID) => Number(typeID) === CAPSULE },
    liveFitting: { getShipBaseAttributeValue: (typeID) => (ownFuelBay.has(typeID) ? ownFuelBay.get(typeID) : null) },
  };
}

function gmDogma(byItemID = new Map()) {
  return {
    getAttributeOverrides: (item) => ({ ...(byItemID.get(item && item.itemID) || {}) }),
    hasItemOverrides: (itemID) => byItemID.has(itemID),
  };
}

function fakeModuleApi(realExports) {
  return {
    _cache: {},
    _load: (request) => (request === GM_REQUEST ? realExports : undefined),
    _resolveFilename: (request) => (request === GM_REQUEST ? GM_DOGMA : request),
  };
}

function smbView(realExports) {
  return Object.create(realExports, { getAttributeOverrides: { enumerable: true, value(item) {
    return { 907: 1, 908: 5000, ...realExports.getAttributeOverrides.apply(realExports, arguments) };
  } } });
}

function installSmb(moduleApi) {
  const { installLoadHook } = require(SMB_HOOKS);
  return installLoadHook({ moduleApi, liveFittingCanonical: LIVE_FITTING, gmDogmaCanonical: GM_DOGMA,
    canonicalize: (file) => path.resolve(file), createView: smbView });
}

function installOutlands(moduleApi, settings = cfg()) {
  const hook = createFuelBayHook({ logger: SILENT });
  hook.setPlanner(createFuelBayPlanner({ ...fakeGame(), settings }));
  loader.installModuleHook(moduleApi, [hook], SILENT);
  return hook;
}

module.exports = ({ test }) => {
  test("fuel bay holds the isotopes of four jumps", () => {
    const settings = cfg({ gateFuelBayMinM3: 0 });
    assert.equal(fuelBayCapacityM3(ship(VENTURE), settings, ISOTOPE_VOLUME), 0.36);
    assert.equal(fuelBayCapacityM3(ship(DRAKE), settings, ISOTOPE_VOLUME), 3.24);
    assert.equal(fuelBayCapacityM3(ship(HEL), settings, ISOTOPE_VOLUME), 396);
    assert.equal(fuelBayCapacityM3(ship(CAPSULE), settings, ISOTOPE_VOLUME), 0);
    assert.equal(fuelBayCapacityM3(ship(HEL, { ownCapacityM3: 2000 }), settings, ISOTOPE_VOLUME), 0);
    assert.equal(fuelBayCapacityM3(ship(DRAKE, { ownCapacityM3: 3.24 }), settings, ISOTOPE_VOLUME), 0);
    assert.equal(fuelBayCapacityM3(ship(DRAKE, { ownCapacityM3: 2 }), settings, ISOTOPE_VOLUME), 3.24);
    assert.equal(fuelBayCapacityM3(ship(VENTURE, { groupID: 237 }), settings, ISOTOPE_VOLUME), 0.36);
    assert.equal(fuelBayCapacityM3(ship(VENTURE), cfg(), ISOTOPE_VOLUME), 1);
    assert.equal(fuelBayCapacityM3(ship(DRAKE), cfg({ gateFuelBayJumps: 10 }), ISOTOPE_VOLUME), 8.1);
    const planner = createFuelBayPlanner({ ...fakeGame(new Map([[HEL, 2000]])), settings: cfg() });
    assert.deepEqual([VENTURE, DRAKE, HEL, CAPSULE, 16274].map(planner.capacityFor), [1, 3.24, 0, 0, 0]);
  });

  test("fuel bay view adds the capacity only where nothing set it", () => {
    const real = gmDogma(new Map([[2, { [FUEL_BAY_ATTRIBUTE_ID]: 50 }], [3, { 12: 4 }]]));
    const hook = createFuelBayHook({ logger: SILENT });
    const view = hook.replace(real);
    assert.deepEqual(view.getAttributeOverrides({ itemID: 1, typeID: DRAKE }), {});
    hook.setPlanner(createFuelBayPlanner({ ...fakeGame(), settings: cfg() }));
    const empty = view.getAttributeOverrides({ itemID: 1, typeID: DRAKE });
    assert.deepEqual(empty, { [FUEL_BAY_ATTRIBUTE_ID]: 3.24 });
    assert.equal(view.getAttributeOverrides({ itemID: 1, typeID: DRAKE }), empty);
    assert.deepEqual(view.getAttributeOverrides({ itemID: 2, typeID: DRAKE }), { [FUEL_BAY_ATTRIBUTE_ID]: 50 });
    assert.deepEqual(view.getAttributeOverrides({ itemID: 3, typeID: DRAKE }), { [FUEL_BAY_ATTRIBUTE_ID]: 3.24, 12: 4 });
    const base = { 12: 4 };
    const stable = hook.replace({ getAttributeOverrides: (item) => (item.itemID === 2 ? gmSet : base) });
    const gmSet = { [FUEL_BAY_ATTRIBUTE_ID]: 50 };
    assert.equal(stable.getAttributeOverrides({ itemID: 2, typeID: DRAKE }), gmSet);
    assert.equal(stable.getAttributeOverrides({ itemID: 4, typeID: CAPSULE }), base);
    assert.equal(view.hasItemOverrides, real.hasItemOverrides);
    hook.setPlanner({ capacityFor: () => { throw new Error("broken type"); } });
    assert.deepEqual(view.getAttributeOverrides({ itemID: 3, typeID: DRAKE }), { 12: 4 });
    assert.equal(hook.state().failures, 1);
  });

  test("fuel bay view chains with the small mobile bay view in both load orders", () => {
    if (!fs.existsSync(SMB_HOOKS)) return { skip: "smbForEveryShip not found" };
    for (const order of ["outlands first", "smb first"]) {
      const real = gmDogma();
      const moduleApi = fakeModuleApi(real);
      const smb = order === "smb first" ? installSmb(moduleApi) : null;
      const hook = installOutlands(moduleApi);
      const smbLater = order === "outlands first" ? installSmb(moduleApi) : null;
      const exported = moduleApi._load(GM_REQUEST, { filename: LIVE_FITTING });
      const overrides = exported.getAttributeOverrides({ itemID: 1, typeID: VENTURE });
      assert.deepEqual(overrides, { 907: 1, 908: 5000, [FUEL_BAY_ATTRIBUTE_ID]: 1 }, order);
      assert.equal(hook.state().applied, true, order);
      assert.equal(moduleApi._load(GM_REQUEST, { filename: path.join(SRC, "other.js") }), real, order);
      (smb || smbLater).restore();
    }
    return undefined;
  });

  test("fuel bay off when fitting code loaded first or fuel disabled", () => {
    const install = (settings, cache) => loader.install({ settings: cfg(settings), globalObj: {}, isMainThread: true,
      env: {}, logger: SILENT, moduleApi: { ...fakeModuleApi(gmDogma()), _cache: cache } });
    const missed = install({}, { [LIVE_FITTING]: { exports: {} } });
    assert.deepEqual(missed.ctx.fuelBay, { ok: false, reason: "FIRST_LOAD_MISSED" });
    assert.equal(missed.ctx.hooks.some((entry) => entry.hook.name === "fuelBay"), false);
    for (const settings of [{ gateFuelBayEnabled: false }, { gateFuelEnabled: false }]) {
      const off = install(settings, {});
      assert.equal(off.ctx.fuelBayHook, null);
      assert.equal(off.ctx.hooks.some((entry) => entry.hook.name === "fuelBay"), false);
    }
    const on = install({}, {});
    assert.equal(on.ctx.hooks.some((entry) => entry.hook.name === "fuelBay"), true);

    const startWith = (seam, settings = {}) => {
      const lines = [];
      const game = fakeGame();
      const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false,
        iceBuyOrdersEnabled: false, ...settings }), fuelBay: () => seam,
      logger: { log: (line) => lines.push(line), logError() {}, debug() {} } });
      runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1,
        pillarState: () => "ok", requireGame: (rel) => {
          const key = { "services/fitting/liveFittingState": "liveFitting", "services/inventory/itemTypeRegistry": "types",
            "services/inventory/itemStore": "items" }[rel];
          return key ? { ok: true, exports: game[key] } : { ok: false, reason: "not_loaded" };
        } });
      return lines.filter((line) => line.startsWith("fuel bay"));
    };
    assert.deepEqual(startWith({ preload: missed.ctx.fuelBay, hook: null }), ["fuel bay: off - FIRST_LOAD_MISSED"]);
    assert.deepEqual(startWith(null, { gateFuelEnabled: false }), ["fuel bay: off - disabled"]);
    const hook = on.ctx.fuelBayHook;
    const view = on.ctx.moduleApi._load(GM_REQUEST, { filename: LIVE_FITTING });
    assert.deepEqual(startWith({ preload: null, hook }), ["fuel bay: on (4 jumps, min 1 m3)"]);
    assert.deepEqual(view.getAttributeOverrides({ itemID: 1, typeID: DRAKE }), { [FUEL_BAY_ATTRIBUTE_ID]: 3.24 });
    assert.equal(GAME_MODULES.length, 107);
  });
};
