"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DEFAULTS, loadConfig } = require("../../config");
const loader = require("../../loader");
const { tempDir, removeDir } = require("../helpers");

module.exports = ({ test }) => {
  test("loader disabled installs nothing", () => {
    const root = tempDir("config");
    try {
      const env = { EVEJS_DATA_ROOT: root };
      const plain = loadConfig({ env });
      assert.deepEqual(plain.settings, { ...DEFAULTS });
      assert.deepEqual(plain.warnings, []);
      assert.equal(plain.dataDir, path.join(root, "mods", "blueprintResearch"));

      const bad = loadConfig({ env: { ...env, EVEJS_BPR_DROP_CHANCE: "abc" } });
      assert.equal(bad.settings.dropChance, DEFAULTS.dropChance);
      assert.equal(bad.warnings.length, 1);
      assert.match(bad.warnings[0], /EVEJS_BPR_DROP_CHANCE/);

      const good = loadConfig({ env: { ...env, EVEJS_BPR_DROP_CHANCE: "0.5" } });
      assert.equal(good.settings.dropChance, 0.5);

      const originalLoad = function load() {};
      const moduleApi = { _load: originalLoad, _cache: {} };
      const globalObj = {};
      const result = loader.install({ settings: { ...plain.settings, enabled: false }, moduleApi, globalObj, env,
        isMainThread: true, logger: { log() {}, logError() {}, debug() {} } });
      assert.deepEqual(result, { ok: false, reason: "disabled" });
      assert.equal(moduleApi._load, originalLoad);
      assert.equal(Object.prototype.hasOwnProperty.call(globalObj, loader.INSTALL_FLAG), false);
      assert.equal(fs.existsSync(plain.dataDir), false);

      const offByEnv = loader.install({ moduleApi, globalObj, env: { ...env, EVEJS_BPR_ENABLED: "0" },
        isMainThread: true, logger: { log() {}, logError() {}, debug() {} } });
      assert.equal(offByEnv.reason, "disabled");
      assert.equal(moduleApi._load, originalLoad);
    } finally {
      removeDir(root);
    }
  });

  test("scan and kill points defaults", () => {
    assert.deepEqual([DEFAULTS.scanPoints, DEFAULTS.killPoints], [25, 50]);
  });

  test("gating config: off by default, a bad category percent entry is skipped with a warning", () => {
    const root = tempDir("config-gating");
    try {
      assert.equal(DEFAULTS.gatingEnabled, false);
      const overrideFilePath = path.join(root, "settings.override.json");
      fs.writeFileSync(overrideFilePath, JSON.stringify({ schemaVersion: 1,
        values: { gatingCategoryPercents: ["6:40", "abc", "7:120"] } }));
      const loaded = loadConfig({ env: { EVEJS_DATA_ROOT: root }, overrideFilePath });
      assert.deepEqual([...loaded.settings.gatingCategoryPercents], ["6:40"]);
      assert.equal(loaded.warnings.filter((line) => /gatingCategoryPercents/.test(line)).length, 2);
    } finally {
      removeDir(root);
    }
  });
};
