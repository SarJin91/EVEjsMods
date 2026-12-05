"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

process.env.EVEJS_SMB_ENABLED = "0";
const loader = require("../loader");
const hooks = require("../lib/hooks");
const { createSmbOverlay } = require("../lib/capacity");

const MOD_DIR = path.resolve(__dirname, "..");
const LIVE_ROOT = path.resolve(MOD_DIR, "../..");

const MYRMIDON = Object.freeze({ typeID: 24700, categoryID: 6, groupID: 419, volume: 270000 });
const ORCA = Object.freeze({ typeID: 28606, categoryID: 6, groupID: 941, volume: 10250000 });
const CAPSULE = Object.freeze({ typeID: 670, categoryID: 6, groupID: 29, volume: 1000 });
const DRONE = Object.freeze({ typeID: 2488, categoryID: 18, groupID: 100, volume: 5 });
const TYPES = new Map([MYRMIDON, ORCA, CAPSULE, DRONE].map((type) => [type.typeID, type]));
const TYPE_SMB = Object.freeze({ 28606: { hasShipMaintenanceBay: 1, shipMaintenanceBayCapacity: 400000 } });
const resolveType = (typeID) => TYPES.get(Number(typeID)) || null;

const FAKE_GM_DOGMA = `"use strict";
const edits = new Map([[1, { 12: 5 }]]);
function getAttributeOverrides(item) {
  const record = edits.get(Number(item && item.itemID));
  return record ? { ...record } : {};
}
function hasItemOverrides(item) {
  return edits.has(Number(item && item.itemID));
}
module.exports = { getAttributeOverrides, hasItemOverrides };
`;

const FAKE_LIVE_FITTING = `"use strict";
const { getAttributeOverrides: getGmDogmaOverrides, hasItemOverrides } = require("../dogma/gmDogmaOverrides");
const ROWS = ${JSON.stringify(TYPE_SMB)};
const calls = [];
function getShipBaseAttributeValue(shipTypeID, ...names) {
  calls.push([shipTypeID, ...names]);
  const row = ROWS[String(shipTypeID)] || {};
  for (const name of names) if (row[name] !== undefined) return row[name];
  return null;
}
function baseAttributeOverridesOf(shipItem) {
  return { ...getGmDogmaOverrides(shipItem) };
}
module.exports = {
  baseAttributeOverridesOf,
  getShipBaseAttributeValue,
  hasItemOverrides,
  original: getShipBaseAttributeValue,
  gmView: require("../dogma/gmDogmaOverrides"),
  calls,
};
`;

const FAKE_EJECT_RUNTIME = `"use strict";
const path = require("path");
const {
  getShipBaseAttributeValue,
} = require(path.join(__dirname, "../fitting/liveFittingState"));
function isShipMaintenanceBaySource(item) {
  if (Math.trunc(Number(item && item.categoryID) || 0) !== 6) return false;
  const has = Number(getShipBaseAttributeValue(item.typeID, "hasShipMaintenanceBay")) || 0;
  const capacity = Number(getShipBaseAttributeValue(item.typeID, "shipMaintenanceBayCapacity")) || 0;
  return has > 0 || capacity > 0;
}
function getShipMaintenanceBayCapacity(item) {
  return Math.max(0, Number(getShipBaseAttributeValue(item.typeID, "shipMaintenanceBayCapacity")) || 0);
}
function storeVesselAllowed(item) {
  return isShipMaintenanceBaySource(item);
}
module.exports = {
  getShipMaintenanceBayCapacity,
  isShipMaintenanceBaySource,
  storeVesselAllowed,
};
`;

const FAKE_INV_BROKER = `"use strict";
const path = require("path");
const {
  getShipBaseAttributeValue,
} = require(path.join(__dirname, "../fitting/liveFittingState"));
const {
  isShipMaintenanceBaySource,
} = require(path.join(__dirname, "../ship/ejectRuntime"));
module.exports = {
  capacityOf: (typeID) => Number(getShipBaseAttributeValue(typeID, "shipMaintenanceBayCapacity")) || 0,
  isRefitProvider: (item) => isShipMaintenanceBaySource(item),
};
`;

