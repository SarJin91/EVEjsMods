"use strict";

const Module = require("node:module");
const workerThreads = require("node:worker_threads");
const defaultLogger = require("./lib/log");

const MOD_VERSION = "0.6.9";
const MOD_DIR = __dirname;

const INSTALL_FLAG = "__blueprintResearchLoaderInstalled";
const NO_INSTALL_ENV = "BPR_NO_INSTALL";
const ENV_ROLE_KEY = "EVEJS_GAMESTORE_OWNER_ROLE";
const BOOTSTRAP_REQUEST = /[\\/]bootstrap(\.js)?$/;
const READINESS_REQUEST = /wormholeRuntimeState(\.js)?$/;
const SCANNER_REQUEST = /[\\/]scannerModuleRuntime(\.js)?$/;
const LOOT_REQUEST = /[\\/]npcLoot(\.js)?$/;
const WRECK_REQUEST = /[\\/]nativeNpcWreckService(\.js)?$/;
const MARKET_DAEMON_REQUEST = /[\\/]marketDaemonClient(\.js)?$/;
const SEED_CUSTODY_REQUEST = /[\\/]marketItemCustody(\.js)?$/;
const INDUSTRY_RUNTIME_REQUEST = /[\\/]industryRuntimeState(\.js)?$/;
const NO_POINTS_HOOKS = Object.freeze(["seedCustody", "industryRuntime"]);
const MARKET_ORDER_WARNING = "WARN market filter wraps marketAllRegions - foreign rows are capped before filtering; "
  + "require blueprintResearch before marketAllRegions";
const MAILBOX_ID = "blueprintResearch";
const CLIENT_SOURCE_REL = "client/blueprintResearch.py";
const DISCOVERY_HOOKS = Object.freeze(["npcLootRoll", "npcWreckDestroy", "scannerCycle"]);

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

function onReadiness(ctx, request, parent) {
  const { findServerSrc } = require("./lib/adapter/index");
  let found;
  try {
    found = findServerSrc(ctx.moduleApi._cache, ctx.moduleApi._resolveFilename(request, parent));
  } catch (_err) {
    found = { ok: false, reason: "gamestore_not_cached" };
  }
  if (found.ok) ctx.state.serverSrc = found.srcDir;
  else ctx.logger.debug(`readiness: server/src not found - ${found.reason}`);
}

function createGameAdapter(ctx) {
  const { createAdapter, findServerSrc } = require("./lib/adapter/index");
  const adapter = createAdapter({ moduleApi: ctx.moduleApi, ...ctx.adapterDeps });
  let serverSrc = ctx.state.serverSrc;
  if (!serverSrc) {
    const found = findServerSrc(ctx.moduleApi._cache, ctx.state.bootstrapFile);
    if (found.ok) serverSrc = found.srcDir;
  }
  if (serverSrc) adapter.setServerSrc(serverSrc);
  adapter.markBooted();
  return adapter;
}

function noPointsWrapped(ctx) {
  const wraps = ctx.state.noPointsWraps;
  return wraps.seedCustody === true && wraps.industryRuntime === true;
}

