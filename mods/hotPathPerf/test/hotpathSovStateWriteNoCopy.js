"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { isDeepStrictEqual } = require("util");

const {
  createSovStoreSingleCopy, SOV_STATE_FUNCTIONS, SOV_STATE_FINGERPRINTS, SOV_STATE_WRITE_CALLS,
} = require("../lib/sovStoreSingleCopy");
const { fingerprintFunctions } = require("../lib/blueprintOwnerRead");

const SOV_STORE_REL = "services/sovereignty/sovStore.js";
const SOV_STATE_REL = "services/sovereignty/sovState.js";
const SOV_STATE_PATH = "/srv/server/src/services/sovereignty/sovState.js";
const TABLE = "sovereignty";
const ON = Object.freeze({ sovStoreSingleCopy: true, sovStateWriteNoCopy: true });
const NOW = new Date("2026-12-09T12:00:00.000Z");
const SECTIONS = Object.freeze(["alliances", "systems", "hubs", "skyhooks", "mercenaryDens"]);

function fixtures() {
  return [
    ["full", {
      _meta: { version: 2, updatedAt: "2026-12-08T10:00:00.000Z", resourceDefinitionDigest: "digest-1" },
      alliances: { 99000001: { allianceID: 99000001, primeInfo: { currentPrimeHour: 3 } } },
      systems: { 30000142: { allianceID: 99000001, structures: [{ itemID: 1, typeID: 32458 }] } },
      hubs: { 1000001: { installedUpgrades: [81615], fuelByTypeID: { 81143: 1.5 } } },
      skyhooks: { 2000001: { theft: null } },
      mercenaryDens: { 3000001: { infomorphs: 7 } },
      extra: { dropped: true },
    }],
    ["missing sections", { _meta: { updatedAt: "x" } }],
    ["null section", { systems: null, hubs: null, alliances: {} }],
    ["array section", { alliances: [1, 2, { a: 1 }], systems: [] }],
    ["version string", { _meta: { version: "3" } }],
    ["digest not a string", { _meta: { resourceDefinitionDigest: 5 } }],
    ["null", null],
    ["string", "abc"],
    ["no argument", undefined],
  ];
}

function fakeDeps(cloneValue) {
  const db = {
    writes: [],
    writeResult: { success: true },
    read() { return { success: false, errorMsg: "TABLE_NOT_FOUND" }; },
    write(table, pth, value, ...rest) {
      this.writes.push({ table, pth, value, rest });
      return this.writeResult;
    },
  };
  return { db, deps: { database: db, SOVEREIGNTY_TABLE: TABLE, cloneValue } };
}

function fakeExports() {
  const out = {};
  for (const name of ["buildDefaultSovereigntyTable", "mergeSovereigntyTableDefaults", "readSovereigntyTable",
    "writeSovereigntyTable", "readSovereigntyTableUpdatedAt"]) {
    out[name] = function vendor() { return name; };
  }
  return out;
}

function setup({ storeText, stateText, cloneValue, config = ON, lines = [] }) {
  const { db, deps } = fakeDeps(cloneValue);
  const exportsValue = fakeExports();
  const single = createSovStoreSingleCopy({
    config, log: (l) => lines.push(l), resolveDeps: () => deps, clock: () => NOW,
    readSource: (filename) => {
      if (String(filename).endsWith(SOV_STATE_REL)) return stateText;
      throw new Error(`unexpected read ${filename}`);
    },
  });
  assert.deepStrictEqual(single.patch(exportsValue, "/srv/server/src/services/sovereignty/sovStore.js", storeText),
    { ok: true, reason: "patched" });
  return { db, exportsValue, single, lines };
}

