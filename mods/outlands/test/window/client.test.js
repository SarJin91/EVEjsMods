"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const loader = require("../../loader");
const { DEFAULTS, SPEC } = require("../../config");
const { DELIVERY_KEY, MAX_SIGNED_FUNC_BYTES, createClientDelivery } = require("../../lib/adapter/clientDelivery");
const { SERVICE_NAME, NOTIFY } = require("../../lib/adapter/clientService");
const { startStationsWindow, TEXT } = require("../../lib/window/index");
const { cfg, tempDir, removeDir, findPython27 } = require("../helpers");

const CLIENT_FILE = path.join(__dirname, "..", "..", loader.CLIENT_SOURCE_REL);
const HARNESS_FILE = path.join(__dirname, "neocomHarness.py");
const MAP_HARNESS_FILE = path.join(__dirname, "mapProbeHarness.py");
const MAP_FOG_HARNESS_FILE = path.join(__dirname, "mapFogHarness.py");
const MAX_SOURCE_BYTES = 65536;
const NAVIGATION_METHODS = Object.freeze(["UpdateAutopilotJumpRoute", "UpdateHighlightJumpRoute",
  "_UpdatePathLineAppearance", "GetDestinationPath", "SetWaypoint", "ShortestGeneralPath", "CelestialMenu",
  "GetItemMenu", "GetPickObjects"]);
const COMPILE_CHECK = "import sys; compile(open(sys.argv[1]).read(), sys.argv[1], 'exec'); print('compiled')";
const SILENT = Object.freeze({ log() {}, debug() {}, logError() {} });

function fromWire(value) {
  if (Array.isArray(value)) return value.map(fromWire);
  if (value && value.type === "dict") return Object.fromEntries(value.entries.map(([k, v]) => [k, fromWire(v)]));
  return value;
}

function fakeGame(rows = [structureOf(9001), structureOf(9002)]) {
  const services = new Map();
  const chat = { broadcastLocalMessage: () => "sent" };
  const calls = { list: 0, peek: 0 };
  const structureState = {
    listStructures: () => {
      calls.list += 1;
      return rows.map((row) => structuredClone(row));
    },
    peekStructures: (options) => {
      calls.peek += 1;
      return options && options.includeDestroyed === true ? rows.slice() : rows.filter((row) => !row.destroyedAt);
    },
  };
  class BaseService {
    constructor(name) {
      this.name = name;
    }
  }
  const modules = {
    "space/worldData": { getSolarSystemByID: () => ({ solarSystemName: "Jita", regionID: 10000002, security: 0.9 }) },
    "services/inventory/itemStore": { listOwnedItems: () => [] },
    "services/structure/structureConstants": { STRUCTURE_STATE: { SHIELD_VULNERABLE: 110 },
      STRUCTURE_UPKEEP_STATE: { FULL_POWER: 1, LOW_POWER: 2, ABANDONED: 3 } },
    "services/baseService": BaseService,
    "_secondary/chat/chatRuntime": chat,
    "services/structure/structureState": structureState,
  };
  return {
    chat,
    calls,
    structureState,
    modules,
    adapter: { requireGame: (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "missing" }) },
    world: { serviceManager: { register: (s) => services.set(s.name, s), lookup: (name) => services.get(name) } },
    services,
  };
}

function structureOf(owner) {
  return { structureID: 1000000000 + owner, typeID: 341700, itemName: `Base ${owner}`, solarSystemID: 30000142,
    state: 110, upkeepState: 1, devFlags: { outlandsDeployerID: owner } };
}

function chatReply(chat, session, text) {
  try {
    return chat.broadcastLocalMessage(session, text);
  } catch (err) {
    return err.message;
  }
}

function decoded(payload) {
  assert.equal(payload.ok, true, JSON.stringify(payload));
  return zlib.inflateSync(Buffer.from(payload.encoded, "base64")).toString("ascii");
}

