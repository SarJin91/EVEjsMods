"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const {
  createPackFactsDrop, changedSources, DROPPED_FIELDS, FILE_FINGERPRINTS, FUNCTION_FINGERPRINTS, MARKER,
} = require("../lib/packFactsDrop");
const { loadConfig } = require("../config");

const CHILD = path.join(__dirname, "fixtures", "packFactsAuthority.js");
const MISSING = path.join(__dirname, "missing.json");
const PINNED = [...Object.keys(FILE_FINGERPRINTS), ...Object.keys(FUNCTION_FINGERPRINTS)];

const READER = `"use strict";
const path = require("path");
module.exports = { staticJsonTablePath: (name) => path.join(__dirname, "..", "..", "..", "..", "data", name, "data.json") };
`;
const PAYLOAD = `"use strict";
const fs = require("fs");
const { staticJsonTablePath } = require("../_shared/staticJsonTableReader");
function readCoreDungeonAuthorityPayload() {
  globalThis.__packFactsReads += 1;
  return JSON.parse(fs.readFileSync(staticJsonTablePath("dungeonClientContent"), "utf8"));
}
module.exports = { readCoreDungeonAuthorityPayload };
`;
const MANAGER = `"use strict";
const { readCoreDungeonAuthorityPayload } = require("../services/dungeon/dungeonAuthorityPayload");
const securityBindings = require("./securityMissionBinding");
function contentPackCompatibility() { return { validatorSha256: "v1" }; }
function applyDungeonContentPacks(base, packs) {
  const merged = { ...base.templatesByID, "pack:1": { name: "pack", copied: base.generatedPackResources } };
  return { ...base, templatesByID: merged, meta: { installedContentPacks: packs.map((p) => ({ ...p.validation })) } };
}
module.exports = { applyDungeonContentPacks, contentPackCompatibility, readCoreDungeonAuthorityPayload };
`;
const SECURITY = `"use strict";
module.exports = { markInstalledSecurityMissionBinding() {}, isInstalledSecurityMissionBinding() { return false; } };
`;
const AUTHORITY = `"use strict";
const { applyDungeonContentPacks } = require("../../contentPacks/contentPackManager");
const { readCoreDungeonAuthorityPayload } = require("./dungeonAuthorityPayload");
module.exports = { build: (packs) => applyDungeonContentPacks(readCoreDungeonAuthorityPayload(), packs) };
`;
const PACKS = [{ pack: { manifest: { id: "p" } }, validation: { id: "p", version: "1", packSha256: "a".repeat(64), payloadSha256: "b".repeat(64) } }];