function onBooted(ctx, world) {
  const { evaluateWorldGate, processRoleFromWorld } = require("./lib/adapter/index");
  const role = processRoleFromWorld(world);
  const gate = role.ok
    ? evaluateWorldGate({ isMainThread: ctx.isMainThread, envRole: ctx.env[ENV_ROLE_KEY],
      processRole: role.processRole })
    : { ok: false, reason: role.reason };
  if (!gate.ok) {
    ctx.logger.log(`boot: not starting - ${gate.reason}`);
    leaveMailbox(ctx);
    return;
  }
  if (ctx.state.started) return;
  for (const w of ctx.warnings) ctx.logger.log(`config: warning - ${w}`);
  ctx.state.started = true;
  try {
    const { createRuntime } = require("./lib/runtime");
    ctx.runtime = createRuntime({ settings: ctx.settings, dataDir: ctx.dataDir, logger: ctx.logger,
      marketWrapped: () => ctx.state.marketWrapped, noPointsWrapped: () => noPointsWrapped(ctx),
      clientDelivery: ctx.clientDelivery,
      clientCounters: ctx.clientCounters, globalObj: ctx.globalObj, ...ctx.runtimeDeps });
    ctx.runtime.start(createGameAdapter(ctx), world);
  } catch (err) {
    if (ctx.runtime) ctx.runtime.ready = false;
    ctx.logger.logError("start failed - mod not running", err);
  }
  if (!ctx.runtime || ctx.runtime.ready !== true || ctx.runtime.pillars.discovery !== "on") {
    leaveMailbox(ctx);
    return;
  }
  const missing = ctx.hooks.filter((entry) => DISCOVERY_HOOKS.includes(entry.hook.name) && !entry.done)
    .map((entry) => entry.hook.name);
  if (missing.length > 0) {
    ctx.logger.log(`DRIFT hook ${missing.join(",")} not applied - blueprint discovery inactive`);
    leaveMailbox(ctx);
  }
}

function joinMailbox(ctx) {
  if (ctx.settings.discoveryEnabled !== true) return;
  try {
    require("./lib/adapter/dropsMailbox").register(MAILBOX_ID, ctx.globalObj);
  } catch (err) {
    ctx.logger.logError("blueprintDrops mailbox not joined", err);
  }
}

function leaveMailbox(ctx) {
  try {
    const left = require("./lib/adapter/dropsMailbox").unregister(MAILBOX_ID, ctx.globalObj);
    if (left.removed) ctx.logger.log("discovery off - blueprintDrops random pool no longer suppressed");
  } catch (err) {
    ctx.logger.logError("blueprintDrops mailbox not left", err);
  }
}

function markStarter(ctx) {
  try {
    require("./lib/adapter/starterMailbox").markStarterConsumer(ctx.globalObj, {
      active: ctx.settings.starterEnabled === true, external: ctx.settings.starterExternalEnabled === true });
  } catch (err) {
    ctx.logger.logError("starter consumer marker not set", err);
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
      ctx.logger.log(`boot: not starting - ${reason}`);
      if (err !== undefined) ctx.logger.debug(`boot failure detail: ${(err && err.stack) || err}`);
      leaveMailbox(ctx);
    },
    onHandlerError: (message, err) => {
      ctx.logger.logError(`${message} - mod not running`, err);
      leaveMailbox(ctx);
    },
  });
  if (!result.ok) {
    ctx.logger.log(`bootWorld not wrapped - ${result.reason}; mod will not start`);
    leaveMailbox(ctx);
  }
}

function onScannerModule(ctx, exportsObject) {
  if (ctx.settings.discoveryEnabled !== true) return;
  const { wrapScanner } = require("./lib/adapter/scannerHook");
  const result = wrapScanner(exportsObject,
    (args, cycleResult) => {
      if (ctx.runtime) ctx.runtime.onScanResult(args, cycleResult);
    },
    (err) => {
      if (ctx.runtime) ctx.runtime.onScanError(err);
    });
  if (!result.ok) {
    ctx.logger.log(`scanner not wrapped - ${result.reason}; scans give nothing`);
    leaveMailbox(ctx);
  }
}

function onLootModule(ctx, exportsObject) {
  if (ctx.settings.discoveryEnabled !== true) return;
  const { wrapLoot } = require("./lib/adapter/lootHook");
  const result = wrapLoot(exportsObject,
    (entries) => {
      if (ctx.runtime) ctx.runtime.onLootRoll(entries);
    },
    (err) => {
      if (ctx.runtime) ctx.runtime.onKillError(err);
    });
  if (!result.ok) {
    ctx.logger.log(`npc loot not wrapped - ${result.reason}; kills drop no blueprints`);
    leaveMailbox(ctx);
  }
}

