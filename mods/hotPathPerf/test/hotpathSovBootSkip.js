"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const { filterSystems, readCampaignJobs, createJobsReader, TYPE_INFRASTRUCTURE_HUB, MARKER } = require("../lib/sovBootSkip");

const JOB_PREFIX = "sovereignty-campaign:";
const JOB_TYPE = "sovereignty.campaign-tick";
const TCU = 32226;

function buildJob(state) {
  return { jobID: `${JOB_PREFIX}${Number(state.targetID)}:${String(state.captureEpoch || state.vulnerableStartMs)}` };
}

const VENDOR = Object.freeze({ hubTypeID: TYPE_INFRASTRUCTURE_HUB, jobType: JOB_TYPE, buildJob });

function hub(itemID, phase, captureEpoch, campaign = null) {
  const devFlags = { sovereigntyOwnedHubCapture: { targetID: itemID, phase, captureEpoch, vulnerableStartMs: 5000 } };
  if (campaign) devFlags.sovereigntyCampaign = campaign;
  return { itemID, typeID: TYPE_INFRASTRUCTURE_HUB, devFlags };
}

function fixtureSystems() {
  const tcu = { itemID: 201, typeID: TCU, devFlags: { sovereigntyOwnedHubCapture: { targetID: 201, phase: "secure", captureEpoch: "t" } } };
  return [
    { solarSystemID: 30000001, structures: [hub(101, "secure", "e1"), tcu] },
    { solarSystemID: 30000002, structures: [hub(102, "vulnerable", "")] },
    { solarSystemID: 30000003, structures: [hub(103, "secure", "e3")] },
    { solarSystemID: 30000004, structures: [hub(104, "reinforced", "e4")] },
    { solarSystemID: 30000005, structures: [hub(105, "secure", "e5", { status: "terminal-pending" })] },
    { solarSystemID: 30000006, structures: [hub(106, "vulnerable", "e6", { status: "completed", result: { winner: 1 } })] },
    { solarSystemID: 30000007, structures: [hub(107, "vulnerable", "e7")] },
  ];
}

function fixtureJobs() {
  return new Map([
    [`${JOB_PREFIX}101:e1`, { state: "scheduled", captureEpoch: "e1" }],
    [`${JOB_PREFIX}102:5000`, { state: "scheduled", captureEpoch: "other" }],
    [`${JOB_PREFIX}103:e3`, { state: "dead-letter", captureEpoch: "e3" }],
    [`${JOB_PREFIX}104:e4`, { state: "scheduled", captureEpoch: "e4" }],
    [`${JOB_PREFIX}105:e5`, { state: "scheduled", captureEpoch: "e5" }],
    [`${JOB_PREFIX}106:e6`, { state: "scheduled", captureEpoch: "e6" }],
    [`${JOB_PREFIX}107:e7`, { state: "running", captureEpoch: "e7" }],
    [`${JOB_PREFIX}201:t`, { state: "scheduled", captureEpoch: "t" }],
  ]);
}

const idsOf = (systems) => systems.map((s) => s.structures.map((x) => x.itemID).join("+")).join("|");

function fakeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-sovboot-"));
  const sov = path.join(root, "server", "src", "services", "sovereignty");
  const store = path.join(root, "server", "src", "gameStore");
  fs.mkdirSync(sov, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, "sqliteStore.js"),
    "\"use strict\";\nmodule.exports = { getDatabasePath() { return null; } };\n");
  fs.writeFileSync(path.join(sov, "sovSpaceInterop.js"), "\"use strict\";\nconst seen = [];\n" +
    "function syncSovereigntyStructureRuntime(system) { seen.push(system); return { success: true }; }\n" +
    "module.exports = { syncSovereigntyStructureRuntime, seen };\n");
  fs.writeFileSync(path.join(sov, "sovState.js"), "\"use strict\";\nconst path = require(\"path\");\n" +
    "const {\n  syncSovereigntyStructureRuntime,\n} = require(path.join(__dirname, \"./sovSpaceInterop\"));\n" +
    `const SYSTEMS = ${JSON.stringify(fixtureSystems())};\n` +
    "function listAllSovereigntySystemStates() { return JSON.parse(JSON.stringify(SYSTEMS)); }\n" +
    "module.exports = { listAllSovereigntySystemStates, syncSovereigntyStructureRuntime };\n");
  fs.writeFileSync(path.join(sov, "sovCampaignState.js"), "\"use strict\";\nconst path = require(\"node:path\");\n" +
    "const {\n  listAllSovereigntySystemStates,\n} = require(path.join(__dirname, \"./sovState\"));\n" +
    "const {\n  syncSovereigntyStructureRuntime,\n} = require(path.join(__dirname, \"./sovSpaceInterop\"));\n" +
    `const DURABLE_CAMPAIGN_TICK_JOB_TYPE = ${JSON.stringify(JOB_TYPE)};\n` +
    `function buildCampaignTickJob(state) { return { jobID: ${JSON.stringify(JOB_PREFIX)} + Number(state.targetID) + ":" +` +
    " String(state.captureEpoch || state.vulnerableStartMs) }; }\n" +
    "function reconcileSovereigntyCampaigns(options = {}) {\n  const systems = listAllSovereigntySystemStates();\n" +
    "  return { resume() {\n    const late = listAllSovereigntySystemStates();\n    const visited = [];\n" +
    "    for (const system of systems) {\n      syncSovereigntyStructureRuntime(system);\n" +
    "      for (const s of system.structures) visited.push(s.itemID);\n    }\n    return { late, visited };\n  } };\n}\n" +
    "module.exports = { DURABLE_CAMPAIGN_TICK_JOB_TYPE, buildCampaignTickJob, reconcileSovereigntyCampaigns,\n" +
    "  listAllSovereigntySystemStates, syncSovereigntyStructureRuntime };\n");
  return { root, sov };
}

function writePacedVendor(sov) {
  fs.writeFileSync(path.join(sov, "sovSpaceInterop.js"), "\"use strict\";\nconst seen = [];\nconst FAIL = new Set();\n" +
    "function syncSovereigntyStructureRuntime(system, options) {\n  seen.push({ id: system.solarSystemID, options });\n" +
    "  const stats = globalThis[Symbol.for(\"evejs.sharedStorePerfFix.mirrorSkip\")];\n  if (stats) stats.written += 1;\n" +
    "  return FAIL.has(system.solarSystemID) ? { success: false, errorMsg: \"MIRROR_FAILED\" } :" +
    " { success: true, data: { solarSystemID: system.solarSystemID } };\n}\n" +
    "module.exports = { syncSovereigntyStructureRuntime, seen, FAIL };\n");
  fs.writeFileSync(path.join(sov, "sovState.js"), "\"use strict\";\nconst path = require(\"path\");\n" +
    "const {\n  syncSovereigntyStructureRuntime,\n} = require(path.join(__dirname, \"./sovSpaceInterop\"));\n" +
    `const SYSTEMS = ${JSON.stringify(fixtureSystems())};\n` +
    "function listAllSovereigntySystemStates() { return JSON.parse(JSON.stringify(SYSTEMS)); }\n" +
    "module.exports = { listAllSovereigntySystemStates, syncSovereigntyStructureRuntime, SYSTEMS };\n");
  fs.writeFileSync(path.join(sov, "sovCampaignState.js"), "\"use strict\";\nconst path = require(\"node:path\");\n" +
    "const {\n  listAllSovereigntySystemStates,\n} = require(path.join(__dirname, \"./sovState\"));\n" +
    "const {\n  syncSovereigntyStructureRuntime,\n} = require(path.join(__dirname, \"./sovSpaceInterop\"));\n" +
    `const DURABLE_CAMPAIGN_TICK_JOB_TYPE = ${JSON.stringify(JOB_TYPE)};\n` +
    `function buildCampaignTickJob(state) { return { jobID: ${JSON.stringify(JOB_PREFIX)} + Number(state.targetID) + ":" +` +
    " String(state.captureEpoch || state.vulnerableStartMs) }; }\n" +
    "async function reconcileSovereigntyCampaigns(options = {}) {\n  const systems = listAllSovereigntySystemStates();\n" +
    "  const visited = [];\n  for (const system of systems) {\n" +
    "    const repair = syncSovereigntyStructureRuntime(system, {\n      broadcast: false,\n      syncScene: false,\n    });\n" +
    "    if (!repair || repair.success === false) return repair;\n" +
    "    for (const s of system.structures) visited.push(s.itemID);\n    await null;\n  }\n  return { visited };\n}\n" +
    "module.exports = { DURABLE_CAMPAIGN_TICK_JOB_TYPE, buildCampaignTickJob, reconcileSovereigntyCampaigns,\n" +
    "  listAllSovereigntySystemStates, syncSovereigntyStructureRuntime };\n");
}

