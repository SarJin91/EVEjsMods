"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const GATE_DIR = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { classifyHubChange } = require(path.join(GATE_DIR, "hubDiff.js"));
const { readBlob, syncBlobs } = require(path.join(GATE_DIR, "snapshot.js"));

const L = "mods/livingNewEden/";

const ROW_BEFORE = [
  "function depotRow(name, envSuffix, type, def, min, max, origin) {",
  "  const row = { key: `depot.${name}`, type, default: def, origin };",
  "  return row;",
  "}",
].join("\n");

const ROW_AFTER = [
  "function depotRow(name, envSuffix, type, def, min, max, origin, check) {",
  "  const row = { key: `depot.${name}`, type, default: def, origin };",
  "  if (check) row.check = check;",
  "  return row;",
  "}",
].join("\n");

const SYM_BEFORE = [
  "const GAME_MODULES = [",
  "  mod(\"services/space\", [",
  "    sym(\"canEntitiesInteractLocally\", \"export\", [CAPITAL_FIGHTERS, CAPSULE_FX, NPC_HOSTILITY],",
  "      \"scope (dungeon, abyss);\"",
  "        + \" npcHostility candidate scope\"),",
  "  ]),",
  "];",
].join("\n");

const SYM_AFTER = [
  "const GAME_MODULES = [",
  "  mod(\"services/space\", [",
  "    sym(\"canEntitiesInteractLocally\", \"export\", [CAPITAL_FIGHTERS, CAPSULE_FX, NPC_HOSTILITY,",
  "      FUEL_DEPOTS], \"scope (dungeon, abyss);\"",
  "        + \" npcHostility candidate scope; fuel depot buyer and depot share a grid\"),",
  "  ]),",
  "];",
].join("\n");

const CTX_BEFORE = "start({ clock: ctx.clock, logger: deps.logger });";
const CTX_AFTER = "start({ clock: ctx.clock, getI18n: () => ctx.i18n || null, logger: deps.logger });";

