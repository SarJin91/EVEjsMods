"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startFogOfWar, describeFogOfWar } = require("../../lib/fogOfWar/index");
const { MAP_SEAM_TEXT, MAP_SEAM_CALLS } = require("../../lib/adapter/mapScopeWrap");
const { createHelpersView } = require("../../lib/adapter/mapHelpersHook");
const { createSourceView } = require("../../lib/adapter/mapSourceHooks");
const { filterRecords, incursionSystems, RECORD_RULES } = require("../../lib/fogOfWar/filters");
const { buildHooks, installModuleHook } = require("../../loader");
const { createRuntime } = require("../../lib/runtime");
const { cfg, tempDir, removeDir } = require("../helpers");

const SILENT = Object.freeze({ log() {}, logError() {}, debug() {} });
const CHARACTER = 9001;
const KNOWN = 30000142;
const UNKNOWN = 30000144;
const CURRENT = 30002187;
const FILETIME = Object.freeze({ type: "long", value: "133000000000000000" });
const SESSION = Object.freeze({ characterID: CHARACTER, solarsystemid2: CURRENT, solarsystemid: CURRENT });
const SEAM_TEXT = [...MAP_SEAM_TEXT,
  ...MAP_SEAM_CALLS.flatMap((call) => Array.from({ length: call.count }, () => call.text))].join("\n");
const MAP_FILE = path.resolve("/srv/server/src/services/map/mapService.js");
const HELPERS_REQUEST = path.resolve("/srv/server/src/services/_shared/serviceHelpers");
const SOV_REQUEST = path.resolve("/srv/server/src/services/sovereignty/sovState");
const INCURSION_REQUEST = path.resolve("/srv/server/src/services/incursion/incursionRuntime");
const OTHER = 30000145;
const STAGED = 30000146;
const HISTORY_COLUMNS = Object.freeze(["solarSystemID", "value1", "value2", "value3"]);
const JOB_COLUMNS = Object.freeze(["solarSystemID", "noOfJobs"]);
const ITEM_COLUMNS = Object.freeze(["groupID", "typeID", "itemID", "itemName", "locationID"]);
const MEMBER_COLUMNS = Object.freeze(["characterID", "locationID"]);
const SUN = 6;
const GATE = 10;

const BASE_HELPERS = Object.freeze({
  buildRowset: (header = [], rows = [], name = "Rowset") => ({ type: "rowset", header, rows, name }),
  buildDict: (entries = []) => ({ type: "dict", entries }),
  buildList: (items = []) => ({ type: "list", items }),
});

function capture() {
  const lines = [];
  return { lines, logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } };
}

function fixtures() {
  return {
    history: [[KNOWN, 5, 0, 0], [UNKNOWN, 3, 0, 0], [CURRENT, 1, 0, 0]],
    jobs: [[KNOWN, 2], [UNKNOWN, 7]],
    beacons: [[KNOWN, 1], [UNKNOWN, 2], [CURRENT, 4]],
    items: [[SUN, 45041, 1, "Sun", 0], [7, 11, 2, "Planet", 0], [GATE, 16, 3, "Gate", 0], [15, 1529, 4, "Station", 0]],
    members: [[CHARACTER, 60003760]],
    sov: [{ solarSystemID: KNOWN, ownerID: 1 }, { solarSystemID: UNKNOWN, ownerID: 2 }, { constellationID: 7, ownerID: 3 }],
    recentSov: [{ solarSystemID: UNKNOWN, ownerID: 4 }, { solarSystemID: CURRENT, ownerID: 5 }],
    incursions: [
      { taleID: 1, stagingSolarSystemID: KNOWN, systems: [{ locationID: UNKNOWN }] },
      { taleID: 2, stagingSolarSystemID: OTHER, systemRows: [{ locationID: OTHER }, { solarSystemID: KNOWN }] },
      { taleID: 3, stagingSolarSystemID: STAGED, systems: [OTHER, CURRENT] },
      { taleID: 4, stagingSolarSystemID: UNKNOWN, systems: [OTHER, { locationID: STAGED }] },
    ],
    rewards: [{ taleID: 9, stagingSolarSystemID: UNKNOWN, reward: true }],
  };
}

