"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const { censusSources, snapshotContent, FINGERPRINTS, createFittingSnapshotShipScope } = require("../lib/fittingSnapshotShipScope");
const { loadConfig } = require("../config");
const { PRESETS } = require("../lib/presetTable");

const ON = Object.freeze({ fittingSnapshotShipScope: true, fittingSnapshotShipScopeVerify: false });
const RUNTIME_REL = "_secondary/fitting/fittingRuntime.js";

const FAKES = {
  "common/numbers.js": [
    "\"use strict\";",
    "const toFiniteNumber = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);",
    "module.exports = { toFiniteNumber };",
  ],
  "services/skills/skillState.js": [
    "\"use strict\";",
    "let version = 1;",
    "const levels = new Map();",
    "module.exports = {",
    "  getSkillMutationVersion: () => version,",
    "  setSkillLevel(characterID, level) { levels.set(characterID, level); version += 1; },",
    "  skillLevel: (characterID) => levels.get(characterID) || 0,",
    "};",
  ],
  "services/skills/expertSystems/expertSystemState.js": [
    "\"use strict\";",
    "module.exports = { getExpertSystemMutationVersion: () => 1 };",
  ],
  "services/fitting/liveFittingState.js": [
    "\"use strict\";",
    "module.exports = {",
    "  getTypeDogmaAttributes: () => ({}),",
    "  isShipFittingFlag: (flagID) => Number(flagID) >= 11 && Number(flagID) <= 34,",
    "};",
  ],
  "services/inventory/itemStore.js": [
    "\"use strict\";",
    "const { bumpDogmaInvalidationVersion } = require(\"../character/dogmaInvalidationVersion\");",
    "const rows = new Map();",
    "const clone = (row) => JSON.parse(JSON.stringify(row));",
    "const affects = (row) => Boolean(row) && ((row.flagID >= 11 && row.flagID <= 34) || row.flagID === 156);",
    "const key = (row) => [row.typeID, row.locationID, row.flagID, row.moduleState && row.moduleState.online].join(':');",
    "function write(row) {",
    "  const before = rows.get(row.itemID) || null;",
    "  rows.set(row.itemID, clone(row));",
    "  if ((affects(before) || affects(row)) && !(before && key(before) === key(row))) bumpDogmaInvalidationVersion();",
    "}",
    "function remove(itemID) {",
    "  const before = rows.get(itemID);",
    "  rows.delete(itemID);",
    "  if (affects(before)) bumpDogmaInvalidationVersion();",
    "}",
    "module.exports = {",
    "  ITEM_FLAGS: { HIDDEN_MODIFIERS: 156 },",
    "  write, remove,",
    "  findItemById: (itemID) => (rows.has(itemID) ? clone(rows.get(itemID)) : null),",
    "  listContainerItems: (ownerID, locationID, flagID) => [...rows.values()]",
    "    .filter((row) => row.locationID === locationID && (ownerID === null || row.ownerID === ownerID) &&",
    "      (flagID === null || row.flagID === flagID)).map(clone),",
    "};",
  ],
  "services/character/characterState.js": [
    "\"use strict\";",
    "const { bumpDogmaInvalidationVersion } = require(\"./dogmaInvalidationVersion\");",
    "const records = new Map();",
    "const signature = (record) => JSON.stringify([record && record.implants, record && record.boosters]);",
    "module.exports = {",
    "  peekCharacterRecord: (characterID) => records.get(characterID) || null,",
    "  write(characterID, record) {",
    "    const before = signature(records.get(characterID));",
    "    records.set(characterID, JSON.parse(JSON.stringify(record)));",
    "    if (signature(record) !== before) bumpDogmaInvalidationVersion();",
    "  },",
    "};",
  ],
  "services/dogma/gmDogmaOverrides.js": [
    "\"use strict\";",
    "const { bumpDogmaInvalidationVersion } = require(\"../character/dogmaInvalidationVersion\");",
    "const byItemID = new Map();",
    "module.exports = {",
    "  getAttributeOverrides: (item) => ({ ...(byItemID.get(Number(item && item.itemID)) || {}) }),",
    "  set(itemID, attributes) { byItemID.set(itemID, { ...attributes }); bumpDogmaInvalidationVersion(); },",
    "};",
  ],
  "_secondary/fitting/fittingSnapshotBuilder.js": [
    "\"use strict\";",
    "const itemStore = require(\"../../services/inventory/itemStore\");",
    "const characterState = require(\"../../services/character/characterState\");",
    "const overrides = require(\"../../services/dogma/gmDogmaOverrides\");",
    "const skills = require(\"../../services/skills/skillState\");",
    "const counter = { builds: 0, weather: 0 };",
    "function buildFittingSnapshot(characterID, shipReference, options = {}) {",
    "  counter.builds += 1;",
    "  const shipID = Number(typeof shipReference === 'object' ? shipReference.itemID : shipReference);",
    "  const shipItem = options.shipItem && options.shipItem.itemID === shipID ? { ...options.shipItem } : itemStore.findItemById(shipID);",
    "  if (!shipItem) return null;",
    "  const fittedItems = itemStore.listContainerItems(characterID, shipID, null)",
    "    .filter((row) => (row.flagID >= 11 && row.flagID <= 34) || row.flagID === 156).sort((a, b) => a.itemID - b.itemID);",
    "  const record = characterState.peekCharacterRecord(characterID) || {};",
    "  const online = fittedItems.filter((row) => row.moduleState && row.moduleState.online);",
    "  const boosted = (record.boosters || []).length * 7;",
    "  const implantBonus = (record.implants || []).reduce((sum, implant) => sum + implant.typeID, 0);",
    "  const shipOverride = overrides.getAttributeOverrides(shipItem);",
    "  const cpuLoad = online.reduce((sum, row) => sum + row.typeID % 97, 0);",
    "  const ammo = fittedItems.reduce((sum, row) => sum + (row.categoryID === 8 ? row.quantity : 0), 0);",
    "  const attributes = {",
    "    48: (shipOverride[48] ?? 300) + implantBonus % 13 + boosted, 49: cpuLoad, 50: ammo,",
    "    51: Number(record.securityStatus || 0), 52: String(shipItem.customInfo || '').length,",
    "    53: skills.skillLevel(characterID), 54: counter.weather,",
    "  };",
    "  return { characterID, shipID, shipItem, fittedItems, skillMap: new Map([[3300, skills.skillLevel(characterID)]]),",
    "    resourceState: { cpuLoad, attributes, fittedItems }, shipAttributes: attributes,",
    "    buildResourceStateForItems: () => null, getModuleResourceLoad: () => null,",
    "    getModuleAttributeOverrides: () => null, buildOnlineCandidateResourceState: () => null };",
    "}",
    "module.exports = { buildFittingSnapshot, counter };",
  ],
};