const FAKE_DOGMA_COMMAND = `"use strict";
const gm = require("../../dogma/gmDogmaOverrides");
module.exports = { gm };
`;

const DRIFT_EXPORT = "isShipMaintenanceBaySourceV2";
const DRIFT = Object.freeze({
  "server/src/services/ship/ejectRuntime.js": FAKE_EJECT_RUNTIME.replace(
    "  isShipMaintenanceBaySource,\n", `  ${DRIFT_EXPORT}: isShipMaintenanceBaySource,\n`),
  "server/src/services/inventory/invBrokerService.js": FAKE_INV_BROKER.replace(
    "  isShipMaintenanceBaySource,\n} = require", `  ${DRIFT_EXPORT}: isShipMaintenanceBaySource,\n} = require`),
});

const FILES = Object.freeze({
  live: "server/src/services/fitting/liveFittingState.js",
  eject: "server/src/services/ship/ejectRuntime.js",
  broker: "server/src/services/inventory/invBrokerService.js",
  gm: "server/src/services/dogma/gmDogmaOverrides.js",
  dogmaCommand: "server/src/services/chat/commands/dogma.js",
  shipService: "server/src/services/ship/shipService.js",
  itemStore: "server/src/services/inventory/itemStore.js",
  machoErrors: "server/src/common/machoErrors.js",
});

const FAKE_ITEM_STORE = `"use strict";
const items = new Map();
let version = 1;
function put(row) {
  items.set(row.itemID, { ...row });
  version += 1;
}
function findItemById(itemID) {
  const row = items.get(Number(itemID));
  return row ? { ...row } : null;
}
function listContainerItems(ownerId, locationId, flagId = null, typeIds = null) {
  const filter = typeIds == null ? null : new Set([...typeIds].map(Number));
  return [...items.values()].filter((row) => row.locationID === Number(locationId)
    && (flagId == null || row.flagID === Number(flagId))
    && (filter === null || filter.has(row.typeID))).map((row) => ({ ...row }));
}
function getItemMutationVersion() {
  return version;
}
module.exports = { findItemById, getItemMutationVersion, listContainerItems, put };
`;

const FAKE_MACHO_ERRORS = `"use strict";
function throwWrappedUserError(message = "", values = {}) {
  const error = new Error(values.notify || message);
  error.key = message;
  throw error;
}
module.exports = { throwWrappedUserError };
`;

const RIG_EJECT_NAMES = Object.freeze(["storeActiveShipInMaintenanceContainer", "boardStoredShipFromMaintenanceContainer",
  "launchShipFromMaintenanceContainer", "launchShipOrContainerFromWreckOrContainer"]);
const FAKE_RIG_EJECT_RUNTIME = FAKE_EJECT_RUNTIME.replace("module.exports = {", `const { findItemById } = require(path.join(__dirname, "../inventory/itemStore"));
function sourceBay(sourceLocationID) {
  return getShipMaintenanceBayCapacity(findItemById(sourceLocationID) || {});
}
${RIG_EJECT_NAMES.map((name) => `function ${name}(session, sourceLocationID) {
  return sourceBay(sourceLocationID);
}`).join("\n")}
function scoopShipIntoActiveShipMaintenanceBay(session) {
  return sourceBay(session && session._space && session._space.shipID);
}
module.exports = {
${RIG_EJECT_NAMES.map((name) => `  ${name},`).join("\n")}
  scoopShipIntoActiveShipMaintenanceBay,`);

const FAKE_SHIP_SERVICE = `"use strict";
const path = require("path");
const {
  storeActiveShipInMaintenanceContainer,
  scoopShipIntoActiveShipMaintenanceBay,
} = require(path.join(__dirname, "./ejectRuntime"));
module.exports = { store: storeActiveShipInMaintenanceContainer, scoop: scoopShipIntoActiveShipMaintenanceBay };
`;

