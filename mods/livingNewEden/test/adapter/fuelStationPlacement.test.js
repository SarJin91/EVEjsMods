"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FD = require("../../lib/adapter/fuelDepotSpace");
const config = require("../../config");
const { placementOf } = require("../../lib/economy/fuelDepots");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const MOD_DIR = path.resolve(__dirname, "..", "..");
const DEPOT_FILE = path.join(SERVER_SRC, "services", "ship", "mobileDepotRuntime.js");

const SYSTEM = 30000142;
const SHIP = 9200;
const CHAR = 90000002;
const STATION_ITEM = 7001;
const DEPOT_ITEM = 7002;
const STATION_TYPE = 340560;
const VANILLA_TYPE = 33474;
const GATE_ID = 50001;
const GATE_RADIUS = 2000;
const SHIP_RADIUS = 50;

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function bodyOf(source, name) {
  const start = source.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(start >= 0, `function ${name} not found`);
  const next = source.slice(start + 1).search(/\n(async )?function /);
  return source.slice(start, next < 0 ? source.length : start + 1 + next);
}

function constLine(source, name) {
  const m = source.match(new RegExp(`\\nconst ${name} = [^\\n]+;`));
  assert.ok(m, `const ${name} not found`);
  return m[0];
}

const VENDOR_BODIES = ["toInt", "toReal", "normalizeVector", "normalizeDirection", "addVectors", "scaleVector",
  "getVectorDistance", "isMobileDepotDeployableType", "getSessionContext", "hasFiniteVectorCoordinates",
  "getObjectPosition", "getObjectItemID", "getObjectTypeID", "firstPositiveReal", "getObjectPlacementRadius",
  "resolvePlacementBlockerKind", "getPlacementBlockerMinimumDistance", "getPlacementConflictError",
  "appendMobileDepotPlacementBlocker", "collectMobileDepotPlacementBlockers", "findMobileDepotPlacementConflict",
  "buildDeployableSpawnState", "validateMobileDepotLaunch", "launchMobileDepotFromShip"];
const VENDOR_CONSTS = ["CATEGORY_STATION", "CATEGORY_DEPLOYABLE", "CATEGORY_STARBASE", "GROUP_STARGATE",
  "GROUP_CONTROL_TOWER", "GROUP_MOBILE_DEPOT", "DEPLOY_DISTANCE_METERS",
  "MOBILE_DEPOT_MIN_DISTANCE_FROM_OWN_GROUP_METERS", "MOBILE_DEPOT_MIN_DISTANCE_FROM_STATION_OR_STARGATE_METERS",
  "MOBILE_DEPOT_MIN_DISTANCE_FROM_CONTROL_TOWER_METERS"];
const METADATA = new Map([[STATION_TYPE, { groupID: 1246, categoryID: 22, radius: 1200 }],
  [VANILLA_TYPE, { groupID: 1246, categoryID: 22, radius: 50 }], [16, { groupID: 10, categoryID: 6 }],
  [1529, { groupID: 15, categoryID: 3 }]]);

