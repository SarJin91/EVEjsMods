"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const workerThreads = require("node:worker_threads");
const defaultLogger = require("./lib/log");

const MOD_VERSION = "0.1.0";
const MOD_DIR = __dirname;

const INSTALL_FLAG = "__modItemsBrowserLoaderInstalled";
const NO_INSTALL_ENV = "EVEJS_MIB_NO_INSTALL";
const ENV_ROLE_KEY = "EVEJS_GAMESTORE_OWNER_ROLE";
const BOOTSTRAP_REQUEST = /[\\/]bootstrap(\.js)?$/;
const I18N_LANGS = Object.freeze(["en", "pl"]);

function exportHas(value, property, expectedType) {
  if (value === null || typeof value !== "object") return false;
  if (!Object.prototype.hasOwnProperty.call(value, property)) return false;
  return typeof value[property] === expectedType;
}

function createRequestMemo() {
  const byParent = new WeakMap();
  return {
    get(parent, request) {
      const byRequest = byParent.get(parent);
      return byRequest === undefined ? undefined : byRequest.get(request);
    },
    set(parent, request, value) {
      let byRequest = byParent.get(parent);
      if (byRequest === undefined) {
        byRequest = new Map();
        byParent.set(parent, byRequest);
      }
      byRequest.set(request, value);
    },
  };
}