function onWreckModule(ctx, exportsObject) {
  if (ctx.settings.discoveryEnabled !== true) return;
  const { wrapDestroy } = require("./lib/adapter/wreckHook");
  const result = wrapDestroy(exportsObject, {
    before: (systemID, shipEntity, options) => (ctx.runtime ? ctx.runtime.beginKill(systemID, shipEntity, options)
      : null),
    end: (killCtx) => {
      if (ctx.runtime) ctx.runtime.endKill(killCtx);
    },
    after: (killCtx, destroyed) => {
      if (ctx.runtime) ctx.runtime.finishKill(killCtx, destroyed);
    },
    onError: (err) => {
      if (ctx.runtime) ctx.runtime.onKillError(err);
    },
  });
  if (!result.ok) {
    ctx.logger.log(`npc wreck not wrapped - ${result.reason}; kills give nothing`);
    leaveMailbox(ctx);
  }
}

function onMarketDaemonModule(ctx, exportsObject) {
  const { wrapMarketDaemon } = require("./lib/adapter/marketHook");
  const result = wrapMarketDaemon(exportsObject, {
    shouldFilter: (method) => (ctx.runtime ? ctx.runtime.shouldFilterMarket(method) : false),
    apply: (method, params, value) => (ctx.runtime ? ctx.runtime.onMarketResult(method, params, value) : value),
    onError: (err) => {
      if (ctx.runtime) ctx.runtime.onMarketError(err);
    },
  });
  ctx.state.marketWrapped = result.ok === true;
  if (!result.ok) {
    ctx.logger.log(`market daemon not wrapped - ${result.reason}; blueprints stay on the NPC market`);
    return;
  }
  if (result.wrapsAllRegions) ctx.logger.log(MARKET_ORDER_WARNING);
}

function onSeedCustodyModule(ctx, exportsObject) {
  ctx.state.noPointsWraps.seedCustody = false;
  const { wrapSeedDelivery } = require("./lib/adapter/noPointsHooks");
  const result = wrapSeedDelivery(exportsObject,
    (command, delivered) => {
      if (ctx.runtime) ctx.runtime.onSeedDelivered(command, delivered);
    },
    (err) => {
      if (ctx.runtime) ctx.runtime.onNoPointsError(err);
    });
  ctx.state.noPointsWraps.seedCustody = result.ok === true;
  if (!result.ok) ctx.logger.log(`seed delivery not wrapped - ${result.reason}; analysis stays off`);
}

function onIndustryRuntimeModule(ctx, exportsObject) {
  ctx.state.noPointsWraps.industryRuntime = false;
  const { wrapIndustryDelivery } = require("./lib/adapter/noPointsHooks");
  const result = wrapIndustryDelivery(exportsObject,
    (session, jobID, delivered) => {
      if (ctx.runtime) ctx.runtime.onJobDelivered(session, jobID, delivered);
    },
    (err) => {
      if (ctx.runtime) ctx.runtime.onNoPointsError(err);
    });
  ctx.state.noPointsWraps.industryRuntime = result.ok === true;
  if (!result.ok) ctx.logger.log(`industry delivery not wrapped - ${result.reason}; analysis stays off`);
}

