"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const {
  FINGERPRINTS, MARKER, REPLACED, changedFunctions, createScopeFunctions,
} = require("../lib/interactionScopeAllocFree");
const { loadConfig } = require("../config");

const SCOPE = "space/destiny/identity/interactionScope.js";
const ENTITY_ID = "space/destiny/identity/entityID.js";

function moduleFromText(text, requireFn) {
  const module = { exports: {} };
  new Function("module", "exports", "require", text)(module, module.exports, requireFn);
  return module.exports;
}

function vendorModules(src) {
  const entityID = moduleFromText(src(ENTITY_ID), () => {
    throw new Error("entityID.js has no requires");
  });
  const scope = moduleFromText(src(SCOPE), (request) => {
    if (request !== "./entityID.js") throw new Error(`unexpected require ${request}`);
    return entityID;
  });
  return { entityID, scope };
}

function selfReferenced() {
  const entity = { kind: "ship", dungeonSiteInstanceID: 5 };
  entity.spaceState = entity;
  return entity;
}

function fixtures() {
  const pilot = 9001;
  return [
    null, undefined, 0, "ship", [], {}, { kind: "ship" }, { kind: "asteroid" },
    { kind: "ship", spaceState: [] }, { kind: "ship", spaceState: "x" }, selfReferenced(),
    { dungeonCurrentInstanceID: 5 }, { dungeonSiteInstanceID: 5, dungeonSiteID: 9 }, { dungeonCurrentInstanceID: 6 },
    { spaceState: { dungeonSiteInstanceID: 5 } }, { dungeonCurrentInstanceID: 5, spaceState: { dungeonSiteInstanceID: 5 } },
    { dungeonCurrentInstanceID: 5, spaceState: { dungeonSiteInstanceID: 6 } }, { dungeonCurrentInstanceID: 5, dungeonSiteInstanceID: 6 },
    { dungeonSiteInstanceID: "5" }, { dungeonSiteInstanceID: 5n }, { dungeonSiteInstanceID: { type: "long", value: 5 } },
    { dungeonSiteInstanceID: "0" }, { dungeonSiteInstanceID: -3 }, { dungeonSiteInstanceID: 0 }, { dungeonSiteInstanceID: -0 },
    { dungeonSiteInstanceID: 1.5 }, { dungeonSiteInstanceID: Number.MAX_SAFE_INTEGER + 2 },
    { dungeonSiteInstanceID: "9007199254740993" }, { dungeonSiteInstanceID: null }, { dungeonSiteInstanceID: undefined },
    { dungeonSiteID: 9 }, { dungeonSiteID: 9, dungeonCurrentInstanceID: 5 },
    { dungeonMaterializedContainer: true }, { dungeonMaterializedContainer: true, dungeonSiteInstanceID: 5 },
    { dungeonMaterializedContainer: "true", dungeonSiteInstanceID: 5 }, { dungeonEncounterKey: "  " }, { dungeonEncounterKey: "enc" },
    { spaceState: { dungeonSiteContentLootTags: [] } }, { dungeonSiteContentExplicitLoot: [], dungeonSiteInstanceID: 5 },
    { kind: "ship", dungeonCurrentRoomID: 0 }, { kind: "ship", dungeonCurrentRoomID: 0, dungeonCurrentInstanceID: 5 },
    { kind: "ship", dungeonCurrentRoomID: -0, dungeonCurrentInstanceID: 5 }, { kind: "ship", dungeonCurrentRoomID: -1, dungeonCurrentInstanceID: 5 },
    { kind: "ship", dungeonCurrentRoomKey: "room" }, { kind: "ship", dungeonCurrentRoomKey: " ", dungeonCurrentInstanceID: 5 },
    { kind: "ship", dungeonCurrentRoomPosition: [1, 2, 3], dungeonCurrentInstanceID: 5 }, { kind: "ship", dungeonCurrentSiteID: null },
    { kind: "ship", spaceState: { dungeonCurrentSiteID: 4 } }, { kind: "ship", dungeonCurrentDungeonID: "abc", dungeonCurrentInstanceID: 5 },
    { kind: "drone", dungeonCurrentRoomKey: "room" },
    { abyssalRunID: 7, abyssalRoomIndex: 1 }, { abyssalRunID: 7, abyssalRoomIndex: 2 }, { evejsAbyssalInstanceID: 7, evejsAbyssalRoomIndex: 1 },
    { abyssalRunID: 8, abyssalRoomIndex: 1 }, { abyssalRunID: 7 }, { sceneKey: "abyssal-run:7", abyssalRoomIndex: 1 },
    { sceneKey: " abyssal-run:7 ", spaceState: { abyssalRoomIndex: 1 } }, { sceneKey: "abyssal-run:07", abyssalRoomIndex: 1 },
    { sceneKey: "abyssal-run:8", abyssalRunID: 7, abyssalRoomIndex: 1 }, { sceneKind: "abyssal" },
    { sceneKind: "abyssal", instanceID: 7, abyssalRoomIndex: 1 }, { instanceScope: "abyssal", runID: 7, sceneKey: "other", abyssalRoomIndex: 1 },
    { instanceScope: " abyssal ", runID: 7, instanceID: 8, abyssalRoomIndex: 1 }, { sceneKind: "abyssal", runID: null, abyssalRunID: 7 },
    { sceneDescriptor: { sceneKind: "abyssal", runID: 7 }, abyssalRoomIndex: 1 }, { sceneDescriptor: [], abyssalRunID: 7, abyssalRoomIndex: 1 },
    { spaceState: { sceneDescriptor: { instanceScope: "abyssal", instanceID: 7 }, abyssalRoomIndex: 1 } },
    { abyssalRoomIndex: 1 }, { abyssalRunID: 7, abyssalRoomIndex: 0 }, { abyssalRunID: 7, dungeonCurrentInstanceID: 7, abyssalRoomIndex: 1 },
    { abyssalRunID: 7, dungeonCurrentInstanceID: 8, abyssalRoomIndex: 1 }, { abyssalRunID: 7, spaceState: { abyssalRunID: 8 } },
    { airNpeOwnerCharacterID: pilot }, { airNpeInstanceID: 300, airNpeOwnerCharacterID: pilot },
    { airNpeInstanceID: 301, airNpeOwnerCharacterID: pilot }, { airNpeInstanceID: 300 }, { airNpeOperationID: 40 },
    { airNpeOperationID: 40, airNpeOwnerCharacterID: pilot }, { airNpeOperationID: 41, airNpeOwnerCharacterID: pilot },
    { airNpeHostile: true }, { airNpeHostile: true, airNpeInstanceID: 300 }, { airNpeHostileWave: "w1", airNpeOwnerCharacterID: 9002 },
    { spaceState: { airNpeTutorialDebris: true, airNpeOwnerCharacterID: pilot } },
    { kind: "ship", characterID: pilot }, { kind: "ship", ownerID: pilot, session: { characterID: pilot } },
    { kind: "ship", characterID: 9002 }, { kind: "ship", characterID: pilot, ownerID: 9002 },
    { kind: "ship", pilotCharacterID: pilot, session: { charid: 9002 } }, { kind: "ship", characterID: "bad" },
    { kind: "ship", characterID: pilot, cloaked: true, cloakMode: "covert", cloakStartedAtMs: 1000 },
    { kind: "ship", characterID: pilot, invulnerableUntilMs: 123456, undockInvulnerable: true },
    { kind: "ship", characterID: pilot, cloaked: true, airNpeInstanceID: 300, airNpeOwnerCharacterID: pilot },
    { kind: "ship", characterID: 9002, invulnerableUntilMs: 99, airNpeOwnerCharacterID: 9002 },
    { nativeNpc: true, ownerID: 1000125, airNpeInstanceID: 300 }, { nativeNpc: true, dungeonSiteInstanceID: 5, ownerID: 1000125 },
    { entityInteractionScopeInvalid: true }, { playerCompanionScopeInvalid: true, dungeonSiteInstanceID: 5 },
    { entityInteractionScopeInvalid: "true", dungeonSiteInstanceID: 5 },
  ];
}

