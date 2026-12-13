"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const { loadConfig } = require("../config");

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-require-memo-"));
  const careerDir = path.join(root, "server", "src", "services", "career");
  fs.mkdirSync(careerDir, { recursive: true });
  fs.writeFileSync(path.join(careerDir, "careerProgress.js"), "\"use strict\";\nmodule.exports = {};\n");
  return { root, careerDir };
}

function makeParent(careerDir) {
  const file = path.join(careerDir, "careerProgress.js");
  const parent = new Module(file, null);
  parent.filename = file;
  parent.paths = Module._nodeModulePaths(careerDir);
  parent.loaded = true;
  return parent;
}

function writeAbyssal(careerDir, names) {
  const file = path.join(careerDir, "careerAbyssalSources.js");
  const body = names.map((name) => `function ${name}() { return "${name}"; }`).join("\n");
  fs.writeFileSync(file, `"use strict";\n${body}\nmodule.exports = { ${names.join(", ")} };\n`);
  return file;
}

function forget(root) {
  for (const file of Object.keys(require.cache)) {
    if (file.startsWith(root)) delete require.cache[file];
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

function countStatus(feature) {
  const counter = { calls: 0 };
  const original = feature.status;
  feature.status = function countedStatus() {
    counter.calls += 1;
    return original.apply(this, arguments);
  };
  return counter;
}

function register(ctx) {
  const { test, config, loader, createRecorder } = ctx;
  const careerConfig = loadConfig({ env: { HOTPATH_CAREER_ABYSSAL_READ: "1" },
    settingsPath: path.join(__dirname, "missing.json") });

  test("require-memo-non-target: 10k repeated requires of a non-target never resolve", () => {
    const { root, careerDir } = makeRoot();
    fs.writeFileSync(path.join(careerDir, "runtime.js"), "\"use strict\";\nmodule.exports = { plain: true };\n");
    const savedLoad = Module._load;
    const savedResolve = Module._resolveFilename;
    try {
      const state = loader.createState(config, createRecorder(config, () => {}));
      loader.installHook(state);
      const parent = makeParent(careerDir);
      const first = parent.require("./runtime");
      let calls = 0;
      Module._resolveFilename = function countedResolve() {
        calls += 1;
        return savedResolve.apply(this, arguments);
      };
      for (let i = 0; i < 10000; i += 1) assert.strictEqual(parent.require("./runtime"), first);
      assert.strictEqual(calls, 0);
    } finally {
      Module._load = savedLoad;
      Module._resolveFilename = savedResolve;
      forget(root);
    }
  });

  test("require-memo-settled-target: a settled target skips the symbol scan and patching until its exports change", () => {
    const { root, careerDir } = makeRoot();
    const file = writeAbyssal(careerDir, ["reconcile", "reconcileRun"]);
    const savedLoad = Module._load;
    try {
      const state = loader.createState(careerConfig, createRecorder(careerConfig, () => {}));
      loader.installHook(state);
      const parent = makeParent(careerDir);
      const first = parent.require("./careerAbyssalSources");
      assert.ok(loader.targetComplete(state, "careerAbyssal"));
      assert.strictEqual(state.settledExports.get("careerAbyssal"), first);
      const wrapped = first.reconcile;
      assert.ok(wrapped.__hotPathPerfCareer, "reconcile wrapped on first load");
      const status = countStatus(state.career);
      state.careerModuleSeen = false;
      for (let i = 0; i < 100; i += 1) assert.strictEqual(parent.require("./careerAbyssalSources"), first);
      assert.strictEqual(status.calls, 0, "no symbol scan");
      assert.strictEqual(state.careerModuleSeen, false, "no patchTarget");
      assert.strictEqual(first.reconcile, wrapped);

      delete require.cache[file];
      const second = parent.require("./careerAbyssalSources");
      assert.notStrictEqual(second, first);
      assert.ok(status.calls > 0, "new exports identity takes the full path");
      assert.strictEqual(state.careerModuleSeen, true);
    } finally {
      Module._load = savedLoad;
      forget(root);
    }
  });

  test("require-memo-incomplete-target: a target with a missing symbol keeps the full path", () => {
    const { root, careerDir } = makeRoot();
    writeAbyssal(careerDir, ["reconcile"]);
    const savedLoad = Module._load;
    try {
      const state = loader.createState(careerConfig, createRecorder(careerConfig, () => {}));
      loader.installHook(state);
      const parent = makeParent(careerDir);
      const first = parent.require("./careerAbyssalSources");
      assert.strictEqual(loader.targetComplete(state, "careerAbyssal"), false);
      assert.strictEqual(state.settledExports.has("careerAbyssal"), false);
      const status = countStatus(state.career);
      state.careerModuleSeen = false;
      assert.strictEqual(parent.require("./careerAbyssalSources"), first);
      assert.ok(status.calls > 0);
      assert.strictEqual(state.careerModuleSeen, true);
    } finally {
      Module._load = savedLoad;
      forget(root);
    }
  });

  const CAREER = "./careerAbyssalSources";
  const SCOPE = "careerAbyssalSources.reconcile#scope";

  function writeRuntime(careerDir) {
    fs.writeFileSync(path.join(careerDir, "runtime.js"), "\"use strict\";\nmodule.exports = { plain: true };\n");
  }

  function patchAllBut(state, key) {
    const open = key ? state.symbolsByTarget.get(key) : [];
    for (const symbol of state.expected) if (!open.includes(symbol)) state.patched.add(symbol);
  }

  function virtualModule(name, exportsOf, filenameOf) {
    const load = Module._load;
    const resolve = Module._resolveFilename;
    Module._load = function virtualLoad(request) {
      return request === name ? exportsOf() : load.apply(this, arguments);
    };
    Module._resolveFilename = function virtualResolve(request) {
      return request === name ? filenameOf() : resolve.apply(this, arguments);
    };
  }

  function withHook(fn) {
    const { root, careerDir } = makeRoot();
    const savedLoad = Module._load;
    const savedResolve = Module._resolveFilename;
    try {
      const state = loader.createState(careerConfig, createRecorder(careerConfig, () => {}));
      fn({ state, careerDir, parent: makeParent(careerDir), savedResolve });
    } finally {
      Module._load = savedLoad;
      Module._resolveFilename = savedResolve;
      forget(root);
    }
  }

  test("require-memo-all-patched: with everything patched a repeated require scans no symbols and resolves nothing", () => {
    withHook(({ state, careerDir, parent, savedResolve }) => {
      loader.installHook(state);
      writeAbyssal(careerDir, ["reconcile", "reconcileRun"]);
      writeRuntime(careerDir);
      patchAllBut(state, "careerAbyssal");
      state.career.disable("test", "its symbols no longer count as missing");
      assert.ok(state.patched.size < state.expected.size);
      assert.deepStrictEqual(loader.missingSymbols(state), []);
      const requests = ["node:path", "./runtime", CAREER, "./careerProgress"];
      const first = requests.map((request) => parent.require(request));
      const status = countStatus(state.career);
      let resolves = 0;
      Module._resolveFilename = function countedResolve() {
        resolves += 1;
        return savedResolve.apply(this, arguments);
      };
      for (let i = 0; i < 200; i += 1) {
        requests.forEach((request, at) => assert.strictEqual(parent.require(request), first[at]));
      }
      assert.strictEqual(status.calls, 0, "no symbol scan");
      assert.strictEqual(resolves, 0, "no resolve");
    });
  });

  test("require-memo-disabled-feature: a target whose open symbols belong to a disabled feature settles", () => {
    withHook(({ state, careerDir, parent }) => {
      loader.installHook(state);
      writeAbyssal(careerDir, ["reconcile"]);
      state.career.disable("test", "off");
      parent.require(CAREER);
      assert.ok(loader.missingSymbols(state).length > 0, "other targets are still open");
      const status = countStatus(state.career);
      for (let i = 0; i < 50; i += 1) parent.require(CAREER);
      assert.strictEqual(status.calls, 0);
    });
  });

  test("require-memo-late-target: a target that loads after other requests were remembered is patched", () => {
    withHook(({ state, careerDir, parent }) => {
      const request = "virtual/careerAbyssalSources";
      const raw = { reconcile() { return 1; }, reconcileRun() { return 2; } };
      virtualModule(request, () => raw, () => path.join(careerDir, "careerAbyssalSources.js"));
      loader.installHook(state);
      writeRuntime(careerDir);
      patchAllBut(state, "careerAbyssal");
      for (let i = 0; i < 3; i += 1) {
        parent.require("./runtime");
        parent.require("node:path");
      }
      const late = Module._load(request, parent, false);
      assert.ok(late.reconcile.__hotPathPerfCareer && late.reconcileRun.__hotPathPerfCareer);
      assert.deepStrictEqual(loader.missingSymbols(state), []);
    });
  });

  test("require-memo-replaced-target: new exports of a patched target are patched again with everything patched", () => {
    withHook(({ state, careerDir, parent }) => {
      loader.installHook(state);
      const file = writeAbyssal(careerDir, ["reconcile", "reconcileRun"]);
      patchAllBut(state, "careerAbyssal");
      const first = parent.require(CAREER);
      assert.deepStrictEqual(loader.missingSymbols(state), []);

      delete require.cache[file];
      const second = parent.require(CAREER);
      assert.notStrictEqual(second, first);
      assert.ok(second.reconcile.__hotPathPerfCareer && second.reconcileRun.__hotPathPerfCareer, "replacement patched");
      assert.strictEqual(second.reconcile(), "reconcile");
      assert.deepStrictEqual(loader.missingSymbols(state), []);

      const { reconcile } = second;
      require.cache[file].exports = { ...second };
      const copy = parent.require(CAREER);
      assert.notStrictEqual(copy, second);
      assert.strictEqual(copy.reconcile, reconcile, "a function that is already wrapped stays as it is");
    });
  });

  test("require-memo-replaced-merge: a copied exports object keeps a fix that refuses a second wrap", () => {
    const request = "../dungeon/dungeonRuntime";
    const names = ["mergeSpawnState", "getInstance"];
    const rockConfig = loadConfig({ env: { HOTPATH_PRESET: "none", HOTPATH_ROCK_REMAINDER_COALESCE: "1" },
      settingsPath: path.join(__dirname, "missing.json") });
    withHook(({ parent }) => {
      const state = loader.createState(rockConfig, createRecorder(rockConfig, () => {}));
      const file = path.join(path.dirname(parent.filename), "..", "dungeon", "dungeonRuntime.js");
      const original = Object.fromEntries(names.map((name) => [name, { [name]() { return name; } }[name]]));
      let current = original;
      virtualModule(request, () => current, () => path.resolve(file));
      loader.installHook(state);
      Module._load(request, parent, false);
      assert.ok(original.mergeSpawnState.__hotPathPerfRock);
      const wrapped = original.mergeSpawnState;
      current = { ...original };
      Module._load(request, parent, false);
      assert.strictEqual(current.mergeSpawnState, wrapped);
      assert.strictEqual(state.rock.status().disabledReason, null);
    });
  });

  test("require-memo-unresolvable: a request that failed to resolve is resolved again and then patched", () => {
    withHook(({ state, careerDir, parent }) => {
      const request = "virtual/careerAbyssalSources";
      const raw = { reconcile() { return 1; }, reconcileRun() { return 2; } };
      let resolvable = false;
      virtualModule(request, () => raw, () => {
        if (!resolvable) throw new Error("not found");
        return path.join(careerDir, "careerAbyssalSources.js");
      });
      loader.installHook(state);
      patchAllBut(state, "careerAbyssal");
      for (let i = 0; i < 2; i += 1) assert.strictEqual(Module._load(request, parent, false), raw);
      assert.ok(!state.patched.has(SCOPE));
      resolvable = true;
      Module._load(request, parent, false);
      assert.ok(state.patched.has(SCOPE));
    });
  });

  test("require-memo-side-effects: remembered requests still mark the game and start the stall watch", () => {
    withHook(({ state, careerDir, parent }) => {
      loader.installHook(state);
      patchAllBut(state, null);
      for (let i = 0; i < 2; i += 1) parent.require("node:path");
      assert.strictEqual(state.gameSeen, false);
      let decisions = 0;
      state.stallWatchPending = true;
      state.stallWatchLib = { shouldStart() { decisions += 1; return { start: false, reason: "no_role" }; } };
      parent.require("node:path");
      assert.strictEqual(decisions, 1);
      parent.filename = path.resolve(careerDir, "..", "..", "space", "runtime", "tick.js");
      parent.require("node:path");
      assert.strictEqual(state.gameSeen, true);
      assert.strictEqual(decisions, 2);
    });
  });
}

module.exports = { register };
