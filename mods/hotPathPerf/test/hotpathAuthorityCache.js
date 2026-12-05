"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { isDeepStrictEqual } = require("util");

const {
  buildStaticKey, createStore, writeAtomic, listSourceFiles, MARKER, MANIFEST_FILE, SOURCE_FILES, DATA_TABLES, MOON_OVERLAY_MARKER,
} = require("../lib/authorityCache");

const SPY = "__hotPathPerfAuthorityCacheSpy";
const HEX_A = "a".repeat(64);
const HEX_B = "b".repeat(64);

const SECURITY_SOURCE = `"use strict";
const { createHash } = require("crypto");
const trustedMarkers = new WeakSet();
function signature(template) {
  const { securityMissionBinding: _marker, ...content } = template;
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}
function markInstalledSecurityMissionBinding(template) {
  if (!template.securityMission) throw new Error("invalid Security mission binding");
  const marker = Object.freeze({ signature: signature(template) });
  trustedMarkers.add(marker);
  template.securityMissionBinding = marker;
}
function isInstalledSecurityMissionBinding(template) {
  const marker = template && template.securityMissionBinding;
  return Boolean(marker && trustedMarkers.has(marker) && marker.signature === signature(template));
}
module.exports = { markInstalledSecurityMissionBinding, isInstalledSecurityMissionBinding };
`;

const READER_SOURCE = `"use strict";
const path = require("path");
function staticJsonTablePath(name) { return path.join(__dirname, "..", "..", "..", "..", "data", name, "data.json"); }
module.exports = { staticJsonTablePath };
`;

const PAYLOAD_SOURCE = `"use strict";
const fs = require("fs");
const path = require("node:path");
const { staticJsonTablePath } = require(path.join(__dirname, "../_shared/staticJsonTableReader"));
function readCoreDungeonAuthorityPayload(options = {}) {
  globalThis.${SPY}.read += 1;
  const base = JSON.parse(fs.readFileSync(staticJsonTablePath("dungeonAuthority"), "utf8"));
  const client = JSON.parse(fs.readFileSync(staticJsonTablePath("dungeonClientContent"), "utf8"));
  return { ...base, templatesByID: { ...base.templatesByID, ...client.templatesByID }, meta: {} };
}
module.exports = { readCoreDungeonAuthorityPayload };
`;

const MANAGER_SOURCE = `"use strict";
const path = require("path");
const { readCoreDungeonAuthorityPayload } = require(path.join(__dirname, "../services/dungeon/dungeonAuthorityPayload"));
const securityBindings = require("./securityMissionBinding");
function contentPackCompatibility() { return { validatorSha256: "v1" }; }
function applyDungeonContentPacks(basePayload, loadedPacks) {
  globalThis.${SPY}.apply += 1;
  const payload = JSON.parse(JSON.stringify(basePayload));
  if (globalThis.${SPY}.drift) payload.drift = true;
  const applied = [];
  for (const loaded of loadedPacks || []) {
    const v = loaded.validation;
    for (const [id, template] of Object.entries(loaded.pack.templatesByID)) {
      payload.templatesByID[id] = { ...JSON.parse(JSON.stringify(template)),
        _contentPack: { id: v.id, version: v.version, packSha256: v.packSha256, payloadSha256: v.payloadSha256 } };
      if (id.startsWith("security-mission:")) securityBindings.markInstalledSecurityMissionBinding(payload.templatesByID[id]);
    }
    applied.push({ id: v.id, version: v.version, packSha256: v.packSha256, payloadSha256: v.payloadSha256 });
  }
  payload.meta = { ...payload.meta, installedContentPacks: applied };
  return payload;
}
module.exports = { applyDungeonContentPacks, contentPackCompatibility, readCoreDungeonAuthorityPayload };
`;