function fakeTree(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const src = path.join(root, "server", "src");
  const files = {
    ...Object.fromEntries(Object.entries(FAKES).map(([rel, lines]) => [rel, `${lines.join("\n")}\n`])),
    [RUNTIME_REL]: null,
    "services/character/dogmaInvalidationVersion.js": null,
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), text === null ? fs.readFileSync(path.join(REAL_SRC.value, rel)) : text);
  }
  const at = (rel) => path.join(src, rel);
  return { root, src, at };
}

const REAL_SRC = { value: null };

function dropTree(tree) {
  for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
  fs.rmSync(tree.root, { recursive: true, force: true });
}

function worldOf(tree) {
  return {
    runtime: require(tree.at(RUNTIME_REL)),
    items: require(tree.at("services/inventory/itemStore.js")),
    characters: require(tree.at("services/character/characterState.js")),
    overrides: require(tree.at("services/dogma/gmDogmaOverrides.js")),
    skills: require(tree.at("services/skills/skillState.js")),
    builder: require(tree.at("_secondary/fitting/fittingSnapshotBuilder.js")),
    version: require(tree.at("services/character/dogmaInvalidationVersion.js")),
  };
}

function lcg(seed) {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 16) % n;
  };
}

const PILOTS = Object.freeze([[901, 7001], [902, 7002], [903, 7003], [903, 7004]]);

