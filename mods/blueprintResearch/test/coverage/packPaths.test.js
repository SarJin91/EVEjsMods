"use strict";

const assert = require("node:assert/strict");
const { parsePackPaths, pathsOfBlueprint } = require("../../lib/core/packPaths");
const facts = require("../../tools/coverageFacts");

module.exports = ({ test }) => {
  test("every Custom Types pack has a declared path and its blueprints fit the range", () => {
    const packs = facts.readPacks(facts.DEFAULT_PACKS);
    if (packs === null) return { skip: "mods/customTypes/data not found" };
    const doc = facts.readJson(facts.PACK_PATHS_FILE);
    const parsed = parsePackPaths(doc);
    assert.deepEqual([...parsed.problems], []);
    assert.equal(parsed.ok, true);
    assert.deepEqual(facts.checkPackDeclarations(packs, parsed), []);
    assert.deepEqual([...pathsOfBlueprint(parsed, 341701)], ["starter"]);
    assert.deepEqual([...pathsOfBlueprint(parsed, 341703)], ["research", "shop"]);

    const firstId = packs[0].pack.packID;
    const missing = { ...doc, packs: { ...doc.packs } };
    delete missing.packs[firstId];
    assert.deepEqual(facts.checkPackDeclarations(packs, parsePackPaths(missing)).filter((p) => p.includes(firstId)),
      [`pack ${firstId} has no declared path - add the pack to data/pack-paths.json`]);

    const narrow = { ...doc, packs: { ...doc.packs, "pi-blueprints": { ...doc.packs["pi-blueprints"],
      blueprintTypeIdMax: 340400 } } };
    assert.match(facts.checkPackDeclarations(packs, parsePackPaths(narrow)).join("\n"),
      /pack pi-blueprints: blueprint 340435 is outside the declared range 340365-340400/);

    const overlap = { version: 1, packs: { a: { blueprintTypeIdMin: 10, blueprintTypeIdMax: 20, paths: ["loot"] },
      b: { blueprintTypeIdMin: 20, blueprintTypeIdMax: 30, paths: ["research"] } } };
    const refused = parsePackPaths(overlap);
    assert.equal(refused.ok, false);
    assert.match(refused.problems.join("\n"), /pack b: range 20-30 overlaps pack a 10-20/);
    assert.equal(parsePackPaths({ version: 1, packs: { a: { paths: ["lab"] } } }).ok, false);
  });
};
