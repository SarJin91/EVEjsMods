"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadConfig, DEFAULTS } = require("../config");
const { PRESETS } = require("../lib/presetTable");
const { LANGUAGES } = require("../lib/i18n");
const { presetLine } = require("../lib/settingsPreset");

const MOD_ROOT = path.resolve(__dirname, "..");
const MISSING = path.join(__dirname, "missing-preset-settings.json");
const KEYS = Object.keys(PRESETS.recommended);
const CANONICAL_HELPER = path.resolve(MOD_ROOT, "..", "livingNewEden", "lib", "settingsPreset.js");

function withSettings(value, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath21-"));
  const file = path.join(dir, "settings.json");
  try {
    fs.writeFileSync(file, JSON.stringify(value));
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function register(ctx) {
  const { test } = ctx;

  test("hotpath21 SPRH1 preset none = defaults; HOTPATH_PRESET=recommended turns on 6 keys", () => {
    const summaries = [];
    const none = loadConfig({ env: { HOTPATH_PRESET: "none" }, settingsPath: MISSING, warn: () => {},
      onPreset: (s) => summaries.push(s) });
    assert.deepStrictEqual({ ...none }, { ...DEFAULTS, preset: "none" });
    assert.deepStrictEqual(summaries, [{ name: "none", layer: "environment", total: 0, applied: [], overridden: [] }]);
    assert.strictEqual(presetLine(summaries[0]), null);
    const rec = loadConfig({ env: { HOTPATH_PRESET: "recommended" }, settingsPath: MISSING, warn: () => {},
      onPreset: (s) => summaries.push(s) });
    assert.strictEqual(KEYS.length, 6);
    for (const key of KEYS) assert.strictEqual(rec[key], true, key);
    assert.strictEqual(rec.preset, "recommended");
    assert.strictEqual(presetLine(summaries[1]), "preset recommended (environment): 6 of 6 settings applied");
    for (const key of Object.keys(DEFAULTS).filter((k) => !KEYS.includes(k) && k !== "preset")) {
      assert.deepStrictEqual(rec[key], none[key], key);
    }
  });

  test("hotpath21 SPRH2 settings.json dungeonIndex false wins over the preset and is reported", () => {
    withSettings({ preset: "recommended", dungeonIndex: false }, (file) => {
      let summary = null;
      const c = loadConfig({ env: {}, settingsPath: file, warn: () => {}, onPreset: (s) => { summary = s; } });
      assert.strictEqual(c.dungeonIndex, false);
      assert.strictEqual(c.templateReadOnlyView, true);
      assert.strictEqual(summary.layer, "settings.json");
      assert.deepStrictEqual(summary.overridden, [{ key: "dungeonIndex", source: "settings.json" }]);
      assert.strictEqual(summary.applied.length, 5);
    });
  });

  test("hotpath21 SPRH3 unknown preset = none with a warning; no onPreset = no call; override cannot set preset", () => {
    const warns = [];
    const c = withSettings({ preset: "none" }, (file) =>
      loadConfig({ env: { HOTPATH_PRESET: "all" }, settingsPath: file, warn: (m) => warns.push(m) }));
    assert.strictEqual(c.preset, "none");
    for (const key of KEYS) assert.strictEqual(c[key], DEFAULTS[key], key);
    assert.strictEqual(warns.filter((m) => m.includes("preset \"all\"")).length, 1, warns.join("|"));
    const lockWarns = [];
    const o = loadConfig({ env: { HOTPATH_PRESET: "none" }, settingsPath: MISSING, overrideValues: { preset: "recommended" },
      warn: (m) => lockWarns.push(m) });
    assert.strictEqual(o.preset, "none");
    assert.ok(lockWarns.some((m) => m.includes("\"preset\" cannot be set in game")), lockWarns.join("|"));
  });

  test("hotpath21 SPRH4 table keys default false; manifest field 0 is the preset choice in every language; helper copy", () => {
    for (const key of KEYS) {
      assert.strictEqual(DEFAULTS[key], false, key);
      assert.strictEqual(PRESETS.recommended[key], true, key);
    }
    const settings = JSON.parse(fs.readFileSync(path.join(MOD_ROOT, "settings.json"), "utf8"));
    assert.deepStrictEqual(KEYS.filter((k) => Object.prototype.hasOwnProperty.call(settings, k)), []);
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_ROOT, "evejs-launcher.mod.json"), "utf8"));
    const field = manifest.settings.fields[0];
    assert.strictEqual(field.id, "preset");
    assert.strictEqual(field.type, "choice");
    assert.strictEqual(field.default, DEFAULTS.preset);
    assert.deepStrictEqual(field.key, ["preset"]);
    assert.deepStrictEqual(field.choices.map((c) => c.value), ["none", "recommended"]);
    for (const text of [field.label, field.description, field.group, ...field.choices.map((c) => c.label)]) {
      assert.deepStrictEqual(Object.keys(text), [...LANGUAGES]);
    }
    if (fs.existsSync(CANONICAL_HELPER)) {
      const own = fs.readFileSync(path.join(MOD_ROOT, "lib", "settingsPreset.js"));
      assert.ok(own.equals(fs.readFileSync(CANONICAL_HELPER)), "settingsPreset.js differs from the livingNewEden copy");
    }
  });
}

module.exports = { register };