function gameSources(data) {
  return {
    sov: { listCurrentSovData: () => data.sov, listRecentSovActivity: () => data.recentSov, other: () => "other" },
    incursion: { listActiveIncursions: () => data.incursions },
  };
}

function talesOf(list) {
  return list.map((incursion) => incursion.taleID);
}

class FakeBaseService {
  static normalizeMethodName(method) {
    return Buffer.isBuffer(method) ? method.toString("utf8") : String(method);
  }

  callMethod(method, args, session, kwargs) {
    return this[`Handle_${FakeBaseService.normalizeMethodName(method)}`](args, session, kwargs);
  }
}

function fakeMapService(helpers, data, sources) {
  const { buildRowset, buildDict } = helpers;
  const { listCurrentSovData, listRecentSovActivity } = sources.sov;
  const incursionRuntime = sources.incursion;
  return class MapService extends FakeBaseService {
    callMethod(method, args, session, kwargs) {
      return super.callMethod(method, args, session, kwargs);
    }

    Handle_GetHistory() {
      return { cached: buildRowset(HISTORY_COLUMNS, data.history, "MapRowset") };
    }

    Handle_GetIndustryJobsOverLast24Hours() {
      return buildRowset(JOB_COLUMNS, data.jobs, "MapRowset");
    }

    Handle_GetBeaconCount() {
      return buildDict(data.beacons);
    }

    Handle_GetSolarsystemItems() {
      return buildRowset(ITEM_COLUMNS, data.items, "MapRowset");
    }

    Handle_GetMyExtraMapInfo() {
      return buildRowset(MEMBER_COLUMNS, data.members, "MapRowset");
    }

    Handle_GetCurrentSovData(args) {
      return listCurrentSovData(args[0]);
    }

    Handle_GetRecentSovActivity() {
      return listRecentSovActivity();
    }

    Handle_GetSystemsInIncursions() {
      return incursionRuntime.listActiveIncursions();
    }

    Handle_GetIncursionGlobalReport() {
      return [...incursionRuntime.listActiveIncursions(), ...data.rewards];
    }

    Handle_GetIncursionsNearby() {
      return incursionRuntime.listActiveIncursions();
    }
  };
}

function fakeAdapter(MapService, readVisitRows, serverSrc = null) {
  const modules = {
    "services/map/mapService": MapService,
    "services/map/mapTelemetryState": { listSolarSystemVisitRows: (id) => readVisitRows(id) },
  };
  return {
    requireGame: (rel) => (Object.prototype.hasOwnProperty.call(modules, rel) ? { ok: true, exports: modules[rel] }
      : { ok: false, reason: "not_in_game_modules" }),
    getServerSrc: () => serverSrc,
    runProbe: () => ({ passed: true, pillars: {}, problems: [] }),
    moduleCount: 1,
    pillarState: () => "ok",
  };
}

function visitsOf(...systems) {
  return () => systems.map((system) => [FILETIME, system, 1]);
}

function loadHelpers(ctx, raw) {
  const byRequest = new Map([[HELPERS_REQUEST, BASE_HELPERS], [SOV_REQUEST, raw.sov],
    [INCURSION_REQUEST, raw.incursion]]);
  const moduleApi = { _cache: {}, _load: (request) => byRequest.get(request) };
  ctx.moduleApi = moduleApi;
  const hooks = buildHooks(ctx).filter((hook) => hook.name.startsWith("fogOfWar"));
  installModuleHook(moduleApi, hooks, SILENT);
  const parent = { filename: MAP_FILE };
  return { helpers: moduleApi._load(HELPERS_REQUEST, parent), hooks,
    sources: { sov: moduleApi._load(SOV_REQUEST, parent), incursion: moduleApi._load(INCURSION_REQUEST, parent) } };
}

