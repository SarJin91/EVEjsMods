"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { DEFAULTS } = require("../config");
const { CONTRACT_KEY } = require("../lib/contract");
const { relinkGates } = require("../lib/adapter/gateRows");
const { createGalaxyClient } = require("../lib/galaxyClient");
const { METERS_PER_LIGHT_YEAR } = require("../lib/generator");
const { validateGalaxy } = require("../lib/generator/validate");
const { approveSeason, readSeason, sealSeason, seasonFileOf } = require("../lib/season");
const { install } = require("../loader");
const { APPROVED_AT, removeDir, serverTables, smallGalaxy, tempDir } = require("./helpers");

const SRC = path.join(path.parse(__dirname).root, "game", "server", "src");
const SHARED = path.join(SRC, "services", "_shared");
const PARENT = { filename: path.join(SRC, "main.js") };
const ON = { ...DEFAULTS, enabled: true, galaxyEnabled: true };
const ZARZAKH_ID = 30100000;
const REAL_START = Object.freeze({ stationID: 1, solarSystemID: 2, stationName: "Old station", solarSystemName: "Old" });

const clone = (value) => JSON.parse(JSON.stringify(value));

function start(tables, dataDir, { startExport = REAL_START } = {}) {
  const readers = { readStaticTable: (name) => tables[name], readStaticRows: (name) => tables[name][name] };
  const world = { database: { _processRole: "world" } };
  const modules = { [path.join(SHARED, "referenceData.js")]: { ...readers },
    [path.join(SHARED, "newCharacterStartOverride.js")]: { NEW_CHARACTER_START_OVERRIDE: startExport },
    [path.join(SRC, "bootstrap.js")]: { bootWorld: () => Promise.resolve(world) } };
  const api = {
    _cache: {},
    _resolveFilename: (request, parent) => path.resolve(path.dirname(parent.filename), `${request}.js`),
    _load(request, parent) {
      const file = api._resolveFilename(request, parent);
      api._cache[file] = { loaded: true, exports: modules[file] };
      return modules[file];
    },
  };
  const logs = [];
  const globalObj = {};
  const originalLoad = api._load;
  const result = install({ settings: ON, dataDir, env: { EVEJS_GAMESTORE_OWNER_ROLE: "world" }, isMainThread: true,
    globalObj, moduleApi: api, logger: { log: (line) => logs.push(line), logError: (line, err) => logs.push(`${line}: ${err}`) } });
  return { result, logs, globalObj, readers, isHooked: api._load !== originalLoad,
    load: (name) => api._load(`./services/_shared/${name}`, PARENT),
    boot: async () => {
      await api._load("./bootstrap", PARENT).bootWorld();
      await new Promise(setImmediate);
    } };
}

