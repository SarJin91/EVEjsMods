"use strict";

const assert = require("node:assert");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const configModule = require(path.join(modDir, "config.js"));
const inject = require(path.join(modDir, "lib", "inject.js"));
const loader = require(path.join(modDir, "loader.js"));
const packLib = require(path.join(modDir, "lib", "pack.js"));

const FORTIZAR = 35833;
const RIFTER = 587;
const CLONE = 341990;
const SHIP_CLONE = 341991;
const SOURCE_ROWS = Object.freeze([
  Object.freeze({ typeID: FORTIZAR, groupID: 1657, categoryID: 65, groupName: "Citadel", name: "Fortizar",
    volume: 80000, published: true }),
  Object.freeze({ typeID: RIFTER, groupID: 25, categoryID: 6, groupName: "Frigate", name: "Rifter",
    volume: 27289, published: true }),
]);
const EFFECTS = Object.freeze({
  6568: Object.freeze({ effectID: 6568, name: "cloneBayFuelBonus", effectCategoryID: 0 }),
  6759: Object.freeze({ effectID: 6759, name: "engComplexServiceFuelBonus", effectCategoryID: 0 }),
  6988: Object.freeze({ effectID: 6988, name: "refineryServiceFuelBonus", effectCategoryID: 0 }),
  13: Object.freeze({ effectID: 13, name: "medPower", effectCategoryID: 1 }),
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function idRecord() {
  return { typeID: FORTIZAR, typeName: "Fortizar", attributeCount: 2, effectCount: 1,
    attributes: { 9: 21600000, 2339: -25 }, effects: [6568] };
}

function entryRecord() {
  return { typeID: FORTIZAR, typeName: "Fortizar", attributes: { 9: 21600000, 2339: -25 },
    dogmaEffects: [{ effectID: 6568, isDefault: false }] };
}

function rifterRecord() {
  return { typeID: RIFTER, attributes: { 37: 355 }, effects: [] };
}

function entries(dogma, typeID = CLONE, sourceTypeID = FORTIZAR) {
  const type = { typeID, sourceTypeID, overrides: { name: "Outlands Test" } };
  if (dogma !== undefined) type.dogma = dogma;
  return [{ file: "test.json", pack: { packID: "effects-test", version: 1, types: [type] } }];
}

function facts(record, extra = {}) {
  const records = { [FORTIZAR]: record, [RIFTER]: rifterRecord() };
  return {
    itemTypeRows: clone(SOURCE_ROWS),
    blueprintDefinitions: [],
    dogmaOf: (typeID) => (records[typeID] ? clone(records[typeID]) : null),
    attributeNameOf: () => null,
    effectOf: (effectID) => (EFFECTS[effectID] ? clone(EFFECTS[effectID]) : null),
    ...extra,
  };
}

function plannedSources(dogma, record) {
  const plan = packLib.buildPlan(entries(dogma), facts(record));
  assert.deepStrictEqual(plan.rejected, []);
  return plan.packs[0].sources;
}

function injected(record, sources) {
  const payload = { typesByTypeID: { [FORTIZAR]: clone(record) } };
  const result = inject.injectTypeDogma(payload, sources);
  assert.deepStrictEqual(result, { ok: true, added: 1 });
  assert.deepStrictEqual(payload.typesByTypeID[FORTIZAR], record, "source record unchanged");
  assert.deepStrictEqual(inject.injectTypeDogma(payload, sources), { ok: true, added: 0 });
  return payload.typesByTypeID[CLONE];
}

function refusal(dogma, extra = {}, typeID = CLONE, sourceTypeID = FORTIZAR) {
  const plan = packLib.buildPlan(entries(dogma, typeID, sourceTypeID), facts(idRecord(), extra));
  assert.deepStrictEqual(plan.packs, []);
  return plan.rejected.map((entry) => entry.reason);
}

module.exports = function register(test) {
  test("DE1 dogma.effects adds passive effects to the clone record with effects or dogmaEffects, source unchanged", () => {
    const dogma = { attributes: { 2339: -100 }, effects: [6988, 6759] };
    const sources = plannedSources(dogma, idRecord());
    assert.deepStrictEqual(sources.map((source) => source.dogmaEffects), [[6759, 6988]]);
    const byID = injected(idRecord(), sources);
    assert.deepStrictEqual([byID.effects, byID.effectCount, byID.attributes["2339"]], [[6568, 6759, 6988], 3, -100]);
    const byEntry = injected(entryRecord(), plannedSources(dogma, entryRecord()));
    assert.deepStrictEqual(byEntry.dogmaEffects, [6568, 6759, 6988].map((effectID) => ({ effectID, isDefault: false })));
    assert.strictEqual(byEntry.effects, undefined);
    const effectsOnly = plannedSources({ effects: [6759] }, idRecord());
    assert.deepStrictEqual([effectsOnly[0].dogmaEffects, effectsOnly[0].dogmaAttributes], [[6759], {}]);
  });

  test("DE2 a bad dogma.effects refuses the whole pack with a readable reason", () => {
    const cases = [
      [{ effects: 6759 }, {}, "type 341990: dogma.effects is not an array"],
      [{ effects: [0] }, {}, "type 341990: dogma effect 0 is not an effectID"],
      [{ effects: ["6759"] }, {}, "type 341990: dogma effect \"6759\" is not an effectID"],
      [{ effects: [6759, 6759] }, {}, "type 341990: dogma effect 6759 listed twice"],
      [{ effects: [99999] }, {}, "type 341990: effect 99999 not in the typeDogma effect table"],
      [{ effects: [13] }, {}, "type 341990: effect 13 is not passive (category 1)"],
      [{ effects: [6568] }, {}, "type 341990: effect 6568 already on source 35833"],
      [{ effects: [6759] }, { effectOf: undefined }, "typeDogma effect table unavailable"],
      [{}, {}, "type 341990: dogma.attributes is not an object"],
    ];
    for (const [dogma, extra, reason] of cases) assert.deepStrictEqual(refusal(dogma, extra), [reason], reason);
    assert.deepStrictEqual(refusal({ effects: [6759] }, {}, SHIP_CLONE, RIFTER),
      ["type 341991: dogma.effects is not supported for ships"]);
  });

  test("DE3 a pack without dogma.effects gives the same clone record as before", () => {
    const sources = plannedSources({ attributes: { 2339: -100 } }, idRecord());
    assert.deepStrictEqual(sources[0].dogmaEffects, []);
    const expected = { ...idRecord(), typeID: CLONE, typeName: "Outlands Test",
      attributes: { 9: 21600000, 2339: -100 } };
    assert.deepStrictEqual(injected(idRecord(), sources), expected);
    assert.deepStrictEqual(injected(entryRecord(), plannedSources({ attributes: { 2339: -100 } }, entryRecord())),
      { ...entryRecord(), typeID: CLONE, typeName: "Outlands Test", attributes: { 9: 21600000, 2339: -100 } });
  });

  test("DE4 loader: effects come from effectTypesByID of the raw typeDogma table; no table refuses the pack", () => {
    for (const [effectTypesByID, wantedErrors] of [[clone(EFFECTS), []],
      [undefined, ["pack effects-test (test.json) refused: typeDogma effect table unavailable - whole pack skipped"]]]) {
      const errors = [];
      const runtime = loader._testing.createRuntime({
        config: { enabled: true, cleanup: false, shop: configModule.SHOP_DEFAULTS },
        entries: entries({ effects: [6759, 6988] }),
        environment: {},
        logFn: () => {},
        logErrorFn: (message) => errors.push(message),
        makeShopVendor: () => ({ countOutstandingHolding: () => ({ ok: true, count: 0 }) }),
        shopEnabled: false,
      });
      const tables = { itemTypes: { types: clone(SOURCE_ROWS) },
        typeDogma: { typesByTypeID: { [FORTIZAR]: idRecord() }, attributeTypesByID: {}, effectTypesByID } };
      const reference = {
        TABLE: { ITEM_TYPES: "itemTypes", TYPE_DOGMA: "typeDogma" },
        readStaticTable: (name) => tables[name] || {},
        readStaticRows: (name) => (name === "itemTypes" ? tables.itemTypes.types : []),
      };
      runtime.applyReference(reference);
      reference.readStaticRows("itemTypes");
      const copy = reference.readStaticTable("typeDogma").typesByTypeID[String(CLONE)];
      assert.deepStrictEqual(errors, wantedErrors);
      assert.deepStrictEqual(copy ? copy.effects : null, wantedErrors.length === 0 ? [6568, 6759, 6988] : null);
    }
  });
};