function facts() {
  return Object.fromEntries(DROPPED_FIELDS.map((field, i) => [field, { fact: i + 1 }]));
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function withTree(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-packfacts-"));
  const src = path.join(root, "server", "src");
  writeFile(path.join(root, "server", "package.json"), "{\"version\":\"1.0.0\"}\n");
  writeFile(path.join(src, "services", "_shared", "staticJsonTableReader.js"), READER);
  writeFile(path.join(src, "services", "dungeon", "dungeonAuthorityPayload.js"), PAYLOAD);
  writeFile(path.join(src, "services", "dungeon", "dungeonAuthority.js"), AUTHORITY);
  writeFile(path.join(src, "contentPacks", "contentPackManager.js"), MANAGER);
  writeFile(path.join(src, "contentPacks", "securityMissionBinding.js"), SECURITY);
  writeFile(path.join(root, "data", "dungeonAuthority", "data.json"), "{}");
  writeFile(path.join(root, "data", "npcProfiles", "data.json"), "{}");
  writeFile(path.join(root, "data", "dungeonClientContent", "data.json"),
    JSON.stringify({ version: 1, templatesByID: { "client-dungeon:1": { name: "one" } }, ...facts() }));
  const previous = Module._load;
  globalThis.__packFactsReads = 0;
  try {
    return fn({ root, src });
  } finally {
    Module._load = previous;
    unload(root);
    delete globalThis.__packFactsReads;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function unload(root) {
  for (const key of Object.keys(require.cache)) if (key.startsWith(root)) delete require.cache[key];
}

function present(payload) {
  return DROPPED_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(payload, field));
}

function register({ test, src, listJs, loader, SERVER_SRC }) {
  const readReal = (file) => {
    const text = String(file).replace(/\\/g, "/");
    return fs.readFileSync(path.join(SERVER_SRC, text.slice(text.lastIndexOf("/server/src/") + 12)), "utf8");
  };
  const cacheConfig = {
    authorityCache: true, authorityCacheVerify: false, authorityCacheHashMode: "sha256",
    authorityCacheKeepFiles: 1, authorityCacheMaxMb: 64, authorityCacheTmpMaxAgeMin: 60,
  };

  function boot(tree, { dropOn = true, cacheOn = true, readSource = readReal, verify = false } = {}) {
    const previous = Module._load;
    const lines = [];
    const log = (line) => lines.push(line);
    unload(tree.root);
    globalThis.__packFactsReads = 0;
    try {
      const drop = loader.installPackFactsDropHook({ packFactsDrop: dropOn }, { log, cache: {}, readSource });
      loader.installAuthorityCacheHook({ ...cacheConfig, authorityCache: cacheOn, authorityCacheVerify: verify }, {
        log, cache: {}, clock: () => 0, dir: path.join(tree.root, "cache"), isMainThread: true, keyPartOf: () => drop && drop.cacheKeyPart(),
      });
      const authority = require(path.join(tree.src, "services", "dungeon", "dungeonAuthority.js"));
      const payload = authority.build(PACKS);
      return {
        payload, lines, drop, authority, reads: globalThis.__packFactsReads,
        outcome: (lines.map((l) => /^authorityCache (hit|miss) reason=(\S+)/.exec(l)).find(Boolean) || []).slice(1).join(":"),
      };
    } finally {
      Module._load = previous;
    }
  }

  test("pack-facts-drop: the merge still gets the facts, the result loses only the eleven fields, the base is not changed", () => {
    const drop = createPackFactsDrop({ readSource: readReal });
    const calls = [];
    const self = {};
    const base = { templatesByID: { a: { name: "a" } }, counts: { n: 1 }, ...facts() };
    const exportsValue = {
      applyDungeonContentPacks(...args) {
        calls.push([this, args, present(args[0]).length]);
        if (args[1] === "throw") throw new Error("CONTENT_PACK_INVALID");
        return args[1] === "null" ? null : args[0];
      },
    };
    assert.strictEqual(drop.cacheKeyPart(), null, "nothing in the key before the wrap");
    assert.strictEqual(drop.patchManager(exportsValue, path.join(SERVER_SRC, "contentPacks", "contentPackManager.js")), true);
    const wrapper = exportsValue.applyDungeonContentPacks;
    assert.strictEqual(typeof wrapper[MARKER], "function");
    const out = wrapper.call(self, base, "packs", 3);
    assert.strictEqual(calls[0][0], self);
    assert.deepStrictEqual(calls[0][1].slice(1), ["packs", 3]);
    assert.strictEqual(calls[0][2], 11);
    assert.deepStrictEqual(Object.keys(out), ["templatesByID", "counts"]);
    assert.strictEqual(out.templatesByID, base.templatesByID, "templates are not copied");
    assert.strictEqual(present(base).length, 11, "the base keeps its fields");
    assert.throws(() => wrapper(base, "throw"), /CONTENT_PACK_INVALID/);
    assert.strictEqual(wrapper(base, "null"), null);
    assert.deepStrictEqual(drop.cacheKeyPart(), { droppedFields: DROPPED_FIELDS });
  });

  test("pack-facts-drop-vendor: the pinned sources match this EveJS and every reader of the fields is known", () => {
    assert.deepStrictEqual(changedSources((file) => fs.readFileSync(file, "utf8"), SERVER_SRC), []);
    const readers = listJs(SERVER_SRC).map((file) => path.relative(SERVER_SRC, file).split(path.sep).join("/"))
      .filter((rel) => /generatedPack[A-Z]|\[spec\.namespace\]/.test(src(rel))).sort();
    assert.deepStrictEqual(readers, [
      "contentPacks/generatedAnomalyBinding.js", "contentPacks/generatedBoosterProductionBinding.js",
      "contentPacks/generatedCombatAnomalyBinding.js", "contentPacks/generatedDedRatedSiteBinding.js",
      "contentPacks/generatedDroneAnomalyBinding.js", "contentPacks/generatedGhostSiteBinding.js",
      "contentPacks/generatedHomefrontBinding.js", "contentPacks/generatedMiningMissionBinding.js",
      "contentPacks/generatedPirateExplorationBinding.js", "contentPacks/generatedResourceBinding.js",
      "contentPacks/generatedSecurityMissionBinding.js", "contentPacks/generatedWormholeSiteBinding.js",
      "services/dungeon/dungeonAuthorityPayload.js",
    ]);
    const produced = new Set(src("services/dungeon/dungeonAuthorityPayload.js").match(/generatedPack[A-Za-z]+/g));
    assert.deepStrictEqual([...produced].sort(), [...DROPPED_FIELDS].sort());
  });

  test("pack-facts-drop-drift: a change in any pinned source or a manager loaded too early keeps the vendor function", () => {
    const managerFile = path.join(SERVER_SRC, "contentPacks", "contentPackManager.js");
    for (const rel of PINNED) {
      const lines = [];
      const names = FUNCTION_FINGERPRINTS[rel] ? Object.keys(FUNCTION_FINGERPRINTS[rel]) : [null];
      for (const name of names) {
        const readSource = (file) => {
          const text = readReal(file);
          if (!file.replace(/\\/g, "/").endsWith(rel)) return text;
          return name ? text.replace(new RegExp(`(function ${name}\\([^]*?\\) \\{)`), "$1 void 0;") : `${text}// changed\n`;
        };
        const drop = createPackFactsDrop({ readSource, log: (l) => lines.push(l) });
        const vendor = () => facts();
        const exportsValue = { applyDungeonContentPacks: vendor };
        assert.strictEqual(drop.patchManager(exportsValue, managerFile), false, `${rel} ${name}`);
        assert.strictEqual(exportsValue.applyDungeonContentPacks, vendor);
        assert.strictEqual(drop.stateText(), "disabled:drift");
        assert.strictEqual(drop.cacheKeyPart(), null);
        assert.ok(lines.pop().includes(`changed: ${name || path.basename(rel)}`), `${rel} ${name}`);
      }
    }
    const before = Module._load;
    const late = loader.installPackFactsDropHook({ packFactsDrop: true }, { log: () => {}, cache: { [managerFile]: {} } });
    assert.strictEqual(loader.packFactsDropStateText(late), "disabled:late_wrap");
    assert.strictEqual(loader.installPackFactsDropHook({ packFactsDrop: false }, { cache: {} }), null);
    assert.strictEqual(loader.packFactsDropStateText(null), "off");
    assert.strictEqual(Module._load, before);
  });

  test("pack-facts-drop-cache: an older cache file gives one rebuild, then hits; the stored result has no facts", () => {
    withTree((tree) => {
      const old = boot(tree, { dropOn: false });
      assert.deepStrictEqual([old.outcome, present(old.payload).length], ["miss:no-manifest", 11]);
      assert.strictEqual(boot(tree, { dropOn: false }).outcome, "hit:key", old.lines.join("|"));
      const expected = { ...old.payload };
      for (const field of DROPPED_FIELDS) delete expected[field];

      const first = boot(tree);
      assert.strictEqual(first.outcome, "miss:static-key");
      assert.deepStrictEqual(first.payload, expected);
      for (let i = 0; i < 2; i += 1) {
        const next = boot(tree);
        assert.deepStrictEqual([next.outcome, next.reads], ["hit:key", 0]);
        assert.deepStrictEqual(next.payload, expected);
      }
      assert.ok(boot(tree, { verify: true }).lines.some((l) => l.startsWith("authorityCache verify match ")));
      assert.deepStrictEqual(boot(tree, { cacheOn: false }).payload, expected, "cache off");

      const drifted = boot(tree, { readSource: () => "" });
      assert.deepStrictEqual([drifted.outcome, present(drifted.payload).length], ["miss:static-key", 11], "vendor result after drift");
    });
  });

  test("pack-facts-drop-rebuild: a second build in the same process reads the facts again", () => {
    withTree((tree) => {
      boot(tree);
      const run = boot(tree);
      assert.strictEqual(run.reads, 0);
      const again = run.authority.build(PACKS);
      assert.strictEqual(globalThis.__packFactsReads, 1);
      assert.deepStrictEqual(again, run.payload);
      assert.deepStrictEqual(again.templatesByID["pack:1"].copied, { fact: 1 });
    });
  });

  test("pack-facts-drop-real: the real dungeon authority gives the same data on both builds, only without the facts", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-packfacts-real-"));
    try {
      const data = path.join(root, "gameStore", "data");
      const template = (id, extra) => ({
        templateID: `client-dungeon:${id}`, source: "client", sourceDungeonID: id, dungeonNameID: 500 + id, archetypeID: 20,
        siteFamily: "combat", siteKind: "anomaly", resolvedName: `site ${id}`, ...extra,
      });
      writeFile(path.join(data, "dungeonAuthority", "data.json"), JSON.stringify({
        version: 3, templatesByID: { "client-dungeon:1": template(1), "client-dungeon:2": template(2) }, indexes: {},
      }));
      writeFile(path.join(data, "dungeonClientContent", "data.json"), JSON.stringify({
        schema: "evejs.dungeon-client-content.v1", source: { clientBuild: 1 },
        templatesByID: { "client-dungeon:1": { sourcePriority: 5, note: "client" } }, ...facts(),
      }));
      const env = { ...process.env, EVEJS_DATA_ROOT: root, EVEJS_GAMESTORE_DATA_DIR: data, EVEJS_CONTENT_PACKS_DIR: path.join(root, "packs") };
      writeFile(path.join(data, "npcProfiles", "data.json"), "{}");
      const run = (mode, execArgs = [], extraEnv = {}) => {
        const r = childProcess.spawnSync(process.execPath, [...execArgs, CHILD, SERVER_SRC, mode],
          { env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 60000 });
        assert.strictEqual(r.status, 0, r.stderr);
        const lines = r.stdout.trim().split("\n");
        return { ...JSON.parse(lines.pop()), stdout: lines.join("\n") };
      };
      const vendor = run("off");
      const dropped = run("on");
      assert.deepStrictEqual([vendor.state, dropped.state, dropped.logs.join()], ["off", "on", "packFactsDrop: armed"]);
      assert.strictEqual(present(vendor.first.payload).length, 11);
      assert.strictEqual(vendor.first.combat.length, 2);
      assert.strictEqual(vendor.first.clientTemplate.note, "client");
      for (const field of DROPPED_FIELDS) delete vendor.first.payload[field];
      assert.deepStrictEqual(dropped.first, vendor.first);
      assert.deepStrictEqual(dropped.rebuilt, dropped.first);
      assert.deepStrictEqual(dropped.factsReadAgain, [...DROPPED_FIELDS]);
      const installed = (flag, outcome) => {
        const r = run("installed", ["--require", path.join(__dirname, "..", "loader.js")],
          { HOTPATH_NO_INSTALL: "", HOTPATH_PACK_FACTS_DROP: flag });
        assert.ok(r.stdout.includes(`authorityCache ${outcome}`), r.stdout);
        return r;
      };
      assert.strictEqual(present(installed("0", "miss reason=no-manifest").first.payload).length, 11);
      for (const outcome of ["miss reason=static-key", "hit reason=key"]) {
        const r = installed("", outcome);
        assert.deepStrictEqual([r.first, r.rebuilt], [vendor.first, vendor.first], outcome);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("pack-facts-drop-config: on by default, HOTPATH_PACK_FACTS_DROP=0 turns it off", () => {
    const read = (env) => loadConfig({ env, settingsPath: MISSING, overrideValues: {} }).packFactsDrop;
    assert.deepStrictEqual([read({}), read({ HOTPATH_PACK_FACTS_DROP: "0" }), read({ HOTPATH_PACK_FACTS_DROP: "" })], [true, false, true]);
  });
}

module.exports = { register };
