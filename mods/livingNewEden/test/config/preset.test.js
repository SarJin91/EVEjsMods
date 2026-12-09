"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const config = require("../../config");
const { LOCK, SHIP_WING_LOCKS, MOD_LOCKS, staticLockOf } = require("../../lib/modSettings/lockSpec");
const { PRESETS, PRESET_NOTES, EXTRA_FEATURES } = require("../../lib/presetTable");
const { selectPreset, presetLine } = require("../../lib/settingsPreset");
const { describeConfig } = require("../../lib/observer/effectiveConfig");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const RECOMMENDED = Object.keys(PRESETS.recommended);

function resolve(input) {
  return config.resolveConfig({ settings: {}, envFile: {}, env: {}, modDir: MOD_DIR, ...input });
}

function valueAt(cfg, key) {
  return key.split(".").reduce((node, part) => (node === undefined ? undefined : node[part]), cfg);
}

function playerOverrides() {
  return resolve({
    settings: { preset: "recommended", fleetExposure: { enabled: false } },
    envFile: { EVEJS_LNE_NEWS_ENABLED: "0" },
    env: { EVEJS_LNE_FRONT_CHAT_ENABLED: "0" },
    overrides: { "notices.enabled": false },
  });
}

module.exports = ({ test }) => {
  test("preset none: every setting keeps its default and source, no preset warning", () => {
    const r = resolve({});
    for (const row of config.SCHEMA) {
      assert.deepStrictEqual(valueAt(r.config, row.key), row.key === "preset" ? "none" : row.default, row.key);
      assert.strictEqual(r.sources[row.key], "default", row.key);
    }
    assert.strictEqual(r.preset.name, "none");
    assert.strictEqual(r.preset.total, 0);
    assert.deepStrictEqual(r.preset.applied, []);
    assert.deepStrictEqual(r.preset.overridden, []);
    assert.ok(!r.warnings.some((w) => w.includes("preset")), r.warnings.join("; "));

    const one = resolve({ settings: { fleetExposure: { enabled: true } } });
    const changed = Object.keys(one.sources).filter((k) => one.sources[k] !== "default");
    assert.deepStrictEqual(changed, ["fleetExposure.enabled"]);
  });

  test("preset recommended from settings.json turns on the 17 table keys with source preset", () => {
    const r = resolve({ settings: { preset: "recommended" } });
    assert.strictEqual(RECOMMENDED.length, 17);
    for (const key of RECOMMENDED) {
      assert.strictEqual(valueAt(r.config, key), true, key);
      assert.strictEqual(r.sources[key], "preset", key);
    }
    assert.strictEqual(r.preset.applied.length, 17);
    assert.strictEqual(r.preset.layer, "settings.json");
    assert.strictEqual(r.config.preset, "recommended");
    assert.strictEqual(r.sources.preset, "settings.json");
  });

  test("an explicit value in settings.json, .env, environment or override wins over the preset", () => {
    const r = playerOverrides();
    for (const key of ["fleetExposure.enabled", "news.enabled", "frontChat.enabled", "notices.enabled"]) {
      assert.strictEqual(valueAt(r.config, key), false, key);
    }
    assert.deepStrictEqual([...r.preset.overridden].sort((a, b) => a.key.localeCompare(b.key)), [
      { key: "fleetExposure.enabled", source: "settings.json" },
      { key: "frontChat.enabled", source: "environment" },
      { key: "news.enabled", source: ".env" },
      { key: "notices.enabled", source: "override" },
    ]);
    assert.strictEqual(r.preset.applied.length, 13);
  });

  test("preset recommended adds no dependency warning to the defaults", () => {
    const base = new Set(resolve({}).warnings);
    const extra = resolve({ settings: { preset: "recommended" } }).warnings.filter((w) => !base.has(w));
    assert.deepStrictEqual(extra, []);
    const deathless = (w) => w.startsWith("invaderEconomy.deathlessEmpowered ");
    const economyOn = resolve({ settings: { preset: "recommended", invaderEconomy: { enabled: true } } });
    assert.ok(economyOn.warnings.some(deathless), economyOn.warnings.join("; "));
    const own = resolve({ settings: { invaderEconomy: { deathlessEmpowered: true } } });
    assert.ok(own.warnings.some(deathless), own.warnings.join("; "));
  });

  test("presence budget warning only when the player set one of its three values", () => {
    const isBudget = (w) => w.startsWith("fleetExposure.presence.maxShipsPerSystem x maxSystemsPerScan");
    assert.deepStrictEqual(resolve({ settings: { preset: "recommended" } }).warnings.filter(isBudget), []);
    assert.deepStrictEqual(resolve({ settings: { fleetExposure: { presence: { enabled: true } } } }).warnings
      .filter(isBudget), []);
    const scan = resolve({ settings: { preset: "recommended" },
      envFile: { EVEJS_LNE_FLEET_EXPOSURE_PRESENCE_MAX_SYSTEMS_PER_SCAN: "10" } });
    assert.strictEqual(scan.warnings.filter(isBudget).length, 1, scan.warnings.join("; "));
    const global = resolve({ settings: { preset: "recommended", limits: { maxLiveMaterializationsGlobal: 100 } } });
    assert.strictEqual(global.warnings.filter(isBudget).length, 1, global.warnings.join("; "));
  });

  test("settingsPreset copies in sibling mods equal the canonical file, panels lock their preset key", () => {
    const canonical = fs.readFileSync(path.join(MOD_DIR, "lib", "settingsPreset.js"));
    for (const mod of ["shipWing", "hotPathPerf"]) {
      const copy = path.resolve(MOD_DIR, "..", mod, "lib", "settingsPreset.js");
      if (!fs.existsSync(path.resolve(MOD_DIR, "..", mod))) continue;
      assert.ok(fs.existsSync(copy), `${mod} has no lib/settingsPreset.js`);
      assert.ok(canonical.equals(fs.readFileSync(copy)), `${mod} settingsPreset.js differs`);
    }
    assert.strictEqual(staticLockOf(SHIP_WING_LOCKS, { key: "preset" }), LOCK.BOOT_CRITICAL);
    assert.strictEqual(staticLockOf(MOD_LOCKS.hotPathPerf, { key: "preset" }), LOCK.BOOT_CRITICAL);
    assert.strictEqual(staticLockOf(MOD_LOCKS.npcKillsGiveSp, { key: "preset" }), null);
  });

  test("preset layers: unknown value ignored, .env beats settings.json, override is locked", () => {
    const bad = resolve({ settings: { preset: "everything" } });
    assert.strictEqual(bad.preset.name, "none");
    const badWarnings = bad.warnings.filter((w) => w.includes("everything"));
    assert.strictEqual(badWarnings.length, 1, bad.warnings.join("; "));
    assert.ok(badWarnings[0].includes("is not one of none, recommended - ignored"), badWarnings[0]);
    assert.strictEqual(bad.config.preset, "none");

    const env = resolve({ settings: { preset: "none" }, envFile: { EVEJS_LNE_PRESET: "recommended" } });
    assert.strictEqual(env.preset.name, "recommended");
    assert.strictEqual(env.preset.layer, ".env");
    assert.strictEqual(env.sources.preset, ".env");
    assert.strictEqual(env.config.fleetExposure.enabled, true);

    const locked = resolve({ overrides: { preset: "recommended" } });
    assert.strictEqual(locked.preset.name, "none");
    assert.strictEqual(locked.config.fleetExposure.enabled, false);
    assert.ok(locked.warnings.some((w) => w.includes('"preset" cannot be set in game (BOOT_CRITICAL)')),
      locked.warnings.join("; "));
  });

  test("preset table: boolean keys off by default, notes for every key, extra features disjoint", () => {
    const byKey = new Map(config.SCHEMA.map((row) => [row.key, row]));
    for (const key of RECOMMENDED) {
      const row = byKey.get(key);
      assert.ok(row, `${key} not in SCHEMA`);
      assert.strictEqual(row.type, "boolean", key);
      assert.strictEqual(row.default, false, key);
      assert.ok(PRESET_NOTES[key] && typeof PRESET_NOTES[key].why === "string", key);
      for (const need of PRESET_NOTES[key].needs || []) assert.ok(byKey.has(need), `${key} needs ${need}`);
    }
    assert.deepStrictEqual(Object.keys(PRESET_NOTES).sort(), [...RECOMMENDED].sort());
    for (const item of EXTRA_FEATURES) {
      assert.ok(byKey.has(item.key), item.key);
      assert.ok(!RECOMMENDED.includes(item.key), item.key);
      assert.ok(typeof item.reason === "string" && item.reason !== "", item.key);
    }
    assert.ok(Object.isFrozen(PRESETS) && Object.isFrozen(PRESETS.recommended) && Object.isFrozen(EXTRA_FEATURES));
  });

  test("preset log line and layer selection", () => {
    const keys = Array.from({ length: 16 }, (_, i) => `k${i}`);
    const summary = (overridden) => ({ name: "recommended", layer: "settings.json", total: 16,
      applied: keys.slice(overridden.length), overridden });
    assert.strictEqual(presetLine(summary([])), "preset recommended (settings.json): 16 of 16 settings applied");
    assert.strictEqual(presetLine(summary([{ key: "fleetExposure.enabled", source: "settings.json" },
      { key: "news.enabled", source: ".env" }])), "preset recommended (settings.json): 14 of 16 settings applied; "
      + "set by the player: fleetExposure.enabled (settings.json), news.enabled (.env)");
    const twelve = presetLine(summary(keys.slice(0, 12).map((key) => ({ key, source: ".env" }))));
    assert.ok(twelve.endsWith("k9 (.env), +2 more"), twelve);
    assert.ok(!twelve.includes("k10"), twelve);
    assert.strictEqual(presetLine({ name: "none", layer: "default", total: 0, applied: [], overridden: [] }), null);

    for (const raw of [42, true]) {
      const { selection, warnings } = selectPreset({ presets: PRESETS, layers: [
        { source: "settings.json", label: "low", raw: "recommended" },
        { source: ".env", label: "high", raw },
      ] });
      assert.strictEqual(selection.name, "recommended");
      assert.strictEqual(selection.layer, "settings.json");
      assert.strictEqual(warnings.length, 1);
      assert.ok(warnings[0].startsWith(`preset "${raw}" from high is not one of`), warnings[0]);
    }
  });

  test("effective config shows the preset source and summary", () => {
    const r = playerOverrides();
    const view = describeConfig({ schema: config.SCHEMA, config: r.config, sources: r.sources, warnings: r.warnings,
      errors: r.errors, preset: r.preset, serviceNames: [] });
    const row = (key) => view.flags.find((f) => f.key === key);
    assert.strictEqual(row("fleetExposure.enabled").source, "settings.json");
    assert.strictEqual(row("modules.events.enabled").source, "preset");
    assert.strictEqual(view.summary.preset.name, "recommended");
    assert.strictEqual(view.summary.bySource.preset, 13);
  });
};
