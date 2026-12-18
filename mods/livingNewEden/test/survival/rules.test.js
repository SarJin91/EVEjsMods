"use strict";

const assert = require("node:assert");

const { SCHEMA } = require("../../config");
const { RULES_KEY, readOutlandsRulesFrom } = require("../../lib/adapter/outlandsRules");
const { createSurvivalRules } = require("../../lib/survival");
const { startSurvival } = require("../../lib/runtime/survival");
const { GROUPS } = require("../../lib/economy/data/hullRecipes");

const FRIGATE_TYPE = GROUPS.frigate.representativeTypeId;
const BATTLESHIP_TYPE = 638;

function defaultConfig(overrides = {}) {
  const config = {};
  for (const row of SCHEMA) {
    if (!row.key.startsWith("survival.")) continue;
    const parts = row.key.split(".");
    let node = config;
    for (const part of parts.slice(0, -1)) node = node[part] || (node[part] = {});
    node[parts[parts.length - 1]] = hasKey(overrides, row.key) ? overrides[row.key] : row.default;
  }
  return config;
}

function hasKey(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function fakeContract(opts = {}) {
  const calls = { snapshot: 0, quote: new Map() };
  const state = { ready: opts.ready !== false };
  const prices = opts.prices || {};
  const units = opts.units || {};
  const contract = {
    apiVersion: opts.apiVersion === undefined ? 1 : opts.apiVersion,
    snapshot() {
      calls.snapshot += 1;
      return {
        apiVersion: 1,
        ready: state.ready,
        gateFuel: {
          on: true, typeIds: opts.typeIds || [16274, 17888, 17887], tonnesPerUnit: 10, minUnits: 1, maxUnits: 500,
          freeGroupIds: [29], bayOn: true, bayJumps: 5,
          quoteForType(typeId) {
            calls.quote.set(typeId, (calls.quote.get(typeId) || 0) + 1);
            if (!hasKey(units, typeId)) return { ok: false, reason: "NO_MASS" };
            return { ok: true, units: units[typeId], free: false };
          },
        },
        gateToll: { on: false },
        iceBuyPrice: (typeId) => prices[typeId] || 0,
        empireMarket: { on: true, isVisibleAt: (stationId) => stationId !== 60003760 },
        insuranceBlock: true,
      };
    },
  };
  return { globalObj: { [RULES_KEY]: contract }, calls, state };
}

function fakeClock(start = 0) {
  const clock = { t: start, now: () => clock.t };
  return clock;
}

function counter() {
  const counts = new Map();
  return { counts, count: (name, n = 1) => counts.set(name, (counts.get(name) || 0) + n) };
}

function rulesFor(globalObj, { overrides, clock, telemetry } = {}) {
  return createSurvivalRules({ read: () => readOutlandsRulesFrom(globalObj), config: defaultConfig(overrides),
    clock: clock || fakeClock(), telemetry });
}

function assertNeutral(rules) {
  assert.strictEqual(rules.fuelOn(), false);
  assert.deepStrictEqual([...rules.fuelTypeIds()], []);
  assert.strictEqual(rules.bayJumps(), 0);
  assert.strictEqual(rules.unitsPerJumpForType(FRIGATE_TYPE), 0);
  assert.strictEqual(rules.unitsPerJumpForComposition([{ hullGroup: "frigate", typeId: null, count: 5 },
    { hullGroup: "unknown_group", typeId: null, count: 2 }], 500001), 0);
  assert.strictEqual(rules.isotopeUnitIsk(), null);
  assert.strictEqual(rules.marketVisibleAt(60003760, 34), true);
  assert.strictEqual(rules.insuranceBlocked(), false);
  assert.strictEqual(rules.tollOn(), false);
}

module.exports = ({ test }) => {
  test("SR1 without Outlands every survival question is neutral and the start line says off - ABSENT", () => {
    const telemetry = counter();
    const rules = rulesFor({}, { telemetry });
    assert.deepStrictEqual({ ...rules.status() }, { state: "ABSENT", reason: "ABSENT" });
    assertNeutral(rules);
    assert.strictEqual(telemetry.counts.get("survival.contract.ABSENT"), 1);
    const lines = [];
    const started = startSurvival({ config: defaultConfig(), adapter: { readOutlandsRules: () => readOutlandsRulesFrom({}) },
      logger: { log: (l) => lines.push(l) }, clock: fakeClock() });
    assert.deepStrictEqual(lines, ["survival: off - ABSENT"]);
    assert.strictEqual(started.fuelOn(), false);
    assert.strictEqual(startSurvival({ config: defaultConfig(), adapter: {}, logger: { log() {} }, clock: fakeClock() }),
      null);
  });

  test("SR2 a contract with another apiVersion is refused and every question stays neutral", () => {
    const { globalObj, calls } = fakeContract({ apiVersion: 2, units: { [FRIGATE_TYPE]: 7 } });
    const rules = rulesFor(globalObj);
    assert.deepStrictEqual({ ...rules.status() }, { state: "REFUSED", reason: "API_VERSION" });
    assertNeutral(rules);
    assert.strictEqual(calls.snapshot, 0);
  });

  test("SR3 a not ready contract is read once per refresh window and turns on after the window", () => {
    const clock = fakeClock(1000);
    const { globalObj, calls, state } = fakeContract({ ready: false, units: { [FRIGATE_TYPE]: 7 } });
    const lines = [];
    const rules = startSurvival({ config: defaultConfig(), adapter: { readOutlandsRules: () => readOutlandsRulesFrom(globalObj) },
      logger: { log: (l) => lines.push(l) }, clock });
    const refreshMs = defaultConfig().survival.refreshMs;
    assert.strictEqual(rules.status().state, "NOT_READY");
    assert.strictEqual(rules.fuelOn(), false);
    state.ready = true;
    clock.t += refreshMs - 1;
    assert.strictEqual(rules.status().state, "NOT_READY");
    assert.strictEqual(rules.unitsPerJumpForType(FRIGATE_TYPE), 0);
    assert.strictEqual(calls.snapshot, 1, "one read inside the window");
    clock.t += 1;
    assert.strictEqual(rules.status().state, "ON");
    assert.strictEqual(calls.snapshot, 2);
    assert.strictEqual(rules.fuelOn(), true);
    assert.strictEqual(rules.bayJumps(), 5);
    assert.strictEqual(rules.insuranceBlocked(), true);
    assert.strictEqual(rules.marketVisibleAt(60003760, 34), false);
    assert.strictEqual(rules.marketVisibleAt(60008494, 34), true);
    assert.deepStrictEqual(lines, ["survival: off - NOT_READY",
      "survival: on (gate fuel on, empire market on, insurance blocked)"]);
  });

  test("SR4 units per jump of a composition: counts ships, uses the representative, one quote per type, rounds up", () => {
    const composition = [{ hullGroup: "frigate", typeId: null, count: 3 },
      { hullGroup: "battleship", typeId: BATTLESHIP_TYPE, count: 2 },
      { hullGroup: "frigate", typeId: null, count: 1 }];
    const units = { [FRIGATE_TYPE]: 7, [BATTLESHIP_TYPE]: 11 };
    const full = fakeContract({ units });
    const telemetry = counter();
    const rules = rulesFor(full.globalObj, { telemetry });
    assert.strictEqual(rules.unitsPerJumpForComposition(composition, 500001), 3 * 7 + 2 * 11 + 7);
    assert.strictEqual(rules.unitsPerJumpForComposition(composition, 500001), 50);
    assert.deepStrictEqual([...full.calls.quote], [[FRIGATE_TYPE, 1], [BATTLESHIP_TYPE, 1]]);

    const half = fakeContract({ units });
    const halved = rulesFor(half.globalObj, { overrides: { "survival.fuel.costPermille": 500 } });
    assert.strictEqual(halved.unitsPerJumpForType(FRIGATE_TYPE), 4);
    assert.strictEqual(halved.unitsPerJumpForType(BATTLESHIP_TYPE), 6);
    assert.strictEqual(halved.unitsPerJumpForComposition(composition, 500001), 4 * 4 + 2 * 6);

    assert.strictEqual(rules.unitsPerJumpForType(12345), 0, "NO_MASS jumps free");
    assert.strictEqual(rules.unitsPerJumpForType(12345), 0);
    assert.strictEqual(telemetry.counts.get("survival.fuel.noMass"), 1);
    const unknownUnits = defaultConfig().survival.fuel.unknownHullUnits;
    assert.strictEqual(rules.unitsPerJumpForComposition([{ hullGroup: "unknown_group", typeId: null, count: 2 }], 500001),
      2 * unknownUnits);
    assert.strictEqual(telemetry.counts.get("survival.fuel.noRepresentative"), 1);
  });

  test("SR5 survival.enabled false keeps the rules off and never reads the contract", () => {
    const { globalObj, calls } = fakeContract({ units: { [FRIGATE_TYPE]: 7 } });
    const rules = rulesFor(globalObj, { overrides: { "survival.enabled": false } });
    assert.deepStrictEqual({ ...rules.status() }, { state: "OFF", reason: "DISABLED" });
    assertNeutral(rules);
    assert.strictEqual(calls.snapshot, 0);
  });

  test("SR6 isotope unit price is the lowest positive buy price of the fuel types times pricePermille", () => {
    const priced = fakeContract({ prices: { 16274: 0, 17888: 50, 17887: 40 } });
    const rules = rulesFor(priced.globalObj, { overrides: { "survival.fuel.pricePermille": 1500 } });
    assert.strictEqual(rules.isotopeUnitIsk(), 60);
    const unpriced = fakeContract({ prices: {} });
    assert.strictEqual(rulesFor(unpriced.globalObj).isotopeUnitIsk(), null);
  });
};
