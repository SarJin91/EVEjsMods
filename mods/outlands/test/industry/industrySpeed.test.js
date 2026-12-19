"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { createAdapter } = require("../../lib/adapter/index");
const { CONFIG_MODULE, applyIndustrySpeed } = require("../../lib/adapter/industrySpeed");
const { createRuntime } = require("../../lib/runtime");
const { DEFAULTS, loadConfig } = require("../../config");
const loader = require("../../loader");
const { cfg, tempDir, removeDir } = require("../helpers");

const SRC = path.resolve("/srv/server/src");
const SILENT = Object.freeze({ log() {}, logError() {}, debug() {} });

function evejsConfig(value) {
  return { industryJobSpeedMultiplier: value, otherKey: 7 };
}

function realAdapter(config) {
  const adapter = createAdapter({ moduleApi: { _cache: { [path.join(SRC, `${CONFIG_MODULE}.js`)]: { exports: config } } } });
  adapter.setServerSrc(SRC);
  adapter.markBooted();
  return adapter;
}

function startRuntime(config, settings) {
  const lines = [];
  const runtime = createRuntime({
    settings: cfg(settings),
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} },
  });
  const adapter = realAdapter(config);
  runtime.start({
    runProbe: () => ({ passed: true, problems: [], pillars: { core: "ok", industrySpeed: "ok" } }),
    moduleCount: 1,
    requireGame: adapter.requireGame,
  });
  return { runtime, lines: lines.filter((line) => line.startsWith("industry speed")) };
}

async function bootThroughLoader(role, config) {
  const world = { database: { _processRole: role } };
  const bootFile = path.join(SRC, "..", "bootstrap.js");
  const bootstrap = { bootWorld: async () => world };
  const moduleApi = {
    _load: (request) => (request === "./bootstrap" ? bootstrap : undefined),
    _cache: {
      [path.join(SRC, "gameStore", "index.js")]: { exports: {} },
      [path.join(SRC, `${CONFIG_MODULE}.js`)]: { exports: config },
    },
    _resolveFilename: () => bootFile,
  };
  const lines = [];
  const installed = loader.install({ settings: cfg(), moduleApi, globalObj: {}, isMainThread: true,
    env: { EVEJS_GAMESTORE_OWNER_ROLE: role },
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } });
  assert.equal(installed.ok, true);
  const loaded = moduleApi._load("./bootstrap", { filename: path.join(SRC, "..", "server.js") });
  await loaded.bootWorld();
  await Promise.resolve();
  return lines;
}

module.exports = ({ test }) => {
  test("industry speed set at start when evejs has the default", () => {
    const config = evejsConfig(1);
    const { lines } = startRuntime(config, {});
    assert.equal(DEFAULTS.industryJobSpeedMultiplier, 1000);
    assert.equal(config.industryJobSpeedMultiplier, 1000);
    assert.equal(config.otherKey, 7);
    assert.deepEqual(lines, ["industry speed x1000 set (EveJS default x1)"]);
  });

  test("industry speed off or outlands disabled leaves evejs untouched", () => {
    const config = evejsConfig(1);
    const { lines } = startRuntime(config, { industrySpeedOverride: "off" });
    assert.equal(config.industryJobSpeedMultiplier, 1);
    assert.deepEqual(lines, []);

    const originalLoad = () => config;
    const moduleApi = { _load: originalLoad, _cache: {} };
    const installed = loader.install({ settings: cfg({ enabled: false }), moduleApi, globalObj: {}, env: {},
      isMainThread: true, logger: SILENT });
    assert.deepEqual(installed, { ok: false, reason: "disabled" });
    assert.equal(moduleApi._load, originalLoad);
    assert.equal(config.industryJobSpeedMultiplier, 1);

    const offByEnv = loadConfig({ env: { EVEJS_OUTLANDS_ENABLED: "0" }, overrideFilePath: path.join(SRC, "none") });
    assert.equal(offByEnv.settings.enabled, false);
  });

  test("industry speed keeps an administrator value under ifDefault", () => {
    const config = evejsConfig(5);
    const { lines } = startRuntime(config, {});
    assert.equal(config.industryJobSpeedMultiplier, 5);
    assert.deepEqual(lines, ["industry speed x5 kept from the EveJS config - outlands x1000 not applied "
      + "(industrySpeedOverride=ifDefault)"]);

    const always = evejsConfig(5);
    const forced = startRuntime(always, { industrySpeedOverride: "always" });
    assert.equal(always.industryJobSpeedMultiplier, 1000);
    assert.equal(forced.lines.length, 1);
    assert.match(forced.lines[0], /x5 overridden/);

    const missing = applyIndustrySpeed(realAdapter({}), cfg());
    assert.deepEqual(missing, { ok: false, reason: "CONFIG_KEY_MISSING" });
  });

  test("industry speed invalid value refused by config", () => {
    const root = tempDir("industry-config");
    try {
      const env = { EVEJS_DATA_ROOT: root };
      for (const raw of ["0", "-3", "abc"]) {
        const loaded = loadConfig({ env: { ...env, EVEJS_OUTLANDS_INDUSTRY_JOB_SPEED_MULTIPLIER: raw } });
        assert.equal(loaded.settings.industrySpeedOverride, "off", raw);
        assert.ok(loaded.warnings.some((w) => /EVEJS_OUTLANDS_INDUSTRY_JOB_SPEED_MULTIPLIER must be a number > 0/
          .test(w)), loaded.warnings.join("\n"));
        const config = evejsConfig(1);
        startRuntime(config, loaded.settings);
        assert.equal(config.industryJobSpeedMultiplier, 1, raw);
      }
      const good = loadConfig({ env: { ...env, EVEJS_OUTLANDS_INDUSTRY_JOB_SPEED_MULTIPLIER: "2.5",
        EVEJS_OUTLANDS_INDUSTRY_SPEED_OVERRIDE: "always" } });
      assert.deepEqual(good.warnings, []);
      assert.equal(good.settings.industryJobSpeedMultiplier, 2.5);
      assert.equal(good.settings.industrySpeedOverride, "always");
      assert.equal(good.dataDir, path.join(root, "mods", "outlands"));
      const badMode = loadConfig({ env: { ...env, EVEJS_OUTLANDS_INDUSTRY_SPEED_OVERRIDE: "sometimes" } });
      assert.equal(badMode.settings.industrySpeedOverride, "ifDefault");
      assert.equal(badMode.warnings.length, 1);
    } finally {
      removeDir(root);
    }
  });

  test("industry speed applied only in the world process", async () => {
    const worldConfig = evejsConfig(1);
    const worldLines = await bootThroughLoader("world", worldConfig);
    assert.equal(worldConfig.industryJobSpeedMultiplier, 1000, worldLines.join("\n"));
    assert.ok(worldLines.includes("active - industrySpeed=set"), worldLines.join("\n"));

    const proxyConfig = evejsConfig(1);
    const proxyLines = await bootThroughLoader("proxy", proxyConfig);
    assert.equal(proxyConfig.industryJobSpeedMultiplier, 1);
    assert.deepEqual(proxyLines, ["boot: not starting - env_role_not_world:proxy"]);
  });
};
