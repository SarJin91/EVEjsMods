"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const Module = require("module");

const {
  API_SYMBOL, FINGERPRINTS, createDroneAttributeReuse, transformDogma, transformRuntime,
} = require("../lib/droneAttributeReuse");
const { loadConfig } = require("../config");

const RUNTIME_REL = "services/drone/droneRuntime.js";
const DOGMA_REL = "services/drone/droneDogma.js";
const MOTION_REL = "space/destiny/commands/drone.js";
const SOLO_TRANSFORMS = path.resolve(__dirname, "../../soloProgressionBalance/lib/sourceTransforms.js");
const MOD_ROOT = path.join(__dirname, "..");
const APPLY = "applyDroneOperationalEntityAttributes";

const CONSTANTS = `
const ATTRIBUTE_MASS = 4, ATTRIBUTE_AGILITY = 70, ATTRIBUTE_MAX_VELOCITY = 37, ATTRIBUTE_SHIELD_CAPACITY = 263;
const ATTRIBUTE_SHIELD_RECHARGE_RATE = 479, ATTRIBUTE_ARMOR_HP = 265, ATTRIBUTE_STRUCTURE_HP = 9;
const ATTRIBUTE_WARP_SCRAMBLE_STATUS = 104, MIN_DRONE_MAX_VELOCITY = 0.00001;
let homefrontModuleEntry = null; let homefrontModuleLoader = null; let homefrontModuleFilename = null;
`;
// A live drone's map has no mass (attribute 4): the vendor takes it from the type data.
const BASE = Object.freeze({ 37: 1400, 70: 0.5, 263: 600, 479: 300000, 265: 800, 9: 900, 64: 1.92, 3117: 0 });

function functionText(text, name) {
  const unix = text.replace(/\r\n/g, "\n");
  const start = unix.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  return unix.slice(start, unix.indexOf("\n}\n", start) + 2);
}

function buildWorld(texts, api) {
  const calls = { pathJoin: 0, builds: 0 };
  const homefrontFile = "/app/server/src/services/homefront/homefrontHooks.js";
  const world = { weather: [], hostile: [], typeRecord: true, typeMass: 7000, typeAttributeMass: null, calls };
  const homefront = { weather: { shipModifiers: () => world.weather.slice() } };
  const modules = {
    "../homefront/homefrontHooks": homefront,
    "../../space/modules/hostileModuleRuntime": { collectModifierEntriesForTarget: () => world.hostile.slice() },
    "../fitting/liveFittingState": {
      applyModifierGroups(attributes, modifiers) {
        for (const m of modifiers) attributes[m.modifiedAttributeID] *= m.factor;
      },
    },
  };
  const requireFn = (request) => modules[request];
  requireFn.resolve = () => homefrontFile;
  const scope = {
    globalThis: { [API_SYMBOL]: api },
    require: requireFn,
    __dirname: "/app/server/src/services/drone",
    path: { join: () => { calls.pathJoin += 1; return homefrontFile; } },
    NodeModule: { _load: () => homefront, _cache: { [homefrontFile]: { loaded: true, exports: homefront } } },
    getControllerDogmaContext: (controller) => controller.context,
    resolveDroneDogmaItem: (drone) => ({ typeID: drone.typeID }),
    buildDroneSnapshotCacheKey: (drone) => String(drone.typeID),
    buildGraphOwnedItemAttributeMap: ({ skillMap }) => {
      calls.builds += 1;
      const map = { ...BASE, 37: BASE[37] * skillMap.speed, ...skillMap.extra };
      for (const id of skillMap.missing || []) delete map[id];
      return map;
    },
    toInt: (value, fallback) => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback),
    toNumber: (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback),
    resolveItemByTypeID: () => world.typeRecord && { mass: world.typeMass },
    getTypeAttributeValue: () => world.typeAttributeMass,
  };
  const source = [
    CONSTANTS,
    functionText(texts.motion, "createDroneOperationalMotionCommand"),
    ...["buildDroneOperationalAttributes", "resolveHomefrontForDroneWeather", "resolveDroneOperationalAttributes"]
      .map((name) => functionText(texts.dogma, name)),
    functionText(texts.runtime, "isDroneEntity"),
    functionText(texts.runtime, APPLY),
    `return ${APPLY};`,
  ].join("\n");
  world.apply = new Function(...Object.keys(scope), source)(...Object.values(scope));
  world.newContext = (skillMap) => ({ operationalByTypeID: new Map(), skillMap });
  world.controller = { context: world.newContext({ speed: 1 }) };
  world.drone = { kind: "drone", itemID: 990001, typeID: 2488, position: { x: 1, y: 2, z: 3 } };
  world.step = () => world.apply(world.drone, world.controller);
  return world;
}

