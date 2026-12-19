"use strict";

const assert = require("node:assert/strict");
const loader = require("../../loader");
const { RULES_KEY, API_VERSION, buildRulesSnapshot } = require("../../lib/rulesContract");
const { installGateTravel } = require("../../lib/adapter/gateTravelWrap");
const { quoteGateFuel } = require("../../lib/travel/gateFuel");
const { STATION_TYPE_IDS } = require("../../lib/stations/types");
const { cfg, manualTimers } = require("../helpers");
const { JITA, PIRATE, VELDSPAR, CANNON, fakeVendor, install: installMarket } = require("../market/fakeMarket");

const SILENT = Object.freeze({ log() {}, logError() {}, debug() {} });
const CHAR_ID = 90000001;
const SHIP_ID = 1000000777;
const HELIUM = 16274;
const VENTURE = 32880;
const RAVEN = 638;
const SHUTTLE = 11129;
const CAPSULE = 670;
const NO_MASS_TYPE = 99999;
const TYPES = new Map([
  [VENTURE, { typeID: VENTURE, groupID: 1283, mass: 1200000 }],
  [RAVEN, { typeID: RAVEN, groupID: 27, mass: 99300000 }],
  [SHUTTLE, { typeID: SHUTTLE, groupID: 31, mass: 1600000 }],
  [NO_MASS_TYPE, { typeID: NO_MASS_TYPE, groupID: 25 }],
  [HELIUM, { typeID: HELIUM, groupID: 423, name: "Helium Isotopes" }],
]);

function installWith(settings, globalObj) {
  const moduleApi = { _load: () => ({}), _cache: {} };
  return loader.install({ settings: cfg({ empireMarketEnabled: false, sellTypeGuardEnabled: false,
    stationsWindowEnabled: false, ...settings }), moduleApi, globalObj, isMainThread: true, env: {},
  logger: SILENT });
}

function fakeGame(ship) {
  const consumed = [];
  const game = {
    wallet: { JOURNAL_ENTRY_TYPE: Object.freeze({ STRUCTURE_GATE_JUMP: 140 }) },
    characters: {
      getActiveShipRecord: () => ({ itemID: SHIP_ID, typeID: ship.typeID }),
      syncInventoryItemForSession() {},
      peekCharacterRecord: () => ({ solarSystemID: 30000142 }),
    },
    items: { isCapsuleTypeID: (id) => id === CAPSULE },
    types: { resolveItemByTypeID: (id) => TYPES.get(id) || null },
    errors: { throwWrappedUserError(message) { throw new Error(message); } },
    fuel: {
      getFuelStacksForShipStorage: (_entity, typeID) => (typeID === HELIUM ? [{ quantity: 1000000 }] : []),
      getFuelQuantityFromStacks: (stacks) => stacks.reduce((sum, stack) => sum + stack.quantity, 0),
      consumeFuelFromShipStorage(_entity, typeID, quantity) {
        consumed.push(quantity);
        return { success: true, changes: [], rollbackChanges: [] };
      },
      restoreFuelConsumption: () => ({ success: true, changes: [] }),
    },
  };
  return { game, consumed };
}

function gateTravel(settings = {}) {
  const ship = { typeID: VENTURE };
  const { game, consumed } = fakeGame(ship);
  class BeyonceService {
    Handle_CmdStargateJump() {
      return null;
    }
  }
  const travel = installGateTravel(BeyonceService, { game, settings: cfg(settings), logger: SILENT,
    timers: manualTimers() });
  assert.equal(travel.ok, true);
  const service = new BeyonceService();
  const playerBurn = async (typeID) => {
    ship.typeID = typeID;
    consumed.length = 0;
    await service.Handle_CmdStargateJump([50001248], { characterID: CHAR_ID });
    return consumed.length === 0 ? 0 : consumed[0];
  };
  return { travel, playerBurn };
}

function startedRuntime(parts) {
  return { ready: true, gateTravel: null, fuelBay: null, empireMarket: null, iceBuyOrders: null,
    insuranceBlock: null, fullLoot: null, medicalClone: null, repairCost: null, industrySpeed: null,
    stations: null, hangar: null, ...parts };
}