function runMapFogHarness(python, dir) {
  const source = fs.readFileSync(CLIENT_FILE, "utf8").replace(/\r\n/g, "\n");
  const base = { clientNeocomEnabled: false };
  const files = [["dim", { mapVisitedOnlyStyle: "dim" }], ["hide", { mapVisitedOnlyStyle: "hide" }],
    ["off", { mapVisitedOnlyEnabled: false }], ["neighbors", {}]].map(([name, settings]) => {
    const file = path.join(dir, `${name}.py`);
    fs.writeFileSync(file, loader.applyClientSettings(source, cfg({ ...base, ...settings })));
    return file;
  });
  const run = childProcess.spawnSync(python, [MAP_FOG_HARNESS_FILE, ...files], { encoding: "utf8", timeout: 30000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const line = run.stdout.split(/\r?\n/).find((text) => text.startsWith("RESULT:"));
  assert.ok(line, run.stdout);
  return JSON.parse(line.slice("RESULT:".length));
}

function installWith(settings) {
  const compile = function originalCompile() {};
  function FakeModule() {}
  FakeModule.prototype._compile = compile;
  const moduleApi = Object.assign(FakeModule, { _load: () => ({}), _cache: {} });
  const globalObj = {};
  const installed = loader.install({ settings: cfg({ empireMarketEnabled: false, sellTypeGuardEnabled: false,
    ...settings }), moduleApi, globalObj, isMainThread: true, env: {}, logger: SILENT });
  return { installed, changed: moduleApi.prototype._compile !== compile, delivery: globalObj[DELIVERY_KEY] };
}

module.exports = ({ test }) => {
  test("delivery-warns-once-when-too-large", () => {
    const lines = { warn: [], debug: [] };
    const delivery = createClientDelivery({ encoded: "AAAA",
      log: { warn: (line) => lines.warn.push(line), debug: (line) => lines.debug.push(line) } });
    delivery.setReady(true);
    const big = Buffer.alloc(5 + MAX_SIGNED_FUNC_BYTES, 0x31);
    big[0] = 0x74;
    big.writeUInt32LE(MAX_SIGNED_FUNC_BYTES, 1);
    assert.equal(delivery.compose(big), big);
    assert.equal(lines.warn.length, 1);
    assert.ok(lines.warn[0].includes("signedFunc would be")
      && lines.warn[0].includes("further skips are logged at debug level"), lines.warn[0]);
    assert.equal(delivery.compose(big), big);
    assert.equal(lines.warn.length, 1);
    assert.equal(lines.debug.length, 1);
    assert.equal(delivery.stats().counters["skipped.tooLarge"], 2);
    const debugOnly = [];
    const plain = createClientDelivery({ encoded: "AAAA", log: { debug: (line) => debugOnly.push(line) } });
    plain.setReady(true);
    assert.equal(plain.compose(big), big);
    assert.ok(debugOnly.length === 1 && debugOnly[0].includes("signedFunc would be"));
    const throwing = createClientDelivery({ encoded: "AAAA", log: { warn: () => { throw new Error("x"); } } });
    throwing.setReady(true);
    assert.equal(throwing.compose(big), big);
    assert.equal(throwing.stats().counters["skipped.tooLarge"], 1);
  });

  test("manifest version matches the loader version", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "evejs-launcher.mod.json"), "utf8"));
    assert.equal(manifest.version, loader.MOD_VERSION);
  });

  test("stations window service reads the session character and limits the rate", () => {
    const game = fakeGame();
    const lines = [];
    let at = 5000;
    let fail = false;
    const seen = [];
    const delivery = createClientDelivery({ encoded: "AAAA" });
    const opened = [];
    const started = startStationsWindow({ adapter: game.adapter, world: game.world, settings: cfg(),
      logger: { log: (line) => lines.push(line), debug: (line) => lines.push(line) }, delivery, now: () => at,
      sendOpen: (session, payload) => { opened.push(payload); return { ok: true }; },
      buildView: (input) => {
        if (fail) throw new Error("boom");
        seen.push(input.characterID);
        return require("../../lib/window/stationView").buildStationsView(input);
      } });
    assert.equal(started.ok, true);
    assert.equal(delivery.isReady(), true);
    const service = game.services.get(SERVICE_NAME);
    const reply = fromWire(service.Handle_GetStations([9002], { characterID: 9001, clientID: 7 }));
    assert.equal(reply.ok, true);
    assert.deepEqual(seen, [9001]);
    assert.deepEqual(reply.rows.map((row) => row[0]), [1000009001]);
    assert.deepEqual(fromWire(service.Handle_GetStations([], { characterID: 9001 })),
      { ok: false, reason: "RATE_LIMIT", retryMs: 1000 });
    at += 1000;
    fail = true;
    assert.deepEqual(fromWire(service.Handle_GetStations([], { characterID: 9001 })), { ok: false, reason: "INTERNAL" });
    assert.ok(lines.includes("window: stations read failed - boom"), lines.join("\n"));
    assert.deepEqual(fromWire(service.Handle_GetStations([], {})), { ok: false, reason: "NO_CHARACTER" });

    const session = { characterID: 9001, clientID: 7 };
    assert.equal(chatReply(game.chat, session, "hello"), "sent");
    assert.equal(chatReply(game.chat, session, "!stations"), TEXT.noClient);
    assert.equal(chatReply(game.chat, session, "!outlands maps"), TEXT.usage);
    const composed = delivery.compose(Buffer.concat([Buffer.from([0x74, 1, 0, 0, 0]), Buffer.from("x")]), 7);
    assert.ok(composed.length > 6);
    assert.equal(chatReply(game.chat, session, "!outlands stations"), TEXT.opened);
    assert.deepEqual(opened, [{ pollSeconds: 10 }]);
    started.stop();
    assert.equal(delivery.isReady(), false);
    assert.equal(chatReply(game.chat, session, "!stations"), "sent");
    at += 5000;
    const peeks = game.calls.peek;
    assert.deepEqual(fromWire(service.Handle_GetStations([], { characterID: 9001 })), { ok: false, reason: "DISABLED" });
    assert.equal(game.calls.peek, peeks, "no read after stop");
    assert.equal(game.calls.list, 0);
    assert.equal(NOTIFY.OPEN, "OnOutlandsStationsOpen");

    const off = fakeGame();
    const refused = startStationsWindow({ adapter: off.adapter, world: off.world, settings: cfg(), logger: SILENT,
      delivery, vendor: null, unavailable: "STATION_RULES_OFF" });
    assert.equal(refused.ok, false);
    assert.equal(off.services.size, 0);
    assert.equal(delivery.isReady(), false);
    assert.equal(chatReply(off.chat, session, "!stations"), TEXT.unavailable);
    refused.stop();
  });

  test("stations window reads live structure rows without cloning the table", () => {
    const deepFreeze = (row) => Object.freeze({ ...row, devFlags: Object.freeze({ ...row.devFlags }) });
    const rows = [];
    for (let owner = 1; owner <= 1000; owner += 1) {
      rows.push(deepFreeze({ ...structureOf(owner), structureID: 2000000000 + owner,
        destroyedAt: owner % 3 === 0 ? 1799999000000 : 0 }));
    }
    rows.push(deepFreeze({ ...structureOf(9001), itemName: "Own wreck", structureID: 1000009010, destroyedAt: 1799999000000 }));
    rows.push(deepFreeze(structureOf(9001)));
    rows.push(deepFreeze({ ...structureOf(9001), structureID: 1000009020, solarSystemID: 0 }));
    const game = fakeGame(rows);
    const at = 1800000000000;
    const started = startStationsWindow({ adapter: game.adapter, world: game.world, settings: cfg(), logger: SILENT,
      delivery: createClientDelivery({ encoded: "AAAA" }), now: () => at });
    assert.equal(started.ok, true);
    const reply = fromWire(game.services.get(SERVICE_NAME).Handle_GetStations([], { characterID: 9001 }));
    assert.equal(game.calls.list, 0, "listStructures not called");
    assert.equal(game.calls.peek, 1);
    const { buildStationsView } = require("../../lib/window/stationView");
    const worldData = game.modules["space/worldData"];
    const expected = buildStationsView({ characterID: 9001, nowMs: at, settings: cfg(),
      structures: game.structureState.listStructures({ refresh: false, includeDestroyed: true }),
      constants: game.modules["services/structure/structureConstants"],
      systemOf: (id) => (id ? { name: "Jita", regionID: 10000002, regionName: "", security: worldData.getSolarSystemByID(id).security } : null),
      usageOf: () => ({ ships: 0, volume: 0 }) });
    assert.deepEqual(reply, fromWire(expected));
    assert.deepEqual(reply.rows.map((row) => row[0]), [1000009001, 1000009020, 1000009010]);
    started.stop();

    const missing = fakeGame();
    delete missing.structureState.peekStructures;
    const refused = startStationsWindow({ adapter: missing.adapter, world: missing.world, settings: cfg(), logger: SILENT,
      delivery: createClientDelivery({ encoded: "AAAA" }) });
    assert.deepEqual([refused.ok, refused.reason],
      [false, "SEAM_UNAVAILABLE: services/structure/structureState: peekStructures"]);
    refused.stop();
  });

  test("stations window client source fits the payload and follows the settings", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8").replace(/\r\n/g, "\n");
    assert.ok(Buffer.byteLength(source) <= MAX_SOURCE_BYTES, `client source ${Buffer.byteLength(source)} bytes`);
    assert.match(source, /^[\x00-\x7f]*$/, "ASCII only");
    assert.equal(source.includes("\t"), false, "no tabs");
    assert.doesNotMatch(source, /\b(exec|eval|compile)\(/);
    assert.doesNotMatch(source, /\bprint\([^)\n]*,/);
    assert.match(source, /BUILDS = \(3396210, 3724492\)/);
    assert.equal(source.match(/^ {4}NEOCOM_ENABLED = True$/gm).length, 1);
    assert.equal(source.match(/^ {4}POLL_SECONDS = 10$/gm).length, 1);
    assert.equal(source.match(/^ {4}MAP_FOG = True$/gm).length, 1);
    assert.equal(source.match(/^ {4}MAP_FOG_STYLE = 'dim'$/gm).length, 1);
    assert.equal(source.match(/^ {4}MAP_PROBE = False$/gm).length, 1);
    const ids = /_OL_NEO_ID = '([^']+)'/.exec(source);
    assert.ok(ids && !["shipwing", "blueprintresearch"].includes(ids[1].toLowerCase()), "own neocom id");

    const built = loader.buildClientPayload(source, DEFAULTS);
    assert.equal(DEFAULTS.maxClientPayloadBytes, 24576);
    assert.ok(built.bytes <= DEFAULTS.maxClientPayloadBytes, `payload ${built.bytes} bytes`);
    assert.match(decoded(built), /^ {4}MAP_FOG = True\n {4}MAP_FOG_STYLE = 'neighbors'\n {4}MAP_PROBE = False$/m);
    assert.match(decoded(loader.buildClientPayload(source, cfg({ mapVisitedOnlyStyle: "dim" }))),
      /^ {4}MAP_FOG_STYLE = 'dim'$/m);
    for (const settings of [{ mapVisitedOnlyEnabled: false }, { enabled: false }]) {
      assert.match(decoded(loader.buildClientPayload(source, cfg(settings))), /^ {4}MAP_FOG = False$/m,
        JSON.stringify(settings));
    }
    const mapSettings = decoded(loader.buildClientPayload(source, cfg({ mapVisitedOnlyStyle: "hide",
      mapVisitedOnlyProbe: true })));
    assert.match(mapSettings, /^ {4}MAP_FOG = True\n {4}MAP_FOG_STYLE = 'hide'\n {4}MAP_PROBE = True$/m);
    for (const broken of [`${source}    MAP_FOG = True\n`, source.replace("    MAP_PROBE = False\n", ""),
      `${source}    MAP_FOG_STYLE = 'dim'\n`]) {
      assert.deepEqual(loader.buildClientPayload(broken, DEFAULTS), { ok: false, reason: "CLIENT_SOURCE" });
    }
    assert.match(decoded(built), /^ {4}NEOCOM_ENABLED = True$/m);
    const off = decoded(loader.buildClientPayload(source, cfg({ clientNeocomEnabled: false })));
    assert.match(off, /^ {4}NEOCOM_ENABLED = False$/m);
    assert.doesNotMatch(off, /NEOCOM_ENABLED = True/);
    assert.match(decoded(loader.buildClientPayload(source, cfg({ stationsWindowPollSeconds: 25 }))),
      /^ {4}POLL_SECONDS = 25$/m);
    assert.deepEqual(loader.buildClientPayload(`${source}    NEOCOM_ENABLED = True\n`, DEFAULTS),
      { ok: false, reason: "CLIENT_SOURCE" });
    assert.equal(loader.buildClientPayload(source, cfg({ maxClientPayloadBytes: 100 })).reason, "PAYLOAD_TOO_LARGE");

    const armed = installWith({});
    assert.equal(armed.installed.ok, true);
    assert.equal(armed.changed, true);
    assert.equal(typeof (armed.delivery && armed.delivery.compose), "function");
    for (const settings of [{ stationsWindowEnabled: false }, { stationsEnabled: false }]) {
      const quiet = installWith(settings);
      assert.equal(quiet.installed.ok, true);
      assert.equal(quiet.changed, false, JSON.stringify(settings));
      assert.equal(quiet.delivery, undefined);
      assert.equal(quiet.installed.ctx.clientDelivery, null);
    }

    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found - static checks only" };
    const compiled = childProcess.spawnSync(python, ["-c", COMPILE_CHECK, CLIENT_FILE], { encoding: "utf8", timeout: 20000 });
    assert.equal(compiled.status, 0, `${compiled.stdout}\n${compiled.stderr}`);
    assert.equal(compiled.stdout.trim(), "compiled");
    return undefined;
  });

  test("stations window neocom button registers once and gives clicks to the game", () => {
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found" };
    const dir = tempDir("neocom");
    try {
      const source = fs.readFileSync(CLIENT_FILE, "utf8");
      const files = ["on", "off", "poll"].map((name) => path.join(dir, `${name}.py`));
      fs.writeFileSync(files[0], source);
      fs.writeFileSync(files[1], loader.applyClientSettings(source, cfg({ clientNeocomEnabled: false })));
      fs.writeFileSync(files[2], loader.applyClientSettings(source, cfg({ stationsWindowPollSeconds: 25 })));
      const run = childProcess.spawnSync(python, [HARNESS_FILE, ...files], { encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
      const line = run.stdout.split(/\r?\n/).find((text) => text.startsWith("RESULT:"));
      assert.ok(line, run.stdout);
      const out = JSON.parse(line.slice("RESULT:".length));
      assert.deepEqual(out.first, [1, true, true, ["OUTLANDS_UI:NEOCOM:ok"], 42, "outlandsStations",
        "Outlands - My stations", false, "outlandsStations1", true,
        ["OnDisconnect", "OnOutlandsStationsOpen", "OnSessionChanged"]]);
      assert.deepEqual(out.close, [true, true, 0, true], "closing the window keeps the fixed node");
      assert.deepEqual(out.again, [1, true, true, false, 3], "second delivery replaces the button");
      assert.deepEqual(out.session, [1, true, true, true], "character change rebuilds one button");
      assert.deepEqual(out.poll, [10, 7], "window poll defaults to the source constant");
      assert.deepEqual(out.sec, ["", " <color=0xf2e5a838>0.1</color>", " <color=0xf2db564c>-0.3</color>",
        " <color=0xf25bd160>0.9</color>"], "unknown system has no security text");
      assert.deepEqual(out.pollServer, [25, 7], "window opened from neocom uses the server poll");
      assert.deepEqual(out.click, [[null], false, true, [["click"]]],
        "click opens, click on an open window goes to the game button");
      assert.deepEqual(out.clickFallback, [true, null], "game click failure closes the window");
      const reinstalled = [[5000, 5000], false, ["OUTLANDS_UI:NEOCOM:reinstall:extension",
        "OUTLANDS_UI:NEOCOM:remove:err:ValueError", "OUTLANDS_UI:NEOCOM:ok"]];
      assert.deepEqual(out.watchReset, [...reinstalled, 1, true, true, true],
        "a reset extension list gets a fresh extension within one interval");
      assert.deepEqual(out.watchService, [...reinstalled, 1, true, true, 1], "a new neocom service gets the button");
      assert.deepEqual(out.watchBare, [[5000, 5000], false, [], 1, true, true],
        "a neocom without the extension list is left alone");
      assert.deepEqual(out.watchTaken, [[5000, 5000], false, [], 1, true], "a foreign class under the id is kept");
      assert.deepEqual(out.watchDispose, [[5000], true, [], 0, false, 0], "dispose ends the watcher");
      assert.deepEqual(out.disposed, [0, false, true, 0], "disconnect removes only the own entry and the events");
      assert.deepEqual(out.taken, [["OUTLANDS_UI:NEOCOM:ID_TAKEN"], 0, true]);
      assert.deepEqual(out.takenDispose, [true, true], "a foreign class under the id is kept");
      assert.deepEqual(out.missing, [["OUTLANDS_UI:NEOCOM:missing"], 0, false]);
      assert.deepEqual(out.off, [[], 0, false, 0]);
    } finally {
      removeDir(dir);
    }
    return undefined;
  });

  test("mapFog client probe prints fingerprints of the map methods without side effects", () => {
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found" };
    const dir = tempDir("map-probe");
    try {
      const source = fs.readFileSync(CLIENT_FILE, "utf8").replace(/\r\n/g, "\n");
      const base = { clientNeocomEnabled: false };
      const files = [["probe", { mapVisitedOnlyProbe: true }], ["quiet", {}]].map(([name, settings]) => {
        const file = path.join(dir, `${name}.py`);
        fs.writeFileSync(file, loader.applyClientSettings(source, cfg({ ...base, ...settings })));
        return file;
      });
      const run = childProcess.spawnSync(python, [MAP_HARNESS_FILE, ...files], { encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
      const line = run.stdout.split(/\r?\n/).find((text) => text.startsWith("RESULT:"));
      assert.ok(line, run.stdout);
      const out = JSON.parse(line.slice("RESULT:".length));
      const called = out.fp.called;
      const expected = ["build=3724492", "MapViewWorld.bases=MapViewFiltered>MapView>Container",
        `MapViewWorld._GetModifiedStarColor=${out.fp.world}`, `MapViewWorld.ApplyStarColors=${called}`,
        `MapViewWorld.UpdateMapViewColorMode=${called}`, "MapViewFiltered.bases=MapView>Container>object",
        "MapViewFiltered.GetExtraMouseOverInfoForItemID=0:AttributeError", `MapViewFiltered.GetStarColor=${called}`,
        "MapView.bases=Container>object", `MapView._GetModifiedStarColor=${called}`,
        `MapView._UpdateStarColor=${called}`, `MapView.GetLineColor=${called}`,
        `MapView.UpdateLineColorAndWidth=${called}`, "MarkerLabelSolarSystem.bases=MarkerSolarSystemBased>MarkerBase>object",
        `MarkerLabelSolarSystem.GetLabelText=${called}`, `MarkerLabelSolarSystem.UpdateLabelText=${called}`,
        `MarkerLabelSolarSystem.LoadTooltipPanel=${called}`, "SystemMapHandler=0:ImportError",
        "MapViewSolarSystem.bases=0:AttributeError",`MapViewSolarSystem.LoadSolarSystemDetails=${called}`, "ready=1"]
        .map((text) => `OUTLANDS_UI:MAP_PROBE:${text}`);
      assert.notEqual(out.fp.world, called);
      assert.ok(expected.length <= 64);
      assert.deepEqual(out.probe, [expected, true], "probe lines, classes unchanged");
      assert.deepEqual(out.quiet, [[], true], "no probe lines with the probe off");
      assert.deepEqual(out.calls, [], "no client method called");
    } finally {
      removeDir(dir);
    }
    return undefined;
  });

  test("map fog never patches navigation", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8").replace(/\r\n/g, "\n");
    const block = /^ {4}_OL_MAP_FPS = \(\n([\s\S]*?)\n {4}\)$/m.exec(source);
    assert.ok(block, "_OL_MAP_FPS block");
    const entries = [...block[1].matchAll(/\('(\w+)', '([\w.]+)', '(\w+)', '(\w+)', \(('\w{8}',)+\)\),/g)]
      .map((match) => match.slice(1, 5));
    assert.deepEqual(entries, [["color", "mapViewWorld", "MapViewWorld", "_GetModifiedStarColor"],
      ["label", "markers.mapMarkerSolarSystem", "MarkerLabelSolarSystem", "GetLabelText"],
      ["tooltip", "markers.mapMarkerSolarSystem", "MarkerLabelSolarSystem", "LoadTooltipPanel"],
      ["mouse", "mapViewFiltered", "MapViewFiltered", "GetExtraMouseOverInfoForItemID"],
      ["system", "systemMapHandler", "SystemMapHandler", "LoadSolarSystemMap"],
      ["celestials", "systemMapHandler", "SystemMapHandler", "LoadCelestials"],
      ["lines", "mapView", "MapView", "UpdateLineColorAndWidth"]]);
    for (const [, module, , method] of entries) {
      assert.equal(NAVIGATION_METHODS.includes(method), false, method);
      assert.doesNotMatch(module, /pathfinder|autopilot/i, module);
    }
    assert.match(source, /^ {4}LINE_FOG_FACTOR = 0\.15$/m);
    const retryCap = /^ {4}_OL_FOG_RETRY_MAX_MS = (\d+)$/m.exec(source);
    assert.ok(retryCap, "_OL_FOG_RETRY_MAX_MS");
    assert.equal(Number(retryCap[1]), SPEC.mapVisitedOnlyFetchMinIntervalMs.max);
  });

  test("map fog dims only unknown systems and follows the session", () => {
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found" };
    const dir = tempDir("map-fog");
    try {
      const out = runMapFogHarness(python, dir);
      const say = (...keys) => keys.map((key) => `OUTLANDS_UI:MAP_FOG:${key}`);
      const color = [0.5, 0.6, 0.7, 1.0];
      const dim = [0.12, 0.12, 0.14, 0.35];
      const calls = [...Array(6).fill("color"), "label", "label", "mouse", "mouse", "mouse", "tooltip"];
      for (const [name, fog] of [["dims", dim], ["hide", [0, 0, 0, 0]]]) {
        assert.deepEqual(out[name], [say("ok", "ERROR:color"),
          [color, color, color, fog, fog.slice(0, 3), "Color"],
          ["extra 30000001", null, "extra 10000002"],
          [["System 30000001", [30000001]], ["", []]], calls, 1, true], name);
      }
      const open = (lines, remoteCalls) => [lines, [color, color], [["System 30000004", [30000004]]], remoteCalls];
      assert.deepEqual(out.failed, open(say("ok", "NO_DATA:READ_FAILED"), 1));
      assert.deepEqual(out.limited, open(say("ok", "NO_DATA:RATE_LIMIT"), 3));
      assert.deepEqual(out.thrown, open(say("ok", "NO_DATA:err:ValueError"), 1));
      assert.deepEqual(out.nochar, open(say("ok"), 0));
      assert.deepEqual(out.learns, [say("ok", "NO_DATA:NO_CHARACTER"), [dim], ["", "System 30000001"],
        [1, 1, 0, 1], [[color, dim], "System 30000004", 1, 1], [true, 2, 2, [color]]]);
      assert.deepEqual(out.unsupported, [say("UNSUPPORTED:color"), [], [color], 0, true]);
      assert.deepEqual(out.colorOnly, [say("UNSUPPORTED:label", "UNSUPPORTED:tooltip", "UNSUPPORTED:mouse",
        "UNSUPPORTED:system", "UNSUPPORTED:celestials", "UNSUPPORTED:lines", "ok"), ["_GetModifiedStarColor"], [dim], 1,
      true]);
      assert.deepEqual(out.labelOnly, [say("UNSUPPORTED:color"), [], [color], 0, true]);
      assert.deepEqual(out.redeliver, [say("ok", "ok"), true, [dim], ["color"], true]);
      assert.deepEqual(out.off, [[], [], [color], 0, true]);
      assert.deepEqual(out.waitShort, [say("ok", "NO_DATA:RATE_LIMIT"), 3, [50, 50]]);
      assert.deepEqual(out.waitServer, [say("ok", "NO_DATA:RATE_LIMIT"), 3, [5000, 5000]],
        "the client waits the retry time the server asks for");
      assert.deepEqual(out.waitCapped, [say("ok", "NO_DATA:RATE_LIMIT"), 3, [60000, 60000]]);
      assert.deepEqual(out.crowded, [say("ok"), 1, [30000004]], "dead markers make room for a new one");
      assert.deepEqual(out.imports, [say("IMPORT:mapViewWorld"), [], 0, true],
        "a map module that fails to import is not reported as an unknown method");
      const none = [0, 0, 0, 0];
      assert.deepEqual(out.neighbors, [say("ok"), [color, color, dim, none], [["", []], ["", []]],
        [2, [color, dim, dim, color]], [[1, null, 0.5, 0.2], [2, null, 0.075, 0.03], [3, null, 0.075, 0.03]], true],
        "neighbors: known systems keep their colour, stargate neighbors are dim and nameless, the rest is invisible");
      assert.deepEqual(out.noNeighbors, [say("ok"), [dim, dim], 1],
        "without a neighbor list from the server every unknown system is dim");
      assert.deepEqual(out.quickJumps, [say("ok"), [30000013], 3, 1, 1],
        "jumps made while a request waits share it and end with the neighbors of the last system");
      assert.deepEqual(out.loginJump, [say("ok"), [30000011], 3, 1, 1], "a jump during the first request asks again");
      assert.deepEqual(out.relogWaiting, [say("ok"), [30000021], 3, 1, 1],
        "the waiting request of the previous character ends without asking");
      assert.deepEqual(out.alwaysLimited, [say("ok", "NO_DATA:RATE_LIMIT"), 5, 5], "only a new jump gives more tries");
    } finally {
      removeDir(dir);
    }
    return undefined;
  });

  test("map fog hides celestials of unknown systems and dims lines only between unknown systems", () => {
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found" };
    const dir = tempDir("map-fog-system");
    try {
      const out = runMapFogHarness(python, dir);
      const say = (...keys) => keys.map((key) => `OUTLANDS_UI:MAP_FOG:${key}`);
      const all = [6, 7, 8, 10];
      const shown = [all, all, ["celestials", "system"]];
      assert.deepEqual(out.systems, [say("ok"), [[[6], [6], ["system"]], shown, shown], all, [6], "SystemMapSvc", all,
        true], "unknown system map keeps only the sun, known and current systems load everything");
      assert.deepEqual(out.lines, [say("ok"),
        [[1, 0.12, 0.075, 0.03], [2, 0.8, 0.5, 0.2], [3, null, 0.075, 0.03], [4, null, 0.5, 0.2], [9, null, 0.5, 0.2]],
        [[1, 0.8, 0.5, 0.2], [3, null, 0.075, 0.03]], [1, [[1, 0.8, 0.5, 0.2]]], true, true, [1, 1]],
      "only lines between two unknown systems are dimmed, the autopilot route is kept and read once per pass");
      assert.deepEqual(out.sunless, [say("ok", "ERROR:system:nosun"), [[null, null, null], [7, 8], []]],
        "rows without a recognised sun are kept whole");
      assert.deepEqual(out.proxy, [say("ok"), "weakref", all, [6]],
        "the data proxy holds the fog weakly and reads the handler system when called without one");
      assert.deepEqual(out.noSystem, [say("UNSUPPORTED:system", "ok"),
        ["_GetModifiedStarColor", "GetLabelText", "LoadTooltipPanel", "GetExtraMouseOverInfoForItemID", "LoadCelestials",
          "UpdateLineColorAndWidth"], [[0.12, 0.12, 0.14, 0.35]], all, [[1, null, 0.075, 0.03]], true]);
      assert.deepEqual(out.noLines, [say("UNSUPPORTED:lines", "ok"),
        ["_GetModifiedStarColor", "GetLabelText", "LoadTooltipPanel", "GetExtraMouseOverInfoForItemID",
          "LoadSolarSystemMap", "LoadCelestials"], [[0.12, 0.12, 0.14, 0.35]], [6], [[1, null, 0.5, 0.2]], true]);
    } finally {
      removeDir(dir);
    }
    return undefined;
  });
};