const FAKE_CLASS_INV_BROKER = `"use strict";
const path = require("path");
const { getShipBaseAttributeValue } = require(path.join(__dirname, "../fitting/liveFittingState"));
const { findItemById } = require(path.join(__dirname, "./itemStore"));
class InvBrokerService {
  _getBoundContext(session) {
    return session && session.bound ? session.bound : null;
  }
  _getShipInventoryRecord(session, boundContext) {
    return findItemById(boundContext.inventoryID);
  }
  _calculateCapacity(session, boundContext, requestedFlag = null) {
    const ship = this._getShipInventoryRecord(session, boundContext);
    const capacity = Number(getShipBaseAttributeValue(ship.typeID, "shipMaintenanceBayCapacity")) || 0;
    return { args: { entries: [["capacity", capacity]] } };
  }
  _isRigHeldBySlot(item) {
    return Boolean(item) && item.flagID >= 92 && item.flagID <= 99;
  }
}
const fittingOperations = {
  _validateDestroyFittingHostAccess(session, boundContext, item) {
    return { success: Boolean(boundContext && boundContext.inventoryID === item.locationID) };
  },
  Handle_DestroyFitting() {
    return "destroyed";
  },
};
for (const [name, method] of Object.entries(fittingOperations)) {
  Object.defineProperty(InvBrokerService.prototype, name, { value: method, writable: true, configurable: true });
}
module.exports = InvBrokerService;
`;

const RIG_TREE = Object.freeze({
  [FILES.eject]: FAKE_RIG_EJECT_RUNTIME,
  [FILES.broker]: FAKE_CLASS_INV_BROKER,
  [FILES.shipService]: FAKE_SHIP_SERVICE,
  [FILES.itemStore]: FAKE_ITEM_STORE,
  [FILES.machoErrors]: FAKE_MACHO_ERRORS,
});

function writeFakeRuntime(overrides = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "smb-runtime-")));
  const files = {
    [FILES.live]: FAKE_LIVE_FITTING,
    [FILES.eject]: FAKE_EJECT_RUNTIME,
    [FILES.broker]: FAKE_INV_BROKER,
    [FILES.gm]: FAKE_GM_DOGMA,
    [FILES.dogmaCommand]: FAKE_DOGMA_COMMAND,
    ...overrides,
  };
  for (const [relative, source] of Object.entries(files)) {
    const filename = path.join(root, ...relative.split("/"));
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  }
  fs.mkdirSync(path.join(root, "mod"));
  return root;
}

/** A Module._load hook in the style of soloProgressionBalance: it compiles liveFittingState itself. */
function installSelfCompilingHook(root) {
  const target = path.join(root, ...FILES.live.split("/"));
  const previous = Module._load;
  function selfCompilingLoad(request, parent, isMain) {
    let filename = null;
    try {
      filename = Module._resolveFilename(request, parent, isMain);
    } catch (_error) {
      filename = null;
    }
    if (filename === target) {
      if (Module._cache[filename]) return Module._cache[filename].exports;
      const compiled = new Module(filename, parent || null);
      compiled.filename = filename;
      compiled.paths = Module._nodeModulePaths(path.dirname(filename));
      Module._cache[filename] = compiled;
      compiled._compile(fs.readFileSync(filename, "utf8"), filename);
      compiled.loaded = true;
      return compiled.exports;
    }
    return previous.apply(this, arguments);
  }
  Module._load = selfCompilingLoad;
  return () => {
    if (Module._load === selfCompilingLoad) Module._load = previous;
  };
}

function captureConsole(lines) {
  const saved = { log: console.log, error: console.error };
  console.log = (line) => lines.log.push(String(line));
  console.error = (line) => lines.error.push(String(line));
  return () => {
    console.log = saved.log;
    console.error = saved.error;
  };
}

