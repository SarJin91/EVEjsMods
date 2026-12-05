"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.EVEJS_SMB_ENABLED = "0";
const config = require("../config");
const capacity = require("../lib/capacity");
const loader = require("../loader");

// The same table is in mods/customTypes/client/test_apply_client_data.py (client parity).
// [label, groupID, volume, type SMB, volumeRatio, maxCapacityM3, expected capacity]
const PARITY_VECTORS = Object.freeze([
  ["myrmidon", 419, 270000, null, 0.75, 0, 202500],
  ["orca", 941, 10250000, 400000, 0.75, 0, 7687500],
  ["ratio 0.7", 419, 270000, null, 0.7, 0, 189000],
  ["capsule", 29, 1000, null, 0.75, 0, null],
  ["orca limited", 941, 10250000, 400000, 0.75, 100000, 400000],
  ["limit cuts the extension", 419, 270000, null, 0.75, 100000, 100000],
]);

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

function cfgOf(volumeRatio, maxCapacityM3 = 0) {
  return capacity.normalizeSmbConfig({
    ratioPermille: Math.round(volumeRatio * 1000), excludedGroupIds: [29], maxCapacityM3,
  });
}

module.exports = function register({ test }) {
  test("SM1 config: defaults, layer order, refusals, legacy keys, invalid config installs nothing", () => {
    withModDir(null, (dir) => {
      const loaded = config.load(dir, {});
      assert.deepStrictEqual(
        [loaded.enabled, loaded.volumeRatio, loaded.ratioPermille, [...loaded.excludedGroupIds], loaded.maxCapacityM3,
          loaded.fittingService, loaded.verbose, [...loaded.legacyKeysUsed], [...loaded.problems]],
        [false, 0.75, 750, [29], 0, false, false, [], []],
      );
    });

    withModDir({
      "settings.json": JSON.stringify({ volumeRatio: 0.5, excludedGroupIds: [29, 31], maxCapacityM3: 1000 }),
    }, (dir) => {
      const fromSettings = config.load(dir, {});
      assert.deepStrictEqual([fromSettings.volumeRatio, fromSettings.ratioPermille, [...fromSettings.excludedGroupIds],
        fromSettings.maxCapacityM3], [0.5, 500, [29, 31], 1000]);
      fs.writeFileSync(path.join(dir, ".env"), "EVEJS_SMB_VOLUME_RATIO=0.6\nEVEJS_SMB_MAX_CAPACITY_M3=2000\n");
      assert.strictEqual(config.load(dir, {}).volumeRatio, 0.6, ".env over settings.json");
      const env = { EVEJS_SMB_VOLUME_RATIO: " 0.7 ", EVEJS_SMB_ENABLED: "1", EVEJS_SMB_FITTING_SERVICE: "true" };
      const fromEnv = config.load(dir, env);
      assert.deepStrictEqual([fromEnv.volumeRatio, fromEnv.ratioPermille, fromEnv.maxCapacityM3, fromEnv.enabled,
        fromEnv.fittingService], [0.7, 700, 2000, true, true], "process env over .env");
      const over = config.load(dir, env, { overrideValues: { volumeRatio: 0.8, enabled: false, verbose: "yes" } });
      assert.deepStrictEqual([over.volumeRatio, over.enabled, over.verbose], [0.8, false, false],
        "override over env; a value of another JSON type is skipped");
    });

    for (const bad of ["0", "0.0005", "10.5", "0.7505", "0,75", "3/4", "x", "-0.5"]) {
      withModDir(null, (dir) => {
        const loaded = config.load(dir, { EVEJS_SMB_VOLUME_RATIO: bad });
        assert.strictEqual(loaded.problems.length, 1, `ratio ${bad} must be refused`);
        assert.match(loaded.problems[0], /^volumeRatio must be a number from 0\.001 to 10 /u);
        assert.strictEqual(loaded.volumeRatio, 0.75);
      });
    }
    for (const bad of [0.7505, true, 0]) {
      withModDir({ "settings.json": JSON.stringify({ volumeRatio: bad }) }, (dir) => {
        assert.strictEqual(config.load(dir, {}).problems.length, 1, `settings.json volumeRatio ${bad}`);
      });
    }
    for (const good of ["0.001", "10", "1.5", "0.75"]) {
      withModDir(null, (dir) => {
        const loaded = config.load(dir, { EVEJS_SMB_VOLUME_RATIO: good });
        assert.deepStrictEqual([loaded.problems.length, loaded.ratioPermille], [0, Math.round(Number(good) * 1000)]);
      });
    }

    withModDir(null, (dir) => {
      const legacy = config.load(dir, {
        EVEJS_SOLO_SMB_FOR_EVERY_SHIP: "1", EVEJS_SOLO_SMB_RATIO_PERMILLE: "900",
        EVEJS_SOLO_SMB_EXCLUDED_GROUP_IDS: "29, 30", EVEJS_SOLO_SMB_MAX_CAPACITY_M3: "5000000",
        EVEJS_SOLO_SMB_FITTING_SERVICE: "1",
      });
      assert.deepStrictEqual(
        [legacy.enabled, legacy.volumeRatio, legacy.ratioPermille, [...legacy.excludedGroupIds], legacy.maxCapacityM3,
          legacy.fittingService, legacy.problems.length],
        [true, 0.9, 900, [29, 30], 5000000, true, 0],
      );
      assert.deepStrictEqual([...legacy.legacyKeysUsed].sort(), Object.values(config.LEGACY_KEYS).sort());
      const newWins = config.load(dir, { EVEJS_SMB_VOLUME_RATIO: "0.5", EVEJS_SOLO_SMB_RATIO_PERMILLE: "900" });
      assert.deepStrictEqual([newWins.volumeRatio, [...newWins.legacyKeysUsed]], [0.5, []]);
      const blankNew = config.load(dir, { EVEJS_SMB_VOLUME_RATIO: "", EVEJS_SOLO_SMB_RATIO_PERMILLE: "800" });
      assert.deepStrictEqual([blankNew.volumeRatio, [...blankNew.legacyKeysUsed]],
        [0.8, ["EVEJS_SOLO_SMB_RATIO_PERMILLE"]]);
      for (const bad of ["1.5", "0", "10001", "x"]) {
        const refused = config.load(dir, { EVEJS_SOLO_SMB_RATIO_PERMILLE: bad });
        assert.strictEqual(refused.problems.length, 1, `legacy ${bad}`);
        assert.match(refused.problems[0], /^EVEJS_SOLO_SMB_RATIO_PERMILLE must be an integer from 1 to 10000/u);
      }
      fs.writeFileSync(path.join(dir, ".env"), "EVEJS_SOLO_SMB_RATIO_PERMILLE=600\n");
      const fromFile = config.load(dir, {});
      assert.deepStrictEqual([fromFile.volumeRatio, [...fromFile.legacyKeysUsed]],
        [0.6, ["EVEJS_SOLO_SMB_RATIO_PERMILLE"]], "legacy key in the .env of the mod");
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
        environment: { EVEJS_SMB_ENABLED: "1", EVEJS_SMB_VOLUME_RATIO: "0,75", EVEJS_SMB_MAX_CAPACITY_M3: "-1" },
      }));
      assert.strictEqual(result.reason, "invalid-config");
      assert.strictEqual(result.active, false);
      assert.strictEqual(lines.error.length, 1, lines.error.join("\n"));
      assert.match(lines.error[0], /^\[smbForEveryShip\] invalid configuration, SMB not installed: volumeRatio .*; maxCapacityM3 /u);
      assert.strictEqual(globalThis[loader.INSTALL_SYMBOL], undefined);
      const disabled = captureConsole(() => loader.install({ modDir: dir, runtimeRoot: dir, environment: {} }));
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
      const loaded = config.load(dir, { EVEJS_SMB_VOLUME_RATIO: "0.7" });
      assert.strictEqual(capacity.computeSmbCapacity({ categoryID: 6, groupID: 419, volume: 270000 }, null,
        capacity.normalizeSmbConfig(loaded)), 189000);
    });
  });
};
