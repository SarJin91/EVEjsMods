"use strict";

const fs = require("node:fs");
const path = require("node:path");

const TAG = "[dangerNPC]";
const API_KEY = Symbol.for("evejs.dangerNPC.api");
const INSTALL_FLAG = Symbol.for("evejs.dangerNPC.installed");
const MOD_DIR = path.join(__dirname, "..");

function readModVersion(modDir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, "evejs-launcher.mod.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : "0.0.0";
  } catch (_error) {
    return "0.0.0";
  }
}

function statsLine(stats) {
  return `fleets=${stats.fleets} passes=${stats.driverPasses} orders=${stats.ordersIssued} failed=${stats.ordersFailed} `
    + `repsStarted=${stats.repsStarted} repsStopped=${stats.repsStopped} sceneMissing=${stats.sceneMissing} `
    + `empty=${stats.fleetsEmpty} expired=${stats.fleetsExpired} renewed=${stats.ordersRenewed} errors=${stats.driverErrors} loadoutRows=${stats.loadoutRows} fitInvalid=${stats.fitInvalid}`;
}

/**
 * Publishes API v1 on globalThis; when enabled on the main thread also installs the module hook and starts the driver.
 * @param {{log?:object, env?:object, modDir?:string, moduleApi?:object, globalObj?:object, isMainThread?:boolean,
 *   startTimers?:boolean}} [deps]
 */
function boot(deps = {}) {
  const log = deps.log || console;
  const globalObj = deps.globalObj || globalThis;
  const modDir = deps.modDir || MOD_DIR;
  const isMainThread = deps.isMainThread === undefined ? require("node:worker_threads").isMainThread : deps.isMainThread;
  const startTimers = deps.startTimers !== false;

  if (globalObj[INSTALL_FLAG]) return globalObj[API_KEY] || null;
  globalObj[INSTALL_FLAG] = true;

  const { loadConfig } = require("../config");
  const catalog = require("./roles/catalog");
  const { createRegistry } = require("./fleet/registry");
  const planner = require("./fleet/planner");
  const { createApi } = require("./api");
  const modVersion = readModVersion(modDir);

  const config = loadConfig({ modDir, env: deps.env || process.env });
  for (const warning of config.warnings) log.warn(`${TAG} config: ${warning}`);

  const valid = catalog.validateCatalog(catalog.ROLE_FITS);
  if (!valid.ok) log.warn(`${TAG} role catalog invalid: ${valid.detail}; mod inactive`);
  const active = config.enabled && valid.ok;
  const registry = createRegistry({ enabled: active, limits: config.limits });

  if (!active || !isMainThread) {
    const api = createApi({ config, registry, catalog, active, modVersion });
    globalObj[API_KEY] = api;
    log.log(`${TAG} ${active ? "loaded without hooks (worker thread)" : "disabled"} (api v${api.apiVersion})`);
    return api;
  }

  const { createSeamMonitor, installHooks } = require("./adapter/hooks");
  const { createTools } = require("./adapter/tools");
  const { createDriver } = require("./driver");

  const monitor = createSeamMonitor(log, TAG);
  let driver = null;
  const hooks = installHooks({ moduleApi: deps.moduleApi || require("node:module"), registry, catalog, monitor, log,
    tag: TAG, isActive: () => driver !== null && driver.canDrive() });

  const onCounts = (stats) => {
    if (stats.sceneDrift && monitor.stateOf("scene") !== "drift") monitor.noteDrift("scene", stats.sceneDrift);
    else if (stats.sceneChecked) monitor.set("scene", "ok");
  };
  driver = createDriver({ registry, planner, tools: createTools(hooks), config, onCounts });
  const seams = Object.freeze({
    status() {
      hooks.settle();
      return monitor.status();
    },
    stats: monitor.stats,
  });
  const loadouts = Object.freeze({
    check() {
      hooks.ensureRows();
      const state = monitor.loadoutState();
      return state.injected ? { ok: true, invalid: state.invalid } : { ok: false, reason: "LOADOUTS_UNAVAILABLE" };
    },
  });
  const api = createApi({ config, registry, catalog, driver, seams, loadouts, active, modVersion });
  globalObj[API_KEY] = api;

  if (startTimers) {
    driver.start();
    const every = config.telemetry.statsLogIntervalMs;
    if (every > 0) {
      const timer = setInterval(() => {
        try {
          if (hooks.resolve("runtime")) log.log(`${TAG} stats ${statsLine(api.stats())}`);
        } catch (_error) {
          return;
        }
      }, every);
      if (typeof timer.unref === "function") timer.unref();
    }
  }
  log.log(`${TAG} loaded v${modVersion} (api v${api.apiVersion}, driver every ${config.driver.intervalMs} ms)`);
  return api;
}

module.exports = { API_KEY, INSTALL_FLAG, TAG, boot };
