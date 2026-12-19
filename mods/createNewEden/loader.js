"use strict";

const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");
const workerThreads = require("node:worker_threads");
const defaultLogger = require("./lib/log");

const MOD_VERSION = "0.6.1";
const MOD_DIR = __dirname;

const INSTALL_FLAG = "__createNewEdenLoaderInstalled";
const NO_INSTALL_ENV = "CREATE_NEW_EDEN_NO_INSTALL";
const ENV_ROLE_KEY = "EVEJS_GAMESTORE_OWNER_ROLE";
const BOOTSTRAP_REQUEST = /[\\/]bootstrap(\.js)?$/;
const CLIENT_SOURCE_REL = "client/createNewEden.py";

function createRequestMemo() {
  const byParent = new WeakMap();
  return {
    isForeign(parent, request) {
      const requests = byParent.get(parent);
      return requests !== undefined && requests.has(request);
    },
    markForeign(parent, request) {
      if (!byParent.has(parent)) byParent.set(parent, new Set());
      byParent.get(parent).add(request);
    },
  };
}

function loadedFileOf(moduleApi, request, parent) {
  try {
    const file = moduleApi._resolveFilename(request, parent);
    const entry = moduleApi._cache[file];
    return entry && entry.loaded === true ? file : null;
  } catch (_err) {
    return null;
  }
}

function installModuleHook(moduleApi, hooks, logger) {
  const originalLoad = moduleApi._load;
  const memo = createRequestMemo();
  let active = [...hooks];
  moduleApi._load = function createNewEdenHookedLoad(request, parent) {
    const result = originalLoad.apply(this, arguments);
    if (active.length === 0 || typeof request !== "string" || !parent || !parent.filename) return result;
    if (memo.isForeign(parent, request)) return result;
    const candidates = active.filter((hook) => hook.request.test(request));
    if (candidates.length === 0) {
      memo.markForeign(parent, request);
      return result;
    }
    for (const hook of candidates) {
      if (!hook.match(result, request, parent)) continue;
      active = active.filter((other) => other !== hook);
      try {
        hook.run(result, request, parent);
      } catch (err) {
        logger.logError(`hook "${hook.name}" failed - continuing without it`, err);
      }
    }
    return result;
  };
}

function createHookList(moduleApi) {
  const hooks = [];
  return {
    hooks,
    hookLoad({ name, request, file, run }) {
      if (Object.keys(moduleApi._cache || {}).some((cached) => file.test(cached))) {
        return { ok: false, reason: "ALREADY_LOADED" };
      }
      hooks.push({ name, request, run, match: (_exports, asked, parent) => {
        const loaded = loadedFileOf(moduleApi, asked, parent);
        return loaded !== null && file.test(loaded);
      } });
      return { ok: true };
    },
  };
}

function buildClientPayload(source, settings) {
  return require("./lib/adapter/clientDelivery").buildPayload(source, settings.maxClientPayloadBytes);
}

function installClientDelivery(ctx, deps) {
  const { createClientDelivery, DELIVERY_KEY } = require("./lib/adapter/clientDelivery");
  const { installHandshakeHook } = require("./lib/adapter/handshakeHook");
  const readFile = deps.readFile || ((file) => fs.readFileSync(file, "utf8"));
  const payload = buildClientPayload(String(readFile(path.join(MOD_DIR, CLIENT_SOURCE_REL))), ctx.settings);
  if (!payload.ok) return { ok: false, reason: payload.reason };
  const delivery = createClientDelivery({ encoded: payload.encoded,
    log: { debug: (line) => ctx.logger.debug(line), warn: (line) => ctx.logger.log(line) } });
  const hook = installHandshakeHook({ moduleApi: ctx.moduleApi, globalObj: ctx.globalObj,
    root: deps.root || path.resolve(MOD_DIR, "..", ".."), readFile, hashes: ctx.settings.clientHandshakeHashes,
    delivery, logger: ctx.logger });
  if (!hook.ok) return { ok: false, reason: hook.reason };
  ctx.globalObj[DELIVERY_KEY] = delivery;
  return { ok: true, delivery };
}

function armClientDelivery(ctx, deps) {
  try {
    ctx.client = installClientDelivery(ctx, deps);
  } catch (err) {
    ctx.client = { ok: false, reason: `INTERNAL: ${(err && err.message) || err}` };
  }
}

function startClient(ctx, world, bootstrapFile) {
  if (!ctx.client.ok) return ctx.client;
  const { createAdapter, findServerSrc } = require("./lib/adapter/index");
  const { installClientServiceFromGame } = require("./lib/adapter/clientService");
  const { createGalaxyClient } = require("./lib/galaxyClient");
  const found = findServerSrc(ctx.moduleApi._cache, bootstrapFile);
  if (!found.ok) return found;
  const adapter = createAdapter({ moduleApi: ctx.moduleApi, serverSrc: found.srcDir, ...ctx.adapterDeps });
  const handlers = createGalaxyClient({ season: ctx.season, settings: ctx.settings, logger: ctx.logger });
  if (!handlers.ok) return handlers;
  const service = installClientServiceFromGame(adapter, world, handlers, { log: ctx.logger });
  if (!service.ok) return service;
  ctx.client.delivery.setReady(true);
  return { ok: true };
}

