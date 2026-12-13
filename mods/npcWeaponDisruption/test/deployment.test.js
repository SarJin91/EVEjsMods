"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { DEFAULTS, ENV, loadConfig } = require("../config");

const MOD_DIR = path.resolve(__dirname, "..");
const RUNTIME_ROOT = path.resolve(MOD_DIR, "..", "..");

module.exports = ({ test }) => {
  test("config layers env over settings and defaults", () => {
    const missing = path.join(__dirname, "missing.json");
    assert.deepEqual({ ...loadConfig({ env: {}, settingsPath: missing, overrideValues: {} }) }, { ...DEFAULTS });
    const config = loadConfig({ settingsPath: missing, overrideValues: {},
      env: { EVEJS_NPCWD_ENABLED: "0", EVEJS_NPCWD_RANGE_GATE: "off", EVEJS_NPCWD_STATS_MINUTES: "x" } });
    assert.deepEqual({ ...config }, { enabled: false, entityMissiles: true, rangeGate: false, statsLogMinutes: 10 });
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_DIR, "evejs-launcher.mod.json"), "utf8"));
    assert.deepEqual(manifest.settings.fields.map((field) => [field.id, field.default]), Object.entries(DEFAULTS));
  });

  test("entrypoint requires the loader in both blocks; compose passes the four keys", () => {
    const entrypoint = fs.readFileSync(path.join(RUNTIME_ROOT, "docker", "entrypoint.sh"), "utf8");
    const line = "    --require /app/mods/npcWeaponDisruption/loader.js \\\n";
    const danger = "    --require /app/mods/dangerNPC/loader.js \\\n";
    assert.equal(entrypoint.split(danger + line).length - 1, 2);
    assert.equal(entrypoint.split(line).length - 1, 2);
    const compose = fs.readFileSync(path.join(RUNTIME_ROOT, "compose.yaml"), "utf8");
    const fallback = (value) => (typeof value === "boolean" ? (value ? "1" : "0") : String(value));
    for (const [key, name] of Object.entries(ENV)) {
      const entry = `      ${name}: \${${name}:-${fallback(DEFAULTS[key])}}\n`;
      assert.equal(compose.split(entry).length - 1, 1, entry);
    }
  });
};