function buildHooks(ctx) {
  return [
    {
      name: "seedCustody",
      request: SEED_CUSTODY_REQUEST,
      match: (request, exports) => SEED_CUSTODY_REQUEST.test(request)
        && exportHas(exports, "grantSeedItem", "function"),
      run: (exports) => onSeedCustodyModule(ctx, exports),
    },
    {
      name: "industryRuntime",
      request: INDUSTRY_RUNTIME_REQUEST,
      match: (request, exports) => INDUSTRY_RUNTIME_REQUEST.test(request)
        && exportHas(exports, "deliverIndustryJob", "function"),
      run: (exports) => onIndustryRuntimeModule(ctx, exports),
    },
    {
      name: "marketDaemon",
      request: MARKET_DAEMON_REQUEST,
      match: (request, exports) => MARKET_DAEMON_REQUEST.test(request)
        && exportHas(exports, "MarketDaemonClient", "function"),
      run: (exports) => onMarketDaemonModule(ctx, exports),
    },
    {
      name: "npcLootRoll",
      request: LOOT_REQUEST,
      match: (request, exports) => LOOT_REQUEST.test(request) && exportHas(exports, "rollNpcLootEntries", "function"),
      run: (exports) => onLootModule(ctx, exports),
    },
    {
      name: "npcWreckDestroy",
      request: WRECK_REQUEST,
      match: (request, exports) => WRECK_REQUEST.test(request)
        && exportHas(exports, "destroyNativeNpcEntityWithWreck", "function"),
      run: (exports) => onWreckModule(ctx, exports),
    },
    {
      name: "scannerCycle",
      request: SCANNER_REQUEST,
      match: (request, exports) => SCANNER_REQUEST.test(request)
        && exportHas(exports, "executeScannerCycle", "function"),
      run: (exports) => onScannerModule(ctx, exports),
    },
    {
      name: "gameRuntimeReady",
      request: READINESS_REQUEST,
      match: (request, exports) => READINESS_REQUEST.test(request) && exportHas(exports, "mutateState", "function"),
      run: (_exports, request, parent) => onReadiness(ctx, request, parent),
    },
    {
      name: "bootWorld",
      request: BOOTSTRAP_REQUEST,
      match: (request, exports) => BOOTSTRAP_REQUEST.test(request)
        && (exportHas(exports, "bootWorld", "function") || exportHas(exports, "PRODUCTION_STAGES", "object")),
      run: (exports, request, parent) => onBootModule(ctx, exports, request, parent),
    },
  ].filter((hook) => (hook.name !== "marketDaemon" || ctx.settings.marketFilterEnabled === true)
    && (!NO_POINTS_HOOKS.includes(hook.name) || ctx.settings.noPointsEnabled === true));
}

