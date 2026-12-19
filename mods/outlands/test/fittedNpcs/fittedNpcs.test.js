"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { CONFIG_MODULE } = require("../../lib/adapter/industrySpeed");
const { buildDemand } = require("../../lib/fittedNpcs/demand");
const { PRESET_NAMES } = require("../../lib/fittedNpcs/presets");
const { DEMANDS_KEY, API_KEY } = require("../../lib/fittedNpcs/lneContract");
const { DEFAULTS, loadConfig } = require("../../config");
const loader = require("../../loader");
const { cfg, tempDir, removeDir } = require("../helpers");

const SRC = path.resolve("/srv/server/src");
const SILENT = Object.freeze({ log() {}, logError() {}, debug() {} });
const LNE_DIR = path.resolve(__dirname, "..", "..", "..", "livingNewEden");
const LNE_DEMAND = path.join(LNE_DIR, "lib", "realFits", "demand.js");
const NO_OVERRIDE = path.join(SRC, "none");

function installWith(settings, globalObj) {
  const moduleApi = { _load: () => ({}), _cache: {} };
  return loader.install({ settings: cfg({ empireMarketEnabled: false, sellTypeGuardEnabled: false,
    stationsWindowEnabled: false, ...settings }), moduleApi, globalObj, isMainThread: true, env: {},
  logger: SILENT });
}

async function bootLines(globalObj, settings = {}) {
  const world = { database: { _processRole: "world" } };
  const bootFile = path.join(SRC, "..", "bootstrap.js");
  const bootstrap = { bootWorld: async () => world };
  const moduleApi = {
    _load: (request) => (request === "./bootstrap" ? bootstrap : undefined),
    _cache: {
      [path.join(SRC, "gameStore", "index.js")]: { exports: {} },
      [path.join(SRC, `${CONFIG_MODULE}.js`)]: { exports: { industryJobSpeedMultiplier: 1 } },
    },
    _resolveFilename: () => bootFile,
  };
  const lines = [];
  const installed = loader.install({ settings: cfg(settings), moduleApi, globalObj, isMainThread: true,
    env: { EVEJS_GAMESTORE_OWNER_ROLE: "world" },
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } });
  assert.equal(installed.ok, true);
  await moduleApi._load("./bootstrap", { filename: path.join(SRC, "..", "server.js") }).bootWorld();
  await Promise.resolve();
  return lines.filter((line) => line.startsWith("fitted NPCs"));
}

