"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { ALLOWED_FILES, loadDogmaEngine } = require("../../tools/realFits/dogmaEngine");
const { ACTIVATION_EFFECT_CATEGORIES, PASSIVE_SLOT_EFFECTS } = require("../../tools/realFits/reference");
const { MISSILE_WEAPON_GROUP_NAMES, TURRET_WEAPON_GROUP_NAMES } = require("../../tools/realFits/weaponGroups");
const { EVEJS_ROOT } = require("./fixtures/referenceFixture");

const WEAPON_DOGMA = path.join(EVEJS_ROOT, "space", "combat", "weaponDogma.js");
const GRAPH = path.join(EVEJS_ROOT, "services", "dogma", "evaluator", "graph.js");
const ARITHMETIC = path.join(EVEJS_ROOT, "services", "dogma", "evaluator", "arithmetic.js");

// Group names of SDE 3396210 groups.jsonl for the group IDs weaponDogma.js names.
const GROUP_NAMES = Object.freeze({
  53: "Energy Weapon", 55: "Projectile Weapon", 74: "Hybrid Weapon", 1986: "Precursor Weapon",
  506: "Missile Launcher Cruise", 507: "Missile Launcher Rocket", 508: "Missile Launcher Torpedo",
  509: "Missile Launcher Light", 510: "Missile Launcher Heavy", 511: "Missile Launcher Rapid Light",
  524: "Missile Launcher XL Torpedo", 771: "Missile Launcher Heavy Assault", 1245: "Missile Launcher Rapid Heavy",
  1674: "Missile Launcher XL Cruise",
});

const read = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const slash = (file) => file.replace(/\\/g, "/");

function block(text, re) {
  const match = re.exec(text);
  assert.ok(match, `weaponDogma.js: ${re} not found`);
  return match[1];
}

function writeTree(root, files) {
  for (const [rel, body] of Object.entries(files)) {
    const file = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
  }
}

module.exports = ({ test }) => {
  test("RR1 dogma engine loads from server/src through the referenceData shim and the weapon facts hold", () => {
    const allowed = ALLOWED_FILES.map((parts) => path.join(EVEJS_ROOT, ...parts));
    for (const file of allowed) delete require.cache[file];
    const before = new Set(Object.keys(require.cache));
    const engine = loadDogmaEngine({ evejsRoot: EVEJS_ROOT });
    assert.strictEqual(engine.ok, true, JSON.stringify(engine));
    assert.strictEqual(typeof engine.createDogmaGraph, "function");
    assert.strictEqual(typeof engine.normalizeDogmaFloat, "function");
    assert.match(engine.graphSha256, /^[0-9a-f]{64}$/);
    const loaded = Object.keys(require.cache).filter((k) => !before.has(k)).map(slash).sort();
    assert.deepStrictEqual(loaded, allowed.map(slash).sort());

    const graph = read(GRAPH);
    assert.ok(graph.includes("function createDogmaGraph(staticData)"));
    assert.ok(graph.includes("require(\"./arithmetic\")"));
    assert.ok(read(ARITHMETIC).includes("readStaticTable(TABLE.TYPE_DOGMA)"));

    const weapon = read(WEAPON_DOGMA);
    const ids = new Map([...weapon.matchAll(/^const ([A-Z_]+_GROUP_ID) = (\d+);$/gm)].map((m) => [m[1], Number(m[2])]));
    const families = block(weapon, /const WEAPON_FAMILY_BY_MODULE_GROUP_ID = Object\.freeze\(\{([\s\S]*?)\}\);/);
    const turretIds = [...families.matchAll(/\[([A-Z_]+)\]: "(\w+)"/g)]
      .filter((m) => m[2].endsWith("Turret")).map((m) => ids.get(m[1]));
    assert.deepStrictEqual(turretIds.map((id) => GROUP_NAMES[id]).sort(), [...TURRET_WEAPON_GROUP_NAMES].sort());
    const launchers = block(weapon, /const STANDARD_MISSILE_LAUNCHER_GROUP_IDS = new Set\(\[([\s\S]*?)\]\);/);
    const missileIds = [...launchers.matchAll(/([A-Z_]+_GROUP_ID)/g)].map((m) => m[1])
      .filter((name) => !name.startsWith("STRUCTURE_")).map((name) => ids.get(name));
    assert.deepStrictEqual(missileIds.map((id) => GROUP_NAMES[id]).sort(), [...MISSILE_WEAPON_GROUP_NAMES].sort());

    assert.ok(weapon.includes("getAttributeIDByNames(\"missileDamageMultiplier\")"));
    assert.ok(weapon.includes("graph.hasModifiers(characterItemID, ATTRIBUTE_MISSILE_DAMAGE_MULTIPLIER)"));
    assert.ok(weapon.includes(`const ACTIVATABLE_EFFECT_CATEGORIES = new Set([${[...ACTIVATION_EFFECT_CATEGORIES]
      .join(", ")}]);`));
    const passive = block(weapon, /const PASSIVE_SLOT_EFFECTS = new Set\(\[([\s\S]*?)\]\);/);
    assert.deepStrictEqual([...passive.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort(), [...PASSIVE_SLOT_EFFECTS].sort());
    assert.ok(weapon.includes(
      "durationMs: Math.max(1, round6(toFiniteNumber(moduleAttributes[ATTRIBUTE_SPEED], 1000)))"));
  });

  test("RR1 dogma engine refuses a dependency outside the allowed list and a missing tree", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "lne-dogma-engine-"));
    const originalLoad = Module._load;
    try {
      writeTree(root, {
        "services/dogma/evaluator/graph.js": "\"use strict\";\nrequire(\"../../extra/thing\");\n"
          + "module.exports = { createDogmaGraph() {} };\n",
        "services/extra/thing.js": "\"use strict\";\nmodule.exports = {};\n",
        "services/dogma/evaluator/migratedEffects.js":
          "\"use strict\";\nmodule.exports = { MIGRATED_EFFECT_MODIFIER_INFO: {} };\n",
        "services/_shared/floatPrecision.js": "\"use strict\";\nmodule.exports = { normalizeDogmaFloat: (v) => v };\n",
      });
      const refused = loadDogmaEngine({ evejsRoot: root });
      assert.strictEqual(refused.ok, false);
      assert.strictEqual(refused.reason, "DOGMA_ENGINE_UNEXPECTED_DEPENDENCY");
      assert.match(refused.detail, /thing\.js$/);
      assert.strictEqual(Module._load, originalLoad);
      const missing = loadDogmaEngine({ evejsRoot: path.join(root, "absent") });
      assert.strictEqual(missing.reason, "DOGMA_ENGINE_MISSING");
    } finally {
      Module._load = originalLoad;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
};