const AUTHORITY_SOURCE = `"use strict";
const path = require("path");
const { applyDungeonContentPacks } = require(path.join(__dirname, "../../contentPacks/contentPackManager"));
const { readCoreDungeonAuthorityPayload } = require(path.join(__dirname, "./dungeonAuthorityPayload"));
function buildCache(packs) { return applyDungeonContentPacks(readCoreDungeonAuthorityPayload(), packs); }
module.exports = { buildCache };
`;

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fakeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-authority-"));
  const src = path.join(root, "server", "src");
  writeFile(path.join(root, "server", "package.json"), "{\"version\":\"1.0.0\"}\n");
  writeFile(path.join(src, "services", "_shared", "staticJsonTableReader.js"), READER_SOURCE);
  writeFile(path.join(src, "services", "dungeon", "dungeonAuthorityPayload.js"), PAYLOAD_SOURCE);
  writeFile(path.join(src, "services", "dungeon", "dungeonAuthority.js"), AUTHORITY_SOURCE);
  writeFile(path.join(src, "contentPacks", "contentPackManager.js"), MANAGER_SOURCE);
  writeFile(path.join(src, "contentPacks", "securityMissionBinding.js"), SECURITY_SOURCE);
  writeFile(path.join(root, "data", "dungeonAuthority", "data.json"),
    JSON.stringify({ version: 1, templatesByID: { "client-dungeon:1": { name: "base", undef: null } } }));
  writeFile(path.join(root, "data", "dungeonClientContent", "data.json"),
    JSON.stringify({ templatesByID: { "client-dungeon:2": { name: "client", list: [1, 2, 3] } } }));
  writeFile(path.join(root, "data", "npcProfiles", "data.json"), JSON.stringify({ profiles: [{ profileID: "p1" }] }));
  return { root, src, dir: path.join(root, "volume", "authority-cache") };
}

function packs(version = "1.0.0") {
  return [{
    pack: {
      manifest: { id: "p.one" },
      templatesByID: {
        "p.one:site": { name: "site", siteFamily: "combat" },
        "security-mission:7": { templateID: "security-mission:7", securityMission: { missionID: 7 } },
      },
    },
    validation: { id: "p.one", version, packSha256: HEX_A, payloadSha256: HEX_B },
    filePath: "x",
  }];
}

function unload(tree) {
  for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
}

function withTree(fn) {
  const tree = fakeTree();
  const previous = Module._load;
  globalThis[SPY] = { read: 0, apply: 0, drift: false };
  try {
    return fn(tree);
  } finally {
    Module._load = previous;
    unload(tree);
    delete globalThis[SPY];
    fs.rmSync(tree.root, { recursive: true, force: true });
  }
}

