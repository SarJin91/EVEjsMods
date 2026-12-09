"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { isDeepStrictEqual } = require("util");

const {
  createSovStoreSingleCopy, mergeSingleCopy, FUNCTIONS, FINGERPRINTS, PATCHED_EXPORTS, MARKER,
} = require("../lib/sovStoreSingleCopy");
const { fingerprintFunctions } = require("../lib/blueprintOwnerRead");

const SOV_STORE_REL = "services/sovereignty/sovStore.js";
const TABLE = "sovereignty";
const ON = Object.freeze({ sovStoreSingleCopy: true });
const KNOWN_CONSUMERS = Object.freeze(["allianceSovereigntyLifecycle.js", "mercenaryDenState.js", "sovModernState.js", "sovState.js"]);

function cut(text, name) {
  const start = new RegExp(`^function ${name}\\(`, "m").exec(text);
  if (!start) throw new Error(`vendor function ${name} not found`);
  const end = /\n\}(\n|$)/g;
  end.lastIndex = start.index;
  const hit = end.exec(text);
  if (!hit) throw new Error(`vendor function ${name} has no end`);
  return text.slice(start.index, hit.index + 2);
}

function compileVendorMerge(sourceText, cloneValue) {
  const text = sourceText.replace(/\r\n/g, "\n");
  const body = ["normalizeInteger", "buildDefaultSovereigntyTable", "mergeSovereigntyTableDefaults"]
    .map((name) => cut(text, name)).join("\n");
  return new Function("cloneValue", `"use strict";\n${body}\nreturn mergeSovereigntyTableDefaults;`)(cloneValue);
}

function fixtures() {
  const full = {
    _meta: { version: 2, updatedAt: "2026-12-08T10:00:00.000Z", resourceDefinitionDigest: "digest-1" },
    alliances: { 99000001: { name: "A", members: [1, 2, { corp: 3 }] } },
    systems: { 30000142: { allianceID: 99000001, structures: [{ itemID: 1, typeID: 32458 }] } },
    hubs: { 1000001: { upgrades: { installed: [81615] }, fuel: 1.5 } },
    skyhooks: { 2000001: { theft: null } },
    mercenaryDens: { 3000001: { infomorphs: 7 } },
    extra: { dropped: true },
  };
  return [
    ["full", [full]],
    ["missing sections", [{ _meta: { updatedAt: "x" } }]],
    ["null section", [{ systems: null, hubs: null, alliances: {} }]],
    ["array section", [{ alliances: [1, 2, { a: 1 }], systems: [] }]],
    ["version string", [{ _meta: { version: "3" } }]],
    ["version NaN", [{ _meta: { version: NaN, updatedAt: 0 } }]],
    ["version missing", [{ _meta: {} }]],
    ["digest not a string", [{ _meta: { resourceDefinitionDigest: 5 } }]],
    ["date values", [{ _meta: { updatedAt: new Date(0) }, systems: { 1: { at: new Date(1000) } } }]],
    ["undefined and NaN", [{ systems: { 1: { u: undefined, n: NaN, f: () => 1, list: [undefined, Infinity] } } }]],
    ["toJSON inside", [{ hubs: { 5: { toJSON() { return { z: 1 }; } } } }]],
    ["toJSON on top", [{ toJSON() { return { systems: { 9: { k: 1 } }, _meta: { version: 4 } }; } }]],
    ["__proto__ keys", [JSON.parse("{\"__proto__\":{\"hubs\":{\"1\":{}}},\"systems\":{\"__proto__\":{\"p\":1},\"2\":{}}}")]],
    ["null", [null]],
    ["string", ["abc"]],
    ["number", [5]],
    ["no argument", []],
  ];
}

function fakeDeps(cloneValue) {
  const db = {
    data: null,
    writes: [],
    writeResult: { success: true },
    read(table, pth) {
      assert.deepStrictEqual([table, pth], [TABLE, "/"]);
      return this.data === null ? { success: false, errorMsg: "TABLE_NOT_FOUND" } : { success: true, data: this.data };
    },
    write(table, pth, value, ...rest) {
      this.writes.push({ table, pth, value, rest });
      return this.writeResult;
    },
  };
  return { db, deps: { database: db, SOVEREIGNTY_TABLE: TABLE, cloneValue } };
}

