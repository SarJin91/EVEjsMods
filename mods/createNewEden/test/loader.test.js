"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DEFAULTS, loadConfig } = require("../config");
const { install } = require("../loader");
const { DELIVERY_KEY } = require("../lib/adapter/clientDelivery");
const { SERVICE_NAME } = require("../lib/adapter/clientService");
const { seasonFileOf } = require("../lib/season");
const { MOD_DIR, REPO_ROOT, approveSmallGalaxy, removeDir, serverTables, smallGalaxy, tempDir } = require("./helpers");

const SRC = path.join(path.parse(MOD_DIR).root, "game", "server", "src");
const SHARED = path.join(SRC, "services", "_shared");
const REFERENCE = path.join(SHARED, "referenceData.js");
const PARENT = { filename: path.join(SRC, "main.js") };
const ON = { ...DEFAULTS, enabled: true, galaxyEnabled: true };
const DELIVERY_TEXT = "'login'";

function referenceModule() {
  const tables = serverTables(smallGalaxy().universe);
  return { readStaticTable: (name) => tables[name], readStaticRows: (name) => tables[name][name] };
}

function fakeServer(files) {
  const modules = { [REFERENCE]: referenceModule(),
    [path.join(SHARED, "newCharacterStartOverride.js")]: { NEW_CHARACTER_START_OVERRIDE: { stationID: 1, solarSystemID: 2,
      stationName: "Old station", solarSystemName: "Old" } },
    [path.join(SRC, "gameStore", "index.js")]: {},
    [path.join(SRC, "services", "baseService.js")]: class BaseService { constructor(name) { this.name = name; } },
    ...files };
  const services = new Map();
  const world = { database: { _processRole: "world" }, serviceManager: {
    register: (service) => services.set(service.name, service), lookup: (name) => services.get(name) || null } };
  modules[path.join(SRC, "bootstrap.js")] = { bootWorld: () => Promise.resolve(world) };
  const api = {
    _cache: {},
    _resolveFilename: (request, parent) => path.resolve(path.dirname(parent.filename), `${request}.js`),
    _load(request, parent) {
      const file = api._resolveFilename(request, parent);
      api._cache[file] = { loaded: true, exports: modules[file] };
      return modules[file];
    },
    prototype: { _compile() {} },
  };
  return { api, services };
}

function start(server, overrides = {}) {
  const logs = [];
  const globalObj = {};
  const logger = { log: (line) => logs.push(line), logError: (line, err) => logs.push(`${line}: ${err}`), debug() {} };
  const result = install({ settings: ON, env: { EVEJS_GAMESTORE_OWNER_ROLE: "world" }, isMainThread: true, logger,
    globalObj, moduleApi: server.api, ...overrides });
  return { result, logs, globalObj };
}

async function boot(server) {
  for (const name of ["./gameStore/index", "./services/baseService"]) server.api._load(name, PARENT);
  await server.api._load("./bootstrap", PARENT).bootWorld();
  await new Promise(setImmediate);
}

async function withSeason(fn) {
  const dataDir = tempDir("loader");
  try {
    assert.deepEqual(approveSmallGalaxy(seasonFileOf(dataDir)), { ok: true });
    await fn(dataDir);
  } finally {
    removeDir(dataDir);
  }
}

