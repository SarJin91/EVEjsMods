"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const configModule = require(path.join(modDir, "config.js"));
const loader = require(path.join(modDir, "loader.js"));
const packLib = require(path.join(modDir, "lib", "pack.js"));

const CODE = "ct-0123abcd";
const MODULE = 340001;
const BLUEPRINT = 340002;

const VANILLA_TYPES = Object.freeze([
  { typeID: 971, groupID: 106, categoryID: 9, groupName: "Cruiser Blueprint", name: "Vexor Blueprint",
    basePrice: 1000, volume: 0.01, published: true },
  { typeID: 2048, groupID: 60, categoryID: 7, groupName: "Damage Control", name: "Damage Control II",
    description: "Vanilla text", basePrice: 500, volume: 5, capacity: 0, marketGroupID: 615, iconID: 77, published: true },
  { typeID: 34, groupID: 18, categoryID: 4, groupName: "Mineral", name: "Tritanium", published: true },
  { typeID: 3380, groupID: 268, categoryID: 16, groupName: "Production", name: "Industry", published: true },
]);

const VEXOR_DEFINITION = Object.freeze({
  blueprintTypeID: 971, blueprintCategoryID: 9, blueprintCategoryName: "Blueprint", productTypeID: 626,
  productCategoryID: 6, productCategoryName: "Ship", maxProductionLimit: 10,
  activities: { manufacturing: { time: 100, products: [{ quantity: 1, typeID: 626 }] } },
});

const MANUFACTURING = Object.freeze({ time: 600, materials: [{ typeID: 34, quantity: 100 }],
  products: [{ typeID: MODULE, quantity: 1 }], skills: [{ typeID: 3380, level: 1 }] });

const clone = (value) => JSON.parse(JSON.stringify(value));

function catalogEntries() {
  const accepted = {
    packID: "alpha", version: 3,
    types: [
      { typeID: MODULE, sourceTypeID: 2048, overrides: { name: "Alpha Plate", description: "Alpha text",
        translations: { pl: { name: "Plyta Alfa", description: "Opis alfa" } } },
      dogma: { attributes: { 9: 200, 30: 5 } } },
      { typeID: BLUEPRINT, sourceTypeID: 971, overrides: { name: "Alpha Plate Blueprint" } },
    ],
    blueprints: [{ blueprintTypeID: BLUEPRINT, productTypeID: MODULE, maxProductionLimit: 10,
      activities: { manufacturing: clone(MANUFACTURING) } }],
  };
  const refused = { packID: "alpha", version: 9,
    types: [{ typeID: MODULE, sourceTypeID: 2048, overrides: { name: "Wrong", translations: { pl: { name: "Zle" } } } }] };
  return [{ file: "a.json", pack: accepted }, { file: "b.json", pack: refused }];
}

function fakeStore() {
  const tables = { industryBlueprints: { blueprintDefinitions: [clone(VEXOR_DEFINITION)] } };
  return {
    read: (table, pth) => (table in tables && pth === "/"
      ? { success: true, data: tables[table] } : { success: false, data: null }),
    tableExists: (table) => table in tables,
  };
}

function fakeReference() {
  const raw = {
    itemTypes: { types: clone(VANILLA_TYPES) },
    typeDogma: { typesByTypeID: { 2048: { typeID: 2048, attributes: { 9: 100, 30: 1 } } },
      attributeTypesByID: { 9: { name: "hp" } } },
  };
  const cache = new Map();
  const readStaticTable = (name) => {
    if (!cache.has(name)) cache.set(name, raw[name] || {});
    return cache.get(name);
  };
  const readStaticRows = (name) => (name === "itemTypes" ? readStaticTable(name).types : []);
  return { readStaticTable, readStaticRows };
}

function makeRuntime({ entries = catalogEntries(), typesEnabled = true, wire = true } = {}) {
  const errors = [];
  const runtime = loader._testing.createRuntime({
    config: { enabled: true, cleanup: false, shop: configModule.SHOP_DEFAULTS },
    entries, typesEnabled, clientCode: CODE,
    logFn: () => {}, logErrorFn: (line) => errors.push(line),
  });
  if (wire) {
    runtime.apply("store", fakeStore());
    assert.deepStrictEqual(runtime.applyReference(fakeReference()), { ok: true });
  }
  return { runtime, errors };
}

