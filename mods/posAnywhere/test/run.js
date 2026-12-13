"use strict";

process.env.EVEJS_POSANYWHERE_NO_INSTALL = "1";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const modDir = path.resolve(__dirname, "..");
const runtimeRoot = path.resolve(modDir, "../..");
const loader = require(path.join(modDir, "loader.js"));
const configModule = require(path.join(modDir, "config.js"));
const viability = require(path.join(modDir, "lib", "viability.js"));
const placement = require(path.join(modDir, "lib", "placement.js"));

const onlyAt = process.argv.indexOf("--only");
const only = onlyAt < 0 ? null : String(process.argv[onlyAt + 1] || "").split(",").filter(Boolean);

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const TOWER_TYPE = 27530;
const SHIELD_RADIUS = 30000;
const MOON_ANCHOR_DISTANCE = 100000;
const SNAP_OFFSET = 100000;
const MOON = Object.freeze({ itemID: 40000010, position: Object.freeze({ x: 0, y: 0, z: 0 }) });

function vectorDistance(left, right) {
  if (!left || !right) return Number.POSITIVE_INFINITY;
  const dx = Number(left.x) - Number(right.x);
  const dy = Number(left.y) - Number(right.y);
  const dz = Number(left.z) - Number(right.z);
  return [dx, dy, dz].every(Number.isFinite) ? Math.sqrt((dx ** 2) + (dy ** 2) + (dz ** 2)) : Number.POSITIVE_INFINITY;
}

const VENDOR = Object.freeze({
  CATEGORY_STARBASE: 23,
  GROUP_CONTROL_TOWER: 365,
  ATTRIBUTE_SHIELD_RADIUS: 680,
  getDogmaAttribute(typeID, attributeID, fallback) {
    return Number(typeID) === TOWER_TYPE && attributeID === 680 ? SHIELD_RADIUS : fallback;
  },
  vectorDistance,
});

function tower(itemID, position, { anchorState = "unanchored", moonID = null } = {}) {
  return {
    itemID,
    typeID: TOWER_TYPE,
    categoryID: 23,
    groupID: 365,
    locationID: 30000142,
    spaceState: { systemID: 30000142, position: { ...position }, anchorState, moonID },
  };
}

function createVanilla({ moons = [MOON], systemError = null, items = [] } = {}) {
  const calls = [];
  function nearestMoon(item) {
    const position = item.spaceState && item.spaceState.position;
    return moons
      .map((moon) => ({ moon, distance: vectorDistance(position, moon.position) }))
      .sort((left, right) => left.distance - right.distance || left.moon.itemID - right.moon.itemID)[0] || null;
  }
  function resolveTowerMoonID(candidate) {
    const persisted = Math.trunc(Number(candidate.spaceState && candidate.spaceState.moonID) || 0);
    if (persisted > 0) return persisted;
    const nearest = nearestMoon(candidate);
    return nearest && nearest.distance <= MOON_ANCHOR_DISTANCE ? nearest.moon.itemID : 0;
  }
  function validateControlTowerPlacement(item, options = {}) {
    calls.push({ item, options });
    if (systemError) return systemError;
    const nearest = nearestMoon(item);
    if (!nearest) return { success: false, errorMsg: "CONTROL_TOWER_MOON_REQUIRED" };
    if (nearest.distance > MOON_ANCHOR_DISTANCE) {
      return {
        success: false,
        errorMsg: "CONTROL_TOWER_TOO_FAR_FROM_MOON",
        data: { distance: nearest.distance, maximum: MOON_ANCHOR_DISTANCE },
      };
    }
    const systemItems = Array.isArray(options.systemItems) ? options.systemItems : items;
    const moonID = nearest.moon.itemID;
    const occupying = systemItems.find((candidate) => (
      candidate.itemID !== item.itemID &&
      candidate.categoryID === 23 &&
      candidate.groupID === 365 &&
      ["anchored", "anchoring"].includes(String(candidate.spaceState.anchorState).toLowerCase()) &&
      resolveTowerMoonID(candidate) === moonID
    ));
    if (occupying) {
      return { success: false, errorMsg: "CONTROL_TOWER_MOON_OCCUPIED", data: { moonID, occupyingTowerID: occupying.itemID } };
    }
    return {
      success: true,
      data: {
        moonID,
        moon: nearest.moon,
        distance: nearest.distance,
        maximum: MOON_ANCHOR_DISTANCE,
        warpInPoint: { ...nearest.moon.position },
        anchorPosition: { x: nearest.moon.position.x + SNAP_OFFSET, y: nearest.moon.position.y, z: nearest.moon.position.z },
      },
    };
  }
  return { validateControlTowerPlacement, calls };
}

