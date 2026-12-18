"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { SCHEMA } = require("../../config");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../lib/adapter/sqliteDriver");
const { RULES_KEY, readOutlandsRulesFrom } = require("../../lib/adapter/outlandsRules");
const { createSurvivalRules } = require("../../lib/survival");
const { startSurvival, TOLL_LINE } = require("../../lib/runtime/survival");
const { buildSurvivalView, COUNTERS } = require("../../lib/observer/views/survival");
const { createRegistry } = require("../../lib/telemetry/registry");
const { upFuelReserves, RESERVES_TABLE } = require("../../lib/economy/fuel/schema");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const FUEL_TYPES = [16274, 17888, 17887];

function survivalConfig() {
  const config = {};
  for (const row of SCHEMA) {
    if (!row.key.startsWith("survival.")) continue;
    const parts = row.key.split(".");
    let node = config;
    for (const part of parts.slice(0, -1)) node = node[part] || (node[part] = {});
    node[parts[parts.length - 1]] = row.default;
  }
  return config;
}

function contract({ toll = false, state = { toll, bayJumps: 5 } } = {}) {
  const c = {
    apiVersion: 1,
    snapshot: () => ({
      apiVersion: 1, ready: true,
      gateFuel: { on: true, typeIds: FUEL_TYPES, tonnesPerUnit: 10, minUnits: 1, maxUnits: 500, freeGroupIds: [29],
        bayOn: true, bayJumps: state.bayJumps, quoteForType: () => ({ ok: true, units: 7, free: false }) },
      gateToll: { on: state.toll },
      iceBuyPrice: (typeId) => (typeId === 17888 ? 40 : 0),
      empireMarket: { on: true, isVisibleAt: () => true },
      insuranceBlock: true,
    }),
  };
  return { [RULES_KEY]: c };
}

const clockAt = (t) => ({ t, now() { return this.t; } });

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function memoryStore(driver, rows) {
  const db = new driver.Database(":memory:");
  upFuelReserves(db);
  const insert = db.prepare(`INSERT INTO ${RESERVES_TABLE} (faction_id, units, seeded_units, spent_total, bought_total,
    shortfall_total, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, 0, 1)`);
  for (const r of rows) insert.run(r.id, r.units, r.units, r.spent, r.bought, r.short);
  return { db, store: { transaction: (_name, fn) => ({ ok: true, value: db.transaction(() => fn(db))() }) } };
}