function sha(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

module.exports = ({ test }) => {
  test("hub changes that only extend a list, add a parameter or extend a description are additive", () => {
    const js = (before, after, docStrings = false) => classifyHubChange({ path: `${L}lib/x.js`, before, after, docStrings });
    assert.deepStrictEqual(js(ROW_BEFORE, ROW_AFTER), { kind: "additive", keys: [] });
    assert.deepStrictEqual(js(SYM_BEFORE, SYM_AFTER, true), { kind: "additive", keys: [] });
    assert.deepStrictEqual(js(CTX_BEFORE, CTX_AFTER), { kind: "additive", keys: [] });
    assert.strictEqual(js(SYM_BEFORE, SYM_AFTER, false).kind, "changed");
    assert.deepStrictEqual(js("a();\n", "a();\nfunction extra() {}\n"), { kind: "additive", keys: [] });
  });

  test("a negated condition or a changed number is a change with keys", () => {
    const js = (before, after) => classifyHubChange({ path: `${L}lib/x.js`, before, after });
    const neg = js("function f() {\n  if (enabled) start();\n}\n", "function f() {\n  if (!enabled) start();\n}\n");
    assert.deepStrictEqual(neg, { kind: "changed", keys: ["enabled", "start"] });
    const num = js("const LOOK = {\n  graphicId: 2007,\n};\n", "const LOOK = {\n  graphicId: 2008,\n};\n");
    assert.deepStrictEqual(num, { kind: "changed", keys: ["graphicId"] });
  });

  test("a changed config row default keys on the last segment of the dotted setting name", () => {
    const row = (def) => `const SCHEMA = [\n  {\n    key: "strategy.someSetting", type: "integer", default: ${def}, min: 1, max: 200,\n  },\n];\n`;
    const r = classifyHubChange({ path: `${L}config.js`, before: row(30), after: row(40) });
    assert.strictEqual(r.kind, "changed");
    assert.ok(r.keys.includes("someSetting"), r.keys.join(","));
    assert.ok(r.keys.includes("strategy.someSetting"));
  });

  test("an insertion at the start or in the middle of a positional list is a change", () => {
    const js = (before, after) => classifyHubChange({ path: `${L}lib/x.js`, before, after }).kind;
    assert.strictEqual(js("function row(name, env, def) {}\n", "function row(name, scope, env, def) {}\n"), "changed");
    assert.strictEqual(js("run(alpha, beta);\n", "run(gamma, alpha, beta);\n"), "changed");
    assert.strictEqual(js("const L = [ALPHA, BETA];\n", "const L = [GAMMA, ALPHA, BETA];\n"), "changed");
    assert.strictEqual(js("run(alpha);\n", "run(alpha, true);\n"), "additive");
    assert.strictEqual(js("const o = { alpha: 1, beta: 2 };\n", "const o = { alpha: 1, gamma: 3, beta: 2 };\n"), "additive");
  });

  test("description prefixes count only for prose strings, and escapes and regex literals tokenize as written", () => {
    const doc = (before, after) => classifyHubChange({ path: `${L}lib/x.js`, before, after, docStrings: true }).kind;
    assert.strictEqual(doc("sym(\"getEntity\", \"export\");\n", "sym(\"getEntityById\", \"export\");\n"), "changed");
    assert.strictEqual(doc("mod(\"space/destiny\");\n", "mod(\"space/destinyX\");\n"), "changed");
    assert.strictEqual(doc("const s = 'a\\nb';\n", "const s = 'anb';\n"), "changed");
    assert.strictEqual(doc("const re = /' /;\n", "const re = /' /; launch();\n"), "changed");
    assert.strictEqual(doc("const re = /[/]x/g;\nrun(alpha);\n", "const re = /[/]x/g;\nrun(alpha, true);\n"), "additive");
  });

  test("json hubs are additive for new keys and changed with the key path for a new value", () => {
    const json = (before, after) => classifyHubChange({ path: `${L}i18n/en.json`, before: JSON.stringify(before), after: JSON.stringify(after) });
    assert.deepStrictEqual(json({ a: { b: "x" } }, { a: { b: "x", c: "y" }, d: 1 }), { kind: "additive", keys: [] });
    assert.deepStrictEqual(json({ a: { b: "x" } }, { a: { b: "z" } }), { kind: "changed", keys: ["a.b"] });
    assert.deepStrictEqual(json({ menu: { title: "x" } }, { menu: {} }), { kind: "changed", keys: ["menu.title", "title"] });
  });

  test("a missing before text is a change without keys", () => {
    assert.deepStrictEqual(classifyHubChange({ path: `${L}config.js`, before: null, after: "x" }),
      { kind: "changed", keys: [], note: "before unavailable" });
    assert.deepStrictEqual(classifyHubChange({ path: `${L}i18n/en.json`, before: undefined, after: "{}" }),
      { kind: "changed", keys: [], note: "before unavailable" });
  });

  test("hub blobs keep the current hub files and drop stale ones", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-hubblobs-"));
    try {
      const root = path.join(dir, "root");
      const state = path.join(dir, "state");
      fs.mkdirSync(path.join(root, "lib"), { recursive: true });
      fs.writeFileSync(path.join(root, "lib", "hub.js"), "hub v2");
      fs.writeFileSync(path.join(root, "lib", "moved.js"), "edited after the manifest");
      fs.mkdirSync(path.join(state, "blobs"), { recursive: true });
      fs.writeFileSync(path.join(state, "blobs", sha("hub v1")), "hub v1");
      const r = syncBlobs(state, root, [
        { path: "lib/hub.js", hash: sha("hub v2") },
        { path: "lib/moved.js", hash: sha("manifest text") },
      ]);
      assert.deepStrictEqual(r, { ok: true, kept: 1, written: 1, removed: 1 });
      assert.deepStrictEqual(fs.readdirSync(path.join(state, "blobs")), [sha("hub v2")]);
      assert.strictEqual(readBlob(state, sha("hub v2")), "hub v2");
      assert.strictEqual(readBlob(state, sha("hub v1")), null);
      fs.writeFileSync(path.join(state, "blobs", sha("hub v2")), "tampered");
      assert.strictEqual(readBlob(state, sha("hub v2")), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