function withTree(fn) {
  const tree = fakeTree();
  const previous = Module._load;
  try {
    return fn(tree);
  } finally {
    Module._load = previous;
    for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
    fs.rmSync(tree.root, { recursive: true, force: true });
  }
}

const MIRROR_STATS_KEY = Symbol.for("evejs.sharedStorePerfFix.mirrorSkip");

async function withPacedTree(fn) {
  const tree = fakeTree();
  writePacedVendor(tree.sov);
  const previousLoad = Module._load;
  const previousStats = globalThis[MIRROR_STATS_KEY];
  const load = (name) => require(path.join(tree.sov, name));
  try {
    return await fn({ ...tree, load, restore: () => { Module._load = previousLoad; } });
  } finally {
    Module._load = previousLoad;
    if (previousStats === undefined) delete globalThis[MIRROR_STATS_KEY];
    else globalThis[MIRROR_STATS_KEY] = previousStats;
    for (const key of Object.keys(require.cache)) if (key.startsWith(tree.root)) delete require.cache[key];
    fs.rmSync(tree.root, { recursive: true, force: true });
  }
}

function sqliteDriver(SERVER_SRC) {
  try {
    const Database = Module.createRequire(path.join(SERVER_SRC, "gameStore", "sqliteStore.js"))("better-sqlite3");
    new Database(":memory:").close();
    return Database;
  } catch (error) {
    console.log(`SKIP sov-boot-skip sqlite: better-sqlite3 unavailable (${error && error.message || error})`);
    return null;
  }
}