module.exports = ({ test, skip }) => {
  test("survival-view without Outlands shows ABSENT and zero fuel sums", () => {
    const config = survivalConfig();
    const survival = createSurvivalRules({ read: () => readOutlandsRulesFrom({}), config, clock: clockAt(0) });
    const counts = new Map([["survival.fuel.charged", 3]]);
    const view = buildSurvivalView({ getSurvival: () => survival, getStore: () => { throw new Error("no store"); },
      getTelemetry: () => ({ counter: (n) => counts.get(n) || 0 }), config, clock: clockAt(5) });
    const data = view.getData();
    assert.strictEqual(data.state, "ABSENT");
    assert.deepStrictEqual({ ...data.fuel }, { factions: 0, units: 0, spent: 0, bought: 0, shortfall: 0 });
    assert.ok(data.rules.every((r) => r.on === false));
    assert.strictEqual(data.counters["survival.fuel.charged"], 3);
    assert.strictEqual(data.counters["lossReplacement.blockedPayouts"], 0);
    const bare = buildSurvivalView({ getSurvival: () => null, getStore: () => null, getTelemetry: () => null,
      config: {}, clock: clockAt(5) }).getData();
    assert.strictEqual(bare.state, "OFF");
    assert.strictEqual(bare.counters, null);
  });

  test("survival-view counters come from the producer metric names in the real telemetry registry", () => {
    const registry = createRegistry({ histogramSamples: 4, maxMetrics: 64 });
    assert.strictEqual(registry.count("population.corps.econ.fuelUnpaid", 7), true);
    assert.strictEqual(registry.count("freeCorps.fuelShort", 2), true);
    assert.strictEqual(registry.count("lossReplacement.blockedPayouts", 3), true);
    for (const { metric } of COUNTERS) assert.strictEqual(registry.count(metric, 0), true, metric);
    const config = survivalConfig();
    const survival = createSurvivalRules({ read: () => readOutlandsRulesFrom({}), config, clock: clockAt(0) });
    const data = buildSurvivalView({ getSurvival: () => survival, getStore: () => null,
      getTelemetry: () => ({ counter: registry.counter }), config, clock: clockAt(5) }).getData();
    assert.strictEqual(data.counters["corps.econ.fuelUnpaid"], 7);
    assert.strictEqual(data.counters["freeCorps.fuelShort"], 2);
    assert.strictEqual(data.counters["lossReplacement.blockedPayouts"], 3);
  });

  const driver = loadDriver();
  const withDb = (name, fn) => (driver.ok ? test(name, fn) : skip(name, `better-sqlite3 unavailable (${driver.detail})`));

  withDb("survival-view with a contract sums two reserve rows and lists the rules with values", () => {
    const config = survivalConfig();
    const survival = createSurvivalRules({ read: () => readOutlandsRulesFrom(contract({ toll: true })), config,
      clock: clockAt(0) });
    const { db, store } = memoryStore(driver, [{ id: 500001, units: 100, spent: 30, bought: 20, short: 4 },
      { id: 500002, units: 50, spent: 10, bought: 0, short: 1 }]);
    try {
      const data = buildSurvivalView({ getSurvival: () => survival, getStore: () => store, getTelemetry: () => null,
        config, clock: clockAt(5) }).getData();
      assert.strictEqual(data.state, "ON");
      assert.deepStrictEqual({ ...data.fuel }, { factions: 2, units: 150, spent: 40, bought: 20, shortfall: 5 });
      const byRule = Object.fromEntries(data.rules.map((r) => [r.rule, r]));
      assert.deepStrictEqual(byRule.gateFuel.fuelTypeIds, FUEL_TYPES);
      assert.strictEqual(byRule.gateFuel.on, true);
      assert.strictEqual(byRule.gateFuel.bayJumps, 5);
      assert.strictEqual(byRule.gateFuel.isotopeUnitIsk, (40 * config.survival.fuel.pricePermille) / 1000);
      assert.strictEqual(byRule.empireMarket.on, true);
      assert.strictEqual(byRule.insuranceBlock.on, true);
      assert.deepStrictEqual({ ...byRule.gateToll }, { rule: "gateToll", on: true, appliedToLne: false });
    } finally {
      db.close();
    }
  });

  test("survival-toll-line toll on logs one line across two refreshes with the same rules", () => {
    const config = survivalConfig();
    const clock = clockAt(0);
    const lines = [];
    const rules = startSurvival({ config, adapter: { readOutlandsRules: () => readOutlandsRulesFrom(contract({ toll: true })) },
      logger: { log: (l) => lines.push(l) }, clock });
    clock.t += config.survival.refreshMs;
    rules.status();
    clock.t += config.survival.refreshMs;
    rules.status();
    assert.deepStrictEqual(lines.filter((l) => l === TOLL_LINE), [TOLL_LINE]);

    const state = { toll: true, bayJumps: 5 };
    const moving = [];
    const tolled = startSurvival({ config, adapter: { readOutlandsRules: () => readOutlandsRulesFrom(contract({ state })) },
      logger: { log: (l) => moving.push(l) }, clock });
    const step = () => {
      clock.t += config.survival.refreshMs;
      tolled.status();
    };
    state.bayJumps = 6;
    step();
    assert.strictEqual(moving.filter((l) => l === TOLL_LINE).length, 1, "a fuel change keeps the toll line quiet");
    state.toll = false;
    step();
    state.toll = true;
    step();
    assert.strictEqual(moving.filter((l) => l === TOLL_LINE).length, 2, "toll off then on logs again");
    const quiet = [];
    startSurvival({ config, adapter: { readOutlandsRules: () => readOutlandsRulesFrom(contract()) },
      logger: { log: (l) => quiet.push(l) }, clock: clockAt(0) });
    assert.deepStrictEqual(quiet.filter((l) => l === TOLL_LINE), []);
  });
};
