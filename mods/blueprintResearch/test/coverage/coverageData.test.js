"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DEFAULTS } = require("../../config");
const facts = require("../../tools/coverageFacts");

module.exports = ({ test }) => {
  test("coverage on game data: orphans are a subset of the known exceptions", () => {
    if (!fs.existsSync(facts.FACTS_FILE)) return { skip: "test/coverage/vanilla-facts.json not found" };
    const packs = facts.readPacks(facts.DEFAULT_PACKS);
    if (packs === null) return { skip: "mods/customTypes/data not found" };
    const run = facts.runCoverage({ facts: facts.readJson(facts.FACTS_FILE), packs,
      packPathsDoc: facts.readJson(facts.PACK_PATHS_FILE), cfg: { ...DEFAULTS } });
    assert.deepEqual([...run.problems], []);
    const fresh = facts.newOrphans(run.result, facts.readJson(facts.EXCEPTIONS_FILE));
    assert.equal(fresh.length, 0, `${fresh.length} new orphans - add a path or an entry in `
      + "test/coverage/orphan-exceptions.json (after an SDE update refresh the facts with "
      + "tools/coverage.js --write-facts):\n"
      + fresh.map((orphan) => `  ${orphan.typeId} ${orphan.name}`).join("\n"));
  });
};
