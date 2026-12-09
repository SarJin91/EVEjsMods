"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.EVEJS_SMB_ENABLED = "0";
const config = require("../config");
const capacity = require("../lib/capacity");
const loader = require("../loader");

// [label, groupID, volume, type SMB, ratio, maxCapacityM3, expected capacity]
const PARITY_VECTORS = Object.freeze([
  ["myrmidon", 419, 270000, null, 0.75, 0, 202500],
  ["orca", 941, 10250000, 400000, 0.75, 0, 7687500],
  ["ratio 0.7", 419, 270000, null, 0.7, 0, 189000],
  ["capsule", 29, 1000, null, 0.75, 0, null],
  ["orca limited", 941, 10250000, 400000, 0.75, 100000, 400000],
  ["limit cuts the extension", 419, 270000, null, 0.75, 100000, 100000],
]);

const REMOVED_NOTE = "global mode was removed in 2.0.0, a ship gets a bay only from an SMB rig";
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `smb-${label}-`));
}

function withModDir(files, operation) {
  const dir = tempDir("cfg");
  try {
    for (const [name, text] of Object.entries(files || {})) fs.writeFileSync(path.join(dir, name), text);
    return operation(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function captureConsole(operation) {
  const saved = { log: console.log, error: console.error };
  const lines = { log: [], error: [] };
  console.log = (line) => lines.log.push(String(line));
  console.error = (line) => lines.error.push(String(line));
  try {
    return { result: operation(), lines };
  } finally {
    console.log = saved.log;
    console.error = saved.error;
  }
}

function cfgOf(ratio, maxCapacityM3 = 0) {
  return capacity.normalizeSmbConfig({
    ratioPermille: Math.round(ratio * 1000), excludedGroupIds: [29], maxCapacityM3,
  });
}

module.exports = function register({ test }) {
  test("SM0 manifest: valid JSON, version equals MOD_VERSION, requires customTypes, no removed fields", () => {
    const text = fs.readFileSync(path.join(__dirname, "..", "evejs-launcher.mod.json"), "utf8");
    const manifest = JSON.parse(text);
    assert.strictEqual(manifest.id, "smbForEveryShip");
    assert.strictEqual(manifest.version, loader.MOD_VERSION);
    assert.deepStrictEqual(manifest.requires, ["customTypes"]);
    assert.strictEqual(manifest.settings.fields.find((field) => field.id === "enabled").default, config.DEFAULTS.enabled);
    for (const id of config.REMOVED_KEYS.settings) {
      assert.strictEqual(manifest.settings.fields.some((field) => field.id === id), false, id);
      assert.strictEqual(hasOwn(config.DEFAULTS, id), false, id);
    }
    assert.deepStrictEqual(manifest.updates.preserveFiles, [".env"]);
    const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
    assert.ok(readme.includes(`v${loader.MOD_VERSION} active`), "README start log shows MOD_VERSION");
  });

  test("SM0b client data hint names the marker bay", () => {
    const hint = loader._testing.RIG_CLIENT_DATA_HINT;
    assert.ok(hint.startsWith("client data:"));
    assert.ok(hint.includes("marker bay (1 m3 by default, markerCapacityM3"));
    assert.ok(!hint.includes("0.6"));
  });

  test("SM1 config: defaults, layer order, refusals, legacy keys, invalid config installs nothing", () => {
    withModDir(null, (dir) => {
      const loaded = config.load(dir, {});
      assert.deepStrictEqual(
        [loaded.enabled, [...loaded.excludedGroupIds], loaded.maxCapacityM3, loaded.fittingService, loaded.verbose,
          [...loaded.legacyKeysUsed], [...loaded.removedKeysUsed], [...loaded.problems]],
        [true, [29], 0, false, false, [], [], []],
      );
      fs.writeFileSync(path.join(dir, ".env"), "EVEJS_SMB_ENABLED=0\n");
      assert.strictEqual(config.load(dir, {}).enabled, false, ".env turns the default off");
    });

    withModDir({
      "settings.json": JSON.stringify({ excludedGroupIds: [29, 31], maxCapacityM3: 1000 }),
    }, (dir) => {
      const fromSettings = config.load(dir, {});
      assert.deepStrictEqual([[...fromSettings.excludedGroupIds], fromSettings.maxCapacityM3], [[29, 31], 1000]);
      fs.writeFileSync(path.join(dir, ".env"), "EVEJS_SMB_MAX_CAPACITY_M3=2000\n");
      assert.strictEqual(config.load(dir, {}).maxCapacityM3, 2000, ".env over settings.json");
      const env = { EVEJS_SMB_MAX_CAPACITY_M3: " 3000 ", EVEJS_SMB_ENABLED: "1", EVEJS_SMB_FITTING_SERVICE: "true" };
      const fromEnv = config.load(dir, env);
      assert.deepStrictEqual([fromEnv.maxCapacityM3, fromEnv.enabled, fromEnv.fittingService], [3000, true, true],
        "process env over .env");
      const over = config.load(dir, env, { overrideValues: { maxCapacityM3: 4000, enabled: false, verbose: "yes" } });
      assert.deepStrictEqual([over.maxCapacityM3, over.enabled, over.verbose], [4000, false, false],
        "override over env; a value of another JSON type is skipped");
    });

    withModDir(null, (dir) => {
      const legacy = config.load(dir, {
        EVEJS_SOLO_SMB_FOR_EVERY_SHIP: "1", EVEJS_SOLO_SMB_EXCLUDED_GROUP_IDS: "29, 30",
        EVEJS_SOLO_SMB_MAX_CAPACITY_M3: "5000000", EVEJS_SOLO_SMB_FITTING_SERVICE: "1",
      });
      assert.deepStrictEqual(
        [legacy.enabled, [...legacy.excludedGroupIds], legacy.maxCapacityM3, legacy.fittingService,
          legacy.problems.length],
        [true, [29, 30], 5000000, true, 0],
      );
      assert.deepStrictEqual([...legacy.legacyKeysUsed].sort(), Object.values(config.LEGACY_KEYS).sort());
      const newWins = config.load(dir, { EVEJS_SMB_MAX_CAPACITY_M3: "5", EVEJS_SOLO_SMB_MAX_CAPACITY_M3: "9" });
      assert.deepStrictEqual([newWins.maxCapacityM3, [...newWins.legacyKeysUsed]], [5, []]);
      const blankNew = config.load(dir, { EVEJS_SMB_MAX_CAPACITY_M3: "", EVEJS_SOLO_SMB_MAX_CAPACITY_M3: "8" });
      assert.deepStrictEqual([blankNew.maxCapacityM3, [...blankNew.legacyKeysUsed]],
        [8, ["EVEJS_SOLO_SMB_MAX_CAPACITY_M3"]]);
      fs.writeFileSync(path.join(dir, ".env"), "EVEJS_SOLO_SMB_MAX_CAPACITY_M3=600\n");
      const fromFile = config.load(dir, {});
      assert.deepStrictEqual([fromFile.maxCapacityM3, [...fromFile.legacyKeysUsed]],
        [600, ["EVEJS_SOLO_SMB_MAX_CAPACITY_M3"]], "legacy key in the .env of the mod");
    });

    withModDir({ "settings.json": JSON.stringify({ smbRatioPermille: 750 }) }, (dir) => {
      const loaded = config.load(dir, {});
      assert.deepStrictEqual([...loaded.problems], ["settings.json: unknown setting smbRatioPermille"]);
    });
    withModDir({ "settings.json": "{broken" }, (dir) => {
      assert.deepStrictEqual([...config.load(dir, {}).problems], ["settings.json is not valid JSON"]);
    });
    withModDir(null, (dir) => {
      assert.strictEqual(config.load(dir, { EVEJS_SMB_EXCLUDED_GROUP_IDS: "29,x" }).problems.length, 1);
      assert.strictEqual(config.load(dir, { EVEJS_SMB_MAX_CAPACITY_M3: "-1" }).problems.length, 1);
      assert.strictEqual(config.load(dir, { EVEJS_SMB_ENABLED: "maybe" }).problems.length, 1);
    });

    withModDir(null, (dir) => {
      const { result, lines } = captureConsole(() => loader.install({
        modDir: dir, runtimeRoot: dir,
        environment: { EVEJS_SMB_ENABLED: "1", EVEJS_SMB_EXCLUDED_GROUP_IDS: "29,x", EVEJS_SMB_MAX_CAPACITY_M3: "-1" },
      }));
      assert.strictEqual(result.reason, "invalid-config");
      assert.strictEqual(result.active, false);
      assert.strictEqual(lines.error.length, 1, lines.error.join("\n"));
      assert.match(lines.error[0],
        /^\[smbForEveryShip\] invalid configuration, SMB not installed: excludedGroupIds .*; maxCapacityM3 /u);
      assert.strictEqual(globalThis[loader.INSTALL_SYMBOL], undefined);
      const disabled = captureConsole(() => loader.install({ modDir: dir, runtimeRoot: dir,
        environment: { EVEJS_SMB_ENABLED: "0" } }));
      assert.strictEqual(disabled.result.reason, "disabled");
      assert.deepStrictEqual(disabled.lines.log, ["[smbForEveryShip] inert — mod disabled; vanilla EveJS behavior retained"]);
      const legacy = captureConsole(() => loader.install({ modDir: dir, runtimeRoot: dir,
        environment: { EVEJS_SOLO_SMB_FOR_EVERY_SHIP: "0" } }));
      assert.match(legacy.lines.log[0], /legacy env keys used: EVEJS_SOLO_SMB_FOR_EVERY_SHIP; rename to EVEJS_SMB_\*$/u);
    });
  });

  test("SM2 computeSmbCapacity and the client parity vectors", () => {
    for (const [label, groupID, volume, base, ratio, max, expected] of PARITY_VECTORS) {
      const typeRecord = { categoryID: 6, groupID, volume };
      assert.strictEqual(capacity.computeSmbCapacity(typeRecord, base, cfgOf(ratio, max)), expected, label);
    }
    const cfg = cfgOf(0.75);
    assert.strictEqual(capacity.computeSmbCapacity({ categoryID: 18, groupID: 100, volume: 5 }, null, cfg), null);
    assert.strictEqual(capacity.computeSmbCapacity({ categoryID: 6, groupID: 419 }, null, cfg), null, "no volume");
    assert.strictEqual(capacity.computeSmbCapacity(null, null, cfg), null);
    assert.strictEqual(Math.floor(100 * 0.29), 28, "why the ratio is kept as an integer per mille");
    assert.strictEqual(capacity.computeSmbCapacity({ categoryID: 6, groupID: 419, volume: 100 }, null, cfgOf(0.29)), 29);
    withModDir(null, (dir) => {
      const loaded = config.load(dir, { EVEJS_SMB_MAX_CAPACITY_M3: "150000" });
      const fromConfig = { ...capacity.normalizeSmbConfig(loaded), ratioPermille: 700 };
      assert.strictEqual(capacity.computeSmbCapacity({ categoryID: 6, groupID: 419, volume: 270000 }, null,
        fromConfig), 150000);
    });
  });

  test("RM1 removed settings: ignored in every layer with the source, no unknown setting, one log line", () => {
    withModDir({ "settings.json": JSON.stringify({ mode: "global" }) }, (dir) => {
      const loaded = config.load(dir, { EVEJS_SMB_VOLUME_RATIO: "0.5" });
      assert.deepStrictEqual([...loaded.removedKeysUsed],
        ["mode (settings.json)", "EVEJS_SMB_VOLUME_RATIO (environment)"]);
      assert.deepStrictEqual([...loaded.problems], []);
      for (const key of ["mode", "volumeRatio", "ratioPermille"]) assert.strictEqual(hasOwn(loaded, key), false, key);
      fs.writeFileSync(path.join(dir, ".env"), "EVEJS_SMB_MODE=global\nEVEJS_SMB_VOLUME_RATIO=\n");
      const layers = config.load(dir, {}, { overrideValues: { volumeRatio: 0.8 } });
      assert.deepStrictEqual([...layers.removedKeysUsed],
        ["mode (settings.json)", "volumeRatio (settings.override.json)", "EVEJS_SMB_MODE (.env)"]);
      assert.deepStrictEqual([...layers.problems], []);
      const { result, lines } = captureConsole(() => loader.install({ modDir: dir, runtimeRoot: dir,
        environment: { EVEJS_SMB_ENABLED: "0" } }));
      assert.strictEqual(result.reason, "disabled");
      assert.deepStrictEqual(lines.log.filter((line) => line.includes("removed settings ignored")),
        [`[smbForEveryShip] removed settings ignored: mode (settings.json), EVEJS_SMB_MODE (.env); ${REMOVED_NOTE}`]);
    });
  });

  test("RM2 legacy switch of a kept field still works", () => {
    withModDir(null, (dir) => {
      const loaded = config.load(dir, { EVEJS_SOLO_SMB_FOR_EVERY_SHIP: "0" });
      assert.strictEqual(loaded.enabled, false);
      assert.ok(loaded.legacyKeysUsed.includes("EVEJS_SOLO_SMB_FOR_EVERY_SHIP"));
      assert.deepStrictEqual([...loaded.removedKeysUsed], []);
    });
  });

  test("RM3 legacy ratio key is a removed key, not a legacy one", () => {
    withModDir(null, (dir) => {
      const loaded = config.load(dir, { EVEJS_SOLO_SMB_RATIO_PERMILLE: "750" });
      assert.deepStrictEqual([...loaded.removedKeysUsed], ["EVEJS_SOLO_SMB_RATIO_PERMILLE (environment)"]);
      assert.deepStrictEqual([...loaded.legacyKeysUsed], []);
      assert.deepStrictEqual([...loaded.problems], []);
    });
  });
};
