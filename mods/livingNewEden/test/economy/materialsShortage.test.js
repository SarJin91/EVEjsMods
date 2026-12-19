"use strict";

const assert = require("node:assert");
const { buildProfile, historyDaysOf } = require("../../lib/economy/materials/shortage");
const { createProfiles } = require("../../lib/economy/materials/profiles");
const { buildMaterialsView } = require("../../lib/economy/materials/view");

const PARAMS = Object.freeze({ maxSystemsPerFaction: 64, windowDays: 7, shortCoverPermille: 800,
  criticalCoverPermille: 300, surplusDays: 14 });
const NO_ZYDRINE = Object.freeze({ "type:34": 5000000, "type:35": 1000000, "type:39": 0 });
const EMPIRE = 500001;
const PIRATE = 500010;

const itemOf = (p, key) => p.items.find((i) => i.itemKey === key);
const flow = (itemKey, flowClass, inUnits, outUnits) => ({ itemKey, flowClass, inUnits, outUnits });

function tritaniumInput(historyDays, stock) {
  return { controlledMixes: [{ systemId: 30000142, mineralsPerMillionM3: NO_ZYDRINE }],
    flows: [flow("type:34", "MINED", 700, 0), flow("type:34", "CONSUMED_BUILD", 0, 700)],
    stock: [{ itemKey: "type:34", quantity: stock }], historyDays, params: PARAMS };
}

