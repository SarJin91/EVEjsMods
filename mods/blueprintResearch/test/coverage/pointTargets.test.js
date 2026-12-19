"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DEFAULTS } = require("../../config");
const { buildCatalog } = require("../../lib/core/catalog");
const { parsePackPaths } = require("../../lib/core/packPaths");
const { targetPoints } = require("../../lib/core/research");
const facts = require("../../tools/coverageFacts");

const SHUTTLE_GROUP_ID = 31;
const FRIGATE_GROUP_ID = 25;
const PLACEHOLDER_SHIPS = Object.freeze({ 47466: "Praxis", 3756: "Gnosis", 42685: "Sunesis", 77114: "Metamorphosis",
  60765: "Raiju", 60764: "Laelaps" });
const CHEAP_RECIPES = Object.freeze(["Amarr Shuttle", "Nova Rocket", "Antimatter Charge S", "Venture", "Punisher",
  "Merlin", "Incursus", "Rifter", "1MN Civilian Afterburner"]);

let world = null;

function load() {
  if (world !== null) return world;
  if (!fs.existsSync(facts.FACTS_FILE)) return { skip: "test/coverage/vanilla-facts.json not found" };
  const packs = facts.readPacks(facts.DEFAULT_PACKS);
  if (packs === null) return { skip: "mods/customTypes/data not found" };
  const { rows } = facts.rowsFromFacts(facts.readJson(facts.FACTS_FILE), packs, DEFAULTS);
  const ranges = parsePackPaths(facts.readJson(facts.PACK_PATHS_FILE)).researchRanges;
  world = { rows, catalog: buildCatalog(rows, DEFAULTS, ranges) };
  return world;
}

const target = (entry) => targetPoints(entry, DEFAULTS);
const label = (entry) => `${entry.productName} ${target(entry)}`;

module.exports = ({ test }) => {
  test("game data: ships with a placeholder recipe need the flat ship target", () => {
    const { skip, rows, catalog } = load();
    if (skip) return { skip };
    for (const [typeId, name] of Object.entries(PLACEHOLDER_SHIPS)) {
      const entry = catalog.byProduct(typeId);
      assert.equal(entry && entry.productName, name);
      assert.equal(target(entry), DEFAULTS.pointsToBpo * DEFAULTS.shipPointsMultiplier, name);
    }
    for (const name of CHEAP_RECIPES) {
      const found = rows.filter((row) => row.productName === name);
      assert.ok(found.length > 0, name);
      for (const row of found) assert.equal(row.placeholderRecipe, false, name);
    }
    assert.deepEqual(rows.filter((row) => row.placeholderRecipe && row.productCategoryId !== 6), []);
  });

  test("game data: no ship except shuttles and the Venture is below the cheapest combat frigate", () => {
    const { skip, catalog } = load();
    if (skip) return { skip };
    const ships = catalog.sortedByName().filter((entry) => entry.isShip && entry.groupId !== SHUTTLE_GROUP_ID
      && entry.productName !== "Venture");
    const cheapest = Math.min(...ships.filter((entry) => entry.groupId === FRIGATE_GROUP_ID).map(target));
    assert.ok(cheapest >= 1500, String(cheapest));
    assert.deepEqual(ships.filter((entry) => target(entry) < cheapest).map(label), []);
  });

  test("game data: no Tech II target is below its Tech I version", () => {
    const { skip, rows, catalog } = load();
    if (skip) return { skip };
    const pairs = [];
    const byName = new Map(catalog.sortedByName().map((entry) => [entry.productName, entry]));
    for (const entry of catalog.sortedByName()) {
      const base = entry.productName.endsWith(" II") ? byName.get(entry.productName.slice(0, -1)) : null;
      if (base) pairs.push([base, entry]);
    }
    const named = pairs.length;
    for (const row of rows) {
      const base = catalog.byBlueprint(row.blueprintTypeId);
      for (const invention of row.inventions) {
        const invented = catalog.byBlueprint(invention.blueprintTypeId);
        if (base && invented) pairs.push([base, invented]);
      }
    }
    assert.ok(named > 700 && pairs.length - named > 900, `${named} name pairs, ${pairs.length - named} invention pairs`);
    assert.deepEqual(pairs.filter(([base, entry]) => target(entry) < target(base))
      .map(([base, entry]) => `${label(entry)} < ${label(base)}`), []);
  });
};