function makeWrap(vanilla, items, config = {}) {
  const events = [];
  const wrap = placement.createPlacementWrap({
    previous: vanilla.validateControlTowerPlacement,
    itemStore: () => ({ listSystemSpaceItems: () => items }),
    vendor: VENDOR,
    config: { snapToMoon: false, allowFieldOverlap: false, minFieldGapMeters: 0, ...config },
    onEvent: (event) => events.push(event),
  });
  return { wrap, events };
}

test("P1 moon errors -> success at the drop position with no moon", () => {
  const occupant = tower(2, { x: 60000, y: 0, z: 0 }, { anchorState: "anchored", moonID: MOON.itemID });
  const cases = [
    { code: "CONTROL_TOWER_MOON_REQUIRED", moons: [], drop: { x: 5, y: 6, z: 7 }, items: [] },
    { code: "CONTROL_TOWER_TOO_FAR_FROM_MOON", moons: [MOON], drop: { x: 9000000, y: 1, z: 2 }, items: [] },
    { code: "CONTROL_TOWER_MOON_OCCUPIED", moons: [MOON], drop: { x: -60000, y: 0, z: 0 }, items: [occupant] },
  ];
  for (const entry of cases) {
    const vanilla = createVanilla({ moons: entry.moons, items: entry.items });
    const subject = tower(1, entry.drop);
    assert.strictEqual(vanilla.validateControlTowerPlacement(subject).errorMsg, entry.code);
    const { wrap, events } = makeWrap(vanilla, entry.items);
    const result = wrap(subject);
    assert.deepStrictEqual(result, { success: true, data: { moonID: null, anchorPosition: entry.drop } }, entry.code);
    assert.notStrictEqual(result.data.anchorPosition, subject.spaceState.position);
    assert.deepStrictEqual(events.map((event) => event.kind), ["moonless"]);
  }
  const vanilla = createVanilla({ moons: [] });
  const broken = tower(3, { x: 0, y: 0, z: 0 });
  broken.spaceState.position = { x: Number.NaN, y: 0, z: 0 };
  assert.strictEqual(makeWrap(vanilla, []).wrap(broken).errorMsg, "CONTROL_TOWER_MOON_REQUIRED");
});

test("P2 other vendor errors are returned as the same object", () => {
  const refusal = { success: false, errorMsg: "STARBASE_SECURITY_TOO_HIGH", data: { security: 0.9 } };
  const { wrap, events } = makeWrap(createVanilla({ systemError: refusal }), []);
  assert.strictEqual(wrap(tower(1, { x: 1, y: 2, z: 3 })), refusal);
  const unavailable = { success: false, errorMsg: "STARBASE_SYSTEM_UNAVAILABLE" };
  assert.strictEqual(makeWrap(createVanilla({ systemError: unavailable }), []).wrap(tower(1, { x: 0, y: 0, z: 0 })), unavailable);
  assert.deepStrictEqual(events, []);
});

test("P3 vendor success keeps the moon; snapToMoon picks the vendor position; result not mutated", () => {
  const drop = { x: 40000, y: 10, z: 0 };
  const vanilla = createVanilla();
  const vendorResult = vanilla.validateControlTowerPlacement(tower(1, drop));
  const before = JSON.parse(JSON.stringify(vendorResult));
  const frozenVanilla = { validateControlTowerPlacement: () => vendorResult };
  const kept = makeWrap(frozenVanilla, []);
  const result = kept.wrap(tower(1, drop));
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.data.moonID, MOON.itemID);
  assert.deepStrictEqual(result.data.anchorPosition, drop);
  assert.strictEqual(result.data.moon, vendorResult.data.moon);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(vendorResult)), before);
  assert.notStrictEqual(result, vendorResult);
  assert.deepStrictEqual(kept.events.map((event) => event.kind), ["kept-drop-position"]);
  const snapped = makeWrap(frozenVanilla, [], { snapToMoon: true }).wrap(tower(1, drop));
  assert.deepStrictEqual(snapped.data.anchorPosition, { x: SNAP_OFFSET, y: 0, z: 0 });
  assert.strictEqual(snapped.data.moonID, MOON.itemID);
});