module.exports = ({ test }) => {
  const { universe, galaxy } = smallGalaxy();
  const withoutZarzakh = () => {
    const copy = clone(galaxy);
    delete copy.zarzakh;
    return copy;
  };

  test("validator: incomplete and contradictory galaxies get a reason, never an exception", () => {
    const codesOf = (change) => {
      const copy = clone(galaxy);
      return validateGalaxy(change(copy) || copy, universe).problems.map((problem) => problem.code);
    };
    for (const part of ["systems", "links", "factions", "pochven", "params", "shape", "metrics", "seed"]) {
      assert.deepEqual(codesOf((copy) => { delete copy[part]; }), ["INCOMPLETE"], part);
      assert.deepEqual(codesOf((copy) => { copy[part] = part === "seed" ? 5 : [null]; }), ["INCOMPLETE"], part);
    }
    for (const [code, change] of [
      ["INCOMPLETE", () => [1]],
      ["INCOMPLETE", (copy) => { delete copy.params.arms; }],
      ["INCOMPLETE", (copy) => { delete copy.shape.radius; }],
      ["POCHVEN_INVALID", (copy) => { copy.pochven = []; }],
      ["POCHVEN_INVALID", (copy) => { copy.pochven.pop(); }],
      ["POCHVEN_INVALID", (copy) => { copy.pochven[3].x = null; }],
      ["POSITION_SHARED", (copy) => { for (const system of copy.systems) Object.assign(system, { x: 0, y: 0, z: 0 }); }],
      ["POSITION_SHARED", (copy) => { Object.assign(copy.systems[0], { ...copy.pochven[0], id: copy.systems[0].id }); }],
      ["CAPITAL_MARK", (copy) => { copy.systems.find((system) => system.capital).capital = false; }],
      ["CAPITAL_MARK", (copy) => { copy.systems.find((system) => !system.capital).capital = true; }],
      ["SYSTEM_DATA", (copy) => { delete copy.systems[4].strength; }],
      ["SYSTEM_DATA", (copy) => { copy.systems[4].tier = 99; }],
      ["METRICS_WRONG", (copy) => { copy.metrics.links += 1; }],
    ]) assert.deepEqual(codesOf(change), [code], `${code}: ${change}`);
    const split = clone(galaxy);
    split.systems.find((system) => system.zone === "outerNull" && !system.capital).zone = "high";
    const { message } = validateGalaxy(split, universe).problems.find((problem) => problem.code === "HIGH_SPLIT");
    assert.match(message, /another seed or more empires/);
  });

  test("season: approve saves exactly the shown galaxy, once, and never one with problems", () => {
    const root = tempDir("season");
    try {
      const file = seasonFileOf(path.join(root, "new", "world"));
      const broken = clone(galaxy);
      broken.links.pop();
      const refused = approveSeason({ file, galaxy: broken, universe, approvedAt: APPROVED_AT });
      assert.deepEqual([refused.ok, refused.reason, refused.problems.length > 0, fs.readdirSync(root)],
        [false, "INVALID", true, []]);
      const shown = { ...clone(galaxy), generatedAt: "2026-12-16T10:00:00.000Z" };
      const approve = (extra) => approveSeason({ file, galaxy: shown, universe, approvedAt: APPROVED_AT, ...extra });
      assert.deepEqual(approve(), { ok: true });
      const { season } = readSeason(file);
      const { contentHash, approvedAt, ...content } = season;
      assert.deepEqual([content, approvedAt, contentHash.length], [shown, APPROVED_AT, 64]);
      assert.deepEqual(approve({ approvedAt: "2027-01-01T00:00:00.000Z" }), { ok: false, reason: "EXISTS" });
      assert.equal(readSeason(file).season.approvedAt, APPROVED_AT);
      assert.deepEqual(approve({ approvedAt: "2027-01-01T00:00:00.000Z", replace: true }), { ok: true });
      assert.equal(readSeason(file).season.contentHash, contentHash, "the dates are not a part of the hash");
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ["galaxy.json"]);
    } finally {
      removeDir(root);
    }
  });

  test("the server keeps the real New Eden without a season, with a damaged one or with data that does not fit", async () => {
    const root = tempDir("server-off");
    const file = seasonFileOf(root);
    const tables = serverTables(universe);
    try {
      approveSeason({ file, galaxy, universe, approvedAt: APPROVED_AT });
      const good = fs.readFileSync(file, "utf8");
      const edited = (change) => JSON.stringify(Object.assign(JSON.parse(good), change));
      for (const [text, reason] of [[null, "NO_SEASON"], ["{", "SEASON_UNREADABLE"], ["[]", "SEASON_INVALID"],
        [edited({ schemaVersion: 2 }), "SEASON_VERSION"], [edited({ seed: "other" }), "SEASON_HASH"]]) {
        fs.rmSync(file, { force: true });
        if (text !== null) fs.writeFileSync(file, text);
        const run = start(tables, root);
        assert.deepEqual([run.result, run.logs, run.isHooked], [{ ok: false, reason }, [`create new eden: off - ${reason}`], false]);
      }
      fs.writeFileSync(file, good);

      const isReal = (run) => {
        const { readStaticTable, readStaticRows } = run.load("referenceData");
        for (const name of ["stations", "solarSystems", "stargates", "explorationAuthority", "characterCreationSchools"]) {
          assert.equal(readStaticTable(name), run.readers.readStaticTable(name), name);
        }
        assert.equal(readStaticRows("stargates"), run.readers.readStaticRows("stargates"));
        assert.deepEqual({ ...run.load("newCharacterStartOverride").NEW_CHARACTER_START_OVERRIDE }, { ...REAL_START });
        assert.equal(CONTRACT_KEY in run.globalObj, false);
      };
      assert.throws(() => relinkGates([], [[1, 2], [2, 3]], String), /gate linked twice: 2, 3/);
      const [link] = galaxy.links;
      for (const [change, pattern] of [
        [{ explorationAuthority: {} }, /no wormhole classes/],
        [{ characterCreationSchools: {} }, /characterCreationSchools has no rows/],
        [{ solarSystems: { ...tables.solarSystems, source: { buildNumber: 1 } } }, /the server has 1$/],
        [{ stargates: { stargates: tables.stargates.stargates.filter((row) => row.itemID !== link.gateA) } }, /unknown gate/],
      ]) {
        const run = start({ ...tables, ...change }, root);
        isReal(run);
        await run.boot();
        assert.equal(run.logs.length, 1);
        assert.match(run.logs[0], /^create new eden: off - ROWS_FAILED: /);
        assert.match(run.logs[0], pattern);
      }
      const drifted = start(tables, root, { startExport: null });
      assert.equal(drifted.load("referenceData").readStaticTable, drifted.readers.readStaticTable);
      await drifted.boot();
      assert.deepEqual(drifted.logs, ["create new eden: off - START_SHAPE_DRIFT"]);

      const running = start(tables, root);
      running.load("referenceData");
      await running.boot();
      assert.match(running.logs.join(), /^create new eden: on \(seed alpha, 400 systems, /);
      assert.equal(running.globalObj[CONTRACT_KEY].status().ok, true);
    } finally {
      removeDir(root);
    }
  });

  test("the server links the four gates of Zarzakh both ways", async () => {
    const root = tempDir("zarzakh");
    try {
      assert.deepEqual(approveSeason({ file: seasonFileOf(root), galaxy, universe, approvedAt: APPROVED_AT }), { ok: true });
      const run = start(serverTables(universe), root);
      const { readStaticRows } = run.load("referenceData");
      const system = readStaticRows("solarSystems").find((row) => row.solarSystemID === ZARZAKH_ID);
      const { x, y, z } = galaxy.zarzakh;
      assert.deepEqual([system.position.x, system.position.y, system.position.z, system.security, system.factionID],
        [x, y, z, -1, 500029]);
      const names = new Map(readStaticRows("solarSystems").map((row) => [row.solarSystemID, row.solarSystemName]));
      const gates = new Map(readStaticRows("stargates").map((row) => [row.itemID, row]));
      for (const link of galaxy.zarzakh.links) {
        const own = gates.get(link.gate);
        const other = gates.get(link.systemGate);
        assert.deepEqual([own.solarSystemID, own.destinationID, own.destinationSolarSystemID, own.itemName],
          [ZARZAKH_ID, link.systemGate, link.system, `Stargate (${names.get(link.system)})`]);
        assert.deepEqual([other.solarSystemID, other.destinationID, other.destinationSolarSystemID, other.itemName],
          [link.system, link.gate, ZARZAKH_ID, "Stargate (Zarzakh)"]);
      }
      const into = readStaticRows("stargates").filter((row) => row.destinationSolarSystemID === ZARZAKH_ID)
        .map((row) => row.itemID).sort((a, b) => a - b);
      assert.deepEqual(into, galaxy.zarzakh.links.map((link) => link.systemGate).sort((a, b) => a - b));
      await run.boot();
      const linked = galaxy.zarzakh.links.map((link) => names.get(link.system)).join(", ");
      assert.match(run.logs[0], new RegExp(`, Zarzakh is linked to ${linked}\\)$`));
    } finally {
      removeDir(root);
    }
  });

  test("a season without Zarzakh still plays", async () => {
    const root = tempDir("no-zarzakh");
    try {
      fs.writeFileSync(seasonFileOf(root), sealSeason(withoutZarzakh(), APPROVED_AT));
      const tables = serverTables(universe);
      const run = start(tables, root);
      assert.equal(run.result.ok, true, run.result.reason);
      const { readStaticRows } = run.load("referenceData");
      const before = tables.solarSystems.solarSystems.find((row) => row.solarSystemID === ZARZAKH_ID);
      const after = readStaticRows("solarSystems").find((row) => row.solarSystemID === ZARZAKH_ID);
      assert.deepEqual(after.position, { ...before.position, x: before.position.x + ON.outsideShiftLy * METERS_PER_LIGHT_YEAR });
      const own = (rows) => rows.filter((row) => row.solarSystemID === ZARZAKH_ID || row.destinationSolarSystemID === ZARZAKH_ID);
      assert.deepEqual(own(readStaticRows("stargates")), own(tables.stargates.stargates));
      await run.boot();
      assert.match(run.logs[0], /^create new eden: on \(.*, Zarzakh stays outside the galaxy/);
    } finally {
      removeDir(root);
    }
  });

  test("getGalaxy gives Zarzakh under its own key, and only for a season with Zarzakh", () => {
    const unpack = (season) => {
      const client = createGalaxyClient({ season: { ...season, contentHash: "a1" }, settings: DEFAULTS, logger: { log() {} } });
      const reply = client.getGalaxy({ characterID: 1 }, "");
      return JSON.parse(zlib.inflateSync(Buffer.from(reply.data, "base64")).toString("utf8"));
    };
    const data = unpack(galaxy);
    assert.equal(data.zarzakh.links.length, 4);
    assert.deepEqual([data.zarzakh.system[0], data.zarzakh.links.map((link) => link.slice(1))],
      [ZARZAKH_ID, galaxy.zarzakh.links.map(({ system, gate, systemGate }) => [system, gate, systemGate])]);
    assert.equal(data.systems.length, galaxy.systems.length);
    assert.equal(Object.hasOwn(unpack(withoutZarzakh()), "zarzakh"), false);
  });
};