function world(opts = {}) {
  const settings = opts.settings || cfg();
  const ctx = { settings, logger: SILENT, moduleApi: null, fogOfWar: null, fogOfWarHook: null };
  const data = fixtures();
  const raw = gameSources(data);
  if (typeof opts.beforeLoad === "function") opts.beforeLoad(raw);
  const { helpers, hooks, sources } = loadHelpers(ctx, raw);
  const MapService = fakeMapService(helpers, data, sources);
  const vendorCallMethod = MapService.prototype.callMethod;
  if (typeof opts.beforeStart === "function") opts.beforeStart(MapService);
  const adapter = fakeAdapter(MapService, opts.visits || visitsOf(KNOWN));
  const controller = startFogOfWar({ adapter, settings, logger: opts.logger || SILENT,
    readMapServiceText: () => (opts.text === undefined ? SEAM_TEXT : opts.text) });
  if (controller.active === true) ctx.fogOfWar = controller;
  const service = new MapService();
  const call = (method, args = [], session = SESSION) => service.callMethod(method, args, session, null);
  return { ctx, hooks, helpers, sources, raw, data, MapService, vendorCallMethod, controller, call };
}

function systemsOf(rows) {
  return rows.map((row) => row[0]);
}

function withSeamDir(fn) {
  const dir = tempDir("fog");
  try {
    fs.mkdirSync(path.join(dir, "services", "map"), { recursive: true });
    fs.writeFileSync(path.join(dir, "services", "map", "mapService.js"), SEAM_TEXT.replace(/\n/g, "\r\n"));
    fn(dir);
  } finally {
    removeDir(dir);
  }
}

function runtimeWorld(dir, settings = {}, beforeLoad = null) {
  const ctx = { settings: cfg(settings), logger: SILENT, moduleApi: null, fogOfWar: null, fogOfWarHook: null };
  const data = fixtures();
  const raw = gameSources(data);
  if (typeof beforeLoad === "function") beforeLoad(raw);
  const { helpers, sources } = loadHelpers(ctx, raw);
  const MapService = fakeMapService(helpers, data, sources);
  const vendorCallMethod = MapService.prototype.callMethod;
  const { lines, logger } = capture();
  createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false, gateTollEnabled: false,
    empireMarketEnabled: false, sellTypeGuardEnabled: false, ...settings }), logger,
  fogOfWar: () => ({ preload: ctx.fogOfWar, hook: ctx.fogOfWarHook ? ctx.fogOfWarHook.state() : null }),
  setFogOfWar: (controller) => { ctx.fogOfWar = controller; } })
    .start(fakeAdapter(MapService, visitsOf(KNOWN), dir));
  const service = new MapService();
  const call = (method, args = []) => service.callMethod(method, args, SESSION, null);
  return { lines: lines.filter((line) => line.startsWith("fog of war")), rows: call("GetHistory", [3, 1]).cached.rows,
    data, ctx, call, wrapped: MapService.prototype.callMethod !== vendorCallMethod };
}