function seedWorld(world) {
  for (const [characterID, shipID] of [...PILOTS, [904, 7009]]) {
    world.items.write({ itemID: shipID, typeID: 600 + shipID % 7, ownerID: characterID, locationID: 60000004, flagID: 4,
      singleton: 1, customInfo: "" });
    world.items.write({ itemID: shipID * 10, typeID: 2881, ownerID: characterID, locationID: shipID, flagID: 27,
      categoryID: 7, moduleState: { online: true } });
    world.items.write({ itemID: shipID * 10 + 1, typeID: 210, ownerID: characterID, locationID: shipID, flagID: 27,
      categoryID: 8, quantity: 100 });
    world.characters.write(characterID, { implants: [], boosters: [], securityStatus: 0 });
  }
}

function randomOperation(world, pick, step) {
  const [characterID, shipID] = PILOTS[pick(PILOTS.length)];
  const fitted = world.items.listContainerItems(null, shipID, null).filter((row) => row.categoryID === 7);
  const record = { ...world.characters.peekCharacterRecord(characterID) };
  switch (pick(12)) {
    case 0: return world.items.write({ itemID: 80000 + step, typeID: 3000 + pick(50), ownerID: characterID, locationID: shipID,
      flagID: 11 + pick(24), categoryID: 7, moduleState: { online: pick(2) === 0 } });
    case 1: return fitted.length > 1 && world.items.remove(fitted[pick(fitted.length)].itemID);
    case 2: return world.items.write({ ...world.items.findItemById(shipID * 10 + 1), quantity: pick(200) });
    case 3: {
      const row = fitted[pick(fitted.length)];
      return row && world.items.write({ ...row, moduleState: { online: !(row.moduleState && row.moduleState.online) } });
    }
    case 4: return world.characters.write(characterID, { ...record, implants: [...record.implants, { typeID: 9900 + pick(9) }] });
    case 5: return world.characters.write(characterID, { ...record, securityStatus: pick(10) - 5 });
    case 6: return world.overrides.set(shipID, { 48: 400 + pick(50) });
    case 7: return world.skills.setSkillLevel(characterID, pick(6));
    case 8: return world.items.write({ ...world.items.findItemById(70090), flagID: pick(2) === 0 ? 27 : 28 });
    case 9: return world.characters.write(characterID, { ...record, boosters: record.boosters.length > 0 ? [] : [{ typeID: 3898 }] });
    case 10: return world.items.write({ ...world.items.findItemById(shipID), customInfo: `n${pick(1000)}` });
    default: return world.items.write({ itemID: 90000 + step, typeID: 34, ownerID: characterID, locationID: shipID, flagID: 5,
      quantity: pick(100) });
  }
}

function callBoth(vanilla, scoped, pick) {
  const [characterID, shipID] = PILOTS[pick(PILOTS.length)];
  const style = pick(4);
  const run = (world) => {
    if (style === 0) return world.runtime.getShipFittingSnapshot(characterID, shipID, { reason: "test" });
    if (style === 1) return world.runtime.getShipFittingSnapshot(characterID, shipID, { shipItem: world.items.findItemById(shipID) });
    if (style === 2) return world.runtime.getShipFittingSnapshot(characterID, { itemID: shipID });
    return world.runtime.refreshShipFittingSnapshot(characterID, shipID, { reason: "refresh" });
  };
  return [run(vanilla), run(scoped)];
}

function withTrees(config, fn) {
  const previousLoad = Module._load;
  const vanillaTree = fakeTree("hotpath-fss-a-");
  const scopedTree = fakeTree("hotpath-fss-b-");
  try {
    const vanilla = worldOf(vanillaTree);
    const lines = [];
    const loader = require("../loader");
    const scope = loader.installFittingSnapshotShipScopeHook(config,
      { log: (line) => lines.push(line), cache: {}, sourceRoot: REAL_SRC.value });
    const scoped = worldOf(scopedTree);
    return fn({ vanilla, scoped, scope, lines, scopedTree });
  } finally {
    Module._load = previousLoad;
    dropTree(vanillaTree);
    dropTree(scopedTree);
  }
}