test("P4 moon held by a moonless tower is reclaimed, by a persisted tower is not; same answer after restart", () => {
  const moonless = tower(2, { x: 60000, y: 0, z: 0 }, { anchorState: "anchored", moonID: null });
  const items = [moonless];
  const vanilla = createVanilla({ items });
  const subject = tower(1, { x: -60000, y: 0, z: 0 });
  assert.strictEqual(vanilla.validateControlTowerPlacement(subject).errorMsg, "CONTROL_TOWER_MOON_OCCUPIED");
  const first = makeWrap(vanilla, items);
  const reclaimed = first.wrap(subject);
  assert.deepStrictEqual(reclaimed.success, true);
  assert.strictEqual(reclaimed.data.moonID, MOON.itemID);
  assert.deepStrictEqual(reclaimed.data.anchorPosition, { x: -60000, y: 0, z: 0 });
  assert.deepStrictEqual(first.events.map((event) => event.kind), ["moon-reclaimed"]);
  assert.deepStrictEqual(vanilla.calls[vanilla.calls.length - 1].options.systemItems, []);
  const restarted = makeWrap(vanilla, items).wrap(subject);
  assert.deepStrictEqual(restarted, reclaimed);

  const persisted = tower(2, { x: 60000, y: 0, z: 0 }, { anchorState: "ANCHORED", moonID: MOON.itemID });
  const held = createVanilla({ items: [persisted] });
  const result = makeWrap(held, [persisted]).wrap(subject);
  assert.deepStrictEqual(result, { success: true, data: { moonID: null, anchorPosition: { x: -60000, y: 0, z: 0 } } });
  assert.deepStrictEqual(makeWrap(held, [persisted]).wrap(subject), result);
});

test("P4b no item list (no store, no lister, not an array) -> no reclaim retry, the tower stays moonless", () => {
  const persisted = tower(2, { x: 60000, y: 0, z: 0 }, { anchorState: "anchored", moonID: MOON.itemID });
  const subject = tower(1, { x: -60000, y: 0, z: 0 });
  const stores = [() => null, () => ({}), () => ({ listSystemSpaceItems: () => null })];
  for (const itemStore of stores) {
    const vanilla = createVanilla({ items: [persisted] });
    const events = [];
    const wrap = placement.createPlacementWrap({
      previous: vanilla.validateControlTowerPlacement,
      itemStore,
      vendor: VENDOR,
      config: { snapToMoon: false, allowFieldOverlap: false, minFieldGapMeters: 0 },
      onEvent: (event) => events.push(event),
    });
    const result = wrap(subject);
    assert.deepStrictEqual(result, { success: true, data: { moonID: null, anchorPosition: { x: -60000, y: 0, z: 0 } } });
    assert.strictEqual(vanilla.calls.length, 1);
    assert.deepStrictEqual(events.map((event) => event.kind), ["moonless"]);
  }
});

test("P5 overlapping force fields are refused with the vendor spacing code; boundary, unanchored and allowFieldOverlap pass", () => {
  const gap = 1000;
  const minimum = SHIELD_RADIUS + SHIELD_RADIUS + gap;
  const far = { x: 9000000, y: 0, z: 0 };
  const subject = tower(1, far);
  const close = tower(5, { x: far.x + minimum - 1, y: 0, z: 0 }, { anchorState: "anchoring" });
  const closer = tower(4, { x: far.x + minimum - 1, y: 0, z: 0 }, { anchorState: "anchored" });
  const vanilla = createVanilla({ moons: [] });
  const refusedRun = makeWrap(vanilla, [close, closer], { minFieldGapMeters: gap });
  assert.deepStrictEqual(refusedRun.wrap(subject), {
    success: false,
    errorMsg: "STARBASE_MODULE_TOO_CLOSE_TO_STRUCTURE",
    data: { structureID: 4, distance: minimum - 1, minimum },
  });
  assert.deepStrictEqual(refusedRun.events.map((event) => event.kind), ["spacing-refused"]);
  const boundary = tower(4, { x: far.x + minimum, y: 0, z: 0 }, { anchorState: "anchored" });
  assert.strictEqual(makeWrap(vanilla, [boundary], { minFieldGapMeters: gap }).wrap(subject).success, true);
  const unanchored = tower(6, { x: far.x + 10, y: 0, z: 0 }, { anchorState: "unanchored" });
  assert.strictEqual(makeWrap(vanilla, [unanchored]).wrap(subject).success, true);
  assert.strictEqual(makeWrap(vanilla, [closer], { allowFieldOverlap: true }).wrap(subject).success, true);
});

