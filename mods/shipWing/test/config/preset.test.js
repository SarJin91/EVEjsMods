"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { resolveConfig, SCHEMA } = require("../../config");
const { PRESETS } = require("../../lib/presetTable");
const { LANGUAGES } = require("../../lib/i18n");
const { presetLine } = require("../../lib/settingsPreset");

const MOD_ROOT = path.resolve(__dirname, "..", "..");
const MOD_DIR = path.resolve(path.sep, "repo", "mods", "shipWing");
const KEYS = Object.keys(PRESETS.recommended);
const CANONICAL_HELPER = path.resolve(MOD_ROOT, "..", "livingNewEden", "lib", "settingsPreset.js");

function resolve(input) {
  return resolveConfig({ settings: {}, envFile: {}, env: {}, modDir: MOD_DIR, ...input });
}

module.exports = ({ test, skip }) => {
  test("SPRW1 no preset keeps every default; recommended turns on 31 keys with source preset, enabled is not a preset key", () => {
    const none = resolve({});
    for (const r of SCHEMA) {
      if (r.key !== "preset") assert.strictEqual(none.config[r.key], r.def, r.key);
      assert.strictEqual(none.sources[r.key], "default", r.key);
    }
    assert.strictEqual(none.config.preset, "none");
    assert.deepStrictEqual(none.preset, { name: "none", layer: "default", total: 0, applied: [], overridden: [] });
    assert.strictEqual(presetLine(none.preset), null);

    const rec = resolve({ settings: { preset: "recommended" } });
    assert.strictEqual(KEYS.length, 31);
    for (const key of KEYS) {
      assert.strictEqual(rec.config[key], true, key);
      assert.strictEqual(rec.sources[key], "preset", key);
    }
    assert.strictEqual(rec.config.enabled, true);
    assert.strictEqual(rec.sources.enabled, "default");
    assert.strictEqual(rec.config.preset, "recommended");
    assert.strictEqual(rec.sources.preset, "settings.json");
    assert.deepStrictEqual([rec.preset.name, rec.preset.layer, rec.preset.applied.length], ["recommended", "settings.json", 31]);
    assert.strictEqual(presetLine(rec.preset), "preset recommended (settings.json): 31 of 31 settings applied");
  });

  test("SPRW2 explicit false in settings.json and .env wins; overridden lists both; override cannot set preset", () => {
    const r = resolve({
      settings: { preset: "recommended", combatEnabled: false },
      envFile: { EVEJS_SHIPWING_LOGI_ENABLED: "0" },
    });
    assert.strictEqual(r.config.combatEnabled, false);
    assert.strictEqual(r.config.logiEnabled, false);
    assert.deepStrictEqual(r.preset.overridden, [
      { key: "combatEnabled", source: "settings.json" },
      { key: "logiEnabled", source: ".env" },
    ]);
    const envWins = resolve({ settings: { preset: "none" }, env: { EVEJS_SHIPWING_PRESET: "recommended" } });
    assert.deepStrictEqual([envWins.preset.name, envWins.preset.layer], ["recommended", "environment"]);
    const bad = resolve({ settings: { preset: "everything" } });
    assert.strictEqual(bad.preset.name, "none");
    assert.strictEqual(bad.warnings.filter((w) => w.includes("\"everything\"")).length, 1);
    const locked = resolve({ overrides: { preset: "recommended" } });
    assert.strictEqual(locked.preset.name, "none");
    assert.ok(locked.warnings.some((w) => w.includes("\"preset\" cannot be set in game")), locked.warnings.join("|"));
  });

  test("SPRW3 preset warnings are a subset of the default warnings; explicit clientWindowEnabled still warns", () => {
    const base = new Set(resolve({}).warnings);
    const rec = resolve({ settings: { preset: "recommended" } });
    assert.deepStrictEqual(rec.warnings.filter((w) => !base.has(w)), []);
    assert.ok(!rec.warnings.includes("clientWindowEnabled has no effect while enabled is off"));
    const explicit = resolve({ settings: { enabled: false, clientWindowEnabled: true } });
    assert.ok(explicit.warnings.includes("clientWindowEnabled has no effect while enabled is off"));
    const children = ["cargoCollectAllEnabled", "boardBackCargoUnloadEnabled", "miningRealCargoEnabled",
      "droneMiningEnabled", "droneSalvageEnabled", "npcAggroEnabled", "combatMissilesEnabled", "combatPrecursorEnabled",
      "combatVortonEnabled", "combatAreaEnabled", "combatBreacherEnabled", "combatBombsEnabled", "ewarEnabled"];
    const parentsOff = resolve({ settings: { preset: "recommended", combatEnabled: false, miningEnabled: false,
      cargoPanelEnabled: false, activeModulesEnabled: false, boardEnabled: false, salvageEnabled: false } });
    assert.deepStrictEqual(parentsOff.warnings.filter((w) => children.some((key) => w.startsWith(`${key} `))), []);
    const childOwn = resolve({ settings: { preset: "recommended", combatEnabled: false, combatMissilesEnabled: true } });
    assert.ok(childOwn.warnings.some((w) => w.startsWith("combatMissilesEnabled has no effect")),
      childOwn.warnings.join("|"));
  });

  test("SPRW4 table keys are bool rows with default false; manifest field 0 is the preset choice in every language", () => {
    for (const key of KEYS) {
      const row = SCHEMA.find((r) => r.key === key);
      assert.ok(row, key);
      assert.strictEqual(row.type, "bool", key);
      assert.strictEqual(row.def, false, key);
      assert.strictEqual(PRESETS.recommended[key], true, key);
    }
    assert.ok(!KEYS.includes("enabled"));
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_ROOT, "evejs-launcher.mod.json"), "utf8"));
    const field = manifest.settings.fields[0];
    assert.strictEqual(field.id, "preset");
    assert.strictEqual(field.type, "choice");
    assert.strictEqual(field.default, "recommended");
    assert.deepStrictEqual(field.key, ["preset"]);
    assert.deepStrictEqual(field.choices.map((c) => c.value), ["none", "recommended"]);
    for (const text of [field.label, field.description, field.group, ...field.choices.map((c) => c.label)]) {
      assert.deepStrictEqual(Object.keys(text), [...LANGUAGES]);
    }
  });

  if (!fs.existsSync(CANONICAL_HELPER)) {
    skip("SPRW5 settingsPreset.js matches the livingNewEden copy", "livingNewEden not installed beside this mod");
  } else {
    test("SPRW5 settingsPreset.js matches the livingNewEden copy byte for byte", () => {
      const own = fs.readFileSync(path.join(MOD_ROOT, "lib", "settingsPreset.js"));
      assert.ok(own.equals(fs.readFileSync(CANONICAL_HELPER)));
    });
  }
};