module.exports = ({ test }) => {
  test("the mod is off by default and changes nothing in the server", () => {
    const { settings, warnings } = loadConfig({ env: { EVEJS_DATA_ROOT: path.join(SRC, "missing") } });
    assert.deepEqual([settings.enabled, settings.galaxyEnabled, warnings], [false, false, []]);
    for (const [changed, reason] of [[{}, "disabled"], [{ enabled: true }, "galaxy_disabled"],
      [{ galaxyEnabled: true }, "disabled"]]) {
      const server = fakeServer();
      const { _load } = server.api;
      const { _compile } = server.api.prototype;
      const { result, logs, globalObj } = start(server, { settings: { ...DEFAULTS, ...changed } });
      assert.deepEqual([result, logs], [{ ok: false, reason }, []]);
      assert.equal(server.api._load, _load);
      assert.equal(server.api.prototype._compile, _compile);
      assert.deepEqual(Reflect.ownKeys(globalObj), []);
    }
    const env = { EVEJS_DATA_ROOT: path.join(SRC, "missing"), EVEJS_CREATE_NEW_EDEN_ENABLED: "1",
      EVEJS_CREATE_NEW_EDEN_GALAXY_ENABLED: "on", EVEJS_CREATE_NEW_EDEN_MAX_CLIENT_DATA_BYTES: "0" };
    const changed = loadConfig({ env });
    assert.deepEqual([changed.settings.enabled, changed.settings.galaxyEnabled, changed.settings.maxClientDataBytes,
      changed.warnings.length], [true, true, 98304, 1]);
  });

  test("a wrong value of the enable key leaves the mod off and is logged at once", () => {
    const logs = [];
    const env = { EVEJS_DATA_ROOT: path.join(SRC, "missing"), EVEJS_CREATE_NEW_EDEN_ENABLED: "yess" };
    const { api } = fakeServer();
    const result = install({ env, moduleApi: api, globalObj: {}, isMainThread: true,
      logger: { log: (line) => logs.push(line), logError: (line) => logs.push(line) } });
    assert.deepEqual(result, { ok: false, reason: "disabled" });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /^config: warning - EVEJS_CREATE_NEW_EDEN_ENABLED /);
  });

  test("the galaxy refuses static data that is loaded too early or has another shape", () => withSeason(async (dataDir) => {
    const early = fakeServer();
    const { _load } = early.api;
    early.api._load("./services/_shared/referenceData", PARENT);
    const refused = start(early, { dataDir });
    assert.deepEqual([refused.result, refused.logs],
      [{ ok: false, reason: "ALREADY_LOADED" }, ["create new eden: off - ALREADY_LOADED"]]);
    assert.equal(early.api._load, _load);

    const readers = referenceModule();
    const drifted = Object.freeze({ readStaticTable: readers.readStaticTable });
    const locked = Object.freeze({ ...readers });
    for (const shape of [drifted, locked]) {
      const server = fakeServer({ [REFERENCE]: shape });
      const run = start(server, { dataDir });
      assert.equal(server.api._load("./services/_shared/referenceData", PARENT).readStaticTable,
        readers.readStaticTable);
      await boot(server);
      assert.deepEqual(run.logs, ["create new eden: off - SHAPE_DRIFT"]);
      assert.equal(server.services.size, 0);
      assert.equal(run.globalObj[DELIVERY_KEY].isReady(), false);
    }
  }));

  test("the galaxy works under a later wrap of the same readers and starts its client part", () => withSeason(async (dataDir) => {
    const server = fakeServer();
    const { result, logs, globalObj } = start(server, { dataDir });
    assert.equal(result.ok, true);
    const inner = server.api._load;
    let reads = 0;
    server.api._load = function laterMod(request) {
      const loaded = inner.apply(this, arguments);
      if (/referenceData$/.test(request) && !loaded.later) {
        const { readStaticRows } = loaded;
        Object.assign(loaded, { later: true, readStaticRows: (name) => { reads += 1; return readStaticRows(name); } });
      }
      return loaded;
    };
    const { readStaticRows } = server.api._load("./services/_shared/referenceData", PARENT);
    const [link] = smallGalaxy().galaxy.links;
    assert.equal(readStaticRows("stargates").find((row) => row.itemID === link.gateA).destinationSolarSystemID, link.b);
    assert.equal(reads, 1);
    const login = Buffer.concat([Buffer.from([0x74, DELIVERY_TEXT.length, 0, 0, 0]), Buffer.from(DELIVERY_TEXT)]);
    assert.equal(globalObj[DELIVERY_KEY].compose(login, 1), login, "nothing is sent before the world is ready");
    await boot(server);
    assert.match(logs[0], /^create new eden: on \(seed alpha, 400 systems, /);
    assert.deepEqual(logs.slice(1), ["create new eden: client part ready"]);
    const service = server.services.get(SERVICE_NAME);
    const reply = Object.fromEntries(service.Handle_GetGalaxy([""], { characterID: 5 }).entries);
    assert.deepEqual([reply.ok, reply.hash], [true, result.ctx.season.contentHash]);
    assert.deepEqual(service.Handle_ReportClient([Buffer.from("names:ok 4 gates, 2 ms|other:ok")], { characterID: 5 }).entries,
      [["ok", true], ["logged", 1]]);
    assert.equal(logs.at(-1), "CLIENT:names:ok 4 gates, 2 ms (character 5)");
    assert.ok(globalObj[DELIVERY_KEY].compose(login, 1).length > login.length);
    assert.equal(start(server, { globalObj, dataDir }).result.reason, "already_installed");

    const full = fakeServer();
    const large = start(full, { dataDir, settings: { ...ON, maxClientDataBytes: 1000 } });
    full.api._load("./services/_shared/referenceData", PARENT);
    await boot(full);
    assert.match(large.logs.at(-1), /^create new eden: client part off - DATA_TOO_LARGE: \d+ bytes$/);
    assert.deepEqual([full.services.size, large.globalObj[DELIVERY_KEY].isReady()], [0, false]);
  }));

  test("the Docker start loads the mod in both blocks before any mod that reads static data", () => {
    const text = fs.readFileSync(path.join(REPO_ROOT, "docker", "entrypoint.sh"), "utf8");
    const mods = [...text.matchAll(/--require \/app\/mods\/(\S+\.js)/g)].map((match) => match[1]);
    const starts = mods.flatMap((name, index) => (name === "createNewEden/loader.js" ? [index] : []));
    assert.equal(starts.length, 2);
    for (const index of starts) {
      assert.deepEqual(mods.slice(index - 3, index + 2), ["sharedStorePerfFix/loader.js", "scenePerfFix/loader.js",
        "hotPathPerf/loader.js", "createNewEden/loader.js", "livingNewEden/clientHook.js"]);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_DIR, "evejs-launcher.mod.json"), "utf8"));
    assert.equal(manifest.requires, undefined);
    assert.equal(manifest.version, require("../loader").MOD_VERSION);
    for (const field of manifest.settings.fields) assert.equal(field.default, DEFAULTS[field.key[0]], field.id);
  });
};