function writeFile(root, relative, source) {
  const file = path.join(root, ...relative.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
  return file;
}

const FAKE_POLICY = [
  "module.exports = {",
  "  CATEGORY_STARBASE: 23,",
  "  GROUP_CONTROL_TOWER: 365,",
  "  ATTRIBUTE_SHIELD_RADIUS: 680,",
  "  getDogmaAttribute() { return 0; },",
  "  vectorDistance() { return Infinity; },",
  "  validateControlTowerPlacement() { return { success: false, errorMsg: \"CONTROL_TOWER_MOON_REQUIRED\" }; },",
  "};",
  "",
].join("\n");
const FAKE_ITEM_STORE = "module.exports = { listSystemSpaceItems() { return []; } };\n";

function withFakeRoot(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "posAnywhere-"));
  const policyFile = writeFile(root, loader.TARGETS.policy, FAKE_POLICY);
  const itemStoreFile = writeFile(root, loader.TARGETS.itemStore, FAKE_ITEM_STORE);
  const savedLoad = Module._load;
  try {
    return fn({ root, policyFile, itemStoreFile });
  } finally {
    Module._load = savedLoad;
    const prefixes = [root, fs.realpathSync.native(root)];
    for (const key of Object.keys(Module._cache)) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) delete Module._cache[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("L1 disabled -> export untouched and one disabled line; invalid value -> problems and no hook", () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "posAnywhere-cfg-"));
  try {
    const defaults = configModule.load(emptyDir, {});
    assert.deepStrictEqual(
      { enabled: defaults.enabled, snapToMoon: defaults.snapToMoon, allowFieldOverlap: defaults.allowFieldOverlap, gap: defaults.minFieldGapMeters },
      { enabled: true, snapToMoon: false, allowFieldOverlap: false, gap: 0 },
    );
    fs.writeFileSync(path.join(emptyDir, "settings.json"), JSON.stringify({ snapToMoon: true, minFieldGapMeters: 500 }));
    const layered = configModule.load(emptyDir, { EVEJS_POSANYWHERE_MIN_FIELD_GAP_M: "700" });
    assert.strictEqual(layered.snapToMoon, true);
    assert.strictEqual(layered.minFieldGapMeters, 700);
    assert.strictEqual(configModule.load(emptyDir, { EVEJS_POSANYWHERE_MIN_FIELD_GAP_M: "-1" }).problems.length, 1);
    assert.strictEqual(configModule.load(emptyDir, { EVEJS_POSANYWHERE_ENABLED: "maybe" }).problems.length, 1);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }

  withFakeRoot(({ root, policyFile }) => {
    const lines = [];
    const disabled = loader.install({
      runtimeRoot: root,
      environment: { EVEJS_POSANYWHERE_ENABLED: "0" },
      logFn: (message) => lines.push(message),
    });
    assert.strictEqual(disabled.reason, "disabled");
    assert.deepStrictEqual(lines, []);
    const policy = require(policyFile);
    require(policyFile);
    assert.deepStrictEqual(lines, ["disabled - vanilla control tower placement (moon required)"]);
    assert.strictEqual(policy.validateControlTowerPlacement[loader.WRAPPED], undefined);
    assert.strictEqual(globalThis[loader.INSTALL_FLAG], undefined);
  });

  const savedLoad = Module._load;
  const errors = [];
  const invalid = loader.install({
    runtimeRoot,
    environment: { EVEJS_POSANYWHERE_ENABLED: "maybe" },
    logErrorFn: (message) => errors.push(message),
  });
  assert.strictEqual(invalid.reason, "invalid-config");
  assert.strictEqual(Module._load, savedLoad);
  assert.match(errors[errors.length - 1], /no hooks installed, vanilla control tower placement/u);
});

