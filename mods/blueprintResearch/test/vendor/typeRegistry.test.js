"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");
const { GAME_MODULES, PILLARS } = require("../../lib/adapter/gameModules");
const { probeModules, formatProbeLog, PILLAR_STATE } = require("../../lib/adapter/index");
const { createGroupTypes } = require("../../lib/adapter/catalogSource");
const { labInputsFor } = require("../../lib/core/lab");
const { SERVER_SRC } = require("../helpers");
const F = require("../lab/fixture");

const TYPES_MODULE = "services/inventory/itemTypeRegistry";
const GENERATOR = path.join(SERVER_SRC, "..", "..", "tools", "DatabaseCreator", "database-creator.js");

function loadTypeRegistry(rows) {
  const file = path.join(SERVER_SRC, ...`${TYPES_MODULE}.js`.split("/"));
  const stubs = {
    "utils/logger.js": { info() {}, debug() {}, warn() {}, error() {} },
    "services/_shared/referenceData.js": { TABLE: { ITEM_TYPES: "itemTypes" },
      readStaticRows: (table) => (table === "itemTypes" ? rows : []) },
  };
  const requireFrom = Module.createRequire(file);
  const localRequire = (request) => {
    const resolved = requireFrom.resolve(request);
    if (!path.isAbsolute(resolved)) return require(resolved);
    const rel = path.relative(SERVER_SRC, resolved).replace(/\\/g, "/").replace(/\/index\.js$/, ".js");
    assert.ok(stubs[rel], `itemTypeRegistry needs a stand-in for ${rel}`);
    return stubs[rel];
  };
  const module = { exports: {} };
  const run = vm.compileFunction(fs.readFileSync(file, "utf8"),
    ["exports", "require", "module", "__filename", "__dirname"], { filename: file });
  run.call(module.exports, module.exports, localRequire, module, file, path.dirname(file));
  return module.exports;
}

function adapterOver(exportsObject) {
  return { requireGame: (relPath) => (relPath === TYPES_MODULE ? { ok: true, exports: exportsObject }
    : { ok: false, reason: "not_in_game_modules" }) };
}

module.exports = ({ test }) => {
  test("type registry lists types with the fields the lab group index reads", () => {
    const entry = GAME_MODULES.find((e) => e.path === TYPES_MODULE && e.symbols.some((s) => s.name === "listItemTypes"));
    assert.ok(entry, "listItemTypes is probed");
    assert.deepEqual([entry.pillar, entry.optional], [PILLARS.ANALYSIS, true]);
    if (fs.existsSync(GENERATOR)) {
      assert.match(fs.readFileSync(GENERATOR, "utf8"), /basePrice: toNumber\(raw\.basePrice, 0\),/);
    }

    const registry = loadTypeRegistry([
      { typeID: 20100, groupID: 1500, categoryID: 7, name: "Cheap Cousin", published: 1, basePrice: "500" },
      { typeID: 20200, groupID: 1500, categoryID: 7, name: "Dear Cousin", basePrice: 3000 },
      { typeID: 20400, groupID: 1500, categoryID: 7, name: "Hidden", published: 0, basePrice: 100 },
      { typeID: 20500, groupID: 77, categoryID: 7, name: "Other Group", published: true, basePrice: 10 },
    ]);
    assert.equal(typeof registry.listItemTypes, "function");
    const listed = registry.listItemTypes();
    assert.equal(listed.length, 4);
    for (const type of listed) {
      assert.equal(Number.isSafeInteger(type.typeID), true);
      assert.equal(Number.isSafeInteger(type.groupID), true);
      assert.equal(typeof type.basePrice, "number");
      assert.equal(typeof type.published, "boolean");
    }

    const lines = [];
    const groupTypes = createGroupTypes(adapterOver(registry), () => new Set([1500]), (reason) => lines.push(reason));
    assert.deepEqual(groupTypes(1500), [20100, 20200]);
    assert.deepEqual(groupTypes(77), []);
    assert.deepEqual([lines, groupTypes.offReason()], [[], null]);
  });

  test("lab related inputs report a missing type list and the lab keeps recipe and datacore inputs", () => {
    const lines = [];
    const groupTypes = createGroupTypes(adapterOver({ resolveItemByTypeID: () => null }), null,
      (reason) => lines.push(`lab: related off - ${reason}`));
    assert.deepEqual(groupTypes(F.GROUP), []);
    assert.deepEqual(groupTypes(F.GROUP), []);
    assert.deepEqual(lines, [`lab: related off - ${TYPES_MODULE}.listItemTypes missing`]);
    assert.equal(groupTypes.offReason(), `${TYPES_MODULE}.listItemTypes missing`);

    const threw = [];
    const broken = createGroupTypes(adapterOver({ listItemTypes: () => { throw new Error("registry broke"); } }), null,
      (reason) => threw.push(reason));
    assert.deepEqual(broken(F.GROUP), []);
    assert.deepEqual(threw, ["registry broke"]);

    const probed = probeModules(GAME_MODULES.filter((e) => e.path === TYPES_MODULE),
      () => ({ ok: true, exports: { resolveItemByTypeID: () => null } }));
    assert.equal(probed.pillars[PILLARS.ANALYSIS], PILLAR_STATE.OK);
    assert.ok(formatProbeLog(probed, 1).includes(
      `DRIFT ${TYPES_MODULE}.listItemTypes missing - ${PILLARS.ANALYSIS} kept (optional)`));

    const world = F.labWorld();
    const entry = world.catalog.byProduct(F.TARGET.productTypeId);
    const inputs = labInputsFor(entry, { graph: world.graph, typeFacts: F.typeFacts, overrides: {}, groupTypes,
      outputPerRun: () => 1 }, world.cfg);
    const rules = new Set([...inputs.values()].map((input) => input.rule));
    assert.ok(inputs.has(F.MAT_A), "recipe material");
    assert.ok(inputs.has(F.DATACORE), "datacore");
    assert.equal(inputs.has(F.CHEAP), false, "no related input without the type list");
    assert.equal(rules.has("related"), false);
  });
};
