"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SCENARIOS_FILE = path.join(__dirname, "..", "test", "battle", "scenarios.js");

function loadBattleScenarios(file = SCENARIOS_FILE) {
  if (!fs.existsSync(file)) {
    throw new Error("battle scenarios not found (test/battle/scenarios.js): this tool runs only from the source "
      + "repository, the release zip has no test/ folder");
  }
  return require(file);
}

module.exports = { SCENARIOS_FILE, loadBattleScenarios };
