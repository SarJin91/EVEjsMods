"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { cfg, tempDir, removeDir } = require("../helpers");
const { DEFAULTS, loadConfig } = require("../../config");
const { starterSkillLevels } = require("../../lib/starter/pack");

module.exports = function register({ test }) {
  test("starter skill levels merge both parts at the highest level", () => {
    assert.deepEqual(starterSkillLevels(cfg()), [
      { typeID: 3386, level: 3 }, { typeID: 3393, level: 2 }, { typeID: 3416, level: 2 },
      { typeID: 3436, level: 2 }, { typeID: 3438, level: 2 }, { typeID: 24241, level: 2 },
      { typeID: 32918, level: 3 },
    ]);
    const higher = starterSkillLevels(cfg({ starterSurvivalSkillLevels: ["3393:2", "3436:3"] }));
    assert.deepEqual(higher.filter((entry) => entry.typeID === 3436), [{ typeID: 3436, level: 3 }]);
    assert.deepEqual(starterSkillLevels(cfg({ starterSkillsEnabled: false })), []);
  });

  test("starter skill level list rejects bad entries", () => {
    const dir = tempDir("skills");
    const load = (doc) => {
      fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(doc));
      return loadConfig({ env: {}, modDir: dir, overrideFilePath: path.join(dir, "none") });
    };
    try {
      for (const bad of [["3386:6"], ["3386:3", "3386:2"]]) {
        const loaded = load({ starterMiningSkillLevels: bad });
        assert.deepEqual(loaded.settings.starterMiningSkillLevels, DEFAULTS.starterMiningSkillLevels);
        assert.ok(loaded.warnings.some((line) => line.includes("starterMiningSkillLevels")), loaded.warnings.join("\n"));
      }
    } finally {
      removeDir(dir);
    }
  });
};
