"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { createAdapter } = require("../../lib/adapter");
const { GAME_MODULES, NOT_PROBED } = require("../../lib/adapter/gameModules");
const fx = require("../../lib/adapter/gateJumpFx");

const SRC = path.join(path.sep, "x", "server", "src");
const STATIC_ENTITY = "space/runtime/staticSceneEntity";
const STATIC_ENTITY_FILE = path.join(SRC, "space", "runtime", "staticSceneEntity.js");
const LIB_DIR = path.join(__dirname, "..", "..", "lib");
const VENDOR_ROOTS = ["services", "space", "gameStore", "_secondary", "abyssal", "config", "contentPacks", "utils",
  "common", "\\.\\.\\/bootstrap"];
const VENDOR_PATH = new RegExp(`"((?:${VENDOR_ROOTS.join("|")})\\/[A-Za-z0-9_/]+)"`, "g");
const FALLBACK = Object.freeze({ start: true, active: false, duration: 4000 });

function adapterWith(cache, extra = {}) {
  const adapter = createAdapter({ moduleApi: { _cache: cache }, ...extra });
  assert.deepStrictEqual(adapter.setServerSrc(SRC), { ok: true, reason: null });
  return adapter;
}

function jsFilesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFilesUnder(full));
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

module.exports = ({ test }) => {
  test("GJ1 gate jump fx: real adapter serves the vendor JumpIn options builder", () => {
    const builder = (o) => ({ start: true, active: false, marker: "vendor", ...o });
    const adapter = adapterWith({ [STATIC_ENTITY_FILE]: { exports: { buildObserverStargateJumpFxOptions: builder } } });
    const read = adapter.requireGame(STATIC_ENTITY);
    assert.strictEqual(read.ok, true, `requireGame reason: ${read.reason}`);
    assert.deepStrictEqual(fx.jumpInOptionsOf(adapter.requireGame, 4000),
      { start: true, active: false, marker: "vendor", duration: 4000 });
  });

  test("GJ2 gate jump fx: not booted, missing file, no builder or throwing builder fall back without throwing", () => {
    const cold = adapterWith({});
    assert.strictEqual(cold.requireGame(STATIC_ENTITY).reason, "not_booted");
    assert.deepStrictEqual(fx.jumpInOptionsOf(cold.requireGame, 4000), FALLBACK);

    const gone = adapterWith({}, { existsSync: () => false });
    gone.markBooted();
    assert.strictEqual(gone.requireGame(STATIC_ENTITY).reason, "file_not_found");
    assert.deepStrictEqual(fx.jumpInOptionsOf(gone.requireGame, 4000), FALLBACK);

    const empty = adapterWith({ [STATIC_ENTITY_FILE]: { exports: { buildObserverStargateJumpFxOptions: 1 } } });
    assert.strictEqual(empty.requireGame(STATIC_ENTITY).ok, true);
    assert.deepStrictEqual(fx.jumpInOptionsOf(empty.requireGame, 4000), FALLBACK);

    const throwing = adapterWith({ [STATIC_ENTITY_FILE]: { exports: {
      buildObserverStargateJumpFxOptions: () => { throw new Error("boom"); },
    } } });
    assert.deepStrictEqual(fx.jumpInOptionsOf(throwing.requireGame, 4000), FALLBACK);
  });

  test("GJ3 every vendor path literal in lib/ is listed in GAME_MODULES", () => {
    const known = new Set([
      ...GAME_MODULES.map((e) => e.path),
      ...GAME_MODULES.map((e) => e.factDir).filter(Boolean),
      ...NOT_PROBED.map((e) => e.path),
    ]);
    const missing = new Set();
    for (const file of jsFilesUnder(LIB_DIR)) {
      for (const m of fs.readFileSync(file, "utf8").matchAll(VENDOR_PATH)) {
        if (!known.has(m[1])) missing.add(m[1]);
      }
    }
    assert.deepStrictEqual([...missing].sort(), [],
      `vendor paths used in lib/ but missing from GAME_MODULES: ${[...missing].sort().join(", ")}`);
  });
};