module.exports = ({ test }) => {
  test("fitted npcs demand follows the difficulty preset table", () => {
    const hard = buildDemand(cfg());
    assert.equal(DEFAULTS.fittedNpcsDifficulty, "hard");
    assert.deepEqual(hard, {
      version: 1,
      source: "outlands",
      native: {
        replacePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000, wormhole: 1000 },
        maxPerGroup: 12,
        siteKinds: ["anomaly", "signature", "escalation", "mission"],
        incursions: false,
        bandAs: { highsec: "lowsec" },
        standInFactions: [],
      },
      ambient: { sharePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000 } },
      verifyPermille: 100,
    });
    assert.equal(Object.isFrozen(hard.native.replacePermille), true);

    const light = buildDemand(cfg({ fittedNpcsDifficulty: "light" }));
    assert.deepEqual(light.native.replacePermille, { highsec: 500, lowsec: 1000, nullsec: 1000, wormhole: 1000 });
    assert.equal(light.native.maxPerGroup, 6);
    assert.deepEqual(light.native.bandAs, {});
    assert.deepEqual(light.ambient.sharePermille, { highsec: 250, lowsec: 500, nullsec: 1000 });

    const brutal = buildDemand(cfg({ fittedNpcsDifficulty: "brutal", fittedNpcsIncursions: true,
      fittedNpcsSiteKinds: ["mission", "anomaly"], fittedNpcsStandInFactions: ["500025:500010"] }));
    assert.equal(brutal.native.maxPerGroup, 24);
    assert.deepEqual(brutal.native.bandAs, { highsec: "nullsec", lowsec: "nullsec" });
    assert.deepEqual(brutal.native.siteKinds, ["anomaly", "mission"]);
    assert.equal(brutal.native.incursions, true);
    assert.deepEqual(brutal.native.standInFactions, [[500025, 500010]]);
    assert.equal(brutal.verifyPermille, 100);
  });

  test("fitted npcs config reads lists from text and refuses bad pairs", () => {
    const loaded = loadConfig({ env: { EVEJS_OUTLANDS_FITTED_NPCS_SITE_KINDS: "anomaly, mission",
      EVEJS_OUTLANDS_FITTED_NPCS_STAND_IN_FACTIONS: "500025:500010",
      EVEJS_OUTLANDS_FITTED_NPCS_DIFFICULTY: "Brutal" }, overrideFilePath: NO_OVERRIDE });
    assert.deepEqual(loaded.settings.fittedNpcsSiteKinds, ["anomaly", "mission"]);
    assert.deepEqual(loaded.settings.fittedNpcsStandInFactions, ["500025:500010"]);
    assert.equal(loaded.settings.fittedNpcsDifficulty, "brutal");

    const bad = loadConfig({ env: { EVEJS_OUTLANDS_FITTED_NPCS_SITE_KINDS: "anomaly,abyssal",
      EVEJS_OUTLANDS_FITTED_NPCS_STAND_IN_FACTIONS: "500025:500025" }, overrideFilePath: NO_OVERRIDE });
    assert.deepEqual(bad.settings.fittedNpcsSiteKinds, DEFAULTS.fittedNpcsSiteKinds);
    assert.deepEqual(bad.settings.fittedNpcsStandInFactions, []);
    assert.equal(bad.warnings.length, 2, bad.warnings.join("\n"));
  });

  test("fitted npcs empty site kinds env keeps the default and none leaves belts only", () => {
    const loaded = loadConfig({ env: { EVEJS_OUTLANDS_FITTED_NPCS_SITE_KINDS: "",
      EVEJS_OUTLANDS_FITTED_NPCS_DIFFICULTY: "" }, overrideFilePath: NO_OVERRIDE });
    assert.deepEqual(loaded.settings.fittedNpcsSiteKinds, DEFAULTS.fittedNpcsSiteKinds);
    assert.equal(loaded.settings.fittedNpcsDifficulty, DEFAULTS.fittedNpcsDifficulty);
    assert.deepEqual(loaded.warnings, []);

    const none = loadConfig({ env: { EVEJS_OUTLANDS_FITTED_NPCS_SITE_KINDS: " None " },
      overrideFilePath: NO_OVERRIDE });
    assert.deepEqual(none.settings.fittedNpcsSiteKinds, []);
    assert.deepEqual(none.warnings, []);
  });

  test("fitted npcs empty site kinds in settings.json keeps the default and none leaves belts only", () => {
    const dir = tempDir("siteKinds");
    const load = (value) => {
      fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ fittedNpcsSiteKinds: value }));
      return loadConfig({ env: {}, modDir: dir, overrideFilePath: path.join(dir, "none") });
    };
    try {
      const empty = load("  ");
      assert.deepEqual(empty.settings.fittedNpcsSiteKinds, DEFAULTS.fittedNpcsSiteKinds);
      assert.deepEqual(empty.warnings, []);
      const none = load("none");
      assert.deepEqual(none.settings.fittedNpcsSiteKinds, []);
      assert.deepEqual(none.warnings, []);
    } finally {
      removeDir(dir);
    }
  });

  test("fitted npcs demand registered only when the switch and the mod are on", () => {
    const on = {};
    assert.equal(installWith({}, on).ok, true);
    assert.ok(on[DEMANDS_KEY] instanceof Map);
    assert.deepEqual(on[DEMANDS_KEY].get("outlands"), buildDemand(cfg()));

    const off = {};
    assert.equal(installWith({ fittedNpcsEnabled: false }, off).ok, true);
    assert.equal(off[DEMANDS_KEY], undefined);

    const disabled = {};
    assert.deepEqual(installWith({ enabled: false }, disabled), { ok: false, reason: "disabled" });
    assert.equal(disabled[DEMANDS_KEY], undefined);

    const shared = { [DEMANDS_KEY]: new Map([["otherMod", { version: 1, source: "otherMod" }]]) };
    const registry = shared[DEMANDS_KEY];
    installWith({ fittedNpcsDifficulty: "light" }, shared);
    assert.equal(shared[DEMANDS_KEY], registry);
    assert.deepEqual([...registry.keys()].sort(), ["otherMod", "outlands"]);
    assert.equal(registry.get("outlands").native.maxPerGroup, 6);
  });

  test("fitted npcs presets pass the living new eden demand contract", () => {
    if (!fs.existsSync(LNE_DEMAND)) return { skip: "Living New Eden not present" };
    const { validateDemand, mergeRealFits } = require(LNE_DEMAND);
    const { resolveConfig } = require(path.join(LNE_DIR, "config.js"));
    for (const name of PRESET_NAMES) {
      const checked = validateDemand(buildDemand(cfg({ fittedNpcsDifficulty: name,
        fittedNpcsStandInFactions: ["500025:500010"] })));
      assert.equal(checked.ok, true, `${name}: ${checked.reason}`);
    }
    const lne = resolveConfig({ modDir: LNE_DIR, env: {} });
    assert.equal(lne.ok, true, (lne.errors || []).join("\n"));
    const merged = mergeRealFits(lne.config.realFits, [{ source: "outlands", raw: buildDemand(cfg()) }]);
    assert.deepEqual(merged.rejected, []);
    assert.deepEqual([...merged.sources], ["outlands"]);
    assert.equal(merged.config.native.enabled, true);
    assert.equal(merged.config.loot.enabled, true);
    return undefined;
  });

  test("fitted npcs start line reports the living new eden state", async () => {
    assert.deepEqual(await bootLines({}),
      ["fitted NPCs: off - Living New Eden not loaded, NPC spawns stay EveJS"]);
    assert.deepEqual(await bootLines({ [API_KEY]: { apiVersion: 1,
      status: () => ({ ready: false, reason: "PROFILES_EMPTY" }) } }),
    ["fitted NPCs: hard via Living New Eden - not ready (PROFILES_EMPTY)"]);
    assert.deepEqual(await bootLines({ [API_KEY]: { apiVersion: 1,
      status: () => ({ ready: true, reason: null, sources: ["outlands"] }) } },
    { fittedNpcsDifficulty: "brutal" }), ["fitted NPCs: brutal via Living New Eden - ready"]);
    assert.deepEqual(await bootLines({ [API_KEY]: { apiVersion: 1,
      status: () => ({ ready: true, reason: null, sources: ["otherMod"] }) } }),
    ["fitted NPCs: hard via Living New Eden - not ready (REFUSED)"]);
    assert.deepEqual(await bootLines({ [API_KEY]: { apiVersion: 2, status: () => ({ ready: true }) } }),
      ["fitted NPCs: Living New Eden API v2 not supported - NPC spawns follow its own config"]);
    assert.deepEqual(await bootLines({ [API_KEY]: { apiVersion: 1, status: () => { throw new Error("boom"); } } }),
      ["fitted NPCs: hard via Living New Eden - not ready (STATUS_FAILED)"]);
    assert.deepEqual(await bootLines({}, { fittedNpcsEnabled: false }), ["fitted NPCs: off"]);
  });

  test("fitted npcs status is logged again once the belt rats are wrapped", async () => {
    const status = { ready: false, reason: "BELT_NOT_WRAPPED", sources: ["outlands"] };
    const globalObj = { [API_KEY]: { apiVersion: 1, status: () => ({ ...status }) } };
    const world = { database: { _processRole: "world" } };
    const bootFile = path.join(SRC, "..", "bootstrap.js");
    const beltRats = { maybeSpawnForSessionArrival() {} };
    const loads = { "./bootstrap": { bootWorld: async () => world }, "./beltRatRuntime": beltRats };
    const moduleApi = {
      _load: (request) => loads[request],
      _cache: {
        [path.join(SRC, "gameStore", "index.js")]: { exports: {} },
        [path.join(SRC, `${CONFIG_MODULE}.js`)]: { exports: { industryJobSpeedMultiplier: 1 } },
      },
      _resolveFilename: () => bootFile,
    };
    const lines = [];
    const deferred = [];
    const installed = loader.install({ settings: cfg(), moduleApi, globalObj, isMainThread: true,
      env: { EVEJS_GAMESTORE_OWNER_ROLE: "world" }, defer: (fn) => deferred.push(fn),
      logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } });
    assert.equal(installed.ok, true);
    const parent = { filename: path.join(SRC, "..", "server.js") };
    await moduleApi._load("./bootstrap", parent).bootWorld();
    await Promise.resolve();
    moduleApi._load("./beltRatRuntime", parent);
    Object.assign(status, { ready: true, reason: null });
    assert.equal(deferred.length, 1);
    deferred.shift()();
    assert.deepEqual(lines.filter((line) => line.startsWith("fitted NPCs")), [
      "fitted NPCs: hard via Living New Eden - not ready (BELT_NOT_WRAPPED)",
      "fitted NPCs: hard via Living New Eden - ready",
    ]);
  });
};