function fakeExports() {
  const out = {};
  for (const name of ["buildDefaultSovereigntyTable", ...PATCHED_EXPORTS, "readSovereigntyTableUpdatedAt"]) {
    out[name] = function vendor() { return name; };
  }
  return out;
}

function tmpSovTree(sovStoreText, cloneText) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-sovstore-"));
  const srcDir = path.join(root, "server", "src");
  fs.mkdirSync(path.join(srcDir, "services", "sovereignty"), { recursive: true });
  fs.mkdirSync(path.join(srcDir, "gameStore"), { recursive: true });
  fs.mkdirSync(path.join(srcDir, "common"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, SOV_STORE_REL), sovStoreText);
  fs.writeFileSync(path.join(srcDir, "common", "clone.js"), cloneText);
  fs.writeFileSync(path.join(srcDir, "services", "sovereignty", "sovConstants.js"),
    `"use strict";\nmodule.exports = { SOVEREIGNTY_TABLE: ${JSON.stringify(TABLE)} };\n`);
  fs.writeFileSync(path.join(srcDir, "gameStore", "index.js"), "\"use strict\";\nconst cache = {};\n" +
    "function read(table, pth) { return pth === \"/\" && cache[table] ? { success: true, data: cache[table] } :" +
    " { success: false, errorMsg: \"NOT_FOUND\" }; }\n" +
    "function write(table, pth, data) { cache[table] = data; return { success: true }; }\n" +
    "function mayMutateTable() { return true; }\n" +
    "module.exports = { read, write, mayMutateTable, cache };\n");
  fs.writeFileSync(path.join(srcDir, "services", "sovereignty", "sovConsumer.js"), "\"use strict\";\nconst path = require(\"path\");\n" +
    "const {\n  mergeSovereigntyTableDefaults,\n  readSovereigntyTable,\n  writeSovereigntyTable,\n} = require(path.join(__dirname, \"./sovStore\"));\n" +
    "module.exports = { mergeSovereigntyTableDefaults, readSovereigntyTable, writeSovereigntyTable };\n");
  return { root, sov: path.join(srcDir, "services", "sovereignty") };
}

