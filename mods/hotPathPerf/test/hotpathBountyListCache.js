"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const {
  censusBountySources, createBountyListCache, isEmptyIdList, MARKER, TABLES,
} = require("../lib/bountyListCache");
const { loadConfig } = require("../config");
const { PRESETS } = require("../lib/presetTable");

const ON = Object.freeze({ bountyListCache: true, bountyListCacheMaxEntries: 32, bountyListCacheParityCheck: false });
const PROXY_REL = "services/bounty/bountyProxyService.js";
const STATE_REL = "services/bounty/playerBountyState.js";
const CHAR_REL = "services/character/characterState.js";

const FAKE_STORE = [
  "\"use strict\";",
  "const tables = new Map();",
  "const generations = new Map();",
  "const counters = { repoReads: {}, getPools: 0, killRightCalls: [] };",
  "function seed(table, data) { tables.set(table, data); }",
  "function reload(table) { tables.set(table, JSON.parse(JSON.stringify(tables.get(table)))); }",
  "function tableExists(table) { return tables.has(table); }",
  "function read(table, p) {",
  "  if (!tables.has(table)) return { success: false, errorMsg: \"TABLE_NOT_FOUND\" };",
  "  const root = tables.get(table);",
  "  if (p === \"/\") return { success: true, data: root };",
  "  const key = p.replace(/^\\//, \"\");",
  "  return key in root ? { success: true, data: root[key] } : { success: false, errorMsg: \"ENTRY_NOT_FOUND\" };",
  "}",
  "function write(table, p, value) {",
  "  const key = p.replace(/^\\//, \"\");",
  "  tables.get(table)[key] = value;",
  "  generations.set(table, (generations.get(table) || 0) + 1);",
  "  return { success: true };",
  "}",
  "function remove(table, p) {",
  "  delete tables.get(table)[p.replace(/^\\//, \"\")];",
  "  generations.set(table, (generations.get(table) || 0) + 1);",
  "  return { success: true };",
  "}",
  "function getTableWriteGeneration(table) { return generations.get(table) || 0; }",
  "module.exports = { seed, reload, tableExists, read, write, remove, getTableWriteGeneration, counters };",
  "",
].join("\n");

const FAKE_REPO = [
  "\"use strict\";",
  "const path = require(\"path\");",
  "const store = require(path.join(__dirname, \"index\"));",
  "function createTableRepository() {",
  "  return {",
  "    read(table, p) {",
  "      const key = `${table}${p}`;",
  "      store.counters.repoReads[key] = (store.counters.repoReads[key] || 0) + 1;",
  "      return store.read(table, p);",
  "    },",
  "    write: store.write,",
  "  };",
  "}",
  "module.exports = { createTableRepository };",
  "",
].join("\n");

const FAKE_STATE = [
  "\"use strict\";",
  "const path = require(\"path\");",
  "const store = require(path.join(__dirname, \"../../gameStore/index\"));",
  "function getPools(ids) {",
  "  store.counters.getPools += 1;",
  "  const pools = store.read(\"playerBounties\", \"/\").data.pools;",
  "  const characters = store.read(\"characters\", \"/\").data;",
  "  return ids.map((id) => {",
  "    const pool = pools[String(id)] || { targetID: id, bounty: 0 };",
  "    const owner = characters[String(id)] || {};",
  "    return { ...pool, corporationID: owner.corporationID || 0, allianceID: owner.allianceID || 0 };",
  "  });",
  "}",
  "module.exports = { getPools };",
  "",
].join("\n");

const FAKE_KILL_RIGHTS = [
  "\"use strict\";",
  "const path = require(\"path\");",
  "const store = require(path.join(__dirname, \"../../gameStore/index\"));",
  "function listAvailableKillRightsOnCharacters(ids, owners) {",
  "  store.counters.killRightCalls.push([ids.slice(), owners.slice()]);",
  "  const rights = store.read(\"killRights\", \"/\").data;",
  "  return ids.filter((id) => rights[String(id)]).map((id) => rights[String(id)]);",
  "}",
  "module.exports = { listAvailableKillRightsOnCharacters };",
  "",
].join("\n");