const CHANGES = Object.freeze({
  steady() {},
  "skill change": (w, n) => { w.controller.context = w.newContext({ speed: 1 + (n % 5) / 10 }); },
  "weather on": (w) => { w.weather = [{ modifiedAttributeID: 265, factor: 1.5 }]; },
  "weather off": (w) => { w.weather = []; },
  "web on": (w) => { w.hostile = [{ modifiedAttributeID: 37, factor: 0.4 }]; },
  "web off": (w) => { w.hostile = []; },
  "scramble only": (w) => { w.hostile = [{ modifiedAttributeID: 104, factor: 2 }]; },
  "missing agility": (w) => { w.controller.context = w.newContext({ speed: 1, missing: [70] }); },
  "mass in the map": (w) => { w.controller.context = w.newContext({ speed: 1, extra: { 4: 5000 } }); },
  "type record": (w, n) => { w.typeMass = 7000 + n; },
  "type record without mass": (w) => { w.typeMass = w.typeMass === null ? 7000 : null; },
  "type record missing": (w) => { w.typeRecord = !w.typeRecord; },
  "type attribute mass": (w, n) => { w.typeAttributeMass = n % 2 ? 6000 + n : null; },
  "type changed": (w, n) => { w.drone.typeID = 2488 + (n % 3); },
  "mass written": (w) => { w.drone.mass = 1; },
  "inertia written": (w) => { w.drone.inertia = 9; },
  "speed written": (w) => { w.drone.maxVelocity = 12; },
  "align written": (w) => { w.drone.alignTime = 99; },
  "acceleration written": (w) => { w.drone.maxAccelerationTime = 99; },
  "agility written": (w) => { w.drone.agilitySeconds = 99; },
  "shield written": (w) => { w.drone.shieldCapacity = 5; },
  "recharge written": (w) => { w.drone.shieldRechargeRate = 5; },
  "armor written": (w) => { w.drone.armorHP = 5; },
  "structure written": (w) => { w.drone.structureHP = 5; },
  "copy replaced": (w) => {
    if (w.drone.passiveDerivedState) w.drone.passiveDerivedState.attributes = { 265: 1 };
  },
  "passive state replaced": (w) => { w.drone.passiveDerivedState = { mass: 3, attributes: { 4: 3 } }; },
  "passive state removed": (w) => { w.drone.passiveDerivedState = null; },
  "passive field added": (w, n) => {
    if (w.drone.passiveDerivedState) w.drone.passiveDerivedState.securityStatus = n;
  },
  "cloak strength written": (w) => {
    const passive = w.drone.passiveDerivedState;
    if (passive && passive.attributes) passive.attributes["3117"] = 1;
  },
  "not a drone": (w) => { w.drone.kind = w.drone.kind === "drone" ? "ship" : "drone"; },
});

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function register({ test, src, loader, SERVER_SRC }) {
  const vendorTexts = () => ({ runtime: src(RUNTIME_REL), dogma: src(DOGMA_REL), motion: src(MOTION_REL) });
  const fileOf = (rel) => path.join(SERVER_SRC, ...rel.split("/"));
  const readVendor = (file) => fs.readFileSync(file, "utf8");
  const newReuse = (lines = [], readSource = readVendor) =>
    createDroneAttributeReuse({ log: (line) => lines.push(line), readSource });

  function pair() {
    const reuse = newReuse();
    const texts = vendorTexts();
    const changed = {
      motion: texts.motion,
      runtime: reuse.transform(fileOf(RUNTIME_REL), texts.runtime),
      dogma: reuse.transform(fileOf(DOGMA_REL), texts.dogma),
    };
    assert.deepStrictEqual(reuse.status(), { disabledReason: null, transformed: ["runtime", "dogma"] });
    return { vendor: buildWorld(texts, null), fixed: buildWorld(changed, reuse), reuse };
  }

  function compareStep({ vendor, fixed }, name, n) {
    for (const world of [vendor, fixed]) CHANGES[name](world, n);
    const results = [vendor.step(), fixed.step()];
    assert.strictEqual(results[1], results[0], `${name} result`);
    assert.deepStrictEqual(fixed.drone, vendor.drone, `${name} (step ${n})`);
  }

  test("drone-reuse-steady: an unchanged drone is not written again, the state equals the vendor's", () => {
    const worlds = pair();
    compareStep(worlds, "steady", 0);
    const { fixed, vendor, reuse } = worlds;
    const kept = fixed.drone.passiveDerivedState;
    const vendorFirst = vendor.drone.passiveDerivedState;
    for (let n = 1; n <= 5; n += 1) compareStep(worlds, "steady", n);
    assert.strictEqual(fixed.drone.passiveDerivedState, kept, "no new copy");
    assert.notStrictEqual(vendor.drone.passiveDerivedState, vendorFirst, "the vendor copies every time");
    assert.deepStrictEqual(reuse.drainStatsLines(), ["stats droneAttributeReuse state=on skipped=5 applied=1"]);
    assert.deepStrictEqual(reuse.drainStatsLines(), [], "window reset");
    assert.deepStrictEqual([fixed.calls.pathJoin, vendor.calls.pathJoin], [1, 6]);
    reuse.disable("error", "test");
    compareStep(worlds, "steady", 6);
    assert.notStrictEqual(fixed.drone.passiveDerivedState, kept, "disabled = written again");
  });

  for (const name of Object.keys(CHANGES).filter((key) => key !== "steady")) {
    test(`drone-reuse-differential: ${name} gives the vendor state`, () => {
      const worlds = pair();
      for (let n = 0; n < 3; n += 1) compareStep(worlds, "steady", n);
      compareStep(worlds, name, 3);
      compareStep(worlds, "steady", 4);
      compareStep(worlds, name, 5);
      compareStep(worlds, "steady", 6);
      compareStep(worlds, "type record", 7);
    });
  }

  test("drone-reuse-differential-random: 4000 mixed steps give the vendor state after every step", () => {
    const worlds = pair();
    const random = seededRandom(20261212);
    const names = Object.keys(CHANGES);
    for (let n = 0; n < 4000; n += 1) {
      compareStep(worlds, random() < 0.5 ? "steady" : names[Math.floor(random() * names.length)], n);
    }
    const skipped = Number(/skipped=(\d+)/.exec(worlds.reuse.drainStatsLines()[0])[1]);
    assert.ok(skipped > 200, `skipped=${skipped}`);
  });

  test("drone-reuse-transform: same line count, valid code, exactly the planned places, LF and CRLF", () => {
    for (const eol of ["\n", "\r\n"]) {
      for (const [rel, transform, changes] of [[RUNTIME_REL, transformRuntime, 2], [DOGMA_REL, transformDogma, 2]]) {
        const before = src(rel).replace(/\r?\n/g, eol);
        const after = transform(before);
        new vm.Script(Module.wrap(after), { filename: rel });
        const a = before.split(eol);
        const b = after.split(eol);
        assert.strictEqual(b.length, a.length, rel);
        assert.strictEqual(a.filter((line, i) => line !== b[i]).length, changes, rel);
      }
    }
  });

  function withCompile(fn) {
    const saved = Module.prototype._compile;
    const compiled = [];
    const globalObject = {};
    try {
      Module.prototype._compile = function base(content, filename) {
        compiled.push({ content, filename });
        this.exports = {};
      };
      return fn({ compiled, globalObject });
    } finally {
      Module.prototype._compile = saved;
      delete Module._cache[fileOf(RUNTIME_REL)];
    }
  }

  function otherCompileHook() {
    const previous = Module.prototype._compile;
    Module.prototype._compile = function otherMod(content, filename, ...rest) {
      return previous.call(this, content, filename, ...rest);
    };
  }

  const ON = Object.freeze({ droneAttributeReuse: true });
  const install = (globalObject, lines, config = ON) =>
    loader.installDroneAttributeReuseHook(config, { log: (line) => lines.push(line), cache: {}, globalObject });
  const compileFile = (rel, text = src(rel)) => new Module(fileOf(rel), null)._compile(text, fileOf(rel));

  test("drone-reuse-load-order: vendor or soloProgressionBalance text, hook before or after another", () => {
    const solo = fs.existsSync(SOLO_TRANSFORMS) ? require(SOLO_TRANSFORMS) : null;
    const marker = solo && Object.entries(solo.MARKERS).find(([key]) => key === "droneDogmaPrime")[1];
    for (const order of ["ours first", "ours last"]) {
      for (const source of solo ? ["vendor", "solo"] : ["vendor"]) {
        withCompile(({ compiled, globalObject }) => {
          const lines = [];
          if (order === "ours last") otherCompileHook();
          const reuse = install(globalObject, lines);
          if (order === "ours first") otherCompileHook();
          compileFile(DOGMA_REL);
          if (source === "solo") assert.strictEqual(solo.loadTransformed(fileOf(RUNTIME_REL), null).ok, true);
          else compileFile(RUNTIME_REL);
          const label = `${order}, ${source}`;
          const [dogma, runtime] = compiled.map((entry) => entry.content);
          assert.ok(dogma.includes("homefrontModuleFilename ??= path.join("), label);
          assert.ok(runtime.includes("?.unchanged(droneEntity, attributes, hotPathPerfMass)) return true;"), label);
          assert.ok(runtime.includes("?.remember(droneEntity, attributes, hotPathPerfMass());"), label);
          if (solo) assert.strictEqual(runtime.includes(marker), source === "solo", label);
          new vm.Script(Module.wrap(runtime), { filename: label });
          assert.strictEqual(globalObject[API_SYMBOL], reuse);
          assert.strictEqual(loader.droneAttributeReuseStateText(reuse), "on");
          assert.deepStrictEqual(lines, []);
        });
      }
    }
  });

  test("drone-reuse-drift: changed vendor code leaves both files untouched with one warning", () => {
    const cases = [
      [RUNTIME_REL, "  droneEntity.armorHP = Math.max(\n    0,", "  droneEntity.armorHP = Math.max(\n    1,", APPLY],
      [DOGMA_REL, "  if (!modifiers.length) return operational.attributes;",
        "  if (!modifiers.length) return { ...operational.attributes };", "resolveDroneOperationalAttributes"],
      [DOGMA_REL, "  context.operationalByTypeID.set(cacheKey, result);", "  context.operationalByTypeID.clear();",
        "buildDroneOperationalAttributes"],
      [MOTION_REL, "      droneEntity.mass = mass;", "      droneEntity.mass = mass + 1;",
        "createDroneOperationalMotionCommand"],
    ];
    for (const [rel, from, to, name] of cases) {
      const read = (file) => {
        const text = readVendor(file).replace(/\r\n/g, "\n");
        return path.resolve(file) === path.resolve(fileOf(rel)) ? text.replace(from, to) : text;
      };
      assert.notStrictEqual(read(fileOf(rel)), readVendor(fileOf(rel)).replace(/\r\n/g, "\n"), `${name} case`);
      const lines = [];
      const reuse = newReuse(lines, read);
      for (const target of [RUNTIME_REL, DOGMA_REL]) {
        const text = read(fileOf(target));
        assert.strictEqual(reuse.transform(fileOf(target), text), text, `${name}: ${target}`);
      }
      assert.deepStrictEqual(lines, [`WARN droneAttributeReuse disabled: drift (${path.basename(rel)} ${name})`]);
      assert.strictEqual(reuse.stateText(), "disabled:drift");
    }
    const lines = [];
    const reuse = newReuse(lines);
    const edited = src(RUNTIME_REL).replace(`function ${APPLY}(droneEntity, controllerEntity = null) {`,
      `function ${APPLY}(droneEntity, controllerEntity = null) { // edited`);
    assert.strictEqual(reuse.transform(fileOf(RUNTIME_REL), edited), edited, "the compiled text is checked too");
    assert.deepStrictEqual(lines, [`WARN droneAttributeReuse disabled: drift (droneRuntime.js ${APPLY})`]);
  });

  test("drone-reuse-failure: an unreadable source keeps the vendor text; a non-target file is not touched", () => {
    const lines = [];
    const broken = newReuse(lines, () => { throw new Error("EACCES"); });
    const text = src(RUNTIME_REL);
    assert.strictEqual(broken.transform("/app/mods/x/droneRuntime.js", text), text);
    assert.deepStrictEqual(lines, []);
    assert.strictEqual(broken.transform(fileOf(RUNTIME_REL), text), text);
    assert.deepStrictEqual(lines, ["WARN droneAttributeReuse disabled: error (EACCES)"]);
  });

  test("drone-reuse-switch: off = no hook; loaded too early = disabled; probe reports a missed file", () => {
    withCompile(({ globalObject }) => {
      const base = Module.prototype._compile;
      assert.strictEqual(install(globalObject, [], { droneAttributeReuse: false }), null);
      assert.strictEqual(Module.prototype._compile, base);
      assert.strictEqual(globalObject[API_SYMBOL], undefined);
      assert.strictEqual(loader.droneAttributeReuseStateText(null), "off");
      const lines = [];
      const late = loader.installDroneAttributeReuseHook(ON, {
        log: (line) => lines.push(line), cache: { [fileOf(DOGMA_REL)]: {} }, globalObject });
      assert.strictEqual(Module.prototype._compile, base, "late load installs nothing");
      assert.strictEqual(late.stateText(), "disabled:late_load");
      assert.strictEqual(lines.length, 1);
      const waiting = install(globalObject, lines);
      const state = { gameSeen: true, droneAttributeReuse: waiting };
      assert.strictEqual(waiting.stateText(), "waiting");
      assert.strictEqual(loader.checkDroneAttributeReuseDrift(state, {}), false, "not loaded yet is not drift");
      assert.strictEqual(loader.checkDroneAttributeReuseDrift(state, { [fileOf(RUNTIME_REL)]: {} }), true);
      assert.strictEqual(lines[1],
        "WARN droneAttributeReuse disabled: drift (not transformed: /services/drone/droneRuntime.js)");
      assert.strictEqual(loader.checkDroneAttributeReuseDrift(state, { [fileOf(RUNTIME_REL)]: {} }), false, "once");
    });
  });

  test("drone-reuse-config: default on, env switch, documented in README, .env.example and the manifest", () => {
    const settingsPath = path.join(os.tmpdir(), "hotPathPerf-missing-settings.json");
    assert.strictEqual(loadConfig({ env: {}, settingsPath }).droneAttributeReuse, true);
    const env = { HOTPATH_DRONE_ATTRIBUTE_REUSE: "0" };
    assert.strictEqual(loadConfig({ env, settingsPath }).droneAttributeReuse, false);
    const read = (name) => fs.readFileSync(path.join(MOD_ROOT, name), "utf8");
    const readme = read("README.md");
    for (const name of Object.values(FINGERPRINTS).flatMap((group) => Object.keys(group))) {
      assert.ok(readme.includes(`\`${name}\``) || readme.includes(`.${name}\``), name);
    }
    for (const name of ["README.md", ".env.example"]) {
      assert.ok(read(name).includes("HOTPATH_DRONE_ATTRIBUTE_REUSE"), name);
    }
    const fields = JSON.parse(read("evejs-launcher.mod.json")).settings.fields;
    const field = fields.find((f) => f.id === "droneAttributeReuse");
    assert.deepStrictEqual([field.default, field.key], [true, ["droneAttributeReuse"]]);
  });
}

module.exports = { register };