function installModuleHook(moduleApi, hooks, logger = defaultLogger) {
  const originalLoad = moduleApi._load;
  const memo = createRequestMemo();
  let active = hooks.map((hook) => ({ hook, done: false }));
  moduleApi._load = function blueprintResearchHookedLoad(request, parent) {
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

const ANALYSIS_MENU_LINE = /^( *)ANALYSIS_MENU = True(?=\r?$)/m;
const NEOCOM_BUTTON_LINE = /^( *)NEOCOM_BUTTON = True(?=\r?$)/m;
const CODEX_POLL_LINE = /^( *)CODEX_POLL_MS = 5000(?=\r?$)/m;
const LAB_MENU_LINE = /^( *)LAB_MENU = True(?=\r?$)/m;

function applyClientSettings(source, settings) {
  const opts = settings || {};
  const neocom = opts.clientNeocomEnabled === false
    ? source.replace(NEOCOM_BUTTON_LINE, "$1NEOCOM_BUTTON = False") : source;
  const polled = Number.isInteger(opts.codexPollMs) && opts.codexPollMs > 0
    ? neocom.replace(CODEX_POLL_LINE, `$1CODEX_POLL_MS = ${opts.codexPollMs}`) : neocom;
  const shaped = opts.labEnabled === false ? polled.replace(LAB_MENU_LINE, "$1LAB_MENU = False") : polled;
  if (opts.analysisEnabled === true) return shaped;
  return shaped.replace(ANALYSIS_MENU_LINE, "$1ANALYSIS_MENU = False");
}

function buildClientPayloads(source, settings) {
  const { buildPayload } = require("./lib/adapter/clientDelivery");
  const shape = (opts) => buildPayload(applyClientSettings(source, opts), settings.maxClientPayloadBytes);
  const base = { clientNeocomEnabled: settings.clientNeocomEnabled, codexPollMs: settings.codexPollMs,
    labEnabled: settings.labEnabled };
  const labVariants = settings.labEnabled === true;
  const limited = shape(base);
  const limitedNoLab = labVariants ? shape({ ...base, labEnabled: false }) : null;
  if (settings.analysisEnabled !== true || !limited.ok) {
    return { payload: limited, limited, noLab: limitedNoLab, limitedNoLab };
  }
  return { payload: shape(settings), limited, noLab: labVariants ? shape({ ...settings, labEnabled: false }) : null,
    limitedNoLab };
}

function clientVariants(built, names) {
  const variants = { [names.VARIANT_NO_ANALYSIS]: built.limited.encoded };
  if (built.noLab && built.noLab.ok) variants[names.VARIANT_NO_LAB] = built.noLab.encoded;
  if (built.limitedNoLab && built.limitedNoLab.ok) {
    variants[names.VARIANT_NO_ANALYSIS_NO_LAB] = built.limitedNoLab.encoded;
  }
  return variants;
}

function installClientDelivery(ctx, deps) {
  const fs = require("node:fs");
  const path = require("node:path");
  const deliveryApi = require("./lib/adapter/clientDelivery");
  const { createClientDelivery, DELIVERY_KEY } = deliveryApi;
  const { installHandshakeHook } = require("./lib/adapter/handshakeHook");
  const readFile = deps.readFile || ((file) => fs.readFileSync(file, "utf8"));
  const root = deps.root || path.resolve(MOD_DIR, "..", "..");
  let payload;
  let built;
  try {
    built = buildClientPayloads(String(readFile(path.join(MOD_DIR, CLIENT_SOURCE_REL))), ctx.settings);
    payload = built.payload;
  } catch (_err) {
    payload = { ok: false, reason: "CLIENT_SOURCE" };
  }
  if (!payload.ok) {
    const detail = payload.bytes ? ` bytes=${payload.bytes} limit=${payload.limit}` : "";
    return { delivery: null, hook: { ok: false, reason: payload.reason,
      line: `BPR_UI:UNAVAILABLE:${payload.reason}${detail}` } };
  }
  const delivery = createClientDelivery({ encoded: payload.encoded,
    variants: clientVariants(built, deliveryApi), counters: ctx.clientCounters,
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
    ctx.clientDelivery = { delivery: null,
      hook: { ok: false, reason: "INTERNAL", line: "BPR_UI:UNAVAILABLE:INTERNAL" } };
    ctx.logger.logError("client delivery failed at preload - probe window off", err);
    return;
  }
  if (!ctx.clientDelivery.hook.ok) ctx.logger.debug(ctx.clientDelivery.hook.line);
}

function loadSettings(env) {
  try {
    return require("./config").loadConfig({ env });
  } catch (err) {
    return { settings: { enabled: false }, warnings: [`config failed: ${(err && err.message) || err}`], dataDir: null };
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
  const loaded = deps.settings
    ? { settings: deps.settings, warnings: [], dataDir: deps.dataDir || require("./config").resolveDataDir(env) }
    : loadSettings(env);
  if (!loaded.settings || loaded.settings.enabled !== true) return { ok: false, reason: "disabled" };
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
    dataDir: loaded.dataDir,
    adapterDeps: deps.adapterDeps || {},
    runtimeDeps: deps.runtimeDeps || {},
    globalObj,
    hooks: [],
    runtime: null,
    clientDelivery: null,
    clientCounters: { delivered: 0, deliveryRefused: 0, reports: 0, reportsRejected: 0 },
    state: { serverSrc: null, bootstrapFile: null, started: false, marketWrapped: null,
      noPointsWraps: { seedCustody: null, industryRuntime: null } },
  };
  joinMailbox(ctx);
  markStarter(ctx);
  armClientDelivery(ctx, deps.handshakeDeps || {});
  const pending = installModuleHook(moduleApi, buildHooks(ctx), logger);
  ctx.hooks = pending;
  logger.debug(`armed v${MOD_VERSION} - ${pending.length} hook(s), loaded from ${MOD_DIR}`);
  return { ok: true, reason: null, ctx };
}

module.exports = { MOD_VERSION, INSTALL_FLAG, NO_INSTALL_ENV, CLIENT_SOURCE_REL, exportHas, createRequestMemo,
  buildHooks, installModuleHook, install, applyClientSettings, buildClientPayloads, clientVariants, noPointsWrapped };

if (process.env[NO_INSTALL_ENV] !== "1") {
  try {
    install();
  } catch (err) {
    defaultLogger.logError("loader failed to install - mod not running", err);
  }
}