module.exports = ({ test }) => {
  test("rules contract before start reports every rule off", () => {
    const globalObj = {};
    const installed = installWith({}, globalObj);
    assert.equal(installed.ok, true);
    const contract = globalObj[RULES_KEY];
    assert.ok(contract, "contract published at preload");
    assert.equal(contract.apiVersion, API_VERSION);
    assert.equal(Object.isFrozen(contract), true);
    const rules = contract.snapshot();
    assert.equal(Object.isFrozen(rules), true);
    assert.equal(rules.ready, false);
    for (const name of ["gateFuel", "gateToll", "empireMarket", "medicalClone", "stations"]) {
      assert.equal(rules[name].on, false, name);
    }
    assert.equal(rules.gateFuel.bayOn, false);
    for (const name of ["insuranceBlock", "fullLoot", "hangarLimits"]) assert.equal(rules[name], false, name);
    assert.equal(rules.industrySpeed.applied, false);
    assert.equal(rules.repairCostMultiplier, 1);
    assert.deepEqual(rules.gateFuel.quoteForType(VENTURE), { ok: false, reason: "NOT_READY" });
    assert.equal(rules.empireMarket.isVisibleAt(JITA, CANNON), true);
    assert.equal(rules.iceBuyPrice(HELIUM), 0);
  });

  test("rules contract follows the runtime once it has started", () => {
    const globalObj = {};
    const installed = installWith({}, globalObj);
    installed.ctx.runtime = startedRuntime({ insuranceBlock: { ok: true }, fullLoot: { ok: true },
      hangar: { ok: true }, stations: { ok: true }, medicalClone: { ok: true, cloneBay: "on" },
      repairCost: { applied: true }, industrySpeed: { ok: true, action: "set", value: 1000 } });
    const rules = globalObj[RULES_KEY].snapshot();
    assert.equal(rules.ready, true);
    assert.equal(rules.insuranceBlock, true);
    assert.equal(rules.fullLoot, true);
    assert.equal(rules.hangarLimits, true);
    assert.deepEqual(rules.medicalClone, { on: true, needsCloneBay: true });
    assert.equal(rules.repairCostMultiplier, cfg().repairCostMultiplier);
    assert.deepEqual(rules.industrySpeed, { applied: true, multiplier: 1000 });
    assert.deepEqual(rules.stations, { on: true, typeIds: [...STATION_TYPE_IDS] });
    assert.equal(rules.gateFuel.on, false, "gate fuel pillar not started");
    installed.ctx.runtime.ready = false;
    assert.equal(globalObj[RULES_KEY].snapshot().ready, false);
  });

  test("rules contract quotes gate fuel the same as the player jump check", async () => {
    const settings = cfg();
    const { travel, playerBurn } = gateTravel();
    const rules = buildRulesSnapshot(settings, startedRuntime({ gateTravel: travel, fuelBay: { ok: true } }));
    assert.equal(rules.gateFuel.on, true);
    assert.equal(rules.gateFuel.bayOn, true);
    assert.equal(rules.gateFuel.bayJumps, settings.gateFuelBayJumps);
    assert.deepEqual(rules.gateFuel.typeIds, settings.gateFuelTypeIds);
    assert.notEqual(rules.gateFuel.typeIds, settings.gateFuelTypeIds);
    assert.equal(Object.isFrozen(rules.gateFuel.typeIds), true);
    for (const typeID of [VENTURE, RAVEN]) {
      const quote = rules.gateFuel.quoteForType(typeID);
      const type = TYPES.get(typeID);
      assert.deepEqual(quote, quoteGateFuel({ groupID: type.groupID, capsule: false, massKg: type.mass }, settings));
      assert.equal(quote.units > 0, true);
      assert.equal(await playerBurn(typeID), quote.units, `type ${typeID}`);
    }
    assert.deepEqual(rules.gateFuel.quoteForType(CAPSULE), { ok: true, units: 0, free: true });
    assert.deepEqual(rules.gateFuel.quoteForType(SHUTTLE), { ok: true, units: 0, free: true });
    assert.equal(await playerBurn(SHUTTLE), 0);
    assert.deepEqual(rules.gateFuel.quoteForType(NO_MASS_TYPE), { ok: false, reason: "NO_MASS" });
  });

  test("rules contract reports gate fuel off when it is disabled", () => {
    const settings = { gateFuelEnabled: false, gateTollEnabled: true };
    const { travel } = gateTravel(settings);
    const rules = buildRulesSnapshot(cfg(settings), startedRuntime({ gateTravel: travel, fuelBay: { ok: true } }));
    assert.equal(rules.gateFuel.on, false);
    assert.equal(rules.gateFuel.bayOn, false);
    assert.equal(rules.gateToll.on, true);
    assert.deepEqual(rules.gateFuel.quoteForType(VENTURE), { ok: false, reason: "OFF" });
  });

  test("rules contract tells which market orders an empire station shows", () => {
    const market = installMarket(fakeVendor());
    const rules = buildRulesSnapshot(cfg(), startedRuntime({ empireMarket: market }));
    assert.equal(rules.empireMarket.on, true);
    assert.equal(rules.empireMarket.isVisibleAt(JITA, CANNON), false);
    assert.equal(rules.empireMarket.isVisibleAt(JITA, VELDSPAR), true);
    assert.equal(rules.empireMarket.isVisibleAt(PIRATE, CANNON), true);
    market.restore();
    const off = buildRulesSnapshot(cfg(), startedRuntime({ empireMarket: { ok: false, reason: "disabled" } }));
    assert.equal(off.empireMarket.on, false);
    assert.equal(off.empireMarket.isVisibleAt(JITA, CANNON), true);
  });

  test("rules contract gives the ice buy price only while the buy orders run", () => {
    const settings = cfg();
    const running = startedRuntime({ iceBuyOrders: { ok: true, mode: "maintain" } });
    assert.equal(buildRulesSnapshot(settings, running).iceBuyPrice(HELIUM), settings.iceBuyPriceHeliumIsotopes);
    assert.equal(settings.iceBuyPriceHeliumIsotopes > 0, true);
    assert.equal(buildRulesSnapshot(cfg({ iceBuyPriceHeliumIsotopes: 777 }), running).iceBuyPrice(HELIUM), 777);
    assert.equal(buildRulesSnapshot(settings, running).iceBuyPrice(VENTURE), 0);
    const cleanup = startedRuntime({ iceBuyOrders: { ok: true, mode: "cleanup" } });
    assert.equal(buildRulesSnapshot(settings, cleanup).iceBuyPrice(HELIUM), 0);
    const failed = startedRuntime({ iceBuyOrders: { ok: false, reason: "SEAM_UNAVAILABLE" } });
    assert.equal(buildRulesSnapshot(settings, failed).iceBuyPrice(HELIUM), 0);
  });

  test("rules contract is absent when outlands is disabled", () => {
    const globalObj = {};
    installWith({}, globalObj);
    assert.ok(globalObj[RULES_KEY]);
    const disabled = {};
    disabled[RULES_KEY] = globalObj[RULES_KEY];
    const result = installWith({ enabled: false }, disabled);
    assert.equal(result.ok, false);
    assert.equal(Object.prototype.hasOwnProperty.call(disabled, RULES_KEY), false);
  });
};