function world(gateSurfaceMeters, opts = {}) {
  const gate = { itemID: GATE_ID, typeID: 16, groupID: 10, radius: GATE_RADIUS,
    position: { x: 0, y: gateSurfaceMeters + SHIP_RADIUS + GATE_RADIUS, z: 0 } };
  const station = { stationID: 60001, stationTypeID: 1529, radius: 5000, position: { x: 0, y: 0, z: 400000 } };
  const ship = { itemID: SHIP, typeID: 587, position: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 },
    radius: SHIP_RADIUS };
  const scene = {
    staticEntities: [{ ...gate, kind: "stargate", categoryID: 6 },
      { kind: "station", itemID: 60001, typeID: 1529, groupID: 15, categoryID: 3, radius: 5000,
        position: station.position },
      { kind: "celestial", itemID: 40001, typeID: 6, groupID: 6, categoryID: 2, position: { x: 9e9, y: 0, z: 0 } }],
    dynamicEntities: new Map([[SHIP, ship]]),
  };
  class Runtime {
    getEntity(_session, id) {
      return id === SHIP ? ship : null;
    }

    getSceneForSession() {
      return scene;
    }
  }
  const runtime = new Runtime();
  const worldData = { getStationsForSystem: () => [station], getStargatesForSystem: () => [gate] };
  const deploys = [];
  const custody = {
    deployFromShip(command) {
      deploys.push({ itemID: command.item && command.item.itemID, gates: worldData.getStargatesForSystem(SYSTEM).length,
        scene: runtime.getSceneForSession(null) === scene });
      return { success: false, errorMsg: "TEST_DEPLOY_STOP" };
    },
  };
  const item = (itemID, typeID) => ({ itemID, typeID, groupID: 1246, categoryID: 22, ownerID: CHAR, locationID: SHIP,
    flagID: 5, singleton: 1 });
  const items = new Map([[STATION_ITEM, item(STATION_ITEM, STATION_TYPE)], [DEPOT_ITEM, item(DEPOT_ITEM, VANILLA_TYPE)]]);
  const spaceRows = opts.spaceRows || [];
  const itemStore = {
    findItemById: (id) => (items.has(id) ? { ...items.get(id) } : null),
    listContainerItems: () => [], listSystemSpaceItems: () => spaceRows.map((r) => ({ ...r })),
    transferItemToOwnerLocationIdempotent() {}, consumeInventoryItemQuantityIdempotent() {},
    grantItemToOwnerLocationIdempotent() {}, getIdempotentGrantReceipt() {},
  };
  const resolveType = (typeID) => {
    const m = METADATA.get(Number(typeID));
    return m ? { typeID: Number(typeID), ...m } : null;
  };
  return { gate, scene, runtime, worldData, custody, deploys, itemStore, ship, resolveType };
}

function vendorLaunch(w) {
  const src = readSource("services/ship/mobileDepotRuntime.js");
  const code = `${VENDOR_CONSTS.map((n) => constLine(src, n)).join("")}\n${VENDOR_BODIES.map((n) => bodyOf(src, n))
    .join("\n")}\nreturn { launchMobileDepotFromShip, isMobileDepotDeployableType, buildDeployableSpawnState, `
    + "getObjectPlacementRadius };";
  return new Function("worldData", "mobileItemCustody", "getSpaceRuntime", "findItemById", "getItemMetadata",
    "canEntitiesInteractLocally", "listSystemSpaceItems", "getStructureState", "buildChildEntityScopeMetadata",
    "require", "log", "ITEM_FLAGS", code)(w.worldData, w.custody, () => w.runtime, w.itemStore.findItemById,
    (typeID) => METADATA.get(Number(typeID)) || null, () => true, w.itemStore.listSystemSpaceItems,
    () => ({ listStructuresForSystem: () => [] }), () => ({}),
    (p) => {
      assert.strictEqual(p, "../dynamic/essFieldRuntime");
      return { resolveShipDeploymentRestriction: () => null };
    }, { info() {}, warn() {} }, { CARGO_HOLD: 5, MOBILE_DEPOT_HOLD: 1001 });
}

function seamOver(w, depot) {
  const fn = () => null;
  const vendor = {
    depot, itemStore: w.itemStore, types: { resolveItemByTypeID: w.resolveType },
    fitting: { buildShipResourceState: fn },
    runtime: w.runtime, scope: { canEntitiesInteractLocally: () => true },
    characterState: { syncInventoryItemForSession: fn }, sessions: { findSessionByCharacterID: fn },
    wallet: { adjustCharacterBalanceAsync: fn, getCharacterWallet: fn }, gameStore: { flushTableSync: fn },
    worldData: w.worldData, custody: w.custody,
  };
  const byPath = new Map([...Object.entries(FD.PATHS), ...Object.entries(FD.PLACEMENT_PATHS)]
    .map(([k, p]) => [p, vendor[k]]));
  return FD.createFuelDepotSpaceSeam({ requireGame: (p) => (byPath.get(p) ? { ok: true, exports: byPath.get(p) }
    : { ok: false, reason: "file_not_found" }) });
}

