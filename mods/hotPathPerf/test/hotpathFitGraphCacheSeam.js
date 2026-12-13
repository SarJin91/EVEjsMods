"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const { censusFitGraphSource, KEY_OPTIONS, CONTEXT_FIELDS } = require("../lib/fitGraphCache");
const { loadConfig } = require("../config");
const { PRESETS } = require("../lib/presetTable");

const ON = Object.freeze({
  fitGraphCache: true, fitGraphCacheDryRun: false, fitGraphCacheVerify: false,
  fitGraphCacheVerifySample: 1, fitGraphCacheMaxEntries: 256, fitGraphCachePerHost: 48,
});

const FAKE_GRAPH = [
  "\"use strict\";",
  "function createDogmaGraph(staticData) {",
  "  const items = new Map();",
  "  return { addItem, addLiteralModifier, startEffects, setItemState, getValue, getValueWith, getAttributes, hasModifiers, explain, items };",
  "}",
  "module.exports = { createDogmaGraph };",
  "",
].join("\n");

const FAKE_FITTING = [
  "\"use strict\";",
  "const isShipFittingFlag = (flagID) => Number(flagID) >= 11 && Number(flagID) <= 34;",
  "const isFittedModuleItem = (item) => Boolean(item) && isShipFittingFlag(item.flagID) && Number(item.categoryID) !== 8;",
  "const isEffectivelyOnlineModule = (item) => isFittedModuleItem(item) && !(item.moduleState && item.moduleState.online === false);",
  "module.exports = { isShipFittingFlag, isFittedModuleItem, isEffectivelyOnlineModule };",
  "",
].join("\n");

const FAKE_CONSUMER = [
  "\"use strict\";",
  "const path = require(\"path\");",
  "const { buildFitGraphFromContext } = require(path.join(__dirname, \"../../services/dogma/evaluator/fitGraph\"));",
  "module.exports = { buildFitGraphFromContext };",
  "",
].join("\n");

function fakeFitGraph(extraOption) {
  const optionReads = [...KEY_OPTIONS, ...(extraOption ? [extraOption] : [])].map((name) => `options.${name}`).join(", ");
  const contextReads = CONTEXT_FIELDS.map((name) => `context.${name}`).join(", ");
  return [
    "\"use strict\";",
    "const counter = { builds: 0 };",
    "function buildFitGraphFromContext(context, options = {}) {",
    `  void [${optionReads}];`,
    `  void [${contextReads}];`,
    "  counter.builds += 1;",
    "  const items = new Map([[context.shipID, { itemID: context.shipID, kind: \"ship\", state: \"online\" }]]);",
    "  const graph = { setItemState() {}, getValue: () => counter.builds, getValueWith: () => 0, getAttributes: () => ({}),",
    "    hasModifiers: () => false, explain: () => [], items };",
    "  return { graph, context, characterItemID: \"character\" };",
    "}",
    "module.exports = { buildFitGraphFromContext, counter };",
    "",
  ].join("\n");
}

function fakeTree(fitGraphText) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-fitgraph-"));
  const src = path.join(root, "server", "src");
  const files = {
    "services/dogma/evaluator/fitGraph.js": fitGraphText,
    "services/dogma/evaluator/graph.js": FAKE_GRAPH,
    "services/fitting/liveFittingState.js": FAKE_FITTING,
    "space/modules/liveModuleAttributes.js": FAKE_CONSUMER,
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), text);
  }
  return { root, fitGraph: path.join(src, "services/dogma/evaluator/fitGraph.js"), consumer: path.join(src, "space/modules/liveModuleAttributes.js") };
}

function dropTree(tree) {
  for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
  fs.rmSync(tree.root, { recursive: true, force: true });
}

function fitContext() {
  return {
    charID: 0, shipID: 9001, shipTypeID: 587, isStructureHost: false, baseAttributeOverrides: {},
    dogmaFittedItems: [{ itemID: 11, typeID: 3170, flagID: 27, categoryID: 7 }], hiddenModifierItems: [], skillMap: new Map(),
  };
}

