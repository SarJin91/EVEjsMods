"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig, resolveConfig, PRESET_INSTALL_DEFAULT } = require("../../config");
const { PRESETS } = require("../../lib/presetTable");
const { presetLine } = require("../../lib/settingsPreset");

const MOD_ROOT = path.resolve(__dirname, "..", "..");
const KEYS = Object.keys(PRESETS.recommended);
const PRESET_COUNT = 31;
const FORM_KEYS = Object.freeze(["combatEnabled", "activeModulesEnabled", "activePropEnabled", "logiEnabled",
  "dronesEnabled", "miningEnabled", "commandMirrorEnabled", "cargoPanelEnabled", "cargoCollectAllEnabled"]);
const OFF_AT_INSTALL = Object.freeze(["guardCargoMovesEnabled", "perfStatsEnabled", "clientProbeIntrospectEnabled",
  "commandMirrorReturnEnabled", "cargoOpenButtonEnabled"]);

function withModDir(settings, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shipwing-preset-default-"));
  const modDir = path.join(root, "mods", "shipWing");
  try {
    fs.mkdirSync(modDir, { recursive: true });
    if (settings) fs.writeFileSync(path.join(modDir, "settings.json"), JSON.stringify(settings));
    return fn(loadConfig({ env: { EVEJS_DATA_ROOT: path.join(root, "data") }, modDir }), modDir);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

module.exports = ({ test }) => {
  test("SPD1 fresh loadConfig picks recommended from the default layer and turns on all its keys", () => {
    assert.strictEqual(PRESET_INSTALL_DEFAULT, "recommended");
    withModDir(null, (r) => {
      assert.strictEqual(r.ok, true, r.errors.join("|"));
      assert.deepStrictEqual([r.config.preset, r.sources.preset], ["recommended", "default"]);
      assert.strictEqual(KEYS.length, PRESET_COUNT);
      for (const key of KEYS) assert.deepStrictEqual([r.config[key], r.sources[key]], [true, "preset"], key);
      assert.deepStrictEqual([r.config.enabled, r.config.clientWindowEnabled], [true, true]);
      assert.ok(presetLine(r.preset).startsWith(`preset recommended (default): ${PRESET_COUNT} of ${PRESET_COUNT}`),
        presetLine(r.preset));
    });
  });

  test("SPD2 preset none in settings.json gives the config of resolveConfig without a default preset", () => {
    withModDir({ preset: "none" }, (r, modDir) => {
      const env = { EVEJS_DATA_ROOT: path.join(path.dirname(path.dirname(modDir)), "data") };
      const plain = resolveConfig({ settings: {}, envFile: {}, env, modDir });
      assert.deepStrictEqual(r.config, plain.config);
      assert.strictEqual(r.preset.name, "none");
    });
  });

  test("SPD3 explicit false in settings.json wins over the default preset; non-preset keys stay off; "
    + "the shipped settings.json sets no preset key", () => {
    withModDir({ combatEnabled: false }, (r) => {
      assert.deepStrictEqual([r.config.combatEnabled, r.sources.combatEnabled], [false, "settings.json"]);
      assert.deepStrictEqual(r.preset.overridden, [{ key: "combatEnabled", source: "settings.json" }]);
    });
    withModDir(null, (r) => {
      for (const key of OFF_AT_INSTALL) {
        assert.ok(!KEYS.includes(key), key);
        assert.strictEqual(r.config[key], false, key);
      }
    });
    const shipped = JSON.parse(fs.readFileSync(path.join(MOD_ROOT, "settings.json"), "utf8"));
    assert.deepStrictEqual(Object.keys(shipped).filter((key) => KEYS.includes(key)), []);
  });

  test("SPD4 manifest: preset first with default recommended, three fields on top, every preset field defaults to "
    + "true in Wing features, groups contiguous", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_ROOT, "evejs-launcher.mod.json"), "utf8"));
    const fields = manifest.settings.fields;
    assert.deepStrictEqual([fields[0].id, fields[0].default], ["preset", "recommended"]);
    assert.deepStrictEqual(fields.filter((f) => f.advanced !== true).map((f) => f.id).sort(),
      ["clientWindowEnabled", "enabled", "preset"]);
    for (const key of FORM_KEYS) assert.ok(KEYS.includes(key) && fields.some((f) => f.id === key), key);
    for (const field of fields.filter((f) => KEYS.includes(f.id))) {
      const key = field.id;
      assert.deepStrictEqual([field.type, field.default, field.key, field.advanced, field.group.en],
        ["boolean", true, [key], true, "Wing features"], key);
    }
    const seen = new Set();
    let previous = null;
    for (const field of fields) {
      const group = field.group.en;
      if (group !== previous) {
        assert.ok(!seen.has(group), `group "${group}" comes back at ${field.id}`);
        seen.add(group);
        previous = group;
      }
    }
  });
};
