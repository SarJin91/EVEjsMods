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
}

module.exports = { register };