function register({ test, loader, SERVER_SRC }) {
  test("FGS1 vendor facts: census of fitGraph.js and graph.js matches, one export, destructuring consumer, setItemState is the only outside mutator", () => {
    const read = (rel) => fs.readFileSync(path.join(SERVER_SRC, rel), "utf8");
    const fitGraphText = read("services/dogma/evaluator/fitGraph.js");
    assert.deepStrictEqual(censusFitGraphSource({ fitGraphText, graphText: read("services/dogma/evaluator/graph.js") }),
      { ok: true, problems: [] });
    assert.match(fitGraphText, /^module\.exports = \{[^}]*\bbuildFitGraphFromContext\b[^}]*\};?$/m);
    assert.match(read("space/modules/liveModuleAttributes.js"),
      /^const \{ buildFitGraphFromContext\b[^}]*\} = require\(path\.join\(__dirname, "\.\.\/\.\.\/services\/dogma\/evaluator\/fitGraph"\)\);$/m);
    for (const rel of ["space/combat/weaponDogma.js", "space/modules/liveModuleAttributes.js"]) {
      const text = read(rel);
      assert.strictEqual((text.match(/\.setItemState\(/g) || []).length, 1, rel);
      assert.strictEqual((text.match(/\.addLiteralModifier\(|\.addItem\(|\.startEffects\(/g) || []).length, 0, rel);
    }
    const fittingExports = read("services/fitting/liveFittingState.js");
    for (const name of ["isEffectivelyOnlineModule", "isShipFittingFlag", "isFittedModuleItem"]) {
      assert.match(fittingExports, new RegExp(`^  ${name},$`, "m"), name);
    }
  });

  test("FGS2 hook: the first load of fitGraph.js swaps the export, a destructuring consumer gets the cache, fitting is required lazily", () => {
    const previousLoad = Module._load;
    const tree = fakeTree(fakeFitGraph());
    try {
      const lines = [];
      const install = loader.installFitGraphCacheHook(ON, { log: (line) => lines.push(line), cache: {} });
      assert.strictEqual(loader.fitGraphCacheStateText(install), "waiting");
      assert.deepStrictEqual(install.drainStatsLines(), ["fitGraphCache: state=waiting"]);
      const consumer = require(tree.consumer);
      const store = require(tree.fitGraph);
      assert.strictEqual(loader.fitGraphCacheStateText(install), "armed");
      assert.strictEqual(consumer.buildFitGraphFromContext, store.buildFitGraphFromContext);
      assert.strictEqual(consumer.buildFitGraphFromContext.name, "fitGraphCacheWrapped");
      assert.deepStrictEqual(lines, ["fitGraphCache: armed maxEntries=256 perHost=48"]);
      const fittingFile = path.join(path.dirname(tree.fitGraph), "..", "..", "fitting", "liveFittingState.js");
      assert.strictEqual(require.cache[fittingFile], undefined, "fitting is not required before the first call");
      consumer.buildFitGraphFromContext(fitContext(), { moduleStates: new Map() });
      consumer.buildFitGraphFromContext(fitContext(), { moduleStates: new Map() });
      assert.strictEqual(store.counter.builds, 1);
      assert.match(install.drainStatsLines()[0], /^fitGraphCache: state=armed hits=1 builds=1 hitRate=50\.0% entries=1 /);
    } finally {
      Module._load = previousLoad;
      dropTree(tree);
    }
  });

  test("FGS3 late_wrap: fitGraph.js or liveModuleAttributes.js already loaded leaves the vendor export and no hook", () => {
    const previousLoad = Module._load;
    for (const rel of ["services/dogma/evaluator/fitGraph.js", "space/modules/liveModuleAttributes.js"]) {
      const lines = [];
      const install = loader.installFitGraphCacheHook(ON,
        { log: (line) => lines.push(line), cache: { [path.join("/app", "server", "src", rel)]: { loaded: true } } });
      assert.strictEqual(Module._load, previousLoad, rel);
      assert.strictEqual(loader.fitGraphCacheStateText(install), "disabled:late_wrap", rel);
      assert.deepStrictEqual(lines, [`fitGraphCache: disabled reason=late_wrap detail=already loaded: /${rel}`], rel);
    }
  });

  test("FGS4 negative: flag off installs nothing; a new builder option is drift with the vendor export; config defaults and ranges", () => {
    const previousLoad = Module._load;
    assert.strictEqual(loader.installFitGraphCacheHook({ ...ON, fitGraphCache: false }, { cache: {} }), null);
    assert.strictEqual(Module._load, previousLoad);
    assert.strictEqual(loader.fitGraphCacheStateText(null), "off");

    const tree = fakeTree(fakeFitGraph("brandNewOption"));
    try {
      const lines = [];
      const install = loader.installFitGraphCacheHook(ON, { log: (line) => lines.push(line), cache: {} });
      const store = require(tree.fitGraph);
      assert.strictEqual(store.buildFitGraphFromContext.name, "buildFitGraphFromContext");
      assert.strictEqual(loader.fitGraphCacheStateText(install), "disabled:drift");
      assert.deepStrictEqual(lines, ["fitGraphCache: disabled reason=drift detail=options added: brandNewOption"]);
      assert.match(install.drainStatsLines()[0], /^fitGraphCache: state=disabled:drift /);
    } finally {
      Module._load = previousLoad;
      dropTree(tree);
    }

    const warnings = [];
    const base = { HOTPATH_PRESET: "none" };
    const defaults = loadConfig({ env: base, overrideValues: {}, warn: (line) => warnings.push(line) });
    assert.deepStrictEqual([defaults.fitGraphCache, defaults.fitGraphCacheDryRun, defaults.fitGraphCacheVerify,
      defaults.fitGraphCacheVerifySample, defaults.fitGraphCacheMaxEntries, defaults.fitGraphCachePerHost], [false, false, false, 1, 256, 48]);
    const env = loadConfig({ env: { ...base, HOTPATH_FIT_GRAPH_CACHE: "1", HOTPATH_FIT_GRAPH_CACHE_DRY_RUN: "1",
      HOTPATH_FIT_GRAPH_CACHE_VERIFY: "1", HOTPATH_FIT_GRAPH_CACHE_VERIFY_SAMPLE: "5000", HOTPATH_FIT_GRAPH_CACHE_MAX: "8",
      HOTPATH_FIT_GRAPH_CACHE_PER_HOST: "100" }, overrideValues: {}, warn: (line) => warnings.push(line) });
    assert.deepStrictEqual([env.fitGraphCache, env.fitGraphCacheDryRun, env.fitGraphCacheVerify,
      env.fitGraphCacheVerifySample, env.fitGraphCacheMaxEntries, env.fitGraphCachePerHost], [true, true, true, 1000, 16, 100]);
    assert.ok(warnings.includes("WARN fitGraphCacheMaxEntries=8 clamped to 16 (16..4096)"));
    assert.ok(!Object.keys(PRESETS.recommended).some((key) => key.startsWith("fitGraphCache")));
  });
}

module.exports = { register };