/**
 * Installs the real mod hooks on a fake runtime tree, runs operation(load, state, lines), then removes every trace.
 * order: "alone" | "foreign-outer" (self-compiling hook installed after the mod) | "foreign-inner" (before it).
 */
function withRuntime(environment, operation, opts = {}) {
  const root = writeFakeRuntime(opts.overrides);
  const savedLoad = Module._load;
  const savedCompile = Module.prototype._compile;
  const savedSolo = globalThis[loader.SOLO_API_SYMBOL];
  const lines = { log: [], error: [] };
  const restoreConsole = captureConsole(lines);
  let state = null;
  try {
    if (opts.soloApi !== undefined) globalThis[loader.SOLO_API_SYMBOL] = opts.soloApi;
    if (typeof opts.beforeInstall === "function") opts.beforeInstall(root);
    const order = opts.order || "alone";
    if (order === "foreign-inner") installSelfCompilingHook(root);
    state = loader.install({ environment, modDir: path.join(root, "mod"), runtimeRoot: root, resolveType });
    if (order === "foreign-outer") installSelfCompilingHook(root);
    const load = (key) => require(path.join(root, ...FILES[key].split("/")));
    return operation(load, state, lines);
  } finally {
    restoreConsole();
    Module._load = savedLoad;
    Module.prototype._compile = savedCompile;
    if (state && typeof state.restore === "function") state.restore();
    delete globalThis[loader.INSTALL_SYMBOL];
    delete globalThis[loader.API_SYMBOL];
    if (savedSolo === undefined) delete globalThis[loader.SOLO_API_SYMBOL];
    else globalThis[loader.SOLO_API_SYMBOL] = savedSolo;
    for (const filename of Object.keys(Module._cache)) {
      if (filename.startsWith(root)) delete Module._cache[filename];
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const ON = Object.freeze({ EVEJS_SMB_ENABLED: "1" });

function makeApi(fittingService) {
  const smb = createSmbOverlay({ smb: { ratioPermille: 750, excludedGroupIds: [29], maxCapacityM3: 0 }, resolveType });
  return { config: { fittingService }, smb, legacyYield: () => false };
}

module.exports = function register({ test }) {
  test("SM3 hooks on a fake tree: alone and with a self-compiling Module._load hook outside and inside", () => {
    for (const order of ["alone", "foreign-outer", "foreign-inner"]) {
      withRuntime(ON, (load, state) => {
        assert.strictEqual(state.active, true, order);
        const broker = load("broker");
        const live = load("live");
        const eject = load("eject");
        const dogmaCommand = load("dogmaCommand");
        const gm = load("gm");
        assert.notStrictEqual(live.getShipBaseAttributeValue, live.original, `${order}: export replaced`);
        assert.strictEqual(broker.capacityOf(24700), 202500, `${order}: destructured in invBroker`);
        assert.strictEqual(broker.capacityOf(28606), 7687500, `${order}: Orca`);
        assert.strictEqual(eject.getShipMaintenanceBayCapacity({ typeID: 24700 }), 202500, `${order}: ejectRuntime`);
        assert.strictEqual(eject.storeVesselAllowed({ categoryID: 6, typeID: 24700 }), true, `${order}: store/board`);
        assert.strictEqual(live.getShipBaseAttributeValue(670, "shipMaintenanceBayCapacity"), null, "capsule vanilla");
        live.calls.length = 0;
        assert.strictEqual(live.getShipBaseAttributeValue(24700, "droneCapacity"), null);
        assert.strictEqual(live.getShipBaseAttributeValue(24700, "shipMaintenanceBayCapacity", "x"), null);
        assert.deepStrictEqual(live.calls, [[24700, "droneCapacity"], [24700, "shipMaintenanceBayCapacity", "x"]]);
        assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 2, typeID: 24700 }), { 907: 1, 908: 202500 },
          `${order}: 907/908 are the ship base in dogma`);
        assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 1, typeID: 24700 }),
          { 907: 1, 908: 202500, 12: 5 }, `${order}: a GM edit is kept`);
        assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 3, typeID: 670 }), {}, `${order}: capsule`);
        assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 4, typeID: 2488 }), {}, `${order}: not a ship`);
        assert.strictEqual(Object.getPrototypeOf(live.gmView), gm, `${order}: the view of liveFittingState`);
        assert.strictEqual(live.gmView.hasItemOverrides, gm.hasItemOverrides);
        assert.strictEqual(dogmaCommand.gm, gm, `${order}: another parent gets the real module`);
        assert.deepStrictEqual(gm.getAttributeOverrides({ itemID: 2, typeID: 24700 }), {});
        assert.strictEqual(eject.isShipMaintenanceBaySource({ categoryID: 6, typeID: 24700 }), false,
          `${order}: refit provider vanilla`);
      }, { order });
    }
    withRuntime({ EVEJS_SMB_ENABLED: "0" }, (load, state, lines) => {
      assert.strictEqual(state.reason, "disabled");
      const live = load("live");
      const broker = load("broker");
      assert.strictEqual(live.getShipBaseAttributeValue, live.original, "export not replaced");
      assert.strictEqual(live[hooks.OVERLAY_MARK], undefined);
      assert.strictEqual(live.gmView, load("gm"), "no view");
      assert.strictEqual(broker.capacityOf(24700), 0);
      assert.deepStrictEqual(lines.error, []);
    });
  });

  test("SM4 ejectRuntime overlay: refit provider vanilla unless fittingService", () => {
    for (const fittingService of [false, true]) {
      const api = makeApi(fittingService);
      const wrapped = api.smb.wrap((typeID, ...names) => {
        const row = TYPE_SMB[String(typeID)] || {};
        for (const name of names) if (row[name] !== undefined) return row[name];
        return null;
      });
      const ejectExports = {
        isShipMaintenanceBaySource(item) {
          return Number(item.categoryID) === 6
            && ((Number(wrapped(item.typeID, "hasShipMaintenanceBay")) || 0) > 0
              || (Number(wrapped(item.typeID, "shipMaintenanceBayCapacity")) || 0) > 0);
        },
      };
      assert.strictEqual(hooks.installEjectRuntimeOverlay(ejectExports, api), true);
      const result = [MYRMIDON, ORCA, DRONE].map((type) => ejectExports.isShipMaintenanceBaySource(type));
      assert.deepStrictEqual(result, [fittingService, true, false], `fittingService=${fittingService}`);
      withRuntime({ ...ON, EVEJS_SMB_FITTING_SERVICE: fittingService ? "1" : "0" }, (load) => {
        const broker = load("broker");
        assert.deepStrictEqual([MYRMIDON, ORCA, DRONE].map((type) => broker.isRefitProvider(type)),
          [fittingService, true, false], `hooked fittingService=${fittingService}`);
      });
    }
  });

  test("SM5 vendor facts: SMB readers, destructuring, isShipMaintenanceBaySource body, gmDogmaOverrides seam", () => {
    const src = path.join(LIVE_ROOT, "server", "src");
    if (!fs.existsSync(path.join(src, "services", "fitting", "liveFittingState.js"))) return "SKIP";
    const read = (relative) => fs.readFileSync(path.join(src, ...relative.split("/")), "utf8").replace(/\r\n/gu, "\n");
    const readers = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".js")
          && /shipMaintenanceBayCapacity|hasShipMaintenanceBay/u.test(fs.readFileSync(full, "utf8"))) {
          readers.push(path.relative(src, full).split(path.sep).join("/"));
        }
      }
    };
    walk(src);
    assert.deepStrictEqual(readers.sort(), ["services/inventory/invBrokerService.js", "services/ship/ejectRuntime.js"]);
    const broker = read("services/inventory/invBrokerService.js");
    const eject = read("services/ship/ejectRuntime.js");
    const rules = read("services/ship/shipMaintenanceBayRules.js");
    const live = read("services/fitting/liveFittingState.js");
    const gm = read("services/dogma/gmDogmaOverrides.js");
    const fitGraph = read("services/dogma/evaluator/fitGraph.js");
    for (const [label, text] of [["invBroker", broker], ["ejectRuntime", eject]]) {
      const calls = text.match(/getShipBaseAttributeValue\([^)]*?"(?:shipMaintenanceBayCapacity|hasShipMaintenanceBay)"[^)]*\)/gu) || [];
      assert.ok(calls.length > 0, `${label} reads SMB`);
      for (const call of calls) assert.strictEqual((call.match(/"/gu) || []).length, 2, `${label}: one name per call: ${call}`);
    }
    const destructures = /const \{[^}]*\bgetShipBaseAttributeValue,[^}]*\} = require\([^)]*liveFittingState"\)\)?;/u;
    for (const [label, text] of [["invBroker", broker], ["ejectRuntime", eject], ["rules", rules]]) {
      assert.match(text, destructures, `${label} destructures getShipBaseAttributeValue`);
    }
    assert.match(broker, /const \{[^}]*\bisShipMaintenanceBaySource,[^}]*\} = require\([^)]*ejectRuntime"\)\);/u);
    assert.ok(live.includes("\n  getShipBaseAttributeValue,"), "liveFittingState exports getShipBaseAttributeValue");
    assert.ok(eject.includes("\n  isShipMaintenanceBaySource,"), "ejectRuntime exports isShipMaintenanceBaySource");
    const start = eject.indexOf("function isShipMaintenanceBaySource(");
    assert.ok(start >= 0);
    const body = eject.slice(start, eject.indexOf("\n}\n", start));
    for (const token of ['"hasShipMaintenanceBay"', '"shipMaintenanceBayCapacity"', "CATEGORY_SHIP", "> 0 || "]) {
      assert.ok(body.includes(token), `isShipMaintenanceBaySource body has ${token}`);
    }
    assert.ok(live.includes("const { getAttributeOverrides: getGmDogmaOverrides, hasItemOverrides } = "
      + "require(\"../dogma/gmDogmaOverrides\");"), "liveFittingState destructures getAttributeOverrides");
    assert.match(live, /const baseAttributeOverrides = normalizeNumericAttributeMap\(\s*\{ \.\.\.options\.baseAttributeOverrides, \.\.\.getGmDogmaOverrides\(shipItem\) \},?\s*\);/u,
      "the GM overrides are the ship base of the fit evaluation");
    assert.ok(fitGraph.includes("const hostAttributes = { ...context.baseAttributeOverrides };"),
      "the dogma graph starts from baseAttributeOverrides");
    assert.match(gm, /module\.exports = \{[^}]*\bgetAttributeOverrides\b[^}]*\};/u);
  });

  test("SM6 ejectRuntime overlay missing: fitting service off disables the feature, on keeps it", () => {
    for (const fittingService of [false, true]) {
      withRuntime({ ...ON, EVEJS_SMB_FITTING_SERVICE: fittingService ? "1" : "0" }, (load, state, lines) => {
        const broker = load("broker");
        const live = load("live");
        const eject = load("eject");
        assert.strictEqual(typeof eject.isShipMaintenanceBaySource, "undefined");
        const overlayLines = lines.error.filter((line) => line.includes("ejectRuntime overlay"));
        assert.strictEqual(overlayLines.length, 1, lines.error.join("\n"));
        const smb = state.api.smb;
        if (fittingService) {
          assert.strictEqual(smb.disabledReason(), null);
          assert.deepStrictEqual([broker.isRefitProvider(MYRMIDON), broker.capacityOf(24700)], [true, 202500]);
          assert.match(overlayLines[0], /refit provider in space/u);
        } else {
          assert.match(smb.disabledReason(), /^ejectRuntime overlay failed$/u);
          assert.deepStrictEqual(
            [broker.isRefitProvider(MYRMIDON), broker.isRefitProvider(ORCA), broker.capacityOf(24700),
              broker.capacityOf(28606)],
            [false, true, 0, 400000],
          );
          assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 2, typeID: 24700 }), {}, "view vanilla");
          assert.match(overlayLines[0], /SMB for every ship disabled/u);
          assert.strictEqual(smb.disable("again"), false, "sticky");
        }
      }, { overrides: DRIFT });
    }
  });

  test("SM7 double install: second install, second overlay, older Solo with SMB, target cached before install", () => {
    withRuntime(ON, (load, state) => {
      const again = loader.install({ environment: ON, modDir: MOD_DIR, runtimeRoot: LIVE_ROOT, resolveType });
      assert.deepStrictEqual(again, { active: false, reason: "already-installed" });
      const live = load("live");
      const eject = load("eject");
      const wrapper = live.getShipBaseAttributeValue;
      const refit = eject.isShipMaintenanceBaySource;
      assert.strictEqual(hooks.installShipBaseAttributeOverlay(live, state.api), true);
      assert.strictEqual(hooks.installEjectRuntimeOverlay(eject, state.api), true);
      assert.strictEqual(live.getShipBaseAttributeValue, wrapper, "one wrapper");
      assert.strictEqual(eject.isShipMaintenanceBaySource, refit, "one overlay");
    });

    withRuntime(ON, (load, state, lines) => {
      assert.strictEqual(state.active, true);
      const live = load("live");
      const broker = load("broker");
      const eject = load("eject");
      assert.strictEqual(live.getShipBaseAttributeValue, live.original, "no swap under the older Solo");
      assert.strictEqual(eject[hooks.OVERLAY_MARK], undefined, "no ejectRuntime overlay");
      assert.strictEqual(broker.capacityOf(24700), 0);
      assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 1, typeID: 24700 }), { 12: 5 },
        "the view passes the original");
      const yieldLines = lines.log.filter((line) => line.includes("soloProgressionBalance already provides SMB"));
      assert.strictEqual(yieldLines.length, 1);
    }, { soloApi: { smb: { wrap() {} } } });

    withRuntime(ON, (load, state) => {
      assert.strictEqual(state.active, true, "Solo without SMB does not make the mod yield");
      assert.strictEqual(load("broker").capacityOf(24700), 202500);
    }, { soloApi: { smb: null } });

    withRuntime(ON, (load, state, lines) => {
      assert.deepStrictEqual([state.active, state.reason], [false, "target-cached"]);
      assert.strictEqual(lines.error.length, 1);
      assert.match(lines.error[0], /target already loaded before the mod: .*liveFittingState\.js; vanilla SMB$/u);
      assert.strictEqual(globalThis[loader.INSTALL_SYMBOL], undefined);
    }, { beforeInstall: (root) => require(path.join(root, ...FILES.live.split("/"))) });
  });

  const RIG_ON = Object.freeze({ ...ON, EVEJS_SMB_MODE: "rig" });
  const seedRigShip = (load) => {
    const store = load("itemStore");
    store.put({ itemID: 100, typeID: MYRMIDON.typeID, locationID: 60003760, flagID: 4 });
    store.put({ itemID: 101, typeID: 341653, locationID: 100, flagID: 92 });
    store.put({ itemID: 200, typeID: MYRMIDON.typeID, locationID: 60003760, flagID: 4 });
    return store;
  };

  test("SM8 rig mode on a fake tree: shipService loads before invBroker, bay from the fitted rig only", () => {
    withRuntime(RIG_ON, (load, state, lines) => {
      assert.strictEqual(state.active, true);
      const store = seedRigShip(load);
      const shipService = load("shipService");
      const Broker = load("broker");
      const live = load("live");
      assert.deepStrictEqual(lines.error, []);
      assert.match(lines.log[lines.log.length - 1], /mode rig \(12 SMB rig types\)$/u);
      assert.strictEqual(shipService.store({}, 100), 162000, "destructured eject export has the rig source");
      assert.strictEqual(shipService.scoop({ _space: { shipID: 100 } }), 162000);
      assert.strictEqual(shipService.store({}, 200), 0, "no rig: vanilla");
      assert.strictEqual(live.getShipBaseAttributeValue(MYRMIDON.typeID, "shipMaintenanceBayCapacity"), null,
        "no source context: vanilla");
      const broker = new Broker();
      const capacity = (result) => result.args.entries[0][1];
      assert.strictEqual(capacity(broker._calculateCapacity({}, { inventoryID: 100, flagID: 90 }, 90)), 162000);
      assert.strictEqual(capacity(broker._calculateCapacity({}, { inventoryID: 200, flagID: 90 }, 90)), 0);
      assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 100, typeID: MYRMIDON.typeID }),
        { 907: 1, 908: 162000 });
      assert.deepStrictEqual(live.baseAttributeOverridesOf({ itemID: 200, typeID: MYRMIDON.typeID }), {});
      store.put({ itemID: 102, typeID: 587, locationID: 100, flagID: 90, singleton: 1, volume: 200000 });
      assert.strictEqual(broker.Handle_DestroyFitting([101], { bound: { inventoryID: 555 } }), "destroyed",
        "no access: the vanilla handler answers");
      assert.throws(() => broker.Handle_DestroyFitting([101], { bound: { inventoryID: 100 } }),
        (error) => error.key === "CustomNotify" && /200000 m3/u.test(error.message));
      assert.strictEqual(broker._isRigHeldBySlot(store.findItemById(101)), true, "non-T3 hull: vanilla answer");
      assert.strictEqual(state.api.rig.runtime.disabledReason(), null);
    }, { overrides: RIG_TREE });
  });

  test("SM9 rig mode with a missing seam: one log line, rig mode off, vanilla bay", () => {
    const overrides = { ...RIG_TREE, [FILES.broker]: FAKE_INV_BROKER };
    withRuntime(RIG_ON, (load, state, lines) => {
      assert.strictEqual(state.active, true);
      seedRigShip(load);
      const shipService = load("shipService");
      assert.strictEqual(shipService.store({}, 100), 162000);
      load("broker");
      assert.deepStrictEqual(lines.error, ["[smbForEveryShip] rig mode off: InvBrokerService prototype missing; vanilla SMB"]);
      assert.strictEqual(shipService.store({}, 100), 0);
      assert.deepStrictEqual(load("live").baseAttributeOverridesOf({ itemID: 100, typeID: MYRMIDON.typeID }), {});
    }, { overrides });
    withRuntime(RIG_ON, (load, state, lines) => {
      load("eject");
      load("broker");
      assert.strictEqual(lines.error.length, 1);
      assert.match(lines.error[0], /rig mode off: ejectRuntime\.storeActiveShipInMaintenanceContainer missing/u);
      assert.match(state.api.rig.runtime.disabledReason(), /storeActiveShipInMaintenanceContainer missing/u);
    }, { overrides: { ...RIG_TREE, [FILES.eject]: FAKE_EJECT_RUNTIME } });
  });

  test("SM10 rig mode config: a bad mode or rig map is not installed, global mode has no rig state", () => {
    for (const env of [{ EVEJS_SMB_MODE: "rigs" }, { EVEJS_SMB_MODE: "rig", EVEJS_SMB_RIG_RATIOS: "341650:abc" },
      { EVEJS_SMB_RIG_RATIOS: "341650:0.5,341650:0.6" }]) {
      withRuntime({ ...ON, ...env }, (load, state, lines) => {
        assert.deepStrictEqual([state.active, state.reason], [false, "invalid-config"], JSON.stringify(env));
        assert.strictEqual(lines.error.length, 1);
      });
    }
    withRuntime(ON, (load, state) => {
      assert.deepStrictEqual([state.active, state.api.rig, state.config.mode], [true, null, "global"]);    });
    assert.deepStrictEqual([...loader._testing.buildTargetMap(LIVE_ROOT).values()].sort(),
      ["ejectRuntime", "liveFittingState"]);
  });
};
