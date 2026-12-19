"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DEFAULTS } = require("../../config");
const facts = require("../../tools/coverageFacts");

module.exports = ({ test }) => {
  test("game data with gating on: no dead ends, orphans unchanged, starters ungated", () => {
    if (!fs.existsSync(facts.FACTS_FILE)) return { skip: "test/coverage/vanilla-facts.json not found" };
    const packs = facts.readPacks(facts.DEFAULT_PACKS);
    if (packs === null) return { skip: "mods/customTypes/data not found" };
    const cfg = { ...DEFAULTS, gatingEnabled: true };
    const starterIds = [...cfg.starterTypeIds, ...(facts.outlandsStarterIds() || [])];
    const run = facts.runCoverage({ facts: facts.readJson(facts.FACTS_FILE), packs,
      packPathsDoc: facts.readJson(facts.PACK_PATHS_FILE), cfg, starterIds, gating: true });
    assert.deepEqual([...run.problems], []);
    const name = (typeId) => {
      const entry = run.catalog.byProduct(typeId);
      return entry ? entry.productName : `type ${typeId}`;
    };
    assert.equal(run.deadEnds.length, 0, run.deadEnds.map((pair) => `${name(pair.typeId)} (${pair.typeId}) requires `
      + `${name(pair.componentTypeId)} (${pair.componentTypeId}) which has no path - check gating rules or add a path`)
      .join("\n"));
    assert.deepEqual(run.gatedResult.orphans.map((orphan) => orphan.typeId),
      run.result.orphans.map((orphan) => orphan.typeId));
    assert.ok(run.gate.size.edges > 0, "gating produced no prerequisites on game data");
    for (const typeId of starterIds) {
      const entry = run.catalog.byProduct(typeId) || run.catalog.byBlueprint(typeId);
      const productTypeId = entry ? entry.productTypeId : typeId;
      assert.deepEqual([...run.gate.prerequisitesOf(productTypeId)], [], `starter ${typeId} has prerequisites`);
    }
    for (const typeId of run.gate.types) {
      for (const prereq of run.gate.prerequisitesOf(typeId)) {
        assert.ok(run.catalog.byProduct(prereq.typeId), `${typeId} requires ${prereq.typeId} outside the catalog`);
        assert.equal(run.isStarterType(prereq.typeId), false, `${typeId} requires starter ${prereq.typeId}`);
      }
    }
  });
};
