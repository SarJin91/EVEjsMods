"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const config = require("../../config");
const { PRESETS, EXTRA_FEATURES } = require("../../lib/presetTable");
const { selectPreset, presetLine } = require("../../lib/settingsPreset");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const RECOMMENDED = Object.keys(PRESETS.recommended);
const COMPOSE_FILE = "compose.yaml";
const COMPOSE_SEARCH_MAX_DEPTH = 5;
const PRESET_ENVS = ["EVEJS_LNE_PRESET", "HOTPATH_PRESET", "EVEJS_SHIPWING_PRESET"];

function valueAt(cfg, key) {
  return key.split(".").reduce((node, part) => (node === undefined ? undefined : node[part]), cfg);
}

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-preset-default-"));
  try {
    const modDir = path.join(dir, "mod");
    fs.mkdirSync(modDir);
    return fn({ modDir, env: { EVEJS_DATA_ROOT: path.join(dir, "data") } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function load(settings, extraEnv) {
  return withTmp(({ modDir, env }) => {
    if (settings) fs.writeFileSync(path.join(modDir, "settings.json"), JSON.stringify(settings));
    return config.loadConfig({ modDir, env: { ...env, ...extraEnv } });
  });
}

function findCompose() {
  let dir = path.dirname(MOD_DIR);
  for (let i = 0; i < COMPOSE_SEARCH_MAX_DEPTH; i += 1) {
    const file = path.join(dir, COMPOSE_FILE);
    if (fs.existsSync(file)) return file;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

module.exports = ({ test, skip }) => {
  test("fresh loadConfig starts with the recommended preset from the default layer", () => {
    const r = load(null, {});
    assert.strictEqual(r.ok, true, r.errors.join("; "));
    assert.strictEqual(r.config.preset, "recommended");
    assert.strictEqual(r.sources.preset, "default");
    assert.strictEqual(RECOMMENDED.length, 17);
    for (const key of RECOMMENDED) {
      assert.strictEqual(valueAt(r.config, key), true, key);
      assert.strictEqual(r.sources[key], "preset", key);
    }
    assert.ok(presetLine(r.preset).startsWith("preset recommended (default): 17 of 17"), presetLine(r.preset));
    const presetWarnings = r.warnings.filter((w) => w.includes("preset") || RECOMMENDED.some((key) => w.includes(key)));
    assert.deepStrictEqual(presetWarnings, []);
  });

  test("settings.json preset none gives the config of resolveConfig without a default preset", () => {
    const r = load({ preset: "none" }, {});
    assert.strictEqual(r.ok, true, r.errors.join("; "));
    const base = { envFile: {}, env: { EVEJS_DATA_ROOT: r.config.dataDir }, modDir: MOD_DIR };
    const plain = config.resolveConfig({ ...base, settings: { preset: "none" } });
    const empty = config.resolveConfig({ ...base, settings: {} });
    const strip = (cfg) => ({ ...cfg, dataDir: null });
    assert.deepStrictEqual(strip(r.config), strip(plain.config));
    assert.deepStrictEqual(strip(r.config), strip(empty.config));
    assert.strictEqual(r.sources.preset, "settings.json");
    assert.strictEqual(empty.sources.preset, "default");
    for (const key of RECOMMENDED) assert.notStrictEqual(r.sources[key], "preset", key);
  });

  test("an explicit false or env 0 wins over the default preset", () => {
    const events = load({ modules: { events: { enabled: false } } }, {});
    assert.strictEqual(events.config.modules.events.enabled, false);
    assert.strictEqual(events.sources["modules.events.enabled"], "settings.json");
    assert.strictEqual(events.config.preset, "recommended");

    const live = load(null, { EVEJS_LNE_MATERIALIZATION_ENABLED: "0" });
    assert.strictEqual(live.ok, true, live.errors.join("; "));
    assert.strictEqual(config.isModuleEnabled(live.config, "materialization"), false);
    assert.strictEqual(live.sources["modules.materialization.enabled"], "environment");
  });

  test("extra features stay off on a fresh loadConfig", () => {
    const r = load(null, {});
    for (const item of EXTRA_FEATURES) assert.strictEqual(valueAt(r.config, item.key), false, item.key);
  });

  test("selectPreset fallback: unknown name warns and gives none, a none layer beats the fallback", () => {
    const bogus = selectPreset({ presets: PRESETS, layers: [], fallback: "bogus" });
    assert.strictEqual(bogus.selection.name, "none");
    assert.strictEqual(bogus.selection.layer, "default");
    assert.strictEqual(bogus.warnings.length, 1);
    assert.ok(bogus.warnings[0].startsWith("default preset \"bogus\" is not one of none, recommended"), bogus.warnings[0]);

    const layered = selectPreset({ presets: PRESETS, fallback: "recommended",
      layers: [{ source: "settings.json", label: "settings.json \"preset\"", raw: "none" }] });
    assert.strictEqual(layered.selection.name, "none");
    assert.strictEqual(layered.selection.layer, "settings.json");
    assert.deepStrictEqual(layered.warnings, []);
  });

  const compose = findCompose();
  if (!compose) {
    skip("compose preset pins", "compose.yaml not found above the mod (Docker image)");
    return;
  }
  test("compose.yaml pins the three preset keys to none", () => {
    const text = fs.readFileSync(compose, "utf8");
    for (const name of PRESET_ENVS) {
      assert.ok(new RegExp(`^\\s*${name}: \\$\\{${name}:-none\\}\\s*$`, "m").test(text), name);
    }
  });
};