module.exports = ({ test }) => {
  test("fogOfWar hides unvisited systems and keeps visited ones unchanged", () => {
    const w = world();
    assert.equal(w.controller.active, true);
    const history = w.call("GetHistory", [3, 1]).cached;
    assert.deepEqual(systemsOf(history.rows), [KNOWN, CURRENT]);
    assert.equal(history.rows[0], w.data.history[0]);
    assert.equal(history.rows[1], w.data.history[2]);
    assert.equal(history.name, "MapRowset");
    assert.deepEqual(systemsOf(w.call(Buffer.from("GetHistory"), [5, 1]).cached.rows), [KNOWN, CURRENT]);
    assert.deepEqual(systemsOf(w.call("GetIndustryJobsOverLast24Hours", [1]).rows), [KNOWN]);
    assert.deepEqual(w.call("GetBeaconCount").entries, [[KNOWN, 1], [CURRENT, 4]]);
    assert.deepEqual(systemsOf(w.call("GetSolarsystemItems", [UNKNOWN]).rows), [SUN, GATE]);
    assert.equal(w.call("GetSolarsystemItems", [KNOWN]).rows, w.data.items);
    assert.equal(w.call("GetSolarsystemItems", [CURRENT]).rows, w.data.items);
    assert.deepEqual(w.controller.getState(), { scopes: 7, filtered: 5, rowsRemoved: 5, entriesRemoved: 1,
      recordsRemoved: 0, incursionsRemoved: 0, unmatched: 0, knowledgeReads: 7, knowledgeErrors: 0, errors: 0, maxKnowledgeMs: w.controller.getState().maxKnowledgeMs,
      active: true });

    const all = world({ visits: visitsOf(KNOWN, UNKNOWN) });
    assert.equal(all.call("GetHistory", [3, 1]).cached.rows, all.data.history);
    assert.equal(all.call("GetIndustryJobsOverLast24Hours", [1]).rows, all.data.jobs);
    assert.equal(all.call("GetBeaconCount").entries, all.data.beacons);
    assert.equal(all.call("GetSolarsystemItems", [UNKNOWN]).rows, all.data.items);

    const narrow = world({ settings: cfg({ fogOfWarSystemItemsKeepGroupIds: [GATE] }) });
    assert.deepEqual(systemsOf(narrow.call("GetSolarsystemItems", [UNKNOWN]).rows), [GATE]);
    assert.equal(describeFogOfWar(w.controller),
      "fog of war: on - map data of visited systems only (system objects kept: groups 6, 10)");
  });

  test("fogOfWar reads knowledge from the vendor visits on every call", () => {
    const visits = new Map([[CHARACTER, [[FILETIME, KNOWN, 1]]]]);
    const read = (id) => (visits.get(id) || []).map((row) => row.slice());
    const before = world({ visits: read });
    const after = world({ visits: read });
    const rowsBefore = systemsOf(before.call("GetHistory", [3, 1]).cached.rows);
    assert.deepEqual(rowsBefore, [KNOWN, CURRENT]);
    assert.deepEqual(systemsOf(after.call("GetHistory", [3, 1]).cached.rows), rowsBefore);
    visits.get(CHARACTER).push([FILETIME, UNKNOWN, 1]);
    assert.deepEqual(systemsOf(after.call("GetHistory", [3, 1]).cached.rows), [KNOWN, UNKNOWN, CURRENT]);
    assert.deepEqual(systemsOf(before.call("GetHistory", [3, 1]).cached.rows), [KNOWN, UNKNOWN, CURRENT]);
    assert.equal(after.call("GetSolarsystemItems", [UNKNOWN]).rows, after.data.items);
  });

  test("fogOfWar switch, first load and seam drift", () => {
    const disabled = { settings: cfg({ fogOfWarEnabled: false }), logger: SILENT, moduleApi: { _cache: {} } };
    assert.equal(buildHooks(disabled).some((hook) => hook.name.startsWith("fogOfWar")), false);
    const off = world({ settings: cfg({ fogOfWarEnabled: false }) });
    assert.equal(off.hooks.length, 0);
    assert.equal(off.helpers, BASE_HELPERS);
    assert.equal(off.sources.sov, off.raw.sov);
    assert.equal(off.sources.incursion, off.raw.incursion);
    assert.equal(off.call("GetCurrentSovData", [0]), off.data.sov);
    assert.equal(off.call("GetSystemsInIncursions"), off.data.incursions);
    assert.equal(off.MapService.prototype.callMethod, off.vendorCallMethod);
    assert.equal(off.call("GetHistory", [3, 1]).cached.rows, off.data.history);
    assert.equal(describeFogOfWar(off.controller), "fog of war: off - disabled");

    const cached = { settings: cfg(), logger: SILENT, moduleApi: { _cache: { [MAP_FILE]: {} } }, fogOfWar: null };
    assert.equal(buildHooks(cached).some((hook) => hook.name.startsWith("fogOfWar")), false);
    assert.deepEqual(cached.fogOfWar, { ok: false, reason: "FIRST_LOAD_MISSED", active: false });

    const drifted = world({ text: SEAM_TEXT.replace("return buildDict(entries);", "return buildDict(rows);") });
    assert.equal(drifted.controller.active, false);
    assert.equal(drifted.controller.reason, "DRIFT");
    assert.equal(describeFogOfWar(drifted.controller), "fog of war: off - DRIFT return buildDict(entries);");
    assert.equal(drifted.MapService.prototype.callMethod, drifted.vendorCallMethod);
    assert.equal(drifted.call("GetHistory", [3, 1]).cached.rows, drifted.data.history);
    assert.equal(drifted.call("GetBeaconCount").entries, drifted.data.beacons);
    const call = MAP_SEAM_CALLS[0].text;
    const oneCall = world({ text: SEAM_TEXT.replace(`${call}\n`, "") });
    assert.equal(oneCall.controller.reason, "DRIFT");
    assert.equal(oneCall.controller.detail, `${call} x1, expected 2`);
    assert.equal(oneCall.call("GetSystemsInIncursions"), oneCall.data.incursions);
    const noSov = world({ text: SEAM_TEXT.replace("buildRecentSovActivityPayload(listRecentSovActivity())", "") });
    assert.equal(noSov.controller.reason, "DRIFT");
    assert.equal(noSov.call("GetRecentSovActivity"), noSov.data.recentSov);

    withSeamDir((dir) => {
      const on = runtimeWorld(dir);
      assert.deepEqual(on.lines,
        ["fog of war: on - map data of visited systems only (system objects kept: groups 6, 10)"]);
      assert.deepEqual(systemsOf(on.rows), [KNOWN, CURRENT]);
      assert.equal(on.wrapped, true);
      on.ctx.fogOfWar.release();
      const offRun = runtimeWorld(dir, { fogOfWarEnabled: false });
      assert.deepEqual(offRun.lines, ["fog of war: off - disabled"]);
      assert.equal(offRun.wrapped, false);
      assert.equal(offRun.rows, offRun.data.history);
    });
  });

  test("fogOfWar stays off as a whole when the sov or incursion module is not hooked", () => {
    withSeamDir((dir) => {
      const noSov = runtimeWorld(dir, {}, (raw) => { delete raw.sov.listRecentSovActivity; });
      assert.deepEqual(noSov.ctx.fogOfWarHook.state(), { replaced: false, reason: "fogOfWarSov EXPORT_MISSING" });
      assert.deepEqual(noSov.lines, ["fog of war: off - HELPERS_NOT_HOOKED: fogOfWarSov EXPORT_MISSING"]);
      assert.equal(noSov.ctx.fogOfWar, null);
      assert.equal(noSov.wrapped, false);
      assert.equal(noSov.rows, noSov.data.history);
      assert.equal(noSov.call("GetCurrentSovData", [0]), noSov.data.sov);
      assert.equal(noSov.call("GetSystemsInIncursions"), noSov.data.incursions);

      const noIncursions = runtimeWorld(dir, {}, (raw) => { raw.incursion = { listIncursions: () => [] }; });
      assert.deepEqual(noIncursions.ctx.fogOfWarHook.state(),
        { replaced: false, reason: "fogOfWarIncursions EXPORT_MISSING" });
      assert.deepEqual(noIncursions.lines,
        ["fog of war: off - HELPERS_NOT_HOOKED: fogOfWarIncursions EXPORT_MISSING"]);
      assert.equal(noIncursions.ctx.fogOfWar, null);
      assert.equal(noIncursions.wrapped, false);
      assert.equal(noIncursions.rows, noIncursions.data.history);
      assert.equal(noIncursions.call("GetCurrentSovData", [0]), noIncursions.data.sov);
      assert.equal(noIncursions.call("GetRecentSovActivity"), noIncursions.data.recentSov);
    });
  });

  test("fogOfWar fails open on unreadable visits, missing character and other methods", () => {
    const { lines, logger } = capture();
    const broken = world({ logger, visits: () => { throw new Error("store down"); } });
    assert.equal(broken.call("GetHistory", [3, 1]).cached.rows, broken.data.history);
    assert.equal(broken.call("GetBeaconCount").entries, broken.data.beacons);
    assert.equal(broken.controller.getState().knowledgeErrors, 2);
    assert.deepEqual(lines, ["fog of war: visits unreadable - READ_FAILED; map passed unchanged"]);

    const quiet = capture();
    const anonymous = world({ logger: quiet.logger });
    assert.equal(anonymous.call("GetHistory", [3, 1], { userid: 5 }).cached.rows, anonymous.data.history);
    assert.equal(anonymous.call("GetBeaconCount", [], null).entries, anonymous.data.beacons);
    assert.equal(anonymous.call("GetMyExtraMapInfo").rows, anonymous.data.members);
    const state = anonymous.controller.getState();
    assert.equal(state.knowledgeErrors, 2);
    assert.equal(state.scopes, 0);
    assert.equal(state.knowledgeReads, 0);
    assert.deepEqual(quiet.lines, ["fog of war: visits unreadable - NO_CHARACTER; map passed unchanged"]);

    const faulty = capture();
    const failing = world({ logger: faulty.logger });
    const poisoned = [[KNOWN, 1, 0, 0], []];
    Object.defineProperty(poisoned[1], 0, { get() { throw new Error("bad row"); } });
    failing.data.history = poisoned;
    assert.equal(failing.call("GetHistory", [3, 1]).cached.rows, poisoned);
    assert.equal(failing.call("GetHistory", [3, 1]).cached.rows, poisoned);
    assert.equal(failing.controller.getState().errors, 2);
    assert.deepEqual(faulty.lines, ["fog of war: filter failed, map passed unchanged - bad row"]);

    const view = createHelpersView(BASE_HELPERS, () => { throw new Error("no controller"); });
    const rows = [[UNKNOWN, 1]];
    assert.equal(view.buildRowset(JOB_COLUMNS, rows).rows, rows);
    assert.equal(view.buildList, BASE_HELPERS.buildList);
  });

  test("fogOfWar works with an outer Handle_GetHistory wrap in either order", () => {
    const wrapHistory = (MapService) => {
      const original = MapService.prototype.Handle_GetHistory;
      const outer = function Handle_GetHistory(args) {
        return original.apply(this, arguments);
      };
      MapService.prototype.Handle_GetHistory = outer;
      return outer;
    };
    let outerFirst = null;
    const first = world({ beforeStart: (MapService) => { outerFirst = wrapHistory(MapService); } });
    assert.equal(first.MapService.prototype.Handle_GetHistory, outerFirst);
    assert.deepEqual(systemsOf(first.call("GetHistory", [3, 1]).cached.rows), [KNOWN, CURRENT]);

    let vendorHistory = null;
    const second = world({ beforeStart: (MapService) => { vendorHistory = MapService.prototype.Handle_GetHistory; } });
    assert.equal(second.MapService.prototype.Handle_GetHistory, vendorHistory);
    const outerSecond = wrapHistory(second.MapService);
    assert.equal(second.MapService.prototype.Handle_GetHistory, outerSecond);
    assert.deepEqual(systemsOf(second.call("GetHistory", [3, 1]).cached.rows), [KNOWN, CURRENT]);
  });

  test("fogOfWar hides sov records of unvisited systems", () => {
    const w = world();
    const current = w.call("GetCurrentSovData", [0]);
    assert.deepEqual(current, [w.data.sov[0], w.data.sov[2]]);
    assert.equal(current[0], w.data.sov[0]);
    assert.deepEqual(w.call("GetRecentSovActivity"), [w.data.recentSov[1]]);
    assert.equal(w.sources.sov.other(), "other");
    const state = w.controller.getState();
    assert.equal(state.recordsRemoved, 2);
    assert.equal(state.filtered, 2);

    const all = world({ visits: visitsOf(KNOWN, UNKNOWN) });
    assert.equal(all.call("GetCurrentSovData", [0]), all.data.sov);
    assert.equal(all.call("GetRecentSovActivity"), all.data.recentSov);

    w.data.sov = "not a list";
    assert.equal(w.call("GetCurrentSovData", [0]), "not a list");
    assert.equal(w.controller.getState().unmatched, 1);
  });

  test("fogOfWar keeps incursions with a known staging or incursion system", () => {
    const w = world();
    assert.deepEqual(talesOf(w.call("GetSystemsInIncursions")), [1, 2, 3]);
    assert.deepEqual(talesOf(w.call("GetIncursionGlobalReport")), [1, 2, 3, 9]);
    assert.equal(w.controller.getState().incursionsRemoved, 2);
    assert.equal(w.call("GetIncursionsNearby"), w.data.incursions);
    assert.deepEqual(incursionSystems(w.data.incursions[1]), [OTHER, OTHER, KNOWN]);
    assert.deepEqual(incursionSystems(w.data.incursions[2]), [STAGED, OTHER, CURRENT]);
    assert.deepEqual(incursionSystems(null), []);
    const plain = filterRecords(RECORD_RULES.GetSystemsInIncursions, w.data.incursions, { known: new Set([UNKNOWN]) });
    assert.deepEqual(talesOf(plain.records), [1, 4]);
    assert.equal(plain.removed, 2);

    const all = world({ visits: visitsOf(KNOWN, UNKNOWN) });
    assert.equal(all.call("GetSystemsInIncursions"), all.data.incursions);
  });

  test("fogOfWar view reads the incursion runtime at call time", () => {
    const lneEntries = [{ taleID: 7, stagingSolarSystemID: UNKNOWN, systems: [] },
      { taleID: 8, stagingSolarSystemID: OTHER, systems: [{ solarSystemID: KNOWN }] }];
    const wrapLne = (runtime) => {
      const original = runtime.listActiveIncursions;
      runtime.listActiveIncursions = function lneListActiveIncursions() {
        return original.apply(this, arguments).concat(lneEntries);
      };
    };
    const after = world();
    wrapLne(after.raw.incursion);
    assert.deepEqual(talesOf(after.call("GetSystemsInIncursions")), [1, 2, 3, 8]);
    assert.deepEqual(talesOf(after.call("GetIncursionGlobalReport")), [1, 2, 3, 8, 9]);

    const before = world({ beforeLoad: (raw) => wrapLne(raw.incursion) });
    assert.deepEqual(talesOf(before.call("GetSystemsInIncursions")), [1, 2, 3, 8]);

    const list = [{ taleID: 5, stagingSolarSystemID: UNKNOWN }];
    const base = { listActiveIncursions: () => list };
    const idle = createSourceView(base, ["listActiveIncursions"], () => null);
    assert.equal(idle.listActiveIncursions(), list);
    assert.equal(Object.getPrototypeOf(idle), base);
  });

  test("fogOfWar leaves reward reports and calls outside the map scope unchanged", () => {
    const w = world();
    const report = w.call("GetIncursionGlobalReport");
    assert.equal(report[report.length - 1], w.data.rewards[0]);
    assert.equal(w.sources.incursion.listActiveIncursions(), w.data.incursions);
    assert.equal(w.sources.sov.listCurrentSovData(0), w.data.sov);
    const anonymous = w.call("GetIncursionGlobalReport", [], { userid: 5 });
    assert.deepEqual(talesOf(anonymous), [1, 2, 3, 4, 9]);
    assert.equal(w.call("GetCurrentSovData", [0], null), w.data.sov);
  });
};