function label(value, index) {
  try {
    return `#${index} ${JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))}`;
  } catch (_error) {
    return `#${index} (cyclic)`;
  }
}

function writeTree(src, mutate) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-scope-"));
  const dir = path.join(root, "server", "src", "space", "destiny", "identity");
  fs.mkdirSync(dir, { recursive: true });
  const scopeText = src(SCOPE);
  fs.writeFileSync(path.join(dir, "interactionScope.js"), mutate ? mutate(scopeText) : scopeText);
  fs.writeFileSync(path.join(dir, "entityID.js"), src(ENTITY_ID));
  fs.writeFileSync(path.join(root, "server", "src", "space", "consumer.js"), "\"use strict\";\n" +
    "const { canEntitiesInteractLocally, resolveEntityInteractionScope } = require(\"./destiny/identity/interactionScope\");\n" +
    "module.exports = { canEntitiesInteractLocally, resolveEntityInteractionScope };\n");
  return { root, scopeFile: path.join(dir, "interactionScope.js"), consumer: path.join(root, "server", "src", "space", "consumer.js") };
}

function withHook(loader, src, mutate, fn, extra = {}) {
  const tree = writeTree(src, mutate);
  const previous = Module._load;
  const lines = [];
  try {
    const step = loader.installInteractionScopeAllocFreeHook({ interactionScopeAllocFree: true },
      { log: (line) => lines.push(line), ...extra });
    return fn({ tree, step, lines });
  } finally {
    Module._load = previous;
    for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
    fs.rmSync(tree.root, { recursive: true, force: true });
  }
}

