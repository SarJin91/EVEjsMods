"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const dn = require("../../lib/adapter/dscanNames");
const { createLogLimiter } = require("../../lib/adapter/capsuleSweep");
const { readDirectionalScanFrom } = require("../../lib/adapter/shipAiDscan");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createAdapter } = require("../../lib/adapter");
const { buildHooks } = require("../../loader");
const { findCompose, readCompose } = require("../config/composeKeys.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const JITA = 30000142;
const PLAYER = 90000001;
const SHIP = 140000001;
const TTL = 15000;
const HEADER = Object.freeze(["locationID", "locationName", "solarSystemID", "x", "y", "z", "locationNameID"]);
const T1 = 41000001;
const T2 = 41000002;
const PILOT = 41000003;
const AMBIENT = 41000004;
const NAMED = 41000005;
const CLOAKED = 41000006;
const LATE_CLOAK = 41000007;
const MARKS = new Map();

const markOf = (id, axis) => {
  const key = `${id}.${axis}`;
  if (!MARKS.has(key)) MARKS.set(key, { real: key });
  return MARKS.get(key);
};
const kv = (id) => ({ type: "object", name: "util.KeyVal",
  args: { type: "dict", entries: [["id", id], ["typeID", 601], ["groupID", 25]] } });
const traffic = (over) => ({ kind: "ship", nativeNpc: true, operatorKind: "lneTraffic", ...over });

function fakeSafeName(value, fallback) {
  const text = String(value || "").replace(/\s+/g, " ").trim() || fallback;
  return text.replace(/[^\x20-\x7E]/g, "?");
}

function makeRig(opts = {}) {
  const clock = { t: 1000 };
  const counts = {};
  const lines = [];
  const calls = { toolsOf: 0 };
  const entities = new Map(Object.entries(opts.entities || {
    [T1]: traffic({ slimName: "  Kestrel \u00d6din  " }),
    [T2]: traffic({ itemName: "Badger Hauler", controllerOperatorKind: "lneHostility" }),
    [PILOT]: { kind: "ship", characterID: PLAYER + 1, itemName: "Pilot ship" },
    [AMBIENT]: { kind: "ship", nativeNpc: true, operatorKind: "lneAmbient", itemName: "Ambient rat" },
    [NAMED]: traffic({ itemName: "Named by vendor" }),
    [CLOAKED]: traffic({ itemName: "Cloaked", cloakMode: 1 }),
    [LATE_CLOAK]: traffic({ itemName: "Late cloak" }),
  }).map(([k, v]) => [Number(k), v]));
  const scene = { getEntityByID: (id) => entities.get(id) || null };
  const world = { scene, sceneThrows: false };
  const tools = {
    getSceneForSession: () => {
      if (world.sceneThrows) throw new Error("scene lookup broke");
      return world.scene;
    },
    toClientSafeDisplayName: fakeSafeName,
  };
  const names = dn.createDscanNames({
    isEnabled: () => opts.enabled !== false && world.enabled !== false,
    toolsOf: () => {
      calls.toolsOf += 1;
      return world.tools || { ok: true, tools };
    },
    ttlMsOf: () => TTL,
    maxNamesOf: () => world.maxNames || 512,
    now: () => clock.t,
    count: (name, n = 1) => { counts[name] = (counts[name] || 0) + n; },
    logLine: createLogLimiter((text) => lines.push(text), () => 60000, () => clock.t),
  });
  const vendor = { scanThrows: null, scanIds: opts.scanIds || [...entities.keys()] };
  const vendorScan = function vendorScan() {
    if (vendor.scanThrows) throw vendor.scanThrows;
    return vendor.scanIds.map(kv);
  };
  const vendorLocations = function vendorLocations(args) {
    const ids = Array.isArray(args) && Array.isArray(args[0]) ? args[0] : [];
    if (ids.length === 0) return [];
    return [HEADER, ids.map((id) => [id, id === NAMED ? "Named by vendor" : `Location ${id}`, JITA,
      markOf(id, "x"), markOf(id, "y"), markOf(id, "z"), null])];
  };
  return { clock, counts, lines, calls, entities, world, tools, names, vendor,
    scan: names.wrapScan(vendorScan), locations: names.wrapLocations(vendorLocations), vendorLocations };
}

const rowOf = (response, id) => response[1].find((row) => row[0] === id);

module.exports = ({ test }) => {
  test("DSN1 a traffic ship from the last d-scan gets its sanitized name; pilots, other NPC kinds, vendor names and "
    + "cloaked ships stay; unchanged answers are the same objects", () => {
    const r = makeRig();
    const session = { characterID: PLAYER };
    const scanned = r.scan.call({ svc: true }, [6.28, 1e15, 1, 0, 0], session);
    assert.ok(Array.isArray(scanned) && scanned.length === 7);
    assert.strictEqual(r.names.hasScan(session), true);
    r.entities.get(LATE_CLOAK).cloakMode = 1;
    const ids = [T1, T2, PILOT, AMBIENT, NAMED, CLOAKED, LATE_CLOAK];
    const answer = r.locations([ids], session);
    assert.deepStrictEqual(answer[0], HEADER);
    const t1 = rowOf(answer, T1);
    assert.deepStrictEqual(t1.slice(0, 3), [T1, "Kestrel ?din", null]);
    assert.strictEqual(t1[3], markOf(T1, "x"));
    assert.strictEqual(t1[4], markOf(T1, "y"));
    assert.strictEqual(t1[5], markOf(T1, "z"));
    assert.strictEqual(t1[6], null);
    assert.deepStrictEqual(rowOf(answer, T2).slice(0, 3), [T2, "Badger Hauler", null]);
    for (const id of [PILOT, AMBIENT, CLOAKED, LATE_CLOAK]) {
      assert.deepStrictEqual(rowOf(answer, id).slice(0, 3), [id, `Location ${id}`, JITA], String(id));
    }
    assert.strictEqual(rowOf(answer, NAMED)[1], "Named by vendor");
    assert.deepStrictEqual(r.counts, { recorded: 1, renamed: 2 });

    const plain = r.vendorLocations([[PILOT, AMBIENT]]);
    const same = makeRig();
    same.scan([], session);
    const passthrough = same.names.wrapLocations(() => plain);
    assert.strictEqual(passthrough([[PILOT, AMBIENT]], session), plain);
    assert.strictEqual(dn.isNameableEntity(traffic({ cloaked: true })), false);
    assert.strictEqual(dn.isNameableEntity(traffic({ isCloaked: 1 })), false);
    assert.strictEqual(dn.isNameableEntity(traffic({ kind: "drone" })), false);
    assert.strictEqual(dn.isNameableEntity(traffic({})), true);
  });

  test("DSN2 staleness: another scene, another entity under the id, the TTL edge, a scan without traffic and "
    + "maxNamesPerScan", () => {
    const session = { characterID: PLAYER };
    const scene = makeRig();
    scene.scan([], session);
    scene.world.scene = { getEntityByID: () => null };
    const other = scene.locations([[T1]], session);
    assert.strictEqual(other[1][0][1], `Location ${T1}`);
    assert.strictEqual(scene.counts.sceneChanged, 1);
    assert.strictEqual(scene.names.hasScan(session), false);

    const swap = makeRig();
    swap.scan([], session);
    swap.entities.set(T1, traffic({ itemName: "Other ship" }));
    assert.strictEqual(swap.locations([[T1]], session)[1][0][1], `Location ${T1}`);

    const ttl = makeRig();
    ttl.scan([], session);
    ttl.clock.t += TTL - 1;
    assert.strictEqual(ttl.locations([[T1]], session)[1][0][1], "Kestrel ?din");
    ttl.clock.t += 1;
    assert.strictEqual(ttl.locations([[T1]], session)[1][0][1], `Location ${T1}`);
    assert.strictEqual(ttl.counts.expired, 1);
    assert.strictEqual(ttl.names.hasScan(session), false);

    const empty = makeRig();
    empty.scan([], session);
    empty.vendor.scanIds = [PILOT, AMBIENT];
    empty.scan([], session);
    assert.strictEqual(empty.names.hasScan(session), false);
    assert.strictEqual(empty.locations([[T1]], session)[1][0][1], `Location ${T1}`);

    const capped = makeRig({ scanIds: [T1, T2] });
    capped.world.maxNames = 1;
    capped.scan([], session);
    const both = capped.locations([[T1, T2]], session);
    assert.deepStrictEqual(both[1].map((row) => row[1]), ["Kestrel ?din", `Location ${T2}`]);
  });

  test("DSN3 robustness: a throwing scene, unavailable tools, a vendor exception, the flag off at runtime, a null "
    + "session, the ship-AI scan suppressed and the suppress depth restored", () => {
    const session = { characterID: PLAYER };
    const broken = makeRig();
    broken.scan([], session);
    broken.world.sceneThrows = true;
    const scanned = broken.vendor.scanIds.map(kv);
    const again = broken.scan([], session);
    assert.deepStrictEqual(again, scanned);
    const answer = broken.locations([[T1]], session);
    assert.strictEqual(answer[1][0][1], `Location ${T1}`);
    assert.strictEqual(broken.counts.failed, 2);
    assert.deepStrictEqual(broken.lines, ["dscanNames: scan addition failed - scene lookup broke"]);

    const none = makeRig();
    none.world.tools = { ok: false, reason: "DSCAN_NAMES_UNAVAILABLE" };
    none.scan([], session);
    assert.deepStrictEqual([none.counts, none.names.hasScan(session)], [{ unavailable: 1 }, false]);

    const thrown = makeRig();
    const err = new Error("CustomNotify");
    thrown.vendor.scanThrows = err;
    assert.throws(() => thrown.scan([], session), (e) => e === err);
    assert.deepStrictEqual([thrown.counts, thrown.names.hasScan(session)], [{}, false]);

    const off = makeRig();
    off.scan([], session);
    off.world.enabled = false;
    assert.strictEqual(off.locations([[T1]], session)[1][0][1], `Location ${T1}`);

    const nul = makeRig();
    nul.scan([], null);
    const vendorAnswer = nul.locations([[T1]], null);
    assert.strictEqual(vendorAnswer[1][0][1], `Location ${T1}`);
    assert.strictEqual(nul.calls.toolsOf, 0);

    const ai = makeRig({ scanIds: [T1] });
    class FakeScanMgr {
      _getSystemID(s) { return s._space.systemID; }
      Handle_ConeScan() { return ai.vendor.scanIds.map(kv); }
    }
    assert.deepStrictEqual(dn.installDscanNames(FakeScanMgr, dn.METHODS.scan, (o) => ai.names.wrapScan(o)),
      { ok: true, alreadyInstalled: false });
    const pilot = { characterID: PLAYER, _space: { shipID: SHIP, systemID: JITA } };
    const mods = { sessionRegistry: { getSessions: () => [pilot] },
      runtime: { getEntity: (s, id) => (id === SHIP ? { kind: "ship", position: { x: 0, y: 0, z: 0 } } : null),
        scenes: new Map([[JITA, ai.world.scene]]) },
      scanMgr: FakeScanMgr, registry: { getControllerByEntityID: () => null } };
    const read = readDirectionalScanFrom(mods, PLAYER, { rangeMeters: null, maxEntries: 3 });
    assert.strictEqual(read.ok, true, JSON.stringify(read));
    assert.strictEqual(ai.names.hasScan(pilot), false);
    assert.strictEqual(ai.counts.suppressed, 1);
    new FakeScanMgr().Handle_ConeScan([6.28, 1e15, 1, 0, 0], pilot);
    assert.strictEqual(ai.names.hasScan(pilot), true);

    assert.throws(() => dn.suppressRecording(() => { throw new Error("inner"); }), /inner/);
    const depth = makeRig();
    depth.scan([], session);
    assert.strictEqual(depth.counts.recorded, 1, "depth back to zero after the throw");
    assert.strictEqual(dn.suppressRecording(() => dn.suppressRecording(() => 7)), 7);
  });

  test("DSN4 install: hooks match the two vendor services only, flag off = vendor prototypes untouched, a second "
    + "install, refusals, the four probe seams, the adapter tools and the compose lines", () => {
    const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
    assert.ok(found.ok, JSON.stringify(found));
    const scanReq = path.join(found.srcDir, "services", "exploration", "scanMgrService");
    const cfgReq = path.join(found.srcDir, "services", "config", "configService");
    const miningReq = path.join(found.srcDir, "services", "mining", "miningScanMgrService");
    for (const on of [true, false]) {
      const lines = [];
      const ctx = { logger: { log: (l) => lines.push(l), debug() {} }, state: {},
        loadConfig: () => ({ ok: true, config: { enabled: true,
          dscanNames: { enabled: on, cacheTtlMs: TTL, maxNamesPerScan: 512, logIntervalMs: 60000 } } }) };
      const hooks = buildHooks(ctx);
      const scanHook = hooks.find((h) => h.name === "dscanNamesScan");
      const cfgHook = hooks.find((h) => h.name === "dscanNamesLocations");
      class ScanMgr { Handle_ConeScan() { return ["scan"]; } }
      class Config { Handle_GetMultiLocationsEx() { return ["locations"]; } }
      const vendorScan = ScanMgr.prototype.Handle_ConeScan;
      const vendorCfg = Config.prototype.Handle_GetMultiLocationsEx;
      assert.strictEqual(scanHook.match(scanReq, ScanMgr), true);
      assert.strictEqual(cfgHook.match(cfgReq, Config), true);
      assert.strictEqual(scanHook.match(miningReq, ScanMgr), false, "mining scan manager");
      assert.strictEqual(scanHook.match(scanReq, { Handle_ConeScan() {} }), false, "not a class");
      assert.strictEqual(cfgHook.match(cfgReq, { Handle_GetMultiLocationsEx() {} }), false, "not a class");
      assert.strictEqual(cfgHook.match(scanReq, Config), false);
      scanHook.run(ScanMgr, scanReq, null);
      cfgHook.run(Config, cfgReq, null);
      assert.strictEqual(ScanMgr.prototype.Handle_ConeScan !== vendorScan, on);
      assert.strictEqual(Config.prototype.Handle_GetMultiLocationsEx !== vendorCfg, on);
      if (!on) {
        assert.strictEqual(ScanMgr.prototype.Handle_ConeScan, vendorScan);
        assert.strictEqual(Config.prototype.Handle_GetMultiLocationsEx, vendorCfg);
      }
      const want = on ? "wrapped" : "disabled";
      assert.deepStrictEqual([ctx.state.dscanNamesScan, ctx.state.dscanNamesLocations], [want, want]);
      assert.deepStrictEqual(new ScanMgr().Handle_ConeScan([], { characterID: PLAYER }), ["scan"]);
      assert.deepStrictEqual(new Config().Handle_GetMultiLocationsEx([[1]], { characterID: PLAYER }), ["locations"]);
      assert.ok(lines.some((l) => l.startsWith(on ? "dscanNames: Handle_ConeScan wrapped"
        : "dscanNames: disabled - Handle_ConeScan")), lines.join("\n"));
      if (on) {
        assert.deepStrictEqual(dn.installDscanNames(ScanMgr, dn.METHODS.scan, () => () => null),
          { ok: true, alreadyInstalled: true });
      }
    }
    assert.deepStrictEqual(dn.installDscanNames(class {}, dn.METHODS.scan, () => () => null),
      { ok: false, reason: "SEAM_UNAVAILABLE" });
    const frozen = class { Handle_GetMultiLocationsEx() {} };
    Object.freeze(frozen.prototype);
    assert.deepStrictEqual(dn.installDscanNames(frozen, dn.METHODS.locations, () => () => null),
      { ok: false, reason: "NOT_WRITABLE" });

    const seams = GAME_MODULES.flatMap((e) => e.symbols.filter((s) => (s.consumers || []).includes("dscanNames"))
      .map((s) => `${e.path}.${s.name}:${s.kind}`)).sort();
    assert.deepStrictEqual(seams, [
      "services/_shared/clientNameUtils.toClientSafeDisplayName:export",
      "services/config/configService.Handle_GetMultiLocationsEx:classPrototypeMethod",
      "services/exploration/scanMgrService.Handle_ConeScan:classPrototypeMethod",
      "space/runtime.getSceneForSession:prototypeMethod",
    ]);

    const key = (rel) => path.join(found.srcDir, `${rel}.js`);
    const adapter = createAdapter({ moduleApi: { _cache: {
      [key(dn.PATHS.runtime)]: { exports: { getSceneForSession: () => "scene" } },
      [key(dn.PATHS.names)]: { exports: { toClientSafeDisplayName: (v, f) => `${v}|${f}` } },
    } }, logger: { log() {} } });
    adapter.setServerSrc(found.srcDir);
    const got = adapter.getDscanNamesTools();
    assert.strictEqual(got.ok, true, JSON.stringify(got));
    assert.strictEqual(got.tools.getSceneForSession({}), "scene");
    assert.strictEqual(got.tools.toClientSafeDisplayName("a", "b"), "a|b");
    const blind = createAdapter({ moduleApi: { _cache: {} }, logger: { log() {} } });
    const refused = blind.getDscanNamesTools();
    assert.deepStrictEqual([refused.ok, refused.reason], [false, "DSCAN_NAMES_UNAVAILABLE"]);

    const composeFile = findCompose();
    if (composeFile) {
      const text = fs.readFileSync(composeFile, "utf8");
      const { env } = readCompose(composeFile);
      for (const suffix of ["ENABLED", "CACHE_TTL_MS", "MAX_NAMES_PER_SCAN", "LOG_INTERVAL_MS"]) {
        const name = `EVEJS_LNE_DSCAN_NAMES_${suffix}`;
        assert.ok(Object.prototype.hasOwnProperty.call(env, name) && text.includes(`\${${name}:-}`), name);
      }
    }
  });

  test("DSN5 both wrap orders with a timing wrapper of the hotPathPerf style give the same answer; the prewarm call "
    + "with a null session passes through", () => {
    const timed = (original) => {
      const fn = function timedCall(...args) { return original.apply(this, args); };
      Object.defineProperty(fn, "__hotPathPerf", { value: original });
      return fn;
    };
    const wrapProperty = (proto, name) => {
      if (proto[name].__hotPathPerf) return;
      proto[name] = timed(proto[name]);
    };
    const session = { characterID: PLAYER };
    const answers = [];
    for (const order of ["timedFirst", "lneFirst"]) {
      const r = makeRig();
      class Config { Handle_GetMultiLocationsEx(args) { return r.vendorLocations(args); } }
      const install = () => assert.strictEqual(dn.installDscanNames(Config, dn.METHODS.locations,
        (o) => r.names.wrapLocations(o)).ok, true);
      if (order === "timedFirst") {
        wrapProperty(Config.prototype, dn.METHODS.locations);
        install();
        const lne = Config.prototype.Handle_GetMultiLocationsEx;
        assert.strictEqual(Object.prototype.hasOwnProperty.call(lne, "__hotPathPerf"), false);
      } else {
        install();
        wrapProperty(Config.prototype, dn.METHODS.locations);
        assert.ok(Config.prototype.Handle_GetMultiLocationsEx.__hotPathPerf, "timing wrapper outside");
      }
      r.scan([], session);
      answers.push(new Config().Handle_GetMultiLocationsEx([[T1, PILOT]], session));
      const fn = Config.prototype.Handle_GetMultiLocationsEx;
      const proto = Config.prototype;
      assert.deepStrictEqual((fn.__hotPathPerf || fn).call(proto, [[]], null), r.vendorLocations([[]]));
      assert.deepStrictEqual((fn.__hotPathPerf || fn).call(proto, [[T1]], null), r.vendorLocations([[T1]]));
    }
    assert.deepStrictEqual(answers[0], answers[1]);
    assert.strictEqual(answers[0][1][0][1], "Kestrel ?din");
  });

  test("DSN-F vendor facts: the location placeholder, the header and the visible entity branch; the d-scan id; the "
    + "name sanitation export; the operatorKind of a native NPC entity", () => {
    const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
    assert.ok(found.ok, JSON.stringify(found));
    const read = (...p) => fs.readFileSync(path.join(found.srcDir, ...p), "utf8").replace(/\r\n/g, "\n");
    const config = read("services", "config", "configService.js");
    assert.ok(/^module\.exports = ConfigService;$/m.test(config), "the class is the export");
    assert.ok(/`Location \$\{numericId\}`,\s*sessionSolarSystemID,/.test(config), "placeholder row");
    assert.ok(config.includes("[\"locationID\", \"locationName\", \"solarSystemID\", \"x\", \"y\", \"z\", "
      + "\"locationNameID\"]"), "header");
    const branch = config.indexOf("sessionCharacterID > 0 && !persistedItemName");
    assert.ok(branch >= 0, "visible entity condition");
    assert.ok(config.indexOf("buildVisibleSpaceEntityLocationRow(", branch) > branch, "visible entity row after");
    const scan = read("services", "exploration", "scanMgrService.js");
    assert.ok(scan.includes("[\"id\", normalizeNumber(entity && entity.itemID, 0)]"), "d-scan id entry");
    assert.ok(/^module\.exports = ScanMgrService;$/m.test(scan), "scan manager export");
    const names = read("services", "_shared", "clientNameUtils.js");
    assert.ok(/^ {2}toClientSafeDisplayName,$/m.test(names), "sanitation export");
    const npc = read("space", "npc", "nativeNpcService.js");
    assert.ok(npc.includes("entity.operatorKind = entityRecord.operatorKind"), "entity operatorKind");
  });
};