function register({ test, src, loader, SERVER_SRC }) {
  const baseConfig = { sovBootSkip: true, sovBootSkipDryRun: false, sovBootSkipBusyTimeoutMs: 100 };

  test("sov-boot-skip-filter: only idle hubs with a live job of the same jobID and captureEpoch are dropped", () => {
    const systems = fixtureSystems();
    const before = JSON.stringify(systems);
    const out = filterSystems(VENDOR, fixtureJobs(), systems, 1000);
    assert.strictEqual(JSON.stringify(systems), before, "vendor list not mutated");
    assert.strictEqual(idsOf(out.systems), "201|102|103|104|105|106|");
    assert.deepStrictEqual([out.hubs, out.skipped], [7, 2]);
    for (let i = 1; i < 6; i += 1) assert.strictEqual(out.systems[i], systems[i], `same object ${i}`);
    assert.notStrictEqual(out.systems[0], systems[0]);
    assert.strictEqual(out.originals.get(out.systems[0]), systems[0]);
    assert.strictEqual(out.originals.get(out.systems[6]), systems[6]);
    assert.strictEqual(out.originals.get(systems[1]), undefined);
    const none = filterSystems(VENDOR, new Map(), systems, 1000);
    assert.ok(none.systems.every((s, i) => s === systems[i]) && none.skipped === 0);
  });

  test("sov-boot-skip-wrappers: arming covers only the synchronous list call, sync gets the original, read failure filters nothing", () => {
    withTree((tree) => {
      const lines = [];
      const skip = loader.installSovBootSkipHook(baseConfig,
        { log: (l) => lines.push(l), cache: {}, clock: () => 0, readJobs: () => ({ ok: true, jobs: fixtureJobs() }) });
      const cs = require(path.join(tree.sov, "sovCampaignState.js"));
      const interop = require(path.join(tree.sov, "sovSpaceInterop.js"));
      assert.strictEqual(skip.status().attached, true, JSON.stringify(skip.status()));
      const run = cs.reconcileSovereigntyCampaigns({ nowMs: 1000 }).resume();
      assert.strictEqual(run.visited.join(","), "201,102,103,104,105,106");
      assert.strictEqual(run.late.length, 7);
      assert.strictEqual(idsOf(run.late), "101+201|102|103|104|105|106|107");
      assert.strictEqual(idsOf(interop.seen), "101+201|102|103|104|105|106|107", "mirror repair sees every structure");
      assert.ok(lines.includes("sovBootSkip hubs=7 skipped=2 kept=5 jobs=8 readMs=0 mode=on"), lines.join("|"));
      const plain = { solarSystemID: 1, structures: [] };
      cs.syncSovereigntyStructureRuntime(plain, { broadcast: false });
      assert.strictEqual(interop.seen[interop.seen.length - 1], plain);
      assert.strictEqual(cs.listAllSovereigntySystemStates().length, 7);
      skip.attachCampaignState(cs, () => ({ ok: false, reason: "SQLITE_BUSY" }));
      interop.seen.length = 0;
      const failed = cs.reconcileSovereigntyCampaigns({ nowMs: 1000 }).resume();
      assert.strictEqual(failed.visited.length, 8);
      assert.ok(lines.includes("sovBootSkip: no filter (SQLITE_BUSY) readMs=0"), lines.join("|"));
    });
    withTree((tree) => {
      const lines = [];
      loader.installSovBootSkipHook({ ...baseConfig, sovBootSkipDryRun: true },
        { log: (l) => lines.push(l), cache: {}, clock: () => 0, readJobs: () => ({ ok: true, jobs: fixtureJobs() }) });
      const cs = require(path.join(tree.sov, "sovCampaignState.js"));
      assert.strictEqual(cs.reconcileSovereigntyCampaigns({ nowMs: 1000 }).resume().visited.length, 8);
      assert.ok(lines.includes("sovBootSkip hubs=7 skipped=2 kept=5 jobs=8 readMs=0 mode=dry-run"), lines.join("|"));
    });
  });

  let chain = Promise.resolve();
  const inOrder = (body) => () => (chain = chain.then(body));

  test("sov-boot-skip-mirror-presync: mirror repair runs in slices before the reconcile, the loop reuses unchanged systems", inOrder(() =>
    withPacedTree(async (tree) => {
      const lines = [];
      let t = 0;
      let yields = 0;
      globalThis[MIRROR_STATS_KEY] = { skipped: 0, written: 0, passed: 0, errors: 0, passReasons: {} };
      let st = null;
      const yieldFn = () => {
        yields += 1;
        if (yields === 1) st.SYSTEMS[6].structures[0].name = "moved";
        return Promise.resolve();
      };
      loader.installSovBootSkipHook({ ...baseConfig, sovBootSkipMirrorSliceMs: 10 }, { log: (l) => lines.push(l), cache: {},
        clock: () => (t += 4), readJobs: () => ({ ok: true, jobs: fixtureJobs() }), yieldFn });
      const cs = tree.load("sovCampaignState.js");
      const interop = tree.load("sovSpaceInterop.js");
      st = tree.load("sovState.js");
      tree.restore();
      const pending = cs.reconcileSovereigntyCampaigns({ nowMs: 1000 });
      assert.strictEqual(interop.seen.length, 3, "first slice only before the first yield");
      const result = await pending;
      assert.strictEqual(result.visited.join(","), "201,102,103,104,105,106");
      assert.ok(yields >= 2, `yields=${yields}`);
      const ids = interop.seen.map((s) => s.id - 30000000).join(",");
      assert.strictEqual(ids, "1,2,3,4,5,6,7,7", "presync of every system, then only the changed system again");
      for (const s of interop.seen) assert.deepStrictEqual(s.options, { broadcast: false, syncScene: false });
      const presync = lines.find((l) => l.startsWith("sovBootSkip mirror presync "));
      assert.ok(/^sovBootSkip mirror presync systems=7 synced=7 slices=\d+ maxSliceMs=\d+ totalMs=\d+ sliceMs=10 upserts skipped=0 written=7 passed=0 errors=0$/
        .test(presync || ""), lines.join("|"));
      assert.ok(lines.some((l) => l.startsWith("sovBootSkip hubs=7 skipped=2 kept=5 jobs=8 ")), lines.join("|"));
      assert.strictEqual(lines[lines.length - 1], "sovBootSkip mirror reuse reused=6 resynced=1 unused=0");
      cs.syncSovereigntyStructureRuntime({ solarSystemID: 30000001, structures: [] }, { broadcast: false, syncScene: false });
      assert.strictEqual(interop.seen.length, 9, "no reuse after the reconcile settled");
    })));

  test("sov-boot-skip-mirror-presync-stop: a failed sync stops the presync and the vendor loop returns that error; 0 and dry-run keep the unpaced path",
    inOrder(async () => {
      await withPacedTree(async (tree) => {
        const lines = [];
        loader.installSovBootSkipHook({ ...baseConfig, sovBootSkipMirrorSliceMs: 1000 }, { log: (l) => lines.push(l), cache: {},
          clock: () => 0, readJobs: () => ({ ok: true, jobs: fixtureJobs() }), yieldFn: () => Promise.resolve() });
        const cs = tree.load("sovCampaignState.js");
        const interop = tree.load("sovSpaceInterop.js");
        tree.restore();
        interop.FAIL.add(30000004);
        const result = await cs.reconcileSovereigntyCampaigns({ nowMs: 1000 });
        assert.deepStrictEqual(result, { success: false, errorMsg: "MIRROR_FAILED" });
        assert.strictEqual(interop.seen.map((s) => s.id - 30000000).join(","), "1,2,3,4,4");
        assert.ok(lines.some((l) => /^sovBootSkip mirror presync systems=4 synced=3 .* stopped=MIRROR_FAILED$/.test(l)), lines.join("|"));
        assert.strictEqual(lines[lines.length - 1], "sovBootSkip mirror reuse reused=3 resynced=0 unused=0");
      });
      for (const extra of [{ sovBootSkipMirrorSliceMs: 0 }, { sovBootSkipMirrorSliceMs: 10, sovBootSkipDryRun: true }]) {
        await withPacedTree(async (tree) => {
          const lines = [];
          let yields = 0;
          loader.installSovBootSkipHook({ ...baseConfig, ...extra }, { log: (l) => lines.push(l), cache: {},
            clock: () => 0, readJobs: () => ({ ok: true, jobs: fixtureJobs() }), yieldFn: () => { yields += 1; return Promise.resolve(); } });
          const cs = tree.load("sovCampaignState.js");
          const interop = tree.load("sovSpaceInterop.js");
          tree.restore();
          const result = await cs.reconcileSovereigntyCampaigns({ nowMs: 1000 });
          assert.ok(Array.isArray(result.visited), JSON.stringify(extra));
          assert.strictEqual(interop.seen.length, 7, JSON.stringify(extra));
          assert.strictEqual(yields, 0);
          assert.ok(!lines.some((l) => l.includes("mirror presync") || l.includes("mirror reuse")), lines.join("|"));
        });
      }
    }));

  test("sov-boot-skip-read: scheduled_jobs read maps live campaign ticks; missing file, table or store gives ok:false", () => {
    const missingStore = createJobsReader(path.join(os.tmpdir(), "x", "server", "src", "services", "sovereignty", "sovCampaignState.js"),
      { cache: {} })(JOB_TYPE, 0);
    assert.deepStrictEqual(missingStore, { ok: false, reason: "no_sqlite_store" });
    const csFile = path.join(os.tmpdir(), "y", "server", "src", "services", "sovereignty", "sovCampaignState.js");
    const storeFile = path.resolve(path.dirname(csFile), "..", "..", "gameStore", "sqliteStore.js");
    const noPath = createJobsReader(csFile, { cache: { [storeFile]: { loaded: true, exports: { getDatabasePath: () => null } } },
      driverOf: () => function Database() {} })(JOB_TYPE, 0);
    assert.deepStrictEqual(noPath, { ok: false, reason: "no_db_path" });
    const Database = sqliteDriver(SERVER_SRC);
    if (!Database) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-sovboot-db-"));
    try {
      assert.strictEqual(readCampaignJobs(path.join(dir, "missing.sqlite"), JOB_TYPE, 0, Database).ok, false);
      const dbPath = path.join(dir, "evejs.sqlite");
      const writer = new Database(dbPath);
      try {
        writer.pragma("journal_mode = WAL");
        assert.strictEqual(readCampaignJobs(dbPath, JOB_TYPE, 0, Database).ok, false, "no table");
        writer.exec(`CREATE TABLE scheduled_jobs (
  job_key TEXT PRIMARY KEY NOT NULL CHECK (length(job_key) BETWEEN 1 AND 320),
  job_type TEXT NOT NULL CHECK (length(job_type) BETWEEN 1 AND 160),
  due_unix_ms INTEGER NOT NULL CHECK (due_unix_ms BETWEEN 0 AND 9007199254740991),
  state TEXT NOT NULL CHECK (state IN ('scheduled', 'running', 'dead-letter')),
  attempts INTEGER NOT NULL CHECK (attempts BETWEEN 0 AND 9007199254740991),
  lease_token TEXT,
  lease_until_unix_ms INTEGER NOT NULL CHECK (lease_until_unix_ms BETWEEN 0 AND 9007199254740991),
  last_error TEXT,
  dead_lettered_unix_ms INTEGER NOT NULL CHECK (dead_lettered_unix_ms BETWEEN 0 AND 9007199254740991),
  created_unix_ms INTEGER NOT NULL CHECK (created_unix_ms BETWEEN 0 AND 9007199254740991),
  updated_unix_ms INTEGER NOT NULL CHECK (updated_unix_ms BETWEEN 0 AND 9007199254740991),
  payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version = 1),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json))
) STRICT;`);
        const insert = writer.prepare("INSERT INTO scheduled_jobs (job_key, job_type, due_unix_ms, state, attempts, lease_until_unix_ms," +
          " dead_lettered_unix_ms, created_unix_ms, updated_unix_ms, payload_json) VALUES (?, ?, 1, ?, 0, 0, 0, 1, 1, ?)");
        insert.run(`${JOB_PREFIX}101:e1`, JOB_TYPE, "scheduled", JSON.stringify({ targetID: 101, captureEpoch: "e1" }));
        insert.run(`${JOB_PREFIX}107:e7`, JOB_TYPE, "running", JSON.stringify({ targetID: 107, captureEpoch: "e7" }));
        insert.run(`${JOB_PREFIX}103:e3`, JOB_TYPE, "dead-letter", JSON.stringify({ targetID: 103, captureEpoch: "e3" }));
        insert.run(`${JOB_PREFIX}108:900`, JOB_TYPE, "scheduled", JSON.stringify({ targetID: 108 }));
        insert.run("ess:1", "ess.settlement", "scheduled", JSON.stringify({ captureEpoch: "e1" }));
        const read = readCampaignJobs(dbPath, JOB_TYPE, 100, Database);
        assert.strictEqual(read.ok, true, JSON.stringify(read));
        assert.deepStrictEqual([...read.jobs.entries()].sort(), [
          [`${JOB_PREFIX}101:e1`, { state: "scheduled", captureEpoch: "e1" }],
          [`${JOB_PREFIX}107:e7`, { state: "running", captureEpoch: "e7" }],
          [`${JOB_PREFIX}108:900`, { state: "scheduled", captureEpoch: "" }],
        ]);
      } finally {
        writer.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("sov-boot-skip-vendor-facts: destructured exports, list before the first await, job key = jobID, handler ensure", () => {
    const cs = src("services/sovereignty/sovCampaignState.js").replace(/\r\n/g, "\n");
    assert.ok(/listAllSovereigntySystemStates,\n[^}]*\} = require\(path\.join\(__dirname, "\.\/sovState"\)\);/.test(cs), "listAll destructured");
    assert.ok(cs.includes("const {\n  syncSovereigntyStructureRuntime,\n} = require(path.join(__dirname, \"./sovSpaceInterop\"));"));
    const at = cs.indexOf("async function reconcileSovereigntyCampaigns(options = {}) {");
    assert.ok(at >= 0);
    const listAt = cs.indexOf("const canonicalSystems = listAllSovereigntySystemStates();", at);
    const awaitAt = cs.indexOf("await ", at);
    assert.ok(listAt > at && listAt < awaitAt, `${listAt} < ${awaitAt}`);
    const loop = cs.slice(listAt, awaitAt);
    assert.ok(loop.includes("for (const system of canonicalSystems) {\n    const mirrorRepair = syncSovereigntyStructureRuntime(system, {" +
      "\n      broadcast: false,\n      syncScene: false,\n    });\n    if (!mirrorRepair || mirrorRepair.success === false) {"), "mirror repair options");
    assert.ok(loop.includes("for (const structure of system.structures || []) {"));
    assert.ok(cs.includes("const DURABLE_CAMPAIGN_TICK_JOB_TYPE = \"sovereignty.campaign-tick\";"));
    const exportsAt = cs.indexOf("module.exports = {");
    for (const name of ["DURABLE_CAMPAIGN_TICK_JOB_TYPE,", "buildCampaignTickJob,", "reconcileSovereigntyCampaigns,"]) {
      assert.ok(cs.indexOf(`  ${name}`, exportsAt) > exportsAt, name);
    }
    assert.ok(cs.includes("`${DURABLE_CAMPAIGN_TICK_JOB_PREFIX}${Number(state.targetID)}:` +\n        " +
      "`${String(state.captureEpoch || state.vulnerableStartMs)}`,"));
    const h = cs.indexOf("function handleDurableSovereigntyCampaignTick(");
    const body = cs.slice(h, at);
    assert.ok(h > 0 && h < at, "handler precedes reconcile");
    assert.ok(body.includes("String(job.jobID || \"\") !== expected.jobID ||\n    " +
      "String(payload.captureEpoch || \"\") !== String(state.captureEpoch || \"\")"), "handler match");
    const idle = body.indexOf("if (state.phase === \"secure\" || state.phase === \"vulnerable\") {");
    assert.ok(idle > 0 && body.indexOf("const ensured = ensureOwnedHubVulnerability({", idle) > idle, "handler ensure");
    assert.ok(cs.includes("function getHubMetadata(structure) {\n  const flags = structure && structure.devFlags;\n" +
      "  const state = flags && flags.sovereigntyOwnedHubCapture;"));
    assert.ok(cs.includes("  const state = flags && flags.sovereigntyCampaign;"));
    const st = src("services/sovereignty/sovState.js").replace(/\r\n/g, "\n");
    assert.ok(st.includes("function listAllSovereigntySystemStates() {\n  ensureLoaded();\n  return Object.values(tableCache.systems || {})"));
    assert.ok(st.includes("    : Object.values(tableCache.systems || {});"), "findSovereigntyStructureByID reads the same table cache");
    assert.ok(/\n {2}syncSovereigntyStructureRuntime,\r?\n/.test(src("services/sovereignty/sovSpaceInterop.js")));
    assert.ok(src("services/sovereignty/sovConstants.js").includes(`const TYPE_INFRASTRUCTURE_HUB = ${TYPE_INFRASTRUCTURE_HUB};`));
    const worker = src("services/scheduler/durableSchedulerProcess.worker.js").replace(/\r\n/g, "\n");
    assert.ok(worker.includes("const TABLE_NAME = \"scheduledJobs\";"));
    assert.ok(worker.includes("const result = database.write(TABLE_NAME, `/${jobID}`, cloneValue(job));"), "writeJob key = jobID");
    const ddl = src("gameStore/shared-schema/002-scheduled-jobs.sql").replace(/\r\n/g, "\n");
    assert.ok(ddl.includes("  SELECT job_key AS key,") && ddl.includes("    NEW.json -> '$.payload'"));
    assert.ok(ddl.includes("state TEXT NOT NULL CHECK (state IN ('scheduled', 'running', 'dead-letter')),"));
    assert.ok(/\n {2}getDatabasePath,\r?\n/.test(src("gameStore/sqliteStore.js")));
    assert.ok(src("services/scheduler/productionSchedulerRuntime.js").includes("sovereigntyCampaignOwner.reconcileSovereigntyCampaigns(),"));
  });

  test("sov-boot-skip-drift: the probe disables a hook whose campaign module never loaded, state is waiting until attached", () => {
    withTree((tree) => {
      const lines = [];
      const skip = loader.installSovBootSkipHook(baseConfig, { cache: {}, log: (l) => lines.push(l), readJobs: () => ({ ok: false }) });
      require(path.join(tree.sov, "sovState.js"));
      const state = { gameSeen: false, sovBootSkip: skip };
      assert.strictEqual(loader.sovBootSkipStateText(skip), "waiting");
      assert.strictEqual(loader.checkSovBootSkipDrift(state), false, "game not seen yet");
      state.gameSeen = true;
      assert.strictEqual(loader.checkSovBootSkipDrift(state), true);
      assert.deepStrictEqual(lines, ["WARN sovBootSkip disabled: drift (DRIFT: not hooked: sovCampaignState)"]);
      assert.strictEqual(loader.sovBootSkipStateText(skip), "disabled:drift");
      assert.strictEqual(loader.checkSovBootSkipDrift(state), false, "one line only");
      assert.strictEqual(lines.length, 1);
    });
    withTree((tree) => {
      const lines = [];
      const skip = loader.installSovBootSkipHook(baseConfig, { cache: {}, log: (l) => lines.push(l), readJobs: () => ({ ok: false }) });
      require(path.join(tree.sov, "sovCampaignState.js"));
      assert.strictEqual(loader.checkSovBootSkipDrift({ gameSeen: true, sovBootSkip: skip }), false);
      assert.strictEqual(loader.sovBootSkipStateText(skip), "on");
      assert.ok(!lines.some((l) => l.startsWith("WARN")), lines.join("|"));
    });
  });

  test("sov-boot-skip-flag-off: no hook, the exports stay the vendor functions", () => {
    withTree((tree) => {
      const before = Module._load;
      assert.strictEqual(loader.installSovBootSkipHook({ ...baseConfig, sovBootSkip: false }, { cache: {} }), null);
      assert.strictEqual(Module._load, before);
      const cs = require(path.join(tree.sov, "sovCampaignState.js"));
      const st = require(path.join(tree.sov, "sovState.js"));
      const interop = require(path.join(tree.sov, "sovSpaceInterop.js"));
      for (const fn of [cs.reconcileSovereigntyCampaigns, st.listAllSovereigntySystemStates, interop.syncSovereigntyStructureRuntime,
        cs.listAllSovereigntySystemStates, cs.syncSovereigntyStructureRuntime]) {
        assert.strictEqual(fn[MARKER], undefined, fn.name);
      }
      assert.strictEqual(cs.syncSovereigntyStructureRuntime, interop.syncSovereigntyStructureRuntime);
    });
    withTree((tree) => {
      loader.installSovBootSkipHook(baseConfig, { cache: {}, log: () => {}, readJobs: () => ({ ok: false, reason: "x" }) });
      const cs = require(path.join(tree.sov, "sovCampaignState.js"));
      for (const fn of [cs.reconcileSovereigntyCampaigns, cs.listAllSovereigntySystemStates, cs.syncSovereigntyStructureRuntime]) {
        assert.strictEqual(typeof fn[MARKER], "function", fn.name);
      }
    });
  });
}

module.exports = { register };