const FAKE_HELPERS = [
  "\"use strict\";",
  "function buildList(items = []) { return { type: \"list\", items }; }",
  "function buildKeyVal(entries = []) { return { type: \"object\", name: \"util.KeyVal\", args: { type: \"dict\", entries } }; }",
  "function buildFiletimeLong(raw = null) { return { type: \"long\", value: BigInt(raw === null ? 1 : raw) }; }",
  "module.exports = { buildList, buildKeyVal, buildFiletimeLong };",
  "",
].join("\n");

const FAKE_FILES = Object.freeze({
  "services/baseService.js": "\"use strict\";\nclass BaseService { constructor(name) { this.name = name; } }\nmodule.exports = BaseService;\n",
  "utils/logger.js": "\"use strict\";\nconst noop = () => {};\nmodule.exports = { debug: noop, info: noop, warn: noop, error: noop };\n",
  "common/machoErrors.js": "\"use strict\";\nmodule.exports = { throwWrappedUserError(name) { throw new Error(name); } };\n",
  "services/account/walletState.js": "\"use strict\";\nmodule.exports = { JOURNAL_ENTRY_TYPE: {}, adjustCharacterBalanceAsync() {}, " +
    "buildNotEnoughMoneyUserErrorValues() { return {}; }, getCharacterWallet() { return null; } };\n",
  "services/bounty/bountyNotifications.js": "\"use strict\";\nconst noop = () => {};\nmodule.exports = { notifyBountyPlacedOnAlliance: noop, " +
    "notifyBountyPlacedOnCharacter: noop, notifyBountyPlacedOnCorporation: noop };\n",
  "services/bounty/killRightNotifications.js": "\"use strict\";\nconst noop = () => {};\nmodule.exports = { notifyKillRightAvailable: noop, " +
    "notifyKillRightForYouSold: noop, notifyKillRightUnavailable: noop };\n",
  "services/_shared/serviceHelpers.js": FAKE_HELPERS,
  "gameStore/index.js": FAKE_STORE,
  "gameStore/tableRepository.js": FAKE_REPO,
  "services/bounty/playerBountyState.js": FAKE_STATE,
  "services/bounty/killRightState.js": FAKE_KILL_RIGHTS,
});

function seedStore(store) {
  store.seed("characters", {
    90000001: { corporationID: 98000001, allianceID: 99000001 },
    90000002: { corporationID: 98000002 },
    90000003: { corporationID: 98000001, allianceID: 99000001 },
  });
  store.seed("playerBounties", { pools: { 90000001: { targetID: 90000001, bounty: 5000000 }, 98000002: { targetID: 98000002, bounty: 7 } } });
  store.seed("corporations", { records: {} });
  store.seed("alliances", { records: {} });
  store.seed("killRights", { 90000002: { killRightID: 11, fromID: 90000001, toID: 90000002, expiryTime: 1337, price: 5 } });
}

function makeTree(SERVER_SRC, tamperProxy) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpathBountyList-"));
  const src = path.join(root, "server", "src");
  const put = (rel, text) => {
    const file = path.join(src, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  for (const [rel, text] of Object.entries(FAKE_FILES)) put(rel, text);
  const proxyText = fs.readFileSync(path.join(SERVER_SRC, PROXY_REL), "utf8");
  const proxy = put(PROXY_REL, tamperProxy ? tamperProxy(proxyText) : proxyText);
  const real = {
    [path.join(src, ...STATE_REL.split("/"))]: fs.readFileSync(path.join(SERVER_SRC, STATE_REL), "utf8"),
    [path.join(src, ...CHAR_REL.split("/"))]: fs.readFileSync(path.join(SERVER_SRC, CHAR_REL), "utf8"),
  };
  const readSource = (file) => real[path.resolve(file)] !== undefined ? real[path.resolve(file)] : fs.readFileSync(file, "utf8");
  const store = require(path.join(src, "gameStore", "index.js"));
  seedStore(store);
  return { root, src, proxy, store, readSource };
}

function dropTree(tree) {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(tree.root)) delete require.cache[key];
  }
  fs.rmSync(tree.root, { recursive: true, force: true });
}