function makeRuntime(extra = {}) {
  const lines = [];
  const errors = [];
  const runtime = loader._testing.createRuntime({
    runtimeRoot,
    config: { snapToMoon: false, allowFieldOverlap: false, minFieldGapMeters: 0 },
    inspect: () => ({ ok: true, reports: [] }),
    logFn: (message) => lines.push(message),
    logErrorFn: (message) => errors.push(message),
    ...extra,
  });
  return { runtime, lines, errors };
}

function fakePolicyExports() {
  return {
    CATEGORY_STARBASE: 23,
    GROUP_CONTROL_TOWER: 365,
    ATTRIBUTE_SHIELD_RADIUS: 680,
    getDogmaAttribute: VENDOR.getDogmaAttribute,
    vectorDistance,
    validateControlTowerPlacement: createVanilla({ moons: [] }).validateControlTowerPlacement,
  };
}

test("L2 DRIFT: missing export, frozen exports or missing vendor token -> inert, export untouched, one DRIFT line", () => {
  const missing = makeRuntime();
  assert.deepStrictEqual(missing.runtime.applyPolicy({}), { ok: false, reason: "pending" });
  const noDistance = fakePolicyExports();
  delete noDistance.vectorDistance;
  const original = noDistance.validateControlTowerPlacement;
  assert.deepStrictEqual(missing.runtime.applyPolicy(noDistance), { ok: false, reason: "drift" });
  assert.strictEqual(noDistance.validateControlTowerPlacement, original);
  assert.deepStrictEqual(missing.errors, ["DRIFT starbaseAnchoringPolicy.vectorDistance - mod inert, vanilla control tower placement"]);
  assert.deepStrictEqual(missing.runtime.applyPolicy(fakePolicyExports()), { ok: false, reason: "inert" });

  const frozen = makeRuntime();
  const frozenExports = Object.freeze(fakePolicyExports());
  assert.deepStrictEqual(frozen.runtime.applyPolicy(frozenExports), { ok: false, reason: "drift" });
  assert.strictEqual(frozen.errors.length, 1);
  assert.match(frozen.errors[0], /^DRIFT starbaseAnchoringPolicy\.validateControlTowerPlacement \(not writable\)/u);

  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "posAnywhere-drift-"));
  try {
    const probe = makeRuntime({ runtimeRoot: emptyRoot, inspect: null });
    const exports = fakePolicyExports();
    const before = exports.validateControlTowerPlacement;
    assert.deepStrictEqual(probe.runtime.applyPolicy(exports), { ok: false, reason: "drift" });
    assert.strictEqual(exports.validateControlTowerPlacement, before);
    assert.strictEqual(probe.errors.length, 1);
    assert.match(probe.errors[0], /^DRIFT viability probe \(starbaseAnchoringPolicy: .* - mod inert, vanilla control tower placement$/u);
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test("L3 vendor facts: every seam token of the real EveJS files exactly once", () => {
  const report = viability.inspect(runtimeRoot);
  assert.strictEqual(report.ok, true, JSON.stringify(report.reports.filter((entry) => !entry.ok)));
  const keys = viability.SOURCE_REQUIREMENTS.map((entry) => entry.key);
  assert.deepStrictEqual(keys, ["starbaseAnchoringPolicy", "controlTowerRuntime", "itemStore"]);
  const policyTokens = viability.SOURCE_REQUIREMENTS[0].required;
  for (const code of placement.MOON_ERRORS) {
    assert.ok(policyTokens.some((token) => token.includes(`"${code}"`)), code);
  }
  const broken = viability.inspect(runtimeRoot, [{ key: "x", file: loader.TARGETS.policy, required: ["no such token"], forbidden: [] }]);
  assert.strictEqual(broken.ok, false);
  assert.match(broken.reports[0].reason, /count 0, expected 1/u);
  const forbidden = viability.inspect(runtimeRoot, [{ key: "x", file: loader.TARGETS.policy, required: [], forbidden: ["module.exports"] }]);
  assert.match(forbidden.reports[0].reason, /present, expected absent/u);
});

test("L4 chain: a foreign wrap installed earlier is called; a second apply does not wrap twice", () => {
  const exports = fakePolicyExports();
  const vendorFn = exports.validateControlTowerPlacement;
  const calls = [];
  exports.validateControlTowerPlacement = function foreignWrap(towerItem, options) {
    calls.push(towerItem.itemID);
    return vendorFn.call(this, towerItem, options);
  };
  const first = makeRuntime();
  assert.deepStrictEqual(first.runtime.applyPolicy(exports), { ok: true });
  const wrapped = exports.validateControlTowerPlacement;
  assert.strictEqual(wrapped[loader.WRAPPED], true);
  const result = wrapped(tower(7, { x: 1, y: 2, z: 3 }));
  assert.deepStrictEqual(result, { success: true, data: { moonID: null, anchorPosition: { x: 1, y: 2, z: 3 } } });
  assert.deepStrictEqual(calls, [7]);
  assert.strictEqual(first.runtime.stats.moonless, 1);
  assert.deepStrictEqual(first.lines, [
    `v${loader.MOD_VERSION} active - wrapped starbaseAnchoringPolicy.validateControlTowerPlacement (probe ok)`,
    "moonless anchor tower=7 system=30000142",
  ]);
  const second = makeRuntime();
  assert.deepStrictEqual(second.runtime.applyPolicy(exports), { ok: true });
  assert.strictEqual(exports.validateControlTowerPlacement, wrapped);
  assert.deepStrictEqual(first.runtime.applyPolicy(exports), { ok: true });
  assert.strictEqual(exports.validateControlTowerPlacement, wrapped);

  withFakeRoot(({ root, policyFile, itemStoreFile }) => {
    const hooked = makeRuntime();
    const hookState = loader._testing.installModuleHook(hooked.runtime, root, () => {});
    const store = require(itemStoreFile);
    const policy = require(policyFile);
    assert.strictEqual(hookState.pending.size, 0);
    assert.strictEqual(hooked.runtime.state.itemStore, store);
    assert.strictEqual(policy.validateControlTowerPlacement[loader.WRAPPED], true);
  });
});

test("L5 deployment: entrypoint requires the loader in both blocks; compose passes the four keys", () => {
  const entrypoint = fs.readFileSync(path.join(runtimeRoot, "docker", "entrypoint.sh"), "utf8");
  const line = "--require /app/mods/posAnywhere/loader.js";
  assert.strictEqual(entrypoint.split(line).length - 1, 2);
  const blocks = entrypoint.split("exec node").slice(1);
  assert.strictEqual(blocks.length, 2);
  for (const block of blocks) {
    const at = block.indexOf(line);
    assert.ok(at > 0 && at < block.indexOf("\n    ."));
  }
  const compose = fs.readFileSync(path.join(runtimeRoot, "compose.yaml"), "utf8");
  for (const [key, fallback] of [
    ["EVEJS_POSANYWHERE_ENABLED", "1"],
    ["EVEJS_POSANYWHERE_SNAP_TO_MOON", "0"],
    ["EVEJS_POSANYWHERE_ALLOW_FIELD_OVERLAP", "0"],
    ["EVEJS_POSANYWHERE_MIN_FIELD_GAP_M", "0"],
  ]) {
    const entry = `      ${key}: \${${key}:-${fallback}}`;
    assert.strictEqual(compose.split(entry).length - 1, 1, entry);
    assert.ok(Object.values(configModule.KEYS).includes(key), key);
  }
});

let passed = 0;
let failed = 0;
const selected = tests.filter((entry) => !only || only.some((fragment) => entry.name.includes(fragment)));
for (const entry of selected) {
  try {
    entry.fn();
    passed += 1;
    console.log(`PASS ${entry.name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${entry.name}`);
    console.log(error && error.stack ? error.stack : error);
  }
}
console.log(`${passed}/${selected.length} PASS`);
process.exitCode = failed > 0 ? 1 : 0;