function register({ test, src, loader, SERVER_SRC }) {
  const vendorText = src(SOV_STORE_REL);
  const { cloneValue } = require(path.join(SERVER_SRC, "common", "clone.js"));
  const vendorMerge = compileVendorMerge(vendorText, cloneValue);

  test("sov-store-single-copy-parity: merge equals the vendor merge cut from sovStore.js for every fixture", () => {
    for (const [name, args] of fixtures()) {
      const want = vendorMerge(...args);
      const got = mergeSingleCopy(args[0], cloneValue);
      assert.ok(isDeepStrictEqual(got, want), name);
      assert.strictEqual(JSON.stringify(got), JSON.stringify(want), name);
    }
    const full = vendorMerge(fixtures()[0][1][0]);
    assert.strictEqual(full._meta.resourceDefinitionDigest, "digest-1");
    for (const section of ["alliances", "systems", "hubs", "skyhooks", "mercenaryDens"]) {
      assert.ok(Object.keys(full[section]).length > 0, `fixture covers ${section}`);
    }
    assert.throws(() => mergeSingleCopy({ systems: { 1: { big: 1n } } }, cloneValue), TypeError);
    assert.throws(() => vendorMerge({ systems: { 1: { big: 1n } } }), TypeError);
  });

  test("sov-store-single-copy-isolation: merge, read and write share no objects with input or cache", () => {
    const { db, deps } = fakeDeps(cloneValue);
    const exportsValue = fakeExports();
    const lines = [];
    const single = createSovStoreSingleCopy({ config: ON, log: (l) => lines.push(l), resolveDeps: () => deps });
    assert.deepStrictEqual(single.patch(exportsValue, "/srv/server/src/services/sovereignty/sovStore.js", vendorText),
      { ok: true, reason: "patched" });
    assert.deepStrictEqual(lines, []);

    const input = { systems: { 1: { x: 1 } }, hubs: { 2: { y: [1] } } };
    const merged = exportsValue.mergeSovereigntyTableDefaults(input);
    input.systems[1].x = 2;
    assert.strictEqual(merged.systems[1].x, 1);
    merged.hubs[2].y.push(9);
    assert.deepStrictEqual(input.hubs[2].y, [1]);

    db.data = { _meta: { version: 2, updatedAt: "t0" }, systems: { 1: { x: 1 } } };
    const read = exportsValue.readSovereigntyTable();
    assert.ok(isDeepStrictEqual(read, vendorMerge(db.data)));
    read.systems[1].x = 5;
    assert.strictEqual(db.data.systems[1].x, 1);
    db.data = null;
    assert.ok(isDeepStrictEqual(exportsValue.readSovereigntyTable(), vendorMerge({})));

    const table = { systems: { 1: { x: 1 } } };
    const written = exportsValue.writeSovereigntyTable(table);
    assert.strictEqual(db.writes.length, 1);
    const call = db.writes[0];
    assert.deepStrictEqual([call.table, call.pth, call.rest], [TABLE, "/", []]);
    assert.strictEqual(call.value, written);
    assert.notStrictEqual(written, table);
    assert.notStrictEqual(written.systems, table.systems);
    assert.ok(!Number.isNaN(Date.parse(written._meta.updatedAt)));
    table.systems[1].x = 3;
    assert.strictEqual(written.systems[1].x, 1);
    assert.ok(isDeepStrictEqual({ ...written, _meta: { ...written._meta, updatedAt: null } }, vendorMerge({ systems: { 1: { x: 1 } } })));
    db.writeResult = { success: false, errorMsg: "WRITE_LOCKED" };
    assert.throws(() => exportsValue.writeSovereigntyTable({}), /^Error: WRITE_LOCKED$/);
    db.writeResult = null;
    assert.throws(() => exportsValue.writeSovereigntyTable({}), /^Error: SOVEREIGNTY_WRITE_FAILED$/);

    assert.deepStrictEqual(single.snapshot(), { state: "on", disabledReason: null, patched: true, reads: 2, writes: 3, merges: 1 });
    assert.deepStrictEqual(single.drainStatsLines(), ["stats sovStoreSingleCopy state=on reads=2 writes=3 merges=1"]);
    assert.deepStrictEqual(single.drainStatsLines(), ["stats sovStoreSingleCopy state=on reads=0 writes=0 merges=0"]);
    for (const name of PATCHED_EXPORTS) assert.strictEqual(typeof exportsValue[name][MARKER], "function", name);
    const patchedMerge = exportsValue.mergeSovereigntyTableDefaults;
    const again = createSovStoreSingleCopy({ config: ON, resolveDeps: () => deps });
    assert.deepStrictEqual(again.patch(exportsValue, "x", vendorText), { ok: true, reason: "already_patched" });
    assert.strictEqual(exportsValue.mergeSovereigntyTableDefaults, patchedMerge);
  });

  test("sov-store-single-copy-drift: vendor fingerprints match; changed text or missing seam leaves the exports", () => {
    const got = fingerprintFunctions(vendorText, FUNCTIONS);
    for (const name of FUNCTIONS) assert.strictEqual(got.get(name), FINGERPRINTS[name], `vendor fact ${name}`);
    const drifted = vendorText.replace("function mergeSovereigntyTableDefaults(value = {}) {",
      "function mergeSovereigntyTableDefaults(value = {})  {");
    assert.notStrictEqual(drifted, vendorText);
    const cases = [
      [drifted, () => fakeDeps(cloneValue).deps, "WARN sovStoreSingleCopy disabled: drift (mergeSovereigntyTableDefaults)"],
      [vendorText, () => ({ database: {}, SOVEREIGNTY_TABLE: TABLE, cloneValue }),
        "WARN sovStoreSingleCopy disabled: seam (database.read, database.write)"],
      [vendorText, () => { throw new Error("Cannot find module"); }, "WARN sovStoreSingleCopy disabled: seam (Cannot find module)"],
    ];
    for (const [text, resolveDeps, line] of cases) {
      const exportsValue = fakeExports();
      const before = { ...exportsValue };
      const lines = [];
      const single = createSovStoreSingleCopy({ config: ON, log: (l) => lines.push(l), resolveDeps });
      assert.strictEqual(single.patch(exportsValue, "f", text).ok, false);
      for (const name of Object.keys(before)) assert.strictEqual(exportsValue[name], before[name], name);
      assert.deepStrictEqual(lines, [line]);
      assert.strictEqual(single.status().state, "disabled");
      assert.match(single.drainStatsLines()[0], /^stats sovStoreSingleCopy state=disabled reads=0 writes=0 merges=0 reason=/);
    }
  });

  test("sov-store-single-copy-hook: off installs nothing, late_wrap keeps exports, first load patches the consumers", () => {
    const previousLoad = Module._load;
    const tree = tmpSovTree(vendorText, src("common/clone.js"));
    try {
      assert.strictEqual(loader.installSovStoreSingleCopyHook({ sovStoreSingleCopy: false }, { cache: {} }), null);
      assert.strictEqual(Module._load, previousLoad);
      const offExports = fakeExports();
      const offBefore = { ...offExports };
      assert.deepStrictEqual(createSovStoreSingleCopy({ config: {} }).patch(offExports, "f", vendorText), { ok: false, reason: "off" });
      for (const name of Object.keys(offBefore)) assert.strictEqual(offExports[name], offBefore[name], name);

      const lateLines = [];
      const late = loader.installSovStoreSingleCopyHook(ON,
        { log: (l) => lateLines.push(l), cache: { [path.join(tree.sov, "sovStore.js")]: { loaded: true } } });
      assert.strictEqual(Module._load, previousLoad);
      assert.strictEqual(loader.sovStoreSingleCopyStateText(late), "disabled:late_wrap");
      assert.deepStrictEqual(lateLines, ["WARN sovStoreSingleCopy disabled: late_wrap (sovStore already loaded)"]);

      const lines = [];
      const single = loader.installSovStoreSingleCopyHook(ON, { log: (l) => lines.push(l), cache: {} });
      assert.strictEqual(loader.sovStoreSingleCopyStateText(single), "waiting");
      const consumer = require(path.join(tree.sov, "sovConsumer.js"));
      const store = require(path.join(tree.sov, "sovStore.js"));
      assert.deepStrictEqual(lines, []);
      assert.strictEqual(loader.sovStoreSingleCopyStateText(single), "on");
      for (const name of PATCHED_EXPORTS) {
        assert.strictEqual(consumer[name], store[name], name);
        assert.strictEqual(typeof store[name][MARKER], "function", name);
      }
      const written = consumer.writeSovereigntyTable({ hubs: { 1: { a: 1 } } });
      const gameStore = require(path.join(tree.root, "server", "src", "gameStore", "index.js"));
      assert.strictEqual(gameStore.cache[TABLE], written);
      const read = consumer.readSovereigntyTable();
      assert.ok(isDeepStrictEqual(read, written) && read !== written && read.hubs !== written.hubs);
      assert.strictEqual(loader.checkSovStoreSingleCopyDrift({ sovStoreSingleCopy: single, gameSeen: true }), false);

      const idle = createSovStoreSingleCopy({ config: ON, log: (l) => lines.push(l) });
      assert.strictEqual(loader.checkSovStoreSingleCopyDrift({ sovStoreSingleCopy: idle, gameSeen: true }), true);
      assert.strictEqual(lines[lines.length - 1], "WARN sovStoreSingleCopy disabled: drift (not hooked: sovStore)");
    } finally {
      Module._load = previousLoad;
      for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });

  test("sov-store-single-copy-consumers: only the known sovereignty modules require sovStore (else recheck sovStoreSingleCopy)", () => {
    const dir = path.join(SERVER_SRC, "services", "sovereignty");
    const found = fs.readdirSync(dir).filter((name) => name.endsWith(".js") && name !== "sovStore.js")
      .filter((name) => /require\([^)]*sovStore\b/.test(fs.readFileSync(path.join(dir, name), "utf8"))).sort();
    assert.deepStrictEqual(found, [...KNOWN_CONSUMERS], "recheck sovStoreSingleCopy: sovStore consumers changed");
  });
}

module.exports = { register };
