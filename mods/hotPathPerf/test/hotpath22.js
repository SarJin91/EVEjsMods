"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadConfig, DEFAULTS } = require("../config");
const { PRESETS } = require("../lib/presetTable");
const { presetLine } = require("../lib/settingsPreset");

const MOD_ROOT = path.resolve(__dirname, "..");
const KEYS = Object.keys(PRESETS.recommended);
const STAYS_OFF = Object.freeze(["sceneRetention", "blueprintOwnerRead", "nativeWreckList", "configSnapshotMemo",
  "templateReadOnlyRotate", "templateReadOnlyCallers", "structuresRefreshCoalesce", "dungeonInstanceRef", "incursionTalesMemo",
  "bountyPoolRead", "careerStandingCorpMemo", "reprocessingReceiptRetireDefer"]);
const DEFAULT_ON = Object.freeze({ en: "Default: on", pl: "Domyślnie: włączony", de: "Standard: an",
  fr: "Par défaut : activé", ru: "По умолчанию: вкл.", zh_CN: "默认：开", ja: "既定値: オン", ko: "기본값: 켜짐",
  nl: "Standaard: aan" });

function missingSettings() {
  return path.join(os.tmpdir(), `hotpath22-${process.pid}-missing`, "settings.json");
}

function fresh(env) {
  const summaries = [];
  const config = loadConfig({ env, settingsPath: missingSettings(), warn: () => {}, overrideValues: {},
    onPreset: (s) => summaries.push(s) });
  return { config, summary: summaries[0] };
}

function register(ctx) {
  const { test } = ctx;

  test("preset-default-fresh-install: no settings file and empty env give recommended with 8 keys from the preset", () => {
    assert.strictEqual(fs.existsSync(missingSettings()), false);
    const { config, summary } = fresh({});
    assert.strictEqual(config.preset, "recommended");
    assert.strictEqual(KEYS.length, 8);
    for (const key of KEYS) assert.strictEqual(config[key], true, key);
    assert.deepStrictEqual(summary.applied, KEYS);
    assert.deepStrictEqual(summary.overridden, []);
    assert.ok(presetLine(summary).startsWith("preset recommended (default): 8 of 8"), presetLine(summary));
  });

  test("preset-default-none: HOTPATH_PRESET=none or settings preset none keep every key at the previous defaults", () => {
    const previous = { ...DEFAULTS, preset: "none" };
    for (const key of KEYS) previous[key] = false;
    assert.deepStrictEqual({ ...fresh({ HOTPATH_PRESET: "none" }).config }, previous);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath22-"));
    try {
      const file = path.join(dir, "settings.json");
      fs.writeFileSync(file, JSON.stringify({ preset: "none" }));
      const config = loadConfig({ env: {}, settingsPath: file, warn: () => {}, overrideValues: {} });
      assert.deepStrictEqual({ ...config }, previous);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("preset-default-unknown: an unknown HOTPATH_PRESET without settings.json warns and falls back to recommended", () => {
    const warns = [];
    const summaries = [];
    const config = loadConfig({ env: { HOTPATH_PRESET: "all" }, settingsPath: missingSettings(),
      warn: (m) => warns.push(m), overrideValues: {}, onPreset: (s) => summaries.push(s) });
    assert.strictEqual(config.preset, "recommended");
    for (const key of KEYS) assert.strictEqual(config[key], true, key);
    assert.strictEqual(warns.filter((m) => m.includes("WARN preset \"all\"") && m.includes("ignored")).length, 1,
      warns.join("|"));
    assert.ok(presetLine(summaries[0]).startsWith("preset recommended (default): 8 of 8"), presetLine(summaries[0]));
  });

  test("preset-default-explicit-off: an env 0 beats the default preset; trial and parity keys stay off", () => {
    const { config, summary } = fresh({ HOTPATH_DUNGEON_INDEX: "0" });
    assert.strictEqual(config.preset, "recommended");
    assert.strictEqual(config.dungeonIndex, false);
    assert.deepStrictEqual(summary.overridden, [{ key: "dungeonIndex", source: "environment" }]);
    const plain = fresh({}).config;
    for (const key of STAYS_OFF) assert.strictEqual(plain[key], false, key);
    const parity = Object.keys(DEFAULTS).filter((key) => key.endsWith("ParityCheck"));
    assert.ok(parity.length > 0);
    for (const key of parity) assert.strictEqual(plain[key], false, key);
  });

  test("preset-default-manifest: preset first with recommended, two fields on top, contiguous groups, 8 preset fields on", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_ROOT, "evejs-launcher.mod.json"), "utf8"));
    const fields = manifest.settings.fields;
    assert.strictEqual(fields.length, 67);
    assert.strictEqual(fields[0].id, "preset");
    assert.strictEqual(fields[0].default, "recommended");
    assert.deepStrictEqual(fields.filter((f) => f.advanced !== true).map((f) => f.id), ["preset", "enabled"]);
    const seen = new Set();
    let last = null;
    for (const field of fields) {
      assert.ok(field.group && typeof field.group.en === "string" && field.group.en !== "", field.id);
      const name = field.group.en;
      if (name !== last) {
        assert.ok(!seen.has(name), `group ${name} is split`);
        seen.add(name);
        last = name;
      }
    }
    for (const key of KEYS) {
      const field = fields.find((f) => f.id === key);
      assert.strictEqual(field.default, true, key);
      for (const [lang, marker] of Object.entries(DEFAULT_ON)) {
        assert.ok(field.description[lang].includes(marker), `${key} ${lang}`);
      }
    }
  });
}

module.exports = { register };