module.exports = ({ test }) => {
  test("MSP1 a faction that uses Zydrine and has none in its systems is critical on Zydrine", () => {
    const p = buildProfile({ controlledMixes: [{ systemId: 30000142, mineralsPerMillionM3: NO_ZYDRINE }],
      flows: [flow("type:39", "CONSUMED_BUILD", 0, 70), flow("type:39", "TRANSFER", 50, 0)],
      stock: [{ itemKey: "type:39", quantity: 5000 }], historyDays: 7, params: PARAMS });
    assert.ok(p.ok, JSON.stringify(p));
    const z = itemOf(p, "type:39");
    assert.deepStrictEqual([z.extractable, z.usePerDay, z.inPerDay, z.status], [false, 10, 7, "CRITICAL"]);
    assert.strictEqual(p.items[0].itemKey, "type:39", "critical rows sort first");
  });

  test("MSP2 a mined mineral with thirty days of use in stock is a surplus", () => {
    const p = buildProfile(tritaniumInput(7, 3000));
    const t = itemOf(p, "type:34");
    assert.deepStrictEqual([t.extractable, t.minedPerDay, t.usePerDay, t.coverPermille, t.status],
      [true, 100, 100, 1000, "SURPLUS"]);
    assert.strictEqual(itemOf(buildProfile(tritaniumInput(7, 1000)), "type:34").status, "BALANCED");
  });

  test("MSP3 the same input gives the same profile regardless of input order", () => {
    const input = () => ({ controlledMixes: [{ systemId: 30000144, mineralsPerMillionM3: { "type:36": 900 } },
      { systemId: 30000142, mineralsPerMillionM3: NO_ZYDRINE }],
    flows: [flow("type:36", "MINED", 10, 0), flow("type:34", "FLEET", 0, 90), flow("type:39", "FLEET", 0, 4),
      flow("type:35", "TRADE", 30, 10), flow("type:35", "CONSUMED_BUILD", 0, 30)],
    stock: [{ itemKey: "type:35", quantity: 40 }], historyDays: 3, params: PARAMS });
    const a = buildProfile(input());
    const b = buildProfile(input());
    const reversed = input();
    reversed.controlledMixes.reverse();
    reversed.flows.reverse();
    assert.deepStrictEqual(a, b);
    assert.deepStrictEqual(buildProfile(reversed), a);
    assert.deepStrictEqual(a.items.map((i) => [i.itemKey, i.status, i.coverPermille]), [["type:34", "CRITICAL", 0],
      ["type:39", "CRITICAL", 0], ["type:35", "SHORT", 666], ["type:36", "BALANCED", null]]);
  });

  test("MSP4 a ledger younger than the window divides by its own days", () => {
    assert.deepStrictEqual([historyDaysOf(100, 100, 7), historyDaysOf(100, 97, 7), historyDaysOf(100, 80, 7),
      historyDaysOf(100, null, 7)], [1, 4, 7, 1]);
    const fresh = itemOf(buildProfile(tritaniumInput(historyDaysOf(100, 100, 7), 5000)), "type:34");
    assert.deepStrictEqual([fresh.minedPerDay, fresh.usePerDay, fresh.status], [700, 700, "BALANCED"]);
    const spread = itemOf(buildProfile(tritaniumInput(7, 5000)), "type:34");
    assert.deepStrictEqual([spread.usePerDay, spread.status], [100, "SURPLUS"], "a full window would understate use");
    assert.strictEqual(itemOf(buildProfile(tritaniumInput(1, 11000)), "type:34").status, "SURPLUS");
  });

  test("MSP5 the materials view shows different profiles for an empire and a pirate faction", () => {
    const inputs = new Map([
      [EMPIRE, { firstDay: 90, flows: [flow("type:34", "MINED", 7000, 0), flow("type:34", "CONSUMED_BUILD", 0, 700)],
        stock: [{ factionId: EMPIRE, itemKey: "type:34", quantity: 9000 }] }],
      [PIRATE, { firstDay: 99, flows: [flow("type:39", "FLEET", 0, 20)], stock: [] }],
    ]);
    const profiles = createProfiles({ params: PARAMS,
      listControlled: () => ({ ok: true, byFaction: new Map([[EMPIRE, [30000142]]]), truncated: false }),
      readInputs: () => ({ ok: true, today: 100, factions: inputs, truncated: false }),
      mixOf: () => ({ ok: true, mineralsPerMillionM3: NO_ZYDRINE }) });
    assert.deepStrictEqual(profiles.profileOf(EMPIRE), { ok: false, reason: "PROFILE_PENDING" });
    assert.ok(profiles.refresh(1000).ok);
    const view = buildMaterialsView({ ok: true, sinceDay: 94, flows: [], stock: [] },
      { profiles, maxRows: 50, factionNames: new Map([[EMPIRE, "Empire"], [PIRATE, "Pirates"]]) });
    const byName = new Map(view.profile.factions.map((f) => [f.faction, f]));
    assert.deepStrictEqual(byName.get("Empire").items.map((i) => [i.item, i.status]),
      [["Pyerite", "BALANCED"], ["Tritanium", "SURPLUS"]]);
    assert.deepStrictEqual(byName.get("Pirates").items.map((i) => [i.item, i.status]), [["Zydrine", "CRITICAL"]]);
    assert.deepStrictEqual([byName.get("Empire").historyDays, byName.get("Pirates").historyDays], [7, 2]);
    assert.deepStrictEqual(profiles.listShortages({ limit: 3 }).rows.map((r) => [r.factionId, r.name]),
      [[PIRATE, "Zydrine"]]);
    assert.deepStrictEqual(profiles.listSurpluses({}).rows.map((r) => [r.factionId, r.name]), [[EMPIRE, "Tritanium"]]);
  });

  test("MSP6 a mineral missing from known mixes is not critical while another system has no view", () => {
    const zydrineIn = { firstDay: 90, flows: [flow("type:39", "FLEET", 0, 70), flow("type:39", "TRANSFER", 70, 0)],
      stock: [] };
    const run = (mixOfB) => {
      const profiles = createProfiles({ params: PARAMS,
        listControlled: () => ({ ok: true, byFaction: new Map([[EMPIRE, [30000142, 30000144]]]), truncated: false }),
        readInputs: () => ({ ok: true, today: 100, factions: new Map([[EMPIRE, zydrineIn]]), truncated: false }),
        mixOf: (id) => (id === 30000142 ? { ok: true, mineralsPerMillionM3: NO_ZYDRINE } : mixOfB) });
      assert.ok(profiles.refresh(1000).ok);
      return profiles.profileOf(EMPIRE);
    };
    const pending = run({ ok: false, reason: "NO_VIEW" });
    assert.deepStrictEqual([pending.mixPending, pending.noOres, itemOf(pending, "type:39").status], [1, 0, "BALANCED"]);
    const final = run({ ok: false, reason: "NO_ORES" });
    assert.deepStrictEqual([final.mixPending, final.noOres, itemOf(final, "type:39").status], [0, 1, "CRITICAL"]);
  });

  test("MSP7 a ledger shorter than the minimum history marks the profile pending and gives no surplus", () => {
    const params = { ...PARAMS, minHistoryDays: 3 };
    const run = (firstDay) => {
      const profiles = createProfiles({ params,
        listControlled: () => ({ ok: true, byFaction: new Map([[EMPIRE, [30000142]]]), truncated: false }),
        readInputs: () => ({ ok: true, today: 100, truncated: false, factions: new Map([[EMPIRE,
          { firstDay, flows: [], stock: [{ factionId: EMPIRE, itemKey: "type:34", quantity: 9000 }] }]]) }),
        mixOf: () => ({ ok: true, mineralsPerMillionM3: NO_ZYDRINE }) });
      assert.ok(profiles.refresh(1000).ok);
      return profiles.profileOf(EMPIRE);
    };
    const fresh = run(null);
    assert.deepStrictEqual([fresh.historyDays, fresh.historyPending, itemOf(fresh, "type:34").status],
      [1, true, "BALANCED"]);
    const seasoned = run(98);
    assert.deepStrictEqual([seasoned.historyDays, seasoned.historyPending, itemOf(seasoned, "type:34").status],
      [3, false, "SURPLUS"]);
  });
};