function reportGalaxy(ctx) {
  ctx.rows.readTable("solarSystems");
  const rows = ctx.rows.state();
  if (rows.status === "REFUSED") {
    ctx.logger.log(`create new eden: off - ${rows.reason}`);
    return false;
  }
  ctx.galaxy.announce();
  return rows.status === "WRAPPED" && ctx.galaxy.start() !== null;
}

function onBooted(ctx, world, bootstrapFile) {
  const { evaluateWorldGate } = require("./lib/adapter/index");
  const gate = evaluateWorldGate({ isMainThread: ctx.isMainThread, envRole: ctx.env[ENV_ROLE_KEY], world });
  if (!gate.ok) {
    ctx.logger.log(`boot: client part not started - ${gate.reason}`);
    return;
  }
  if (ctx.started) return;
  ctx.started = true;
  if (!reportGalaxy(ctx)) return;
  const client = startClient(ctx, world, bootstrapFile);
  ctx.logger.log(`create new eden: client part ${client.ok ? "ready" : `off - ${client.reason}`}`);
}

function onBootModule(ctx, exportsObject, request, parent) {
  const { wrapBootWorld } = require("./lib/adapter/bootWrap");
  const bootstrapFile = ctx.moduleApi._resolveFilename(request, parent);
  const result = wrapBootWorld(exportsObject, {
    onBooted: (world) => onBooted(ctx, world, bootstrapFile),
    onBootFailed: (reason) => ctx.logger.log(`boot: client part not started - ${reason}`),
    onHandlerError: (message, err) => ctx.logger.logError(`${message} - client part not running`, err),
  });
  if (!result.ok) ctx.logger.log(`bootWorld not wrapped - ${result.reason}; client part not started`);
}

function hasBootWorld(exportsObject) {
  return exportsObject !== null && typeof exportsObject === "object" && typeof exportsObject.bootWorld === "function";
}

function loadSettings(env) {
  try {
    return require("./config").loadConfig({ env });
  } catch (err) {
    return { settings: { enabled: false }, warnings: [`config failed: ${(err && err.message) || err}`] };
  }
}

function installGalaxyRows({ galaxy, moduleApi, hookLoad, logger }) {
  const { installSchoolProfileWrap } = require("./lib/adapter/schoolProfileWrap");
  const { installStaticRowsWrap } = require("./lib/adapter/staticRowsWrap");
  const { wrapStartStation } = require("./lib/adapter/startStationWrap");
  const startOf = () => {
    try {
      rows.readTable("stations");
    } catch (_err) {
      return null;
    }
    return galaxy.start();
  };
  const rows = installStaticRowsWrap({ hookLoad, patches: galaxy.patches,
    afterWrap: (request, parent) => wrapStartStation({ moduleApi, request, parent, startOf }) });
  if (rows.ok) installSchoolProfileWrap({ hookLoad, startOf, logger });
  return rows;
}

function install(deps = {}) {
  const env = deps.env || process.env;
  const logger = deps.logger || defaultLogger;
  const isMainThread = deps.isMainThread === undefined ? workerThreads.isMainThread : deps.isMainThread;
  const globalObj = deps.globalObj || globalThis;
  const moduleApi = deps.moduleApi || Module;

  if (env[NO_INSTALL_ENV] === "1") return { ok: false, reason: "no_install_env" };
  if (!isMainThread) return { ok: false, reason: "not_main_thread" };
  const { settings, warnings, dataDir } = deps.settings ? { settings: deps.settings, warnings: [], dataDir: deps.dataDir }
    : loadSettings(env);
  for (const warning of warnings) logger.log(`config: warning - ${warning}`);
  if (settings.enabled !== true) return { ok: false, reason: "disabled" };
  if (settings.galaxyEnabled !== true) return { ok: false, reason: "galaxy_disabled" };
  if (globalObj[INSTALL_FLAG]) {
    logger.log("already installed - ignoring second preload");
    return { ok: false, reason: "already_installed" };
  }

  const { createGalaxy, loadSeason } = require("./lib/galaxyControl");
  const { seasonFileOf } = require("./lib/season");
  const read = loadSeason(seasonFileOf(dataDir));
  if (!read.ok) {
    logger.log(`create new eden: off - ${read.reason}`);
    return { ok: false, reason: read.reason };
  }
  const { season } = read;
  const galaxy = createGalaxy({ season, settings, globalObj, logger });
  const { hooks, hookLoad } = createHookList(moduleApi);
  const rows = installGalaxyRows({ galaxy, moduleApi, hookLoad, logger });
  if (!rows.ok) {
    logger.log(`create new eden: off - ${rows.reason}`);
    return { ok: false, reason: rows.reason };
  }
  globalObj[INSTALL_FLAG] = true;
  const ctx = { moduleApi, logger, env, isMainThread, globalObj, settings, season, galaxy, rows, client: null,
    started: false, adapterDeps: deps.adapterDeps || {} };
  hooks.push({ name: "bootWorld", request: BOOTSTRAP_REQUEST, match: hasBootWorld,
    run: (exportsObject, request, parent) => onBootModule(ctx, exportsObject, request, parent) });
  installModuleHook(moduleApi, hooks, logger);
  armClientDelivery(ctx, deps.handshakeDeps || {});
  return { ok: true, reason: null, ctx };
}

module.exports = { MOD_VERSION, NO_INSTALL_ENV, CLIENT_SOURCE_REL, buildClientPayload, install };

if (process.env[NO_INSTALL_ENV] !== "1") {
  try {
    install();
  } catch (err) {
    defaultLogger.logError("loader failed to install - mod not running", err);
  }
}