function register({ test, loader, SERVER_SRC, listJs }) {
  REAL_SRC.value = SERVER_SRC;

  test("fitting-scope-parity: 600 random fit, implant, skill, override and cargo changes give the vanilla snapshot content with fewer builds", () => {
    withTrees(ON, ({ vanilla, scoped, scope, lines }) => {
      assert.deepStrictEqual(lines, ["fittingSnapshotShipScope: on"]);
      assert.strictEqual(loader.fittingSnapshotShipScopeStateText(scope), "on");
      assert.strictEqual(scoped.runtime.getShipFittingSnapshot.name, "shipScopedGetShipFittingSnapshot");
      assert.strictEqual(vanilla.runtime.getShipFittingSnapshot.name, "getShipFittingSnapshot");
      seedWorld(vanilla);
      seedWorld(scoped);
      const pickOperation = [lcg(42), lcg(42)];
      const pickCall = lcg(7);
      let compared = 0;
      for (let step = 0; step < 600; step += 1) {
        randomOperation(vanilla, pickOperation[0], step);
        randomOperation(scoped, pickOperation[1], step);
        for (let call = 0; call < 3; call += 1) {
          const [left, right] = callBoth(vanilla, scoped, pickCall);
          assert.strictEqual(snapshotContent(right), snapshotContent(left), `step ${step} call ${call}`);
          compared += 1;
        }
      }
      assert.strictEqual(compared, 1800);
      const buildsBefore = [vanilla.builder.counter.builds, scoped.builder.counter.builds];
      for (const world of [vanilla, scoped]) {
        world.characters.write(901, { ...world.characters.peekCharacterRecord(901), boosters: [] });
      }
      for (let refit = 0; refit < 50; refit += 1) {
        const pair = [vanilla, scoped].map((world) => {
          world.items.write({ itemID: 95000 + refit, typeID: 2881, ownerID: 904, locationID: 7009, flagID: 11 + refit % 8,
            categoryID: 7, moduleState: { online: true } });
          return world.runtime.getShipFittingSnapshot(901, 7001, { reason: "drone.controlRange" });
        });
        assert.strictEqual(snapshotContent(pair[1]), snapshotContent(pair[0]), `refit ${refit}`);
      }
      assert.strictEqual(vanilla.builder.counter.builds - buildsBefore[0], 50);
      assert.ok(scoped.builder.counter.builds - buildsBefore[1] <= 1, String(scoped.builder.counter.builds - buildsBefore[1]));
      assert.strictEqual(vanilla.version.getDogmaInvalidationVersion(), scoped.version.getDogmaInvalidationVersion());
      const stats = scope.drainStatsLines()[0];
      const reused = Number(/ reused=(\d+)/.exec(stats)[1]);
      assert.ok(reused > 70, stats);
      assert.strictEqual(scoped.builder.counter.builds + reused, vanilla.builder.counter.builds, stats);
      assert.match(stats, /^stats fittingSnapshotShipScope state=on calls=\d+ stale=\d+ reused=\d+ changed=call:\d+,ship:\d+,rows:\d+,character:\d+,overrides:\d+ unprinted=\d+ boosters=\d+ verify=ok:0\/mismatch:0$/);
    });
  });

  test("fitting-scope-verify: verify mode rebuilds reused snapshots, and an input outside the print turns the scope off", () => {
    withTrees({ ...ON, fittingSnapshotShipScopeVerify: true }, ({ scoped, scope, lines }) => {
      seedWorld(scoped);
      const first = scoped.runtime.getShipFittingSnapshot(901, 7001);
      scoped.items.write({ ...scoped.items.findItemById(70090), flagID: 28 });
      const again = scoped.runtime.getShipFittingSnapshot(901, 7001);
      assert.notStrictEqual(again, first);
      assert.strictEqual(snapshotContent(again), snapshotContent(first));
      assert.strictEqual(loader.fittingSnapshotShipScopeStateText(scope), "verify");
      scoped.builder.counter.weather += 1;
      scoped.items.write({ ...scoped.items.findItemById(70090), flagID: 27 });
      const changed = scoped.runtime.getShipFittingSnapshot(901, 7001);
      assert.strictEqual(changed.shipAttributes[54], 1);
      assert.strictEqual(loader.fittingSnapshotShipScopeStateText(scope), "disabled:stale");
      assert.deepStrictEqual(lines, ["fittingSnapshotShipScope: verify",
        "WARN fittingSnapshotShipScope disabled: stale (ship 7001 resourceState differs)"]);
      assert.match(scope.drainStatsLines()[0], / verify=ok:1\/mismatch:1$/);
    });
  });

  test("fitting-scope-off: flag off wraps nothing, an already loaded fittingRuntime is late_wrap, drift leaves the vendor export", () => {
    const previousLoad = Module._load;
    assert.strictEqual(loader.installFittingSnapshotShipScopeHook({ ...ON, fittingSnapshotShipScope: false }, { cache: {} }), null);
    assert.strictEqual(Module._load, previousLoad);
    assert.strictEqual(loader.fittingSnapshotShipScopeStateText(null), "off");
    const lateFile = path.join("/app", "server", "src", RUNTIME_REL);
    const lines = [];
    const late = loader.installFittingSnapshotShipScopeHook(ON, { log: (line) => lines.push(line), cache: { [lateFile]: {} } });
    assert.strictEqual(Module._load, previousLoad);
    assert.strictEqual(late.stateText(), "disabled:late_wrap");
    assert.deepStrictEqual(lines, [`WARN fittingSnapshotShipScope disabled: late_wrap (${lateFile})`]);

    const tree = fakeTree("hotpath-fss-drift-");
    try {
      const driftLines = [];
      const scope = loader.installFittingSnapshotShipScopeHook(ON, { log: (line) => driftLines.push(line), cache: {} });
      const runtime = require(tree.at(RUNTIME_REL));
      assert.strictEqual(runtime.getShipFittingSnapshot.name, "getShipFittingSnapshot");
      assert.strictEqual(scope.stateText(), "disabled:drift");
      assert.match(driftLines[0], new RegExp("^WARN fittingSnapshotShipScope disabled: drift \\(.*_secondary/fitting/" +
        `fittingSnapshotBuilder\\.js changed, .* and \\d+ more of ${Object.keys(FINGERPRINTS).length} files\\)$`));
    } finally {
      Module._load = previousLoad;
      dropTree(tree);
    }

    const defaults = loadConfig({ env: { HOTPATH_PRESET: "none" }, overrideValues: {}, warn: () => {} });
    assert.deepStrictEqual([defaults.fittingSnapshotShipScope, defaults.fittingSnapshotShipScopeVerify], [false, false]);
    const env = loadConfig({ env: { HOTPATH_PRESET: "none", HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE: "1",
      HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE_VERIFY: "1" }, overrideValues: {}, warn: () => {} });
    assert.deepStrictEqual([env.fittingSnapshotShipScope, env.fittingSnapshotShipScopeVerify], [true, true]);
    assert.ok(!Object.keys(PRESETS.recommended).some((key) => key.startsWith("fittingSnapshot")));
    const modRoot = path.join(__dirname, "..");
    const manifest = JSON.parse(fs.readFileSync(path.join(modRoot, "evejs-launcher.mod.json"), "utf8"));
    assert.strictEqual(manifest.version, loader.MOD_VERSION);
    for (const [key, envName] of [["fittingSnapshotShipScope", "HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE"],
      ["fittingSnapshotShipScopeVerify", "HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE_VERIFY"]]) {
      const field = manifest.settings.fields.find((f) => f.id === key);
      assert.ok(field && field.default === false && field.type === "boolean", key);
      assert.ok(fs.readFileSync(path.join(modRoot, "README.md"), "utf8").includes(`\`${envName}\``), envName);
      assert.ok(fs.readFileSync(path.join(modRoot, ".env.example"), "utf8").includes(`# ${envName}=0`), envName);
      assert.ok(fs.readFileSync(path.join(modRoot, "..", "..", "compose.yaml"), "utf8")
        .includes(`      ${envName}: \${${envName}:-}\n`), envName);
    }
  });

  test("fitting-scope-vendor-facts: function prints match, the four bump callers and their inputs, one cache writer", () => {
    assert.deepStrictEqual(censusSources((file) => fs.readFileSync(file, "utf8"), SERVER_SRC), { ok: true, problems: [] });
    assert.ok(Object.keys(FINGERPRINTS).includes(RUNTIME_REL));
    const callers = listJs(SERVER_SRC)
      .filter((file) => /\bbumpDogmaInvalidationVersion\(\)/.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SERVER_SRC, file).replace(/\\/g, "/"))
      .filter((rel) => rel !== "services/character/dogmaInvalidationVersion.js")
      .sort();
    assert.deepStrictEqual(callers, ["services/character/characterState.js", "services/dogma/gmDogmaOverrides.js",
      "services/inventory/itemStore.js", "services/skills/boosters/boosterRuntime.js"]);
    const runtimeText = fs.readFileSync(path.join(SERVER_SRC, RUNTIME_REL), "utf8");
    assert.strictEqual((runtimeText.match(/shipSnapshotCache\.set\(/g) || []).length, 1);
    assert.match(runtimeText, /^module\.exports = \{[^}]*\bgetShipFittingSnapshot,[^}]*\brefreshShipFittingSnapshot,[^}]*\bpeekShipFittingSnapshot,/m);
    const itemStoreText = fs.readFileSync(path.join(SERVER_SRC, "services/inventory/itemStore.js"), "utf8");
    assert.ok(itemStoreText.includes("  HIDDEN_MODIFIERS: 156,"));
    for (const name of ["ITEM_FLAGS", "findItemById", "listContainerItems"]) {
      assert.match(itemStoreText, new RegExp(`^  ${name},$`, "m"), name);
    }
    assert.match(fs.readFileSync(path.join(SERVER_SRC, "services/character/characterState.js"), "utf8"), /^  peekCharacterRecord,$/m);
    assert.match(fs.readFileSync(path.join(SERVER_SRC, "services/fitting/liveFittingState.js"), "utf8"), /^  isShipFittingFlag,$/m);
  });

  test("fitting-scope-transitive-drift: an edited builder dependency outside fittingRuntime disables the flag", () => {
    const edited = (rel, name) => (file) => {
      const text = fs.readFileSync(file, "utf8");
      if (path.relative(SERVER_SRC, file).replace(/\\/g, "/") !== rel) return text;
      return text.replace(new RegExp(`^(function ${name}\\([^\\n]*\\n)`, "m"), "$1  void 0;\n");
    };
    for (const [rel, name] of [["services/dogma/evaluator/fitGraph.js", "buildFitGraphFromContext"],
      ["services/fitting/liveFittingState.js", "calculateShipDerivedAttributes"],
      ["services/inventory/itemStore.js", "findShipItemById"],
      ["services/dogma/implants/activeImplantModifiers.js", "getActiveImplantSourceStates"],
      ["_secondary/fitting/fittingSnapshotBuilder.js", "applyStructureEffectiveHitpointsToSnapshot"],
      ["services/ship/shipStanceRuntime.js", "resolveCurrentShipStance"],
      ["services/structure/structureFullPowerDogma.js", "resolveStructureEffectiveHitpoints"]]) {
      const lines = [];
      const scope = createFittingSnapshotShipScope({ log: (line) => lines.push(line), readSource: edited(rel, name),
        sourceRoot: SERVER_SRC });
      const vendor = Object.fromEntries(["getShipFittingSnapshot", "refreshShipFittingSnapshot",
        "peekShipFittingSnapshot"].map((key) => [key, () => null]));
      const original = vendor.getShipFittingSnapshot;
      assert.strictEqual(scope.patch(vendor, path.join("/app", "server", "src", RUNTIME_REL)), false, name);
      assert.strictEqual(scope.stateText(), "disabled:drift", name);
      assert.strictEqual(vendor.getShipFittingSnapshot, original, name);
      assert.deepStrictEqual(lines, [`WARN fittingSnapshotShipScope disabled: drift (${rel} changed)`], name);
    }
  });
}

module.exports = { register };