function register(ctx) {
  const { test, src, loader } = ctx;

  test("interaction-scope-fingerprints: the vendor text matches every pinned function and the marker constants", () => {
    assert.deepStrictEqual(changedFunctions("scope", src(SCOPE)), []);
    assert.deepStrictEqual(changedFunctions("entityID", src(ENTITY_ID)), []);
    assert.strictEqual(Object.keys(FINGERPRINTS.scope).length, 16);
    const edited = src(SCOPE).replace(/\r\n/g, "\n").replace("\"airNpeHostile\",\n", "\"airNpeHostile\",\n  \"airNpeExtra\",\n");
    assert.deepStrictEqual(changedFunctions("scope", edited), ["constants"]);
    const safeBound = src(ENTITY_ID).replace(/\r\n/g, "\n").replace("BigInt(Number.MAX_SAFE_INTEGER)", "BigInt(Number.MAX_SAFE_INTEGER) - 1n");
    assert.deepStrictEqual(changedFunctions("entityID", safeBound), ["constants"]);
  });

  test("interaction-scope-parity: resolve, interact and discover equal the vendor module text on every fixture and pair", () => {
    const vendor = vendorModules(src);
    const fast = createScopeFunctions(vendor.entityID, vendor.scope);
    const list = fixtures();
    for (let i = 0; i < list.length; i += 1) {
      const want = vendor.scope.resolveEntityInteractionScope(list[i]);
      const got = fast.resolveEntityInteractionScope(list[i]);
      assert.deepStrictEqual(got, want, label(list[i], i));
      assert.deepStrictEqual(Object.keys(got), Object.keys(want), label(list[i], i));
    }
    let allowed = 0;
    let discovered = 0;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = 0; j < list.length; j += 1) {
        const want = vendor.scope.canEntitiesInteractLocally(list[i], list[j]);
        assert.strictEqual(fast.canEntitiesInteractLocally(list[i], list[j]), want, `interact ${label(list[i], i)} -> ${label(list[j], j)}`);
        const seen = vendor.scope.canEntityDiscoverTarget(list[i], list[j]);
        assert.strictEqual(fast.canEntityDiscoverTarget(list[i], list[j]), seen, `discover ${label(list[i], i)} -> ${label(list[j], j)}`);
        if (want) allowed += 1;
        if (seen) discovered += 1;
      }
    }
    const pairs = list.length * list.length;
    assert.ok(allowed > pairs / 10 && allowed < pairs - pairs / 10, `allowed ${allowed}/${pairs}`);
    assert.ok(discovered > allowed, `discovered ${discovered} allowed ${allowed}`);
  });

  test("interaction-scope-fresh-result: every resolve returns a new object a caller may keep or change", () => {
    const vendor = vendorModules(src);
    const fast = createScopeFunctions(vendor.entityID, vendor.scope);
    const first = fast.resolveEntityInteractionScope({ dungeonSiteInstanceID: 5 });
    first.valid = "changed";
    const second = fast.resolveEntityInteractionScope({ dungeonSiteInstanceID: 5 });
    assert.notStrictEqual(first, second);
    assert.strictEqual(second.valid, true);
    assert.deepStrictEqual(fast.resolveEntityInteractionScope(null), { scoped: false, valid: false });
  });

  test("interaction-scope-first-load: a destructuring consumer gets the replaced functions and the same answers", () => {
    withHook(loader, src, null, ({ tree, step, lines }) => {
      const consumer = require(tree.consumer);
      const exportsObject = require(tree.scopeFile);
      assert.strictEqual(step.stateText(), "on");
      assert.ok(lines.includes("interactionScopeAllocFree: on"), lines.join("\n"));
      for (const name of REPLACED) {
        assert.strictEqual(typeof exportsObject[name][MARKER], "function", name);
        assert.notStrictEqual(exportsObject[name].toString(), exportsObject[name][MARKER].toString(), name);
      }
      assert.strictEqual(consumer.canEntitiesInteractLocally, exportsObject.canEntitiesInteractLocally);
      const vendorInteract = exportsObject.canEntitiesInteractLocally[MARKER];
      const list = fixtures();
      for (const a of list) {
        for (const b of list) assert.strictEqual(consumer.canEntitiesInteractLocally(a, b), vendorInteract(a, b));
      }
    });
  });

  test("interaction-scope-drift: a changed vendor function leaves the exports alone and logs why", () => {
    const mutate = (text) => text.replace("  if (!sourceScope.hasAirScope && !targetScope.hasAirScope) {",
      "  if (!sourceScope.hasAirScope && !targetScope.hasAirScope && true) {");
    withHook(loader, src, mutate, ({ tree, step, lines }) => {
      const consumer = require(tree.consumer);
      assert.strictEqual(consumer.canEntitiesInteractLocally[MARKER], undefined);
      assert.strictEqual(step.stateText(), "disabled:drift");
      assert.ok(lines.some((line) => line === "WARN interactionScopeAllocFree disabled: drift (canEntitiesInteractLocally)"),
        lines.join("\n"));
    });
  });

  test("interaction-scope-dead-wrap: a module loaded before the mod is reported and not patched", () => {
    const before = Module._load;
    const tree = writeTree(src, null);
    const lines = [];
    try {
      const cache = { [tree.scopeFile]: { loaded: true, exports: {} } };
      const step = loader.installInteractionScopeAllocFreeHook({ interactionScopeAllocFree: true },
        { log: (line) => lines.push(line), cache });
      assert.strictEqual(Module._load, before);
      assert.strictEqual(step.stateText(), "disabled:dead-wrap");
      assert.ok(lines[0].startsWith("WARN interactionScopeAllocFree disabled: dead-wrap ("), lines.join("\n"));
    } finally {
      Module._load = before;
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });

  test("interaction-scope-flag: on by default, the environment switch turns the hook off", () => {
    const settingsPath = path.join(__dirname, "missing.json");
    assert.strictEqual(loadConfig({ env: {}, settingsPath }).interactionScopeAllocFree, true);
    const off = loadConfig({ env: { HOTPATH_INTERACTION_SCOPE_ALLOC_FREE: "0" }, settingsPath });
    assert.strictEqual(off.interactionScopeAllocFree, false);
    assert.strictEqual(loader.installInteractionScopeAllocFreeHook(off), null);
    assert.strictEqual(loader.interactionScopeAllocFreeStateText(null), "off");
  });
}

module.exports = { register };