function withGlobals(fn) {
  const key = Symbol.for(loader.API_SYMBOL);
  const savedApi = globalThis[key];
  const savedFlag = globalThis[loader.INSTALL_FLAG];
  const savedLoad = Module._load;
  try {
    return fn();
  } finally {
    Module._load = savedLoad;
    if (savedApi === undefined) delete globalThis[key];
    else globalThis[key] = savedApi;
    if (savedFlag === undefined) delete globalThis[loader.INSTALL_FLAG];
    else globalThis[loader.INSTALL_FLAG] = savedFlag;
  }
}

module.exports = (test) => {
  test("CAT1 catalog lists accepted packs only, frozen and memoised", () => {
    const { runtime } = makeRuntime();
    const listing = runtime.catalog();
    assert.strictEqual(listing.ok, true);
    assert.strictEqual(listing.code, CODE);
    assert.deepStrictEqual(listing.packs, [{ packID: "alpha", version: 3, typeCount: 2, blueprintCount: 1 }]);
    assert.strictEqual(listing.rejected.length, 1);
    assert.strictEqual(listing.rejected[0].packID, "alpha");
    assert.match(listing.rejected[0].reason, /declared twice/u);
    assert.deepStrictEqual(listing.types.map((type) => [type.typeID, type.packID]), [[MODULE, "alpha"], [BLUEPRINT, "alpha"]]);
    assert.deepStrictEqual(listing.types[0].names, { en: "Alpha Plate", pl: "Plyta Alfa" });
    assert.deepStrictEqual({ ...listing.types[0], names: null }, {
      typeID: MODULE, packID: "alpha", sourceTypeID: 2048, name: "Alpha Plate", names: null, groupID: 60,
      groupName: "Damage Control", categoryID: 7, categoryName: "", published: true, marketGroupID: 615, iconID: 77,
      blueprintTypeID: BLUEPRINT, productTypeID: null,
    });
    assert.strictEqual(runtime.catalog(), listing);
    for (const value of [listing, listing.types, listing.types[0], listing.types[0].names, listing.packs, listing.rejected]) {
      assert.ok(Object.isFrozen(value));
    }
  });

  test("CAT2 catalogType detail of blueprint and product is a fresh copy; unknown type refused", () => {
    const { runtime } = makeRuntime();
    const blueprint = runtime.catalogType(BLUEPRINT);
    assert.strictEqual(blueprint.ok, true);
    assert.deepStrictEqual([blueprint.type.productTypeID, blueprint.type.blueprintTypeID, blueprint.type.maxProductionLimit],
      [MODULE, null, 10]);
    assert.deepStrictEqual(blueprint.type.activities, { manufacturing: clone(MANUFACTURING) });
    assert.strictEqual(blueprint.type.categoryName, "Blueprint");
    const product = runtime.catalogType(MODULE);
    assert.deepStrictEqual([product.type.blueprintTypeID, product.type.activities, product.type.maxProductionLimit],
      [BLUEPRINT, null, null]);
    assert.deepStrictEqual(product.type.attributes, [
      { attributeID: 9, name: "hp", value: 200 }, { attributeID: 30, name: null, value: 5 }]);
    assert.deepStrictEqual([product.type.description, product.type.basePrice, product.type.volume, product.type.capacity,
      product.type.effects], ["Alpha text", 500, 5, 0, []]);

    blueprint.type.activities.manufacturing.materials[0].quantity = 1;
    blueprint.type.names.en = "changed";
    product.type.attributes.length = 0;
    assert.deepStrictEqual(runtime.catalogType(BLUEPRINT).type.activities, { manufacturing: clone(MANUFACTURING) });
    assert.strictEqual(runtime.catalogType(BLUEPRINT).type.names.en, "Alpha Plate Blueprint");
    assert.strictEqual(runtime.catalogType(MODULE).type.attributes.length, 2);
    assert.strictEqual(runtime.catalog().types[1].names.en, "Alpha Plate Blueprint");

    for (const unknown of [999, 2048, "abc", null]) {
      assert.deepStrictEqual(runtime.catalogType(unknown), { ok: false, reason: "UNKNOWN_TYPE" });
    }
  });

  test("CAT3 catalog refusals: types disabled, inert, not planned then planned, internal; nothing throws", () => {
    const disabled = makeRuntime({ typesEnabled: false, wire: false }).runtime;
    assert.deepStrictEqual(disabled.catalog(), { ok: false, reason: "TYPES_DISABLED" });
    assert.deepStrictEqual(disabled.catalogType(MODULE), { ok: false, reason: "TYPES_DISABLED" });

    withGlobals(() => {
      const off = loader.install({ environment: { EVEJS_CUSTOMTYPES_ENABLED: "0", EVEJS_CUSTOMTYPES_SHOP_MARKET_QUANTITY: "0" },
        logErrorFn: () => {} });
      assert.strictEqual(off.reason, "disabled");
      assert.strictEqual(globalThis[Symbol.for(loader.API_SYMBOL)], off.api);
      assert.deepStrictEqual(off.api.catalog(), { ok: false, reason: "TYPES_DISABLED" });
      assert.deepStrictEqual(off.api.catalogType(MODULE), { ok: false, reason: "TYPES_DISABLED" });
    });

    const inert = makeRuntime({ wire: false });
    assert.strictEqual(inert.runtime.applyReference({ readStaticTable: () => ({}) }).reason, "drift");
    assert.deepStrictEqual(inert.runtime.catalog(), { ok: false, reason: "INERT" });
    assert.deepStrictEqual(inert.runtime.catalogType(MODULE), { ok: false, reason: "INERT" });

    const late = makeRuntime({ wire: false }).runtime;
    assert.deepStrictEqual(late.catalog(), { ok: false, reason: "NOT_PLANNED" });
    assert.deepStrictEqual(late.catalogType(MODULE), { ok: false, reason: "NOT_PLANNED" });
    late.apply("store", fakeStore());
    late.applyReference(fakeReference());
    assert.strictEqual(late.catalog().types.length, 2);
    assert.strictEqual(late.catalogType(MODULE).ok, true);

    const broken = makeRuntime({ entries: [null] });
    assert.deepStrictEqual(broken.runtime.catalog(), { ok: false, reason: "INTERNAL" });
    assert.deepStrictEqual(broken.runtime.catalogType(MODULE), { ok: false, reason: "INTERNAL" });

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-catalog-"));
    try {
      const packDir = path.join(root, "data");
      fs.mkdirSync(packDir);
      fs.writeFileSync(path.join(packDir, "a.json"), JSON.stringify({ packID: "a", types: [] }));
      withGlobals(() => {
        const ok = () => ({ ok: true, reports: [] });
        const on = loader.install({
          environment: { EVEJS_DATA_ROOT: path.join(root, "state") }, runtimeRoot: path.join(root, "runtime"),
          dataDir: packDir, inspect: ok, inspectShop: ok, inspectMonitor: ok, inspectShips: ok,
          logFn: () => {}, logErrorFn: () => {},
        });
        assert.strictEqual(on.active, true);
        assert.deepStrictEqual(on.api.catalog(), { ok: false, reason: "NOT_PLANNED" });
        assert.deepStrictEqual(on.api.catalogType(MODULE), { ok: false, reason: "NOT_PLANNED" });
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("CAT4 catalog translations and category names", () => {
    const { runtime } = makeRuntime();
    const product = runtime.catalogType(MODULE).type;
    assert.deepStrictEqual(product.names, { en: "Alpha Plate", pl: "Plyta Alfa" });
    assert.deepStrictEqual(product.descriptions, { en: "Alpha text", pl: "Opis alfa" });
    assert.strictEqual(product.categoryName, "");
    assert.deepStrictEqual(runtime.catalogType(BLUEPRINT).type.descriptions, {});
    assert.deepStrictEqual([...packLib.categoryNamesOf([
      { blueprintCategoryID: 9, blueprintCategoryName: "Blueprint", productCategoryID: 6, productCategoryName: "Ship" },
      { blueprintCategoryID: 9, blueprintCategoryName: "Duplicate", productCategoryID: 0 },
    ]).entries()], [[9, "Blueprint"], [6, "Ship"]]);
    assert.deepStrictEqual([...packLib.categoryNamesOf(null).entries()], []);
  });
};