const PILOT = Object.freeze({ characterID: 90000001, corporationID: 98000001, allianceID: 99000001 });

function register({ test, loader, SERVER_SRC }) {
  const readReal = (rel) => fs.readFileSync(path.join(SERVER_SRC, rel), "utf8");

  function withService(run) {
    const previousLoad = Module._load;
    const tree = makeTree(SERVER_SRC);
    try {
      const lines = [];
      const cache = loader.installBountyListCacheHook(ON, { log: (line) => lines.push(line), cache: {}, readSource: tree.readSource });
      const Service = require(tree.proxy);
      const svc = new Service();
      const store = tree.store;
      const vendor = (args, session = PILOT) => Service.prototype.Handle_GetBountiesAndKillRights[MARKER].call(svc, args, session);
      const ask = (args = [[], []], session = PILOT) => {
        const before = store.counters.repoReads["characters/"] || 0;
        const answer = svc.Handle_GetBountiesAndKillRights(args, session);
        return { answer, scans: (store.counters.repoReads["characters/"] || 0) - before };
      };
      const patchCharacter = (id, fields) =>
        store.write("characters", `/${id}`, { ...store.read("characters", `/${id}`).data, ...fields });
      run({ tree, cache, lines, svc, store, vendor, ask, patchCharacter });
    } finally {
      Module._load = previousLoad;
      dropTree(tree);
    }
  }

  test("BLC5 projection: a write that leaves IDs, corporations and alliances alone keeps the entries of every session", () => {
    withService(({ cache, store, vendor, ask, patchCharacter }) => {
      const other = { characterID: 90000002, corporationID: 98000002 };
      assert.strictEqual(ask().scans, 1);
      assert.strictEqual(ask([[], []], other).scans, 1);
      patchCharacter(90000001, { balance: 125 });
      const afterBalance = ask();
      assert.strictEqual(afterBalance.scans, 0, "a balance write does not repeat the scan");
      assert.deepStrictEqual(afterBalance.answer, vendor([[], []]));
      const otherAfter = ask([[], []], other);
      assert.strictEqual(otherAfter.scans, 0);
      assert.deepStrictEqual(otherAfter.answer, vendor([[], []], other));
      assert.strictEqual(cache.snapshot().kept, 2);
      assert.strictEqual(ask().scans, 0);
      assert.strictEqual(cache.snapshot().kept, 2, "the new version was adopted");
      store.reload("characters");
      assert.strictEqual(ask().scans, 0, "a reload with the same owners keeps the entry");
      const window = cache.snapshot();
      assert.deepStrictEqual([window.kept, window.misses, window.stale], [3, 2, 0]);

      patchCharacter(90000001, { balance: 250 });
      store.write("playerBounties", "/pools", { 90000003: { targetID: 90000003, bounty: 9 } });
      const afterBounty = ask();
      assert.strictEqual(afterBounty.scans, 1, "a bounty write together with a balance write is a miss");
      assert.deepStrictEqual(afterBounty.answer, vendor([[], []]));
      assert.deepStrictEqual(cache.snapshot().staleBy, [0, 1, 0, 0], "only the bounty table is blamed");
    });
  });

  test("BLC9 wire format: a client set() is cached and every argument shape is classified as the vendor reads it", () => {
    const { marshalEncode, marshalDecode } = require(path.join(SERVER_SRC, "network/tcp/utils/marshal.js"));
    const clientSet = (ids) => marshalDecode(marshalEncode({
      type: "objectex1", header: [{ type: "token", value: "__builtin__.set" }, [{ type: "list", items: ids }]], list: [], dict: [],
    }));
    withService(({ cache, store, vendor, ask, patchCharacter }) => {
      const args = [clientSet([90000002, 90000003]), clientSet([90000002])];
      assert.strictEqual(args[0].type, "objectex1");
      const first = ask(args);
      assert.strictEqual(first.scans, 1);
      assert.strictEqual(first.answer[0].items.length, 7, "the vendor answers a set with every owner");
      patchCharacter(90000001, { securityStatus: -1 });
      const afterKill = ask(args);
      assert.strictEqual(afterKill.scans, 0, "a kill does not repeat the owner scan");
      assert.deepStrictEqual(afterKill.answer, vendor(args));
      store.write("playerBounties", "/pools", { 90000002: { targetID: 90000002, bounty: 77 } });
      const afterBounty = ask(args);
      assert.strictEqual(afterBounty.scans, 1);
      assert.deepStrictEqual(afterBounty.answer, vendor(args));
      assert.strictEqual(cache.snapshot().passthrough, 0);

      const nest = (value, depth) => (depth === 0 ? value : [nest(value, depth - 1)]);
      const shapes = [
        undefined, null, [], 0, 5, 5n, 1.5, "", " ", "7", "x", true, new Set(), new Set([4]), [null, []], [[90000001]], nest(5, 8), nest(5, 9),
        { type: "list", items: [] }, { type: "list", items: [3] }, { type: "set", items: [3] }, { type: "list" },
        { type: "objectex1", header: [1], list: [], dict: [] }, { type: "objectex2", list: [6] }, { type: "objectex1", header: [1] },
        { type: "object", args: [] }, { type: "object", args: [8] }, { type: "object" },
        { type: "dict", entries: [] }, { type: "dict", entries: [[1, "a"]] }, { type: "dict", entries: [["a", 1]] },
        { type: "int", value: 9 }, { type: "long", value: 9n }, { type: "token", value: "abc" }, { type: "other", value: 9 }, {},
      ];
      const reads = () => store.counters.repoReads["characters/"] || 0;
      for (const [index, shape] of shapes.entries()) {
        const before = reads();
        vendor([shape, []]);
        assert.strictEqual(isEmptyIdList(shape), reads() > before, `shape ${index}`);
      }
    });
  });

  const CHANGES = [
    ["corporation change", ({ patchCharacter }) => patchCharacter(90000002, { corporationID: 98000007 })],
    ["alliance change", ({ patchCharacter }) => patchCharacter(90000002, { allianceID: 99000007 })],
    ["added character", ({ store }) => store.write("characters", "/90000004", { corporationID: 98000001 })],
    ["removed character", ({ store }) => store.remove("characters", "/90000003")],
  ];
  for (const [label, change] of CHANGES) {
    test(`BLC6 projection: ${label} after a kept entry is a miss with the vendor answer`, () => {
      withService((ctx) => {
        const first = ctx.ask().answer;
        ctx.patchCharacter(90000001, { balance: 1 });
        assert.strictEqual(ctx.ask().scans, 0, "the balance write keeps the entry");
        change(ctx);
        const changed = ctx.ask();
        assert.strictEqual(changed.scans, 1);
        assert.deepStrictEqual(changed.answer, ctx.vendor([[], []]));
        assert.notDeepStrictEqual(changed.answer, first);
        assert.strictEqual(ctx.cache.snapshot().stale, 1);
      });
    });
  }

  test("BLC7 projection: a write landing during the comparison ends in a miss", () => {
    withService(({ cache, store, vendor, ask, patchCharacter }) => {
      ask();
      patchCharacter(90000001, { balance: 1 });
      assert.strictEqual(ask().scans, 0, "the balance write keeps the entry");
      let armed = true;
      const last = { allianceID: 99000001 };
      Object.defineProperty(last, "corporationID", {
        enumerable: true,
        get() {
          if (armed) {
            armed = false;
            patchCharacter(90000001, { corporationID: 98000007 });
          }
          return 98000001;
        },
      });
      store.write("characters", "/90000003", last);
      const raced = ask();
      assert.strictEqual(armed, false);
      assert.strictEqual(raced.scans, 1);
      assert.deepStrictEqual(raced.answer, vendor([[], []]));
      assert.strictEqual(cache.snapshot().kept, 1);
      assert.deepStrictEqual(ask().answer, vendor([[], []]));
    });
  });

  test("BLC8 hit path: null arguments are answered, a failure falls back to the vendor", () => {
    withService(({ tree, cache, lines, vendor, ask }) => {
      ask();
      const nullArgs = ask(null);
      assert.strictEqual(nullArgs.scans, 0);
      assert.deepStrictEqual(nullArgs.answer, vendor(null));
      assert.strictEqual(cache.stateText(), "on");

      const killRights = require(path.join(tree.src, "services", "bounty", "killRightState.js"));
      const original = killRights.listAvailableKillRightsOnCharacters;
      killRights.listAvailableKillRightsOnCharacters = () => {
        killRights.listAvailableKillRightsOnCharacters = original;
        throw new Error("boom");
      };
      const fallback = ask([[], [90000002]]);
      assert.strictEqual(fallback.scans, 1);
      assert.deepStrictEqual(fallback.answer, vendor([[], [90000002]]));
      assert.strictEqual(lines[lines.length - 1], "WARN bountyListCache disabled: error (Handle_GetBountiesAndKillRights: boom)");
    });
  });

  test("BLC1 vendor facts: the bounty proxy, bounty state and character state match the fingerprints", () => {
    const texts = { proxyText: readReal(PROXY_REL), stateText: readReal(STATE_REL), charText: readReal(CHAR_REL) };
    assert.deepStrictEqual(censusBountySources(texts), { ok: true, problems: [] });
    const tampered = censusBountySources({ ...texts, stateText: texts.stateText.replace("function getPools(", "function getPools( ") });
    assert.deepStrictEqual(tampered, { ok: false, problems: ["playerBountyState.js getPools"] });
    assert.deepStrictEqual(TABLES, ["characters", "playerBounties", "corporations", "alliances"]);
    assert.strictEqual(isEmptyIdList([]), true);
    assert.strictEqual(isEmptyIdList({ type: "list", items: [] }), true);
    assert.strictEqual(isEmptyIdList([90000001]), false);
  });

  test("BLC2 hook: a repeated empty bounty request skips the owner scan, stays identical to the vendor and refreshes on writes", () => {
    const previousLoad = Module._load;
    const tree = makeTree(SERVER_SRC);
    try {
      const lines = [];
      const cache = loader.installBountyListCacheHook(ON, { log: (line) => lines.push(line), cache: {}, readSource: tree.readSource });
      assert.strictEqual(loader.bountyListCacheStateText(cache), "waiting");
      const Service = require(tree.proxy);
      assert.strictEqual(loader.bountyListCacheStateText(cache), "on");
      assert.deepStrictEqual(lines, ["bountyListCache: on maxEntries=32 parity=false"]);
      const pair = Service.prototype.Handle_GetBountiesAndKillRights;
      const list = Service.prototype.Handle_GetBounties;
      assert.strictEqual(pair.name, "hotPathPerfBountyList_Handle_GetBountiesAndKillRights");
      const vendorPair = pair[MARKER];
      const vendorList = list[MARKER];
      const svc = new Service();
      const session = { characterID: 90000001, corporationID: 98000001, allianceID: 99000001 };
      const store = tree.store;
      const scans = () => store.counters.repoReads["characters/"] || 0;

      const first = svc.Handle_GetBountiesAndKillRights([[], []], session);
      const second = svc.Handle_GetBountiesAndKillRights([[], []], session);
      assert.strictEqual(scans(), 1, "the second empty request does not scan the characters table");
      assert.strictEqual(store.counters.getPools, 2, "a hit still runs the vendor for the kill rights with one target");
      const reference = vendorPair.call(svc, [[], []], session);
      assert.deepStrictEqual(second, reference);
      assert.deepStrictEqual(first, reference);
      assert.strictEqual(JSON.stringify(second[0]), JSON.stringify(reference[0]));
      second[0].items[0][1].args.entries.push(["junk", 1]);
      assert.deepStrictEqual(svc.Handle_GetBountiesAndKillRights([[], []], session), reference, "a caller cannot change the cache");

      const killRightsBefore = store.counters.killRightCalls.length;
      const withRights = svc.Handle_GetBountiesAndKillRights([[], [90000002]], session);
      assert.strictEqual(store.counters.killRightCalls.length, killRightsBefore + 1, "kill rights are computed on a hit");
      assert.deepStrictEqual(store.counters.killRightCalls[killRightsBefore], [[90000002], [90000001, 98000001, 99000001]]);
      assert.strictEqual(withRights[1].items.length, 1);
      assert.deepStrictEqual(withRights, vendorPair.call(svc, [[], [90000002]], session));

      const scansBeforeList = scans();
      const listFirst = svc.Handle_GetBounties([], session);
      const listSecond = svc.Handle_GetBounties([], session);
      assert.strictEqual(scans(), scansBeforeList, "both handlers share the bounty list of a session");
      assert.deepStrictEqual(listSecond, listFirst);
      assert.deepStrictEqual(listSecond, vendorList.call(svc, [], session));

      const explicit = svc.Handle_GetBountiesAndKillRights([[90000001], []], session);
      assert.deepStrictEqual(explicit, vendorPair.call(svc, [[90000001], []], session));

      const window = cache.snapshot();
      assert.strictEqual(window.misses, 1);
      assert.strictEqual(window.hits, 5);
      assert.strictEqual(window.passthrough, 1);

      store.write("characters", "/90000004", { corporationID: 98000009 });
      const afterCharacter = svc.Handle_GetBountiesAndKillRights([[], []], session);
      assert.ok(afterCharacter[0].items.some(([id]) => id === 90000004), "a new character shows up after a write");
      assert.deepStrictEqual(afterCharacter, vendorPair.call(svc, [[], []], session));

      store.write("playerBounties", "/pools", { 90000003: { targetID: 90000003, bounty: 9 } });
      const afterBounty = svc.Handle_GetBountiesAndKillRights([[], []], session);
      assert.deepStrictEqual(afterBounty, vendorPair.call(svc, [[], []], session));
      assert.ok(afterBounty[0].items.some(([id, payload]) => id === 90000003 && payload.args.entries[1][1] === 9));

      store.reload("corporations");
      const scansBeforeReload = scans();
      svc.Handle_GetBountiesAndKillRights([[], []], session);
      assert.strictEqual(scans(), scansBeforeReload + 1, "a reloaded table root refreshes the entry");
      assert.strictEqual(cache.snapshot().stale, 3);
      assert.match(cache.drainStatsLines()[0], /^stats bountyListCache state=on hits=5 misses=4 stale=3 staleBy=characters:1,playerBounties:1,corporations:1,alliances:0 kept=0 passthrough=1 entries=1 /);
    } finally {
      Module._load = previousLoad;
      dropTree(tree);
    }
  });

  test("BLC3 negative: drift keeps the vendor handlers, flag off installs nothing, the probe flags a missing hook, the LRU and config bounds hold", () => {
    const previousLoad = Module._load;
    const tree = makeTree(SERVER_SRC, (text) => text.replace("function buildKnownBountyOwnerIds(", "function buildKnownBountyOwnerIds( "));
    try {
      const lines = [];
      const cache = loader.installBountyListCacheHook(ON, { log: (line) => lines.push(line), cache: {}, readSource: tree.readSource });
      const Service = require(tree.proxy);
      assert.strictEqual(Service.prototype.Handle_GetBountiesAndKillRights.name, "Handle_GetBountiesAndKillRights");
      assert.strictEqual(loader.bountyListCacheStateText(cache), "disabled:drift");
      assert.deepStrictEqual(lines, ["WARN bountyListCache disabled: drift (bountyProxyService.js buildKnownBountyOwnerIds)"]);
    } finally {
      Module._load = previousLoad;
      dropTree(tree);
    }

    assert.strictEqual(loader.installBountyListCacheHook({ ...ON, bountyListCache: false }, { cache: {} }), null);
    assert.strictEqual(Module._load, previousLoad);
    assert.strictEqual(loader.bountyListCacheStateText(null), "off");

    const probeLines = [];
    try {
      const waiting = loader.installBountyListCacheHook(ON, { log: (line) => probeLines.push(line), cache: {} });
      assert.strictEqual(loader.checkBountyListCacheDrift({ bountyListCache: waiting, gameSeen: false }), false);
      assert.strictEqual(loader.checkBountyListCacheDrift({ bountyListCache: waiting, gameSeen: true }), true);
      assert.strictEqual(loader.bountyListCacheStateText(waiting), "disabled:drift");
      assert.deepStrictEqual(probeLines, ["WARN bountyListCache disabled: drift (not hooked: bountyProxyService)"]);
    } finally {
      Module._load = previousLoad;
    }

    const generations = new Map();
    const rootData = {};
    const store = { read: () => ({ success: true, data: rootData }), getTableWriteGeneration: (t) => generations.get(t) || 0 };
    let calls = 0;
    class Fake {
      Handle_GetBounties() { calls += 1; return { type: "list", items: [] }; }
      Handle_GetBountiesAndKillRights() { calls += 1; return [{ type: "list", items: [] }, { type: "list", items: [] }]; }
    }
    const lru = createBountyListCache({ config: { ...ON, bountyListCacheMaxEntries: 2 }, loadStore: () => store });
    assert.strictEqual(lru.patchService(Fake, "store"), true);
    const svc = new Fake();
    for (const characterID of [1, 2, 3, 1]) svc.Handle_GetBounties([], { characterID });
    assert.strictEqual(calls, 4, "the oldest session was evicted");
    assert.strictEqual(lru.snapshot().evictions, 2);
    assert.strictEqual(lru.status().entries, 2);

    const warnings = [];
    const base = { HOTPATH_PRESET: "none" };
    const defaults = loadConfig({ env: base, overrideValues: {}, warn: (line) => warnings.push(line) });
    assert.deepStrictEqual([defaults.bountyListCache, defaults.bountyListCacheMaxEntries, defaults.bountyListCacheParityCheck],
      [true, 32, false]);
    const env = loadConfig({ env: { ...base, HOTPATH_BOUNTY_LIST_CACHE: "0", HOTPATH_BOUNTY_LIST_CACHE_MAX: "5000",
      HOTPATH_BOUNTY_LIST_CACHE_PARITY: "1" }, overrideValues: {}, warn: (line) => warnings.push(line) });
    assert.deepStrictEqual([env.bountyListCache, env.bountyListCacheMaxEntries, env.bountyListCacheParityCheck], [false, 1024, true]);
    assert.ok(warnings.some((line) => line.startsWith("WARN bountyListCacheMaxEntries=5000 clamped to 1024")), warnings.join("\n"));
    assert.ok(!Object.keys(PRESETS.recommended).some((key) => key.startsWith("bountyListCache")));
  });

  test("BLC4 parity: a hit equal to the vendor answer is counted, a different one disables the cache and returns the vendor answer", () => {
    const rootData = {};
    const store = { read: () => ({ success: true, data: rootData }), getTableWriteGeneration: () => 0 };
    let bounty = 1;
    class Fake {
      Handle_GetBounties() { return { type: "list", items: [[1, bounty]] }; }
      Handle_GetBountiesAndKillRights() { return [{ type: "list", items: [[1, bounty]] }, { type: "list", items: [] }]; }
    }
    const lines = [];
    const cache = createBountyListCache({ config: { ...ON, bountyListCacheParityCheck: true }, log: (line) => lines.push(line),
      loadStore: () => store });
    cache.patchService(Fake, "store");
    const svc = new Fake();
    svc.Handle_GetBounties([], {});
    svc.Handle_GetBounties([], {});
    assert.strictEqual(cache.snapshot().parityChecks, 1);
    bounty = 2;
    assert.deepStrictEqual(svc.Handle_GetBounties([], {}), { type: "list", items: [[1, 2]] });
    assert.strictEqual(cache.stateText(), "disabled:parity");
    assert.deepStrictEqual(lines, ["WARN bountyListCache disabled: parity (Handle_GetBounties session=0|0|0)"]);
  });
}

module.exports = { register };