function readI18n(modDir = MOD_DIR) {
  const out = {};
  for (const lang of I18N_LANGS) {
    try {
      const text = fs.readFileSync(path.join(modDir, "i18n", `${lang}.json`), "utf8");
      out[lang] = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch (_err) {
      out[lang] = {};
    }
  }
  return out;
}

function createGameAdapter(ctx) {
  const { createAdapter, findServerSrc } = require("./lib/adapter/index");
  const adapter = createAdapter({ moduleApi: ctx.moduleApi, ...ctx.adapterDeps });
  const found = findServerSrc(ctx.moduleApi._cache, ctx.state.bootstrapFile);
  if (found.ok) adapter.setServerSrc(found.srcDir);
  adapter.markBooted();
  return adapter;
}

function startService(ctx, world) {
  const { formatProbeLog } = require("./lib/adapter/index");
  const { PILLARS } = require("./lib/adapter/gameModules");
  const { createBrowserService } = require("./lib/service");
  const { createSource } = require("./lib/adapter/customTypesSource");
  const { scanMods } = require("./lib/adapter/modsScan");
  const { SERVICE_NAME, installClientServiceFromGame } = require("./lib/adapter/clientService");

  const adapter = createGameAdapter(ctx);
  const report = adapter.runProbe();
  for (const line of formatProbeLog(report, adapter.moduleCount)) ctx.logger.log(line);
  if (adapter.pillarState(PILLARS.CORE) !== "ok") {
    ctx.logger.log("off - probe drift");
    if (ctx.settings.clientWindowEnabled === true) ctx.logger.log("window: off - probe_drift");
    return { ok: false, reason: "probe_drift" };
  }
  const service = createBrowserService({
    config: ctx.settings,
    source: createSource(ctx.globalObj),
    scan: () => scanMods({ cache: ctx.moduleApi._cache }),
    i18n: readI18n(),
    log: ctx.logger,
  });
  const installed = installClientServiceFromGame(adapter, world, service, { log: ctx.logger });
  if (!installed.ok) {
    ctx.logger.log(`off - ${installed.reason}`);
    if (ctx.settings.clientWindowEnabled === true) ctx.logger.log(`window: off - ${installed.reason}`);
    return installed;
  }
  ctx.service = service;
  ctx.logger.log(`running - service ${SERVICE_NAME}`);
  startWindow(ctx);
  return { ok: true };
}

function windowRefusal(ctx) {
  if (ctx.settings.clientWindowEnabled !== true) return "clientWindowEnabled=false";
  const client = ctx.clientDelivery;
  if (!client || !client.delivery) return (client && client.hook && client.hook.reason) || "NOT_INSTALLED";
  if (client.hook.state && client.hook.state.status === "CONFLICT") return "CONFLICTING_SOURCE";
  return null;
}

function startWindow(ctx) {
  const reason = windowRefusal(ctx);
  if (reason !== null) {
    ctx.logger.log(`window: off - ${reason}`);
    return { ok: false, reason };
  }
  ctx.clientDelivery.delivery.setReady(true);
  ctx.logger.log("window: client delivery ready");
  return { ok: true };
}

const CLIENT_SOURCE_REL = path.join("client", "browser.py");
const NEOCOM_LINE = /^( *)NEOCOM_BUTTON = True(?=\r?$)/gm;

function applyClientSettings(source, settings) {
  if (typeof source !== "string") return null;
  const found = source.match(NEOCOM_LINE);
  if (!found || found.length !== 1) return null;
  const flag = settings && settings.clientNeocomEnabled === false ? "False" : "True";
  return source.replace(NEOCOM_LINE, `$1NEOCOM_BUTTON = ${flag}`);
}

function buildClientPayload(source, settings) {
  const { buildPayload } = require("./lib/adapter/clientDelivery");
  const shaped = applyClientSettings(source, settings);
  if (shaped === null) return { ok: false, reason: "CLIENT_SOURCE" };
  return buildPayload(shaped, settings.maxClientPayloadBytes);
}

function installClientDelivery(ctx, deps) {
  const { createClientDelivery, DELIVERY_KEY } = require("./lib/adapter/clientDelivery");
  const { installHandshakeHook, LOG_TAG } = require("./lib/adapter/handshakeHook");
  const readFile = deps.readFile || ((file) => fs.readFileSync(file, "utf8"));
  const root = deps.root || path.resolve(MOD_DIR, "..", "..");
  let payload;
  try {
    payload = buildClientPayload(String(readFile(path.join(MOD_DIR, CLIENT_SOURCE_REL))), ctx.settings);
  } catch (_err) {
    payload = { ok: false, reason: "CLIENT_SOURCE" };
  }
  if (!payload.ok) {
    const detail = payload.bytes ? ` bytes=${payload.bytes} limit=${payload.limit}` : "";
    return { delivery: null, hook: { ok: false, reason: payload.reason,
      line: `${LOG_TAG}:UNAVAILABLE:${payload.reason}${detail}` } };
  }
  const delivery = createClientDelivery({ encoded: payload.encoded,
    log: { debug: (line) => ctx.logger.debug(line), warn: (line) => ctx.logger.log(line) } });
  const hook = installHandshakeHook({ moduleApi: ctx.moduleApi, globalObj: ctx.globalObj, root, readFile,
    hashes: ctx.settings.clientHandshakeHashes, delivery, logger: ctx.logger });
  if (!hook.ok) return { delivery: null, hook };
  ctx.globalObj[DELIVERY_KEY] = delivery;
  return { delivery, hook };
}

function armClientDelivery(ctx, deps) {
  if (ctx.settings.clientWindowEnabled !== true) return;
  try {
    ctx.clientDelivery = installClientDelivery(ctx, deps);
  } catch (err) {
    ctx.clientDelivery = { delivery: null, hook: { ok: false, reason: "INTERNAL", line: "MIB_UI:UNAVAILABLE:INTERNAL" } };
    ctx.logger.logError("client delivery failed at preload - window off", err);
    return;
  }
  if (!ctx.clientDelivery.hook.ok) ctx.logger.debug(ctx.clientDelivery.hook.line);
}

function onBooted(ctx, world) {
  const { evaluateWorldGate, processRoleFromWorld } = require("./lib/adapter/index");
  const role = processRoleFromWorld(world);
  const gate = role.ok
    ? evaluateWorldGate({ isMainThread: ctx.isMainThread, envRole: ctx.env[ENV_ROLE_KEY],
      processRole: role.processRole })
    : { ok: false, reason: role.reason };
  if (!gate.ok) {
    ctx.logger.log(`off - ${gate.reason}`);
    return;
  }
  if (ctx.state.started) return;
  ctx.state.started = true;
  for (const w of ctx.warnings) ctx.logger.log(`config: warning - ${w}`);
  try {
    startService(ctx, world);
  } catch (err) {
    ctx.logger.logError("start failed - mod not running", err);
  }
}

function onBootModule(ctx, exportsObject, request, parent) {
  try {
    ctx.state.bootstrapFile = ctx.moduleApi._resolveFilename(request, parent);
  } catch (_err) {
  }
  const { wrapBootWorld } = require("./lib/adapter/bootWrap");
  const result = wrapBootWorld(exportsObject, {
    onBooted: (world) => onBooted(ctx, world),
    onBootFailed: (reason, err) => {
      ctx.logger.log(`off - ${reason}`);
      if (err !== undefined) ctx.logger.debug(`boot failure detail: ${(err && err.stack) || err}`);
    },
    onHandlerError: (message, err) => ctx.logger.logError(`${message} - mod not running`, err),
  });
  if (!result.ok) ctx.logger.log(`off - bootWorld not wrapped (${result.reason})`);
}

function buildHooks(ctx) {
  return [
    {
      name: "bootWorld",
      request: BOOTSTRAP_REQUEST,
      match: (request, exports) => BOOTSTRAP_REQUEST.test(request) && exportHas(exports, "bootWorld", "function"),
      run: (exports, request, parent) => onBootModule(ctx, exports, request, parent),
    },
  ];
}

function installModuleHook(moduleApi, hooks, logger = defaultLogger) {
  const originalLoad = moduleApi._load;
  const memo = createRequestMemo();
  let active = hooks.map((hook) => ({ hook, done: false }));
  moduleApi._load = function modItemsBrowserHookedLoad(request, parent) {
    const result = originalLoad.apply(this, arguments);
    if (active.length === 0 || typeof request !== "string" || !parent || !parent.filename) return result;
    if (memo.get(parent, request) === false) return result;
    const candidates = active.filter((entry) => entry.hook.request.test(request));
    if (candidates.length === 0) {
      memo.set(parent, request, false);
      return result;
    }
    for (const entry of candidates) {
      try {
        if (!entry.hook.match(request, result)) continue;
        entry.done = true;
        entry.hook.run(result, request, parent);
        logger.debug(`hook "${entry.hook.name}" applied`);
      } catch (err) {
        entry.done = true;
        logger.logError(`hook "${entry.hook.name}" failed - continuing without it`, err);
      }
    }
    active = active.filter((entry) => !entry.done);
    return result;
  };
  return active;
}

function loadSettings(env) {
  try {
    return require("./config").loadConfig({ env });
  } catch (err) {
    return { settings: null, warnings: [], error: `config failed: ${(err && err.message) || err}` };
  }
}

function install(deps = {}) {
  const env = deps.env || process.env;
  const logger = deps.logger || defaultLogger;
  const isMainThread = deps.isMainThread === undefined ? workerThreads.isMainThread : deps.isMainThread;
  const globalObj = deps.globalObj || globalThis;
  const moduleApi = deps.moduleApi || Module;

  if (env[NO_INSTALL_ENV] === "1") return { ok: false, reason: "no_install_env" };
  if (!isMainThread) return { ok: false, reason: "not_main_thread" };
  const loaded = deps.settings ? { settings: deps.settings, warnings: [] } : loadSettings(env);
  if (loaded.error) {
    logger.log(`off - ${loaded.error}`);
    return { ok: false, reason: "config_failed" };
  }
  if (!loaded.settings || loaded.settings.enabled !== true) {
    logger.log("off - enabled=false");
    return { ok: false, reason: "disabled" };
  }
  if (globalObj[INSTALL_FLAG]) {
    logger.log("already installed - ignoring second preload");
    return { ok: false, reason: "already_installed" };
  }
  globalObj[INSTALL_FLAG] = true;
  const ctx = {
    moduleApi,
    logger,
    env,
    isMainThread,
    settings: loaded.settings,
    warnings: loaded.warnings || [],
    adapterDeps: deps.adapterDeps || {},
    globalObj,
    hooks: [],
    service: null,
    clientDelivery: null,
    state: { bootstrapFile: null, started: false },
  };
  armClientDelivery(ctx, deps);
  ctx.hooks = installModuleHook(moduleApi, buildHooks(ctx), logger);
  logger.debug(`armed v${MOD_VERSION} - ${ctx.hooks.length} hook(s), loaded from ${MOD_DIR}`);
  return { ok: true, reason: null, ctx };
}

module.exports = { MOD_VERSION, INSTALL_FLAG, NO_INSTALL_ENV, CLIENT_SOURCE_REL, exportHas, createRequestMemo,
  readI18n, buildHooks, installModuleHook, onBooted, install, applyClientSettings, buildClientPayload, startWindow };

if (process.env[NO_INSTALL_ENV] !== "1") {
  try {
    install();
  } catch (err) {
    defaultLogger.logError("loader failed to install - mod not running", err);
  }
}