function depotModule(launch) {
  return { isMobileDepotDeployableType: () => true, getMobileDepotStateFromItem: () => null,
    isMobileDepotReinforced: () => false, launchMobileDepotFromShip: launch };
}

function placement(env = {}) {
  const C = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: MOD_DIR, ...env } }).config.fuelDepots;
  return placementOf(C, () => null);
}

const session = (lang = "EN") => ({ characterID: CHAR, corporationID: 98000001, languageID: lang,
  _space: { shipID: SHIP, systemID: SYSTEM } });

module.exports = ({ test, skip }) => {
  if (!fs.existsSync(DEPOT_FILE)) {
    skip("FSP1 fuel station launch through the vendor placement check", "server/src not found");
  } else {
    test("FSP1 vendor launch with a gate 10 km from the hull: a fuel station passes the 50 km check and reaches "
      + "the deploy with the scope closed; a Mobile Depot is refused at 50 km", () => {
      const w = world(10000);
      const built = vendorLaunch(w);
      const depot = depotModule(built.launchMobileDepotFromShip);
      const seam = seamOver(w, depot);
      assert.deepStrictEqual(seam.bindPlacement(placement()), { ok: true, bound: true });
      const station = depot.launchMobileDepotFromShip(session(), STATION_ITEM);
      assert.deepStrictEqual(station, { success: false, errorMsg: "TEST_DEPLOY_STOP" });
      assert.deepStrictEqual(w.deploys, [{ itemID: STATION_ITEM, gates: 1, scene: true }]);
      const vanilla = depot.launchMobileDepotFromShip(session(), DEPOT_ITEM);
      assert.deepStrictEqual(vanilla, { success: false, errorMsg: "MOBILE_DEPOT_TOO_CLOSE_TO_STATION_OR_STARGATE" });
      assert.strictEqual(w.deploys.length, 1, "the Mobile Depot never reaches the deploy");
      assert.ok(!Object.prototype.hasOwnProperty.call(w.runtime, "getSceneForSession"), "scene method restored");
      const stats = seam.placementStats();
      assert.deepStrictEqual([stats.scoped, stats.refused, stats.errors], [1, 0, 0]);

      const noLists = world(10000);
      noLists.worldData.getStationsForSystem = () => [];
      noLists.worldData.getStargatesForSystem = () => [];
      assert.strictEqual(vendorLaunch(noLists).launchMobileDepotFromShip(session(), STATION_ITEM).errorMsg,
        "MOBILE_DEPOT_TOO_CLOSE_TO_STATION_OR_STARGATE", "the static gate of the scene alone still blocks");
    });
  }

  test("FSP2 a gate 3 km from the hull refuses a fuel station with a CustomNotify in the pilot language and the "
    + "original is not called; a full system refuses too; a Mobile Depot goes to the original", () => {
    const w = world(3000);
    const calls = [];
    const depot = depotModule((_session, itemID) => {
      calls.push(itemID);
      return { success: true, data: { itemID } };
    });
    const seam = seamOver(w, depot);
    assert.ok(seam.bindPlacement(placement()).bound);
    assert.deepStrictEqual(depot.launchMobileDepotFromShip(session("PL"), STATION_ITEM), { success: false,
      errorMsg: FD.PLACEMENT_REFUSALS.TOO_CLOSE, userError: { message: "CustomNotify",
        values: { notify: "Stacja paliwowa musi stać co najmniej 5000 m od bramy lub stacji." } } });
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(depot.launchMobileDepotFromShip(session(), DEPOT_ITEM).success, true);
    assert.deepStrictEqual(calls, [DEPOT_ITEM]);

    const far = world(20000, { spaceRows: [{ itemID: 1, typeID: STATION_TYPE }, { itemID: 2, typeID: VANILLA_TYPE },
      { itemID: 3, typeID: STATION_TYPE }] });
    const farCalls = [];
    const farDepot = depotModule((_session, itemID) => farCalls.push(itemID) && { success: true });
    const farSeam = seamOver(far, farDepot);
    assert.ok(farSeam.bindPlacement(placement({ EVEJS_LNE_FUEL_DEPOTS_PLACEMENT_MAX_PER_SYSTEM: "2" })).bound);
    const full = farDepot.launchMobileDepotFromShip(session(), STATION_ITEM);
    assert.deepStrictEqual([full.errorMsg, full.userError.values.notify], [FD.PLACEMENT_REFUSALS.SYSTEM_FULL,
      "This system already has 2 fuel stations in space."]);
    assert.deepStrictEqual(farCalls, []);
    const stats = farSeam.placementStats();
    assert.deepStrictEqual([stats.refused, stats.full, stats.scoped], [1, 1, 0]);
    const fullText = (lang, max) => placement({ EVEJS_LNE_FUEL_DEPOTS_PLACEMENT_MAX_PER_SYSTEM: String(max) })
      .message(session(lang), FD.PLACEMENT_REFUSALS.SYSTEM_FULL, { max });
    assert.deepStrictEqual([1, 2, 4, 5, 12, 22].map((n) => fullText("PL", n)), [
      "W tym systemie stoi już 1 stacja paliwowa.", "W tym systemie stoją już 2 stacje paliwowe.",
      "W tym systemie stoją już 4 stacje paliwowe.", "W tym systemie stoi już 5 stacji paliwowych.",
      "W tym systemie stoi już 12 stacji paliwowych.", "W tym systemie stoją już 22 stacje paliwowe."]);
    assert.deepStrictEqual([1, 3].map((n) => fullText("EN", n)), ["This system already has 1 fuel station in space.",
      "This system already has 3 fuel stations in space."]);
  });

  test("FSP3 the scope ends at the first deploy and on a throw of the original; it never nests; another type, "
    + "anywhere=false and an unbound seam call the original without a scope", () => {
    const w = world(10000);
    const seen = [];
    let depot = null;
    let nested = false;
    let throwOnDeploy = true;
    depot = depotModule(function original(s, itemID) {
      seen.push(["gates", w.worldData.getStargatesForSystem(SYSTEM).length]);
      seen.push(["stations", w.worldData.getStationsForSystem(SYSTEM).length]);
      seen.push(["static", w.runtime.getSceneForSession(s).staticEntities.map((e) => e.kind)]);
      if (nested) {
        nested = false;
        depot.launchMobileDepotFromShip(s, itemID);
      }
      if (itemID === STATION_ITEM && throwOnDeploy) {
        throwOnDeploy = false;
        w.custody.deployFromShip({ item: { itemID } });
        seen.push(["after deploy", w.worldData.getStargatesForSystem(SYSTEM).length]);
        throw new Error("boom");
      }
      return { success: true };
    });
    const seam = seamOver(w, depot);
    const gatesBefore = w.worldData.getStargatesForSystem;
    assert.ok(seam.bindPlacement(placement()).bound);
    assert.strictEqual(w.worldData.getStargatesForSystem, gatesBefore, "worldData untouched outside a launch");
    nested = true;
    assert.throws(() => depot.launchMobileDepotFromShip(session(), STATION_ITEM), /boom/);
    assert.deepStrictEqual(seen, [["gates", 0], ["stations", 0], ["static", ["celestial"]],
      ["gates", 0], ["stations", 0], ["static", ["celestial"]], ["after deploy", 1]]);
    assert.strictEqual(w.worldData.getStargatesForSystem, gatesBefore, "scope closed after the throw");
    assert.ok(!Object.prototype.hasOwnProperty.call(w.runtime, "getSceneForSession"));
    assert.strictEqual(seam.placementStats().scoped, 1, "the nested call opened no scope");

    seen.length = 0;
    assert.ok(depot.launchMobileDepotFromShip(session(), DEPOT_ITEM).success);
    assert.ok(seam.bindPlacement(placement({ EVEJS_LNE_FUEL_DEPOTS_PLACEMENT_ANYWHERE: "0" })).bound);
    assert.ok(depot.launchMobileDepotFromShip(session(), STATION_ITEM).success);
    assert.deepStrictEqual(seam.bindPlacement(null), { ok: true, bound: false });
    assert.ok(depot.launchMobileDepotFromShip(session(), DEPOT_ITEM).success);
    assert.deepStrictEqual(seen.filter((e) => e[0] === "gates"), [["gates", 1], ["gates", 1], ["gates", 1]]);
    assert.strictEqual(seam.placementStats().scoped, 1);
    assert.strictEqual(placement({ EVEJS_LNE_FUEL_DEPOTS_PLACEMENT_ANYWHERE: "0",
      EVEJS_LNE_FUEL_DEPOTS_PLACEMENT_MAX_PER_SYSTEM: "0" }), null, "nothing to do = no wrap");
  });

  if (!fs.existsSync(DEPOT_FILE)) {
    skip("FSP4 fuel station placement vendor facts", "server/src not found");
  } else {
    test("FSP4 vendor facts: worldData only in the blocker list, the placement check before the deploy, gates "
      + "and stations in the scene, nothing destructured, a userError becomes a CustomNotify", () => {
      const depot = readSource("services/ship/mobileDepotRuntime.js");
      const worldUses = depot.split("\n").filter((l) => l.includes("worldData."));
      assert.deepStrictEqual(worldUses.map((l) => l.trim()), [
        "for (const station of worldData.getStationsForSystem(systemID)) {",
        "for (const stargate of worldData.getStargatesForSystem(systemID)) {"]);
      const collect = bodyOf(depot, "collectMobileDepotPlacementBlockers");
      assert.ok(worldUses.every((l) => collect.includes(l)), "both in collectMobileDepotPlacementBlockers");
      assert.ok(collect.includes("getSpaceRuntime().getSceneForSession(session)")
        && collect.includes("scene.staticEntities"), "the blocker list reads the scene's static entities");
      const launch = bodyOf(depot, FD.LAUNCH_EXPORT);
      const check = launch.indexOf("findMobileDepotPlacementConflict(");
      const deploy = launch.indexOf(`mobileItemCustody.${FD.DEPLOY_EXPORT}(`);
      assert.ok(check > 0 && deploy > check, "placement check before the deploy");
      assert.ok(!launch.slice(0, deploy).includes("getSceneForSession"), "no other scene read before the deploy");
      assert.match(depot, /\nconst GROUP_STARGATE = 10;/);
      assert.match(depot, /\nconst CATEGORY_STATION = 3;/);
      const statics = readSource("space/runtime/staticSceneEntity.js");
      assert.match(statics, /\nconst INCLUDE_STARGATES_IN_SCENE = true;/);
      assert.ok(bodyOf(statics, "buildStaticStationEntity").includes("kind: \"station\","));
      assert.ok(bodyOf(statics, "buildStaticStargateEntity").includes("kind: \"stargate\","));
      const orbital = readSource("services/ship/orbitalLaunchRuntime.js");
      assert.ok(orbital.includes(`mobileDepotRuntime.${FD.LAUNCH_EXPORT}(`), "called through the module object");
      assert.ok(orbital.includes("result.userError.message,"), "userError tuple goes to the client");

      const destructured = /\{[^{}]*\b(getStationsForSystem|getStargatesForSystem|deployFromShip|launchMobileDepotFromShip)\b[^{}]*\}\s*=\s*require\(/;
      const offenders = [];
      const stack = [SERVER_SRC];
      while (stack.length > 0) {
        const at = stack.pop();
        for (const e of fs.readdirSync(at, { withFileTypes: true })) {
          const p = path.join(at, e.name);
          if (e.isDirectory()) stack.push(p);
          else if (e.name.endsWith(".js") && destructured.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
        }
      }
      assert.deepStrictEqual(offenders, []);
      const symbol = (p, name) => GAME_MODULES.find((e) => e.path === p).symbols.find((s) => s.name === name);
      for (const [p, name, wrap] of [[FD.PATHS.depot, FD.LAUNCH_EXPORT, true],
        [FD.PLACEMENT_PATHS.custody, FD.DEPLOY_EXPORT, true], [FD.PLACEMENT_PATHS.worldData, "getStationsForSystem",
          false], [FD.PLACEMENT_PATHS.worldData, "getStargatesForSystem", false]]) {
        const s = symbol(p, name);
        assert.ok(s && (s.wrap === true) === wrap && s.consumers.includes(FD.CONSUMER) && s.firstLoad !== true,
          `${p}.${name}`);
      }
    });

    test("FSP5 the minimum is measured from where the vendor puts the station, 2500 m ahead of the ship, "
      + "with the station radius; the deploy point and radius match the vendor's own", () => {
      const depot = readSource("services/ship/mobileDepotRuntime.js");
      assert.strictEqual(constLine(depot, "DEPLOY_DISTANCE_METERS"), "\nconst DEPLOY_DISTANCE_METERS = 2_500;");
      assert.strictEqual(FD.DEPLOY_DISTANCE_METERS, 2500);

      const toward = world(6000);
      toward.ship.direction = { x: 0, y: 1, z: 0 };
      const calls = [];
      const fake = depotModule((_session, itemID) => calls.push(itemID) && { success: true });
      assert.ok(seamOver(toward, fake).bindPlacement(placement()).bound);
      const refused = fake.launchMobileDepotFromShip(session(), STATION_ITEM);
      assert.deepStrictEqual([refused.errorMsg, calls], [FD.PLACEMENT_REFUSALS.TOO_CLOSE, []],
        "6 km from the hull but 2.35 km from the station's surface");

      const away = world(6000);
      away.ship.direction = { x: 0, y: -1, z: 0 };
      const awayCalls = [];
      const awayFake = depotModule((_session, itemID) => awayCalls.push(itemID) && { success: true });
      const awaySeam = seamOver(away, awayFake);
      assert.ok(awaySeam.bindPlacement(placement()).bound);
      assert.deepStrictEqual(awayFake.launchMobileDepotFromShip(session(), STATION_ITEM), { success: true });
      assert.deepStrictEqual([awayCalls, awaySeam.placementStats().scoped], [[STATION_ITEM], 1]);

      const w = world(6000);
      const built = vendorLaunch(w);
      const item = w.itemStore.findItemById(STATION_ITEM);
      for (const [direction, spaceState] of [[{ x: 0, y: 1, z: 0 }, null], [{ x: 3, y: -4, z: 12 }, null],
        [{ x: 0, y: 0, z: 0 }, null], [undefined, { position: { x: 1e5, y: -7, z: 3.5 } }]]) {
        w.ship.direction = direction;
        if (spaceState) w.ship.spaceState = spaceState;
        const vendorState = built.buildDeployableSpawnState(session(), { shipID: SHIP, systemID: SYSTEM });
        assert.deepStrictEqual(FD.deployPositionOf(w.ship), vendorState.position, JSON.stringify(direction));
      }
      assert.strictEqual(FD.placedRadiusOf(item, w.resolveType(STATION_TYPE)),
        built.getObjectPlacementRadius(item, METADATA.get(STATION_TYPE)));
      assert.strictEqual(FD.placedRadiusOf({ ...item, radius: 77 }, w.resolveType(STATION_TYPE)),
        built.getObjectPlacementRadius({ ...item, radius: 77 }, METADATA.get(STATION_TYPE)));
    });
  }
};