function register({ test, src, loader, SERVER_SRC }) {
  const baseConfig = {
    authorityCache: true, authorityCacheVerify: false, authorityCacheHashMode: "sha256",
    authorityCacheKeepFiles: 1, authorityCacheMaxMb: 64, authorityCacheTmpMaxAgeMin: 60,
  };

  function boot(tree, packList, extra = {}) {
    const previous = Module._load;
    unload(tree);
    globalThis[SPY].read = 0;
    globalThis[SPY].apply = 0;
    const lines = [];
    try {
      const cache = loader.installAuthorityCacheHook({ ...baseConfig, ...extra },
        { log: (l) => lines.push(l), cache: {}, clock: () => 0, dir: tree.dir, isMainThread: true });
      const authority = require(path.join(tree.src, "services", "dungeon", "dungeonAuthority.js"));
      const security = require(path.join(tree.src, "contentPacks", "securityMissionBinding.js"));
      const result = authority.buildCache(packList);
      return { result, lines, security, cache, read: globalThis[SPY].read, apply: globalThis[SPY].apply };
    } finally {
      Module._load = previous;
    }
  }

  const hasLine = (lines, prefix) => lines.some((l) => l.startsWith(prefix));

  test("authority-cache-hit-miss: first boot writes, second boot skips the vendor and returns an equal payload", () => {
    withTree((tree) => {
      const first = boot(tree, packs());
      assert.ok(hasLine(first.lines, "authorityCache miss reason=no-manifest readMs=0 bytes="), first.lines.join("|"));
      assert.deepStrictEqual([first.read, first.apply], [1, 1]);
      assert.ok(fs.existsSync(path.join(tree.dir, MANIFEST_FILE)));
      assert.strictEqual(fs.readdirSync(tree.dir).filter((n) => n.endsWith(".tmp")).length, 0);
      const second = boot(tree, packs());
      assert.ok(hasLine(second.lines, "authorityCache hit reason=key readMs=0 bytes="), second.lines.join("|"));
      assert.deepStrictEqual([second.read, second.apply], [0, 0]);
      assert.ok(isDeepStrictEqual(second.result, first.result));
      assert.strictEqual(second.cache.status().outcome, "hit");
    });
  });

  test("authority-cache-key: data file, vendor source, pack receipt and mod version each give a miss", () => {
    withTree((tree) => {
      boot(tree, packs());
      writeFile(path.join(tree.root, "data", "dungeonClientContent", "data.json"),
        JSON.stringify({ templatesByID: { "client-dungeon:2": { name: "client2" } } }));
      const data = boot(tree, packs());
      assert.ok(hasLine(data.lines, "authorityCache miss reason=static-key "), data.lines.join("|"));
      assert.strictEqual(data.result.templatesByID["client-dungeon:2"].name, "client2");
      assert.ok(hasLine(boot(tree, packs()).lines, "authorityCache hit "));
      writeFile(path.join(tree.root, "data", "npcProfiles", "data.json"), JSON.stringify({ profiles: [{ profileID: "p2" }] }));
      assert.ok(hasLine(boot(tree, packs()).lines, "authorityCache miss reason=static-key "), "npcProfiles in the key");
      fs.appendFileSync(path.join(tree.src, "contentPacks", "contentPackManager.js"), "\n");
      assert.ok(hasLine(boot(tree, packs()).lines, "authorityCache miss reason=static-key "));
      const pack = boot(tree, packs("1.0.1"));
      assert.ok(hasLine(pack.lines, "authorityCache miss reason=pack-key "), pack.lines.join("|"));
      assert.strictEqual(pack.result.meta.installedContentPacks[0].version, "1.0.1");
      assert.ok(hasLine(boot(tree, packs("1.0.1")).lines, "authorityCache hit "));
      const input = { tablePathOf: (name) => path.join(tree.root, "data", name, "data.json"), hashMode: "stat",
        nodeVersion: "v24.1.0", srcRoot: tree.src, compatibility: "{}" };
      assert.notStrictEqual(buildStaticKey({ ...input, modVersion: "1" }).hash, buildStaticKey({ ...input, modVersion: "2" }).hash);
      assert.strictEqual(buildStaticKey({ ...input, modVersion: "1" }).hash, buildStaticKey({ ...input, modVersion: "1" }).hash);
    });
  });

  test("authority-cache-security: a hit re-marks security templates; verify compares and drops a mismatching file", () => {
    withTree((tree) => {
      const first = boot(tree, packs());
      const id = "security-mission:7";
      assert.strictEqual(first.security.isInstalledSecurityMissionBinding(first.result.templatesByID[id]), true);
      assert.ok(first.lines.some((l) => l.includes(" security=1")), first.lines.join("|"));
      const hit = boot(tree, packs());
      assert.strictEqual(hit.apply, 0);
      assert.strictEqual(hit.security.isInstalledSecurityMissionBinding(hit.result.templatesByID[id]), true);
      assert.strictEqual(hit.security.isInstalledSecurityMissionBinding(hit.result.templatesByID["p.one:site"]), false);
      const match = boot(tree, packs(), { authorityCacheVerify: true });
      assert.ok(match.lines.includes("authorityCache verify match readMs=0 bytes=" +
        JSON.parse(fs.readFileSync(path.join(tree.dir, MANIFEST_FILE), "utf8")).bytes), match.lines.join("|"));
      assert.ok(isDeepStrictEqual(match.result, first.result));
      globalThis[SPY].drift = true;
      const mismatch = boot(tree, packs(), { authorityCacheVerify: true });
      assert.ok(hasLine(mismatch.lines, "authorityCache verify mismatch "), mismatch.lines.join("|"));
      assert.strictEqual(mismatch.result.drift, true, "vendor result returned");
      assert.strictEqual(fs.existsSync(path.join(tree.dir, MANIFEST_FILE)), false);
    });
  });

  test("authority-cache-fallback: corrupt or truncated file and a bad manifest take the vendor path; inactive wraps never return a sentinel", () => {
    withTree((tree) => {
      const first = boot(tree, packs());
      const manifest = JSON.parse(fs.readFileSync(path.join(tree.dir, MANIFEST_FILE), "utf8"));
      const file = path.join(tree.dir, manifest.file);
      fs.writeFileSync(file, fs.readFileSync(file).subarray(0, 10));
      const truncated = boot(tree, packs());
      assert.ok(hasLine(truncated.lines, "authorityCache miss reason=truncated "), truncated.lines.join("|"));
      assert.ok(isDeepStrictEqual(truncated.result, first.result));
      fs.writeFileSync(file, Buffer.alloc(manifest.bytes, 7));
      assert.ok(hasLine(boot(tree, packs()).lines, "authorityCache miss reason=checksum "));
      assert.ok(hasLine(boot(tree, packs()).lines, "authorityCache hit "), "rewritten");
      fs.writeFileSync(path.join(tree.dir, MANIFEST_FILE), "{\"schema\":");
      assert.ok(hasLine(boot(tree, packs()).lines, "authorityCache miss reason=manifest-invalid "));
      fs.rmSync(path.join(tree.dir), { recursive: true, force: true });
      assert.ok(hasLine(boot(tree, packs()).lines, "authorityCache miss reason=no-manifest "));

      unload(tree);
      const before = Module._load;
      assert.strictEqual(loader.installAuthorityCacheHook({ ...baseConfig, authorityCache: false }, { cache: {}, dir: tree.dir }), null);
      assert.strictEqual(Module._load, before);
      const plainManager = require(path.join(tree.src, "contentPacks", "contentPackManager.js"));
      const plainPayload = require(path.join(tree.src, "services", "dungeon", "dungeonAuthorityPayload.js"));
      assert.strictEqual(plainManager.applyDungeonContentPacks[MARKER], undefined);
      assert.strictEqual(plainPayload.readCoreDungeonAuthorityPayload[MARKER], undefined);
      assert.strictEqual(plainManager.readCoreDungeonAuthorityPayload, plainPayload.readCoreDungeonAuthorityPayload);

      const lines = [];
      const late = loader.installAuthorityCacheHook(baseConfig,
        { log: (l) => lines.push(l), cache: { [path.join(tree.src, "contentPacks", "contentPackManager.js")]: {} }, dir: tree.dir });
      assert.strictEqual(late.status().disabledReason, "late_wrap");
      assert.strictEqual(loader.authorityCacheStateText(late), "disabled:late_wrap");

      unload(tree);
      try {
        const partial = loader.installAuthorityCacheHook(baseConfig, { log: () => {}, cache: {}, dir: tree.dir, isMainThread: true });
        const payloadOnly = require(path.join(tree.src, "services", "dungeon", "dungeonAuthorityPayload.js"));
        assert.strictEqual(typeof payloadOnly.readCoreDungeonAuthorityPayload[MARKER], "function");
        assert.strictEqual(partial.status().applyWrapped, false);
        assert.ok(isObject(payloadOnly.readCoreDungeonAuthorityPayload().templatesByID), "vendor payload, no sentinel");
      } finally {
        Module._load = before;
      }

      unload(tree);
      const moonLines = [];
      try {
        loader.installAuthorityCacheHook(baseConfig, { log: (l) => moonLines.push(l), cache: {}, dir: tree.dir, isMainThread: true });
        const manager = require(path.join(tree.src, "contentPacks", "contentPackManager.js"));
        const payload = require(path.join(tree.src, "services", "dungeon", "dungeonAuthorityPayload.js"));
        const inner = manager.applyDungeonContentPacks;
        manager.applyDungeonContentPacks = function unknownWrapper(base, list) { return inner(base, list); };
        assert.ok(isObject(payload.readCoreDungeonAuthorityPayload().templatesByID), "unknown outer wrapper gets no sentinel");
        assert.ok(hasLine(moonLines, "authorityCache: armed "), moonLines.join("|"));
      } finally {
        Module._load = before;
      }
    });
  });

  test("authority-cache-tmp: a failed write removes its temp file; temp files of this pid, dead pids or old age are swept", () => {
    withTree((tree) => {
      fs.mkdirSync(tree.dir, { recursive: true });
      const blocked = path.join(tree.dir, "authority-0000000000000000.v8");
      fs.mkdirSync(blocked);
      assert.throws(() => writeAtomic(blocked, Buffer.from("x")));
      assert.strictEqual(fs.existsSync(`${blocked}.${process.pid}.tmp`), false);
      fs.rmdirSync(blocked);
      const nowMs = Date.now();
      const live = process.ppid;
      const names = {
        own: `authority-cache.json.${process.pid}.tmp`, dead: "authority-1111111111111111.v8.424242.tmp",
        live: `authority-cache.json.${live}.tmp`, old: `authority-2222222222222222.v8.${live}.tmp`, foreign: `other.${live}.tmp`,
      };
      for (const name of Object.values(names)) writeFile(path.join(tree.dir, name), "t");
      const oldSec = (nowMs - 2 * 3600000) / 1000;
      fs.utimesSync(path.join(tree.dir, names.old), oldSec, oldSec);
      const store = createStore(tree.dir, { tmpMaxAgeMs: 3600000, now: () => nowMs, pidAlive: (pid) => pid === live });
      assert.strictEqual(store.sweep(), 3);
      assert.deepStrictEqual(fs.readdirSync(tree.dir).sort(), [names.live, names.foreign].sort());
      writeFile(path.join(tree.dir, names.own), "t");
      const lines = boot(tree, packs()).lines;
      assert.ok(lines.includes("authorityCache removed 1 orphan tmp file(s)"), lines.join("|"));
      assert.ok(fs.existsSync(path.join(tree.dir, names.live)) && fs.existsSync(path.join(tree.dir, names.foreign)));
      assert.ok(fs.existsSync(path.join(tree.dir, MANIFEST_FILE)));
    });
  });

  test("authority-cache-vendor-tables: every static table and json file the apply step reads is in the key", () => {
    const reader = src("services/_shared/staticJsonTableReader.js");
    const readerFns = /module\.exports = \{([^}]*)\}/.exec(reader)[1].split(",").map((s) => s.trim()).filter(Boolean);
    assert.ok(readerFns.includes("requireStaticJsonTable") && readerFns.includes("readStaticJsonTable"), readerFns.join(","));
    const callRe = new RegExp(`\\b(?:${readerFns.join("|")})\\(\\s*([^,)]*)`, "g");
    const hashed = listSourceFiles(SERVER_SRC);
    const tables = new Set();
    const dynamic = [];
    for (const rel of hashed.filter((r) => r.startsWith("contentPacks/") && r.endsWith(".js"))) {
      for (const m of src(rel).matchAll(callRe)) {
        const literal = /^["']([A-Za-z0-9_]+)["']$/.exec(m[1].trim());
        if (literal) tables.add(literal[1]);
        else dynamic.push(`${rel}:${m[0]}`);
      }
    }
    for (const m of src("services/dungeon/dungeonAuthorityPayload.js").matchAll(/readRequiredTable\(\s*"([A-Za-z0-9_]+)"/g)) tables.add(m[1]);
    assert.deepStrictEqual(dynamic, [], "static table read with a computed name");
    assert.ok(tables.has("npcProfiles"), [...tables].join(","));
    for (const table of tables) assert.ok(DATA_TABLES.includes(table), `static table ${table} is read by the apply step but not in DATA_TABLES`);

    const toRel = (file) => path.relative(SERVER_SRC, file).split(path.sep).join("/");
    const jsonRe = /require\((?:path\.join\(__dirname,\s*)?["']([^"']+\.json)["']\)?\)/g;
    for (const rel of hashed.filter((r) => r.endsWith(".js"))) {
      for (const m of src(rel).matchAll(jsonRe)) {
        const target = toRel(path.resolve(SERVER_SRC, path.dirname(rel), m[1]));
        assert.ok(hashed.includes(target), `${rel} reads ${target}, which is not hashed`);
      }
    }
    const payload = src("services/dungeon/dungeonAuthorityPayload.js");
    for (const m of payload.matchAll(/require\(["'](\.\.?\/[^"']+)["']\)/g)) {
      const target = toRel(path.resolve(SERVER_SRC, "services/dungeon", m[1]));
      assert.ok(hashed.includes(`${target}.js`) || hashed.includes(target), `dungeonAuthorityPayload requires ${target}, which is not hashed`);
    }
  });

  test("authority-cache-vendor-facts: call shape, receipt fields, module state and moon wrapper", () => {
    const authority = src("services/dungeon/dungeonAuthority.js").replace(/\r\n/g, "\n");
    assert.ok(authority.includes("const {\n  applyDungeonContentPacks,\n  initializeContentPacks,\n} = " +
      "require(path.join(__dirname, \"../../contentPacks/contentPackManager\"));"));
    assert.ok(authority.includes("const {\n  mergeClientContentPayload,\n  readCoreDungeonAuthorityPayload,\n} = " +
      "require(path.join(__dirname, \"./dungeonAuthorityPayload\"));"));
    assert.ok(authority.includes("applyDungeonContentPacks(\n          readCoreDungeonAuthorityPayload(),\n          initializeContentPacks(),\n        ),"));
    const manager = src("contentPacks/contentPackManager.js").replace(/\r\n/g, "\n");
    const readCalls = manager.match(/readCoreDungeonAuthorityPayload\([^)]*\)/g);
    assert.deepStrictEqual(readCalls, ["readCoreDungeonAuthorityPayload(options)", "readCoreDungeonAuthorityPayload(options)"]);
    assert.ok(src("contentPacks/generatedResourceBinding.js").includes(".readCoreDungeonAuthorityPayload(options);"));
    const receipt = "id: validation.id,\n          version: validation.version,\n          packSha256: validation.packSha256,\n" +
      "          payloadSha256: validation.payloadSha256,";
    assert.ok(manager.includes(`_contentPack: {\n          ${receipt}\n        },`), "_contentPack fields");
    assert.ok(manager.includes(`applied.push({\n      ${receipt.replace(/\n {10}/g, "\n      ")}\n    });`), "applied fields");
    assert.ok(manager.includes("installedContentPacks: applied,"));
    assert.ok(manager.includes("const loaded = { pack, validation, filePath: resolvedPath, bytes: raw.length };"));
    assert.ok(manager.includes("securityBindings.markInstalledSecurityMissionBinding(payload.templatesByID[templateID]);"));
    const state = [];
    for (const name of fs.readdirSync(path.join(SERVER_SRC, "contentPacks")).filter((n) => n.endsWith(".js")).sort()) {
      const text = src(`contentPacks/${name}`);
      for (const m of text.matchAll(/^(?:let|var) ([A-Za-z_$][\w$]*)|^const ([A-Za-z_$][\w$]*) = new (?:Map|Set|WeakMap|WeakSet)\b/gm)) {
        state.push(`${name}:${m[1] || m[2]}`);
      }
    }
    assert.deepStrictEqual(state.sort(), [
      "contentPackManager.js:FORBIDDEN_OBJECT_KEYS", "contentPackManager.js:runtimeContentPackSnapshot",
      "contentPackManager.js:validationReceiptsByKey", "contentPackManager.js:validatorSha256",
      "generatedSecurityMissionBinding.js:CAPTURED_SCENES", "securityMissionBinding.js:knownRequirements",
      "securityMissionBinding.js:trustedMarkers",
    ]);
    const memoLines = manager.split("\n").filter((l) => l.includes("validationReceiptsByKey"));
    assert.deepStrictEqual(memoLines.map((l) => l.trim()), [
      "const validationReceiptsByKey = new Map();", "if (validationReceiptsByKey.has(key)) {",
      "return validationReceiptsByKey.get(key);", "validationReceiptsByKey.set(key, receipts);", "validationReceiptsByKey.clear();",
    ]);
    const sec = src("contentPacks/securityMissionBinding.js").replace(/\r\n/g, "\n");
    assert.ok(sec.includes("const { securityMissionBinding: _marker, ...content } = template;"));
    assert.ok(sec.includes("  trustedMarkers.add(marker);\n  template.securityMissionBinding = marker;\n}"));
    const reader = src("services/_shared/staticJsonTableReader.js");
    assert.ok(reader.includes("return path.join(dataDir, normalizedTableName, \"data.json\");") && /\n {2}staticJsonTablePath,\r?\n/.test(reader));
    const payload = src("services/dungeon/dungeonAuthorityPayload.js");
    assert.ok(payload.includes("readStaticJsonTable(tableName, { dataDir: options.dataDir })"));
    assert.ok(payload.includes("readRequiredTable(\"dungeonClientContent\", options)") && payload.includes("readRequiredTable(\"dungeonAuthority\", options)"));
    for (const lazy of ["dungeon/fracturedLegacyRuntime", "agent/bloodStainedStars", "incursion/incursionAdmission", "incursion/incursionSiteAdmission"]) {
      assert.ok(manager.includes(`require("../services/${lazy}")`), lazy);
      assert.ok(SOURCE_FILES.includes(`services/${lazy}.js`), lazy);
    }
    for (const rel of SOURCE_FILES) assert.ok(fs.existsSync(path.join(SERVER_SRC, rel)), rel);
    const moon = fs.readFileSync(path.join(SERVER_SRC, "..", "..", "mods", "moonOreAnomalies", "lib", "contentOverlay.js"), "utf8");
    assert.ok(moon.includes("function applyDungeonContentPacksWithMoon(basePayload, loadedPacks) {"));
    assert.ok(moon.includes("const payload = original.call(this, basePayload, loadedPacks);"));
    assert.ok(moon.includes(`const OVERLAY_MARKER = Symbol.for("${MOON_OVERLAY_MARKER.description}");`));
    const entry = fs.readFileSync(path.join(SERVER_SRC, "..", "..", "docker", "entrypoint.sh"), "utf8");
    const hot = entry.indexOf("--require /app/mods/hotPathPerf/loader.js");
    assert.ok(hot > 0 && hot < entry.indexOf("--require /app/mods/moonOreAnomalies/loader.js"), "hotPathPerf before moonOreAnomalies");
  });
}

function isObject(value) {
  return Boolean(value) && typeof value === "object";
}

module.exports = { register };