function register({ test, src, loader, SERVER_SRC }) {
  const storeText = src(SOV_STORE_REL);
  const stateText = src(SOV_STATE_REL);
  const { cloneValue } = require(path.join(SERVER_SRC, "common", "clone.js"));

  test("sov-state-write-no-copy-parity: the no-copy write equals the single-copy write and shares the sections", () => {
    const { db, exportsValue, single, lines } = setup({ storeText, stateText, cloneValue });
    const variant = single.variantFor(exportsValue, SOV_STATE_PATH);
    assert.ok(variant && Object.getPrototypeOf(variant) === null);
    assert.strictEqual(single.variantFor(exportsValue, SOV_STATE_PATH), variant);
    for (const name of Object.keys(exportsValue)) {
      if (name !== "writeSovereigntyTable") assert.strictEqual(variant[name], exportsValue[name], name);
    }
    assert.notStrictEqual(variant.writeSovereigntyTable, exportsValue.writeSovereigntyTable);
    for (const [name, table] of fixtures()) {
      const metaBefore = table && typeof table === "object" ? JSON.stringify(table._meta) : null;
      const copied = exportsValue.writeSovereigntyTable(table);
      const shared = variant.writeSovereigntyTable(table);
      assert.ok(isDeepStrictEqual(shared, copied), name);
      assert.strictEqual(shared._meta.updatedAt, NOW.toISOString(), name);
      const [a, b] = db.writes.splice(0);
      assert.deepStrictEqual([b.table, b.pth, b.rest], [a.table, a.pth, a.rest], name);
      assert.deepStrictEqual([b.table, b.pth], [TABLE, "/"], name);
      assert.strictEqual(b.value, shared, name);
      if (table && typeof table === "object") {
        assert.notStrictEqual(shared._meta, table._meta, name);
        assert.strictEqual(JSON.stringify(table._meta), metaBefore, name);
        for (const section of SECTIONS) {
          if (table[section] && typeof table[section] === "object") assert.strictEqual(shared[section], table[section], name);
        }
      }
    }
    db.writeResult = { success: false, errorMsg: "WRITE_LOCKED" };
    assert.throws(() => variant.writeSovereigntyTable({}), /^Error: WRITE_LOCKED$/);
    assert.deepStrictEqual(lines, []);
    assert.deepStrictEqual(single.drainStatsLines(), [
      `stats sovStoreSingleCopy state=on reads=0 writes=${fixtures().length} merges=0`,
      `stats sovStateWriteNoCopy state=on writes=${fixtures().length + 1}`,
    ]);
  });

  test("sov-state-write-no-copy-parent: only sovState gets the no-copy write; sovModernState gets the shared exports", () => {
    const previousLoad = Module._load;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-sovstate-"));
    const srcDir = path.join(root, "server", "src");
    const sov = path.join(srcDir, "services", "sovereignty");
    try {
      fs.mkdirSync(sov, { recursive: true });
      fs.mkdirSync(path.join(srcDir, "gameStore"), { recursive: true });
      fs.mkdirSync(path.join(srcDir, "common"), { recursive: true });
      fs.writeFileSync(path.join(sov, "sovStore.js"), storeText);
      fs.writeFileSync(path.join(srcDir, "common", "clone.js"), src("common/clone.js"));
      fs.writeFileSync(path.join(sov, "sovConstants.js"),
        `"use strict";\nmodule.exports = { SOVEREIGNTY_TABLE: ${JSON.stringify(TABLE)} };\n`);
      fs.writeFileSync(path.join(srcDir, "gameStore", "index.js"), "\"use strict\";\nconst cache = {};\n" +
        "function read(table, pth) { return pth === \"/\" && cache[table] ? { success: true, data: cache[table] } :" +
        " { success: false, errorMsg: \"NOT_FOUND\" }; }\n" +
        "function write(table, pth, data) { cache[table] = data; return { success: true }; }\n" +
        "function mayMutateTable() { return true; }\n" +
        "module.exports = { read, write, mayMutateTable, cache };\n");
      const consumer = "\"use strict\";\nconst path = require(\"path\");\n" +
        "const store = require(path.join(__dirname, \"./sovStore\"));\nmodule.exports = { store };\n";
      fs.writeFileSync(path.join(sov, "sovModernState.js"), consumer);
      fs.writeFileSync(path.join(sov, "sovState.js"), consumer);
      const lines = [];
      const readSource = (filename) => (String(filename).replace(/\\/g, "/").endsWith(SOV_STATE_REL)
        ? stateText : fs.readFileSync(filename, "utf8"));
      const single = loader.installSovStoreSingleCopyHook(ON, { log: (l) => lines.push(l), cache: {}, readSource,
        clock: () => NOW });
      assert.strictEqual(loader.sovStateWriteNoCopyStateText(single), "waiting");
      const modern = require(path.join(sov, "sovModernState.js")).store;
      assert.strictEqual(loader.sovStateWriteNoCopyStateText(single), "waiting");
      const state = require(path.join(sov, "sovState.js")).store;
      const store = require(path.join(sov, "sovStore.js"));
      assert.deepStrictEqual(lines, []);
      assert.strictEqual(loader.sovStateWriteNoCopyStateText(single), "on");
      assert.strictEqual(modern, store);
      assert.notStrictEqual(state, store);
      assert.notStrictEqual(state.writeSovereigntyTable, store.writeSovereigntyTable);
      assert.strictEqual(state.readSovereigntyTable, store.readSovereigntyTable);
      const gameStore = require(path.join(srcDir, "gameStore", "index.js"));
      const table = { systems: { 1: { x: 1 } } };
      const written = state.writeSovereigntyTable(table);
      assert.strictEqual(gameStore.cache[TABLE], written);
      assert.strictEqual(written.systems, table.systems);
      const copied = store.writeSovereigntyTable(table);
      assert.notStrictEqual(copied.systems, table.systems);
      assert.strictEqual(loader.checkSovStoreSingleCopyDrift({ sovStoreSingleCopy: single, gameSeen: true }), false);
    } finally {
      Module._load = previousLoad;
      for (const key of Object.keys(require.cache)) if (key.startsWith(root)) delete require.cache[key];
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("sov-state-write-no-copy-rollback: writing a private previous table stores it and keeps its sections", () => {
    const { db, exportsValue, single } = setup({ storeText, stateText, cloneValue });
    const variant = single.variantFor(exportsValue, SOV_STATE_PATH);
    const live = variant.writeSovereigntyTable({ systems: { 1: { x: 1 } }, hubs: { 2: { y: 1 } } });
    const previousTable = cloneValue(live);
    live.systems[1].x = 2;
    delete live.hubs[2];
    const restored = variant.writeSovereigntyTable(previousTable);
    assert.strictEqual(db.writes[db.writes.length - 1].value, restored);
    for (const section of SECTIONS) assert.strictEqual(restored[section], previousTable[section], section);
    assert.deepStrictEqual(restored.systems, { 1: { x: 1 } });
    assert.deepStrictEqual(restored.hubs, { 2: { y: 1 } });
  });

  test("sov-state-write-no-copy-drift: pinned sovState text; drift, missing single copy and no hook keep the copying write", () => {
    const got = fingerprintFunctions(stateText, SOV_STATE_FUNCTIONS);
    for (const name of SOV_STATE_FUNCTIONS) assert.strictEqual(got.get(name), SOV_STATE_FINGERPRINTS[name], `vendor fact ${name}`);
    assert.strictEqual((stateText.match(/writeSovereigntyTable\(/g) || []).length, SOV_STATE_WRITE_CALLS);
    const changed = stateText.replace("function persist() {", "function persist()  {");
    const extraCall = `${stateText}\nfunction extra(t) { return writeSovereigntyTable(t); }\n`;
    assert.notStrictEqual(changed, stateText);
    for (const [text, line] of [[changed, "WARN sovStateWriteNoCopy disabled: drift (persist)"],
      [extraCall, "WARN sovStateWriteNoCopy disabled: drift (writeSovereigntyTable calls 9)"]]) {
      const { exportsValue, single, lines } = setup({ storeText, stateText: text, cloneValue });
      assert.strictEqual(single.variantFor(exportsValue, SOV_STATE_PATH), null);
      assert.strictEqual(single.hookDone(), true);
      assert.deepStrictEqual(lines, [line]);
      assert.strictEqual(loader.sovStateWriteNoCopyStateText(single), "disabled:drift");
      assert.match(single.drainStatsLines()[1], /^stats sovStateWriteNoCopy state=disabled writes=0 reason=drift$/);
    }
    const plain = setup({ storeText, stateText, cloneValue, config: { sovStoreSingleCopy: true } });
    assert.strictEqual(plain.single.variantFor(plain.exportsValue, SOV_STATE_PATH), null);
    assert.strictEqual(plain.single.hookDone(), true);
    assert.strictEqual(plain.single.drainStatsLines().length, 1);

    const previousLoad = Module._load;
    const needs = [];
    assert.strictEqual(loader.installSovStoreSingleCopyHook({ sovStoreSingleCopy: false, sovStateWriteNoCopy: true },
      { log: (l) => needs.push(l), cache: {} }), null);
    assert.strictEqual(Module._load, previousLoad);
    assert.deepStrictEqual(needs, ["WARN sovStateWriteNoCopy needs sovStoreSingleCopy"]);

    const waiting = setup({ storeText, stateText, cloneValue });
    assert.strictEqual(waiting.single.hookDone(), false);
    assert.strictEqual(loader.checkSovStoreSingleCopyDrift({ sovStoreSingleCopy: waiting.single, gameSeen: true }), true);
    assert.deepStrictEqual(waiting.lines, ["WARN sovStateWriteNoCopy disabled: drift (not hooked: sovState)"]);
    assert.strictEqual(waiting.single.status().state, "on");
  });
}

module.exports = { register };
