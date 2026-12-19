"use strict";

const Module = require("node:module");
const workerThreads = require("node:worker_threads");
const defaultLogger = require("./lib/log");

const MOD_VERSION = "0.10.1";
const MOD_DIR = __dirname;

const INSTALL_FLAG = "__outlandsLoaderInstalled";
const NO_INSTALL_ENV = "OUTLANDS_NO_INSTALL";
const ENV_ROLE_KEY = "EVEJS_GAMESTORE_OWNER_ROLE";
const BOOTSTRAP_REQUEST = /[\\/]bootstrap(\.js)?$/;
const READINESS_REQUEST = /wormholeRuntimeState(\.js)?$/;
const DEPLOYMENT_REQUEST = /[\\/]sovPlayerDeployment(\.js)?$/;
const ICE_AUTHORITY_REQUEST = /[\\/]iceSystemAuthority(\.js)?$/;
const ICE_AUTHORITY_FILE = /[\\/]services[\\/]mining[\\/]iceSystemAuthority\.js$/;
const ICE_AUTHORITY_READS = Object.freeze(["listIceSystemAuthorityRows", "getIceSystemAuthorityRow", "isIceSystem",
  "listIceSystemIDs", "getSourceDungeonIDForSystem", "getRespawnDelayMsForSystem"]);
const CLIENT_SOURCE_REL = "client/outlands.py";
const RING_PROBE_SOURCE_REL = "client/ringGalaxyProbe.py";
const RING_PROBE_PAYLOAD_BYTES = 16384;
const BELT_RATS_REQUEST = /beltRatRuntime(\.js)?$/;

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

function releaseInsurancePayout(ctx) {
  if (!ctx.insurancePayout) return;
  try {
    ctx.insurancePayout.release();
  } catch (err) {
    ctx.logger.logError("insurance: payout guard not released", err);
  }
}

function releaseFullLoot(ctx) {
  if (!ctx.fullLoot) return;
  try {
    ctx.fullLoot.release();
  } catch (err) {
    ctx.logger.logError("full loot: wreck guard not released", err);
  }
}

function releaseLossGuards(ctx) {
  releaseInsurancePayout(ctx);
  releaseFullLoot(ctx);
}

function logFittedNpcs(ctx) {
  try {
    const { readLneStatus, statusLine } = require("./lib/fittedNpcs/lneContract");
    const line = statusLine(ctx.settings, readLneStatus(ctx.globalObj));
    if (line === ctx.fittedNpcsLine) return;
    ctx.fittedNpcsLine = line;
    ctx.logger.log(line);
  } catch (err) {
    ctx.logger.logError("fitted NPCs: status not read", err);
  }
}

function recheckFittedNpcs(ctx) {
  // Living New Eden wraps the belt rats inside its own load hook, which may run after this one returns.
  ctx.defer(() => {
    if (ctx.state.started) logFittedNpcs(ctx);
  });
}

function addFittedNpcsRecheckHook(ctx, hooks) {
  if (!ctx.settings || ctx.settings.fittedNpcsEnabled !== true) return;
  hooks.push({
    name: "fittedNpcsRecheck",
    request: BELT_RATS_REQUEST,
    match: (request, exports) => BELT_RATS_REQUEST.test(request)
      && exportHas(exports, "maybeSpawnForSessionArrival", "function"),
    run: () => recheckFittedNpcs(ctx),
  });
}

function registerFittedNpcs(ctx) {
  try {
    const { buildDemand } = require("./lib/fittedNpcs/demand");
    const { registerDemand, unregisterDemand } = require("./lib/fittedNpcs/lneContract");
    ctx.fittedNpcs = ctx.settings.fittedNpcsEnabled === true
      ? registerDemand(ctx.globalObj, buildDemand(ctx.settings)) : unregisterDemand(ctx.globalObj);
  } catch (err) {
    ctx.fittedNpcs = { ok: false, reason: "INTERNAL" };
    ctx.logger.logError("fitted NPCs: demand not registered", err);
    return;
  }
  if (!ctx.fittedNpcs.ok) ctx.logger.debug(`fitted NPCs: demand not registered - ${ctx.fittedNpcs.reason}`);
}

function publishRulesContract(ctx) {
  try {
    const { publishRules, buildRulesSnapshot } = require("./lib/rulesContract");
    ctx.rules = publishRules(ctx.globalObj, () => buildRulesSnapshot(ctx.settings, ctx.runtime));
  } catch (err) {
    ctx.rules = { ok: false, reason: "INTERNAL" };
    ctx.logger.logError("rules contract: not published", err);
    return;
  }
  if (!ctx.rules.ok) ctx.logger.debug(`rules contract: not published - ${ctx.rules.reason}`);
}

function unpublishRulesContract(globalObj, logger) {
  try {
    require("./lib/rulesContract").unpublishRules(globalObj);
  } catch (err) {
    logger.logError("rules contract: not removed", err);
  }
}

function offerStarterKit(ctx) {
  try {
    ctx.starterKit = require("./lib/adapter/starterKit").offerStarterKit(ctx.globalObj, ctx.settings);
  } catch (err) {
    ctx.starterKit = { ok: false, reason: "INTERNAL" };
    ctx.logger.logError("starter kit: not offered", err);
  }
}

function starterKitStatus(ctx) {
  const { consumerState } = require("./lib/adapter/starterKit");
  return { offer: ctx.starterKit, consumer: consumerState(ctx.globalObj) };
}

function onBooted(ctx, world) {
  const { evaluateWorldGate, processRoleFromWorld } = require("./lib/adapter/index");
  const role = processRoleFromWorld(world);
  const gate = role.ok
    ? evaluateWorldGate({ isMainThread: ctx.isMainThread, envRole: ctx.env[ENV_ROLE_KEY],
      processRole: role.processRole })
    : { ok: false, reason: role.reason };
  if (!gate.ok) {
    releaseLossGuards(ctx);
    ctx.logger.log(`boot: not starting - ${gate.reason}`);
    return;
  }
  if (ctx.state.started) return;
  for (const w of ctx.warnings) ctx.logger.log(`config: warning - ${w}`);
  ctx.state.started = true;
  logFittedNpcs(ctx);
  try {
    const { createRuntime } = require("./lib/runtime");
    ctx.runtime = createRuntime({ settings: ctx.settings, logger: ctx.logger, clientDelivery: ctx.clientDelivery,
      setStationPolicy: (policy) => { ctx.stationPolicy = policy || null; },
      iceAnomalies: () => ctx.iceAnomalies,
      repairCost: () => (typeof ctx.repairCost === "function" ? ctx.repairCost() : null),
      fuelBay: () => ({ preload: ctx.fuelBay, hook: ctx.fuelBayHook }),
      fogOfWar: () => ({ preload: ctx.fogOfWar,
        hook: ctx.fogOfWarHook ? ctx.fogOfWarHook.state() : null }),
      setFogOfWar: (controller) => { ctx.fogOfWar = controller || null; },
      insurancePayout: () => ctx.insurancePayout,
      fullLoot: () => ctx.fullLoot,
      starterKit: () => starterKitStatus(ctx) });
    ctx.runtime.start(createGameAdapter(ctx), world);
  } catch (err) {
    if (ctx.runtime) ctx.runtime.ready = false;
    if (!ctx.runtime || !ctx.runtime.insuranceBlock || ctx.runtime.insuranceBlock.ok !== true) {
      releaseInsurancePayout(ctx);
    }
    if (!ctx.runtime || !ctx.runtime.fullLoot || ctx.runtime.fullLoot.ok !== true) releaseFullLoot(ctx);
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
      releaseLossGuards(ctx);
      ctx.logger.log(`boot: not starting - ${reason}`);
      if (err !== undefined) ctx.logger.debug(`boot failure detail: ${(err && err.stack) || err}`);
    },
    onHandlerError: (message, err) => ctx.logger.logError(`${message} - mod not running`, err),
  });
  if (!result.ok) {
    releaseLossGuards(ctx);
    ctx.logger.log(`bootWorld not wrapped - ${result.reason}; mod will not start`);
  }
}

function onDeploymentModule(ctx, exportsObject) {
  const { wrapDeployExport } = require("./lib/adapter/deploymentWrap");
  const result = wrapDeployExport(exportsObject, () => ctx.stationPolicy);
  if (!result.ok) ctx.logger.log(`stations: deployment not wrapped - ${result.reason}`);
}

function onIceAuthorityModule(ctx, exportsObject, request, parent) {
  const { wrapIceAuthority, locateWorldData } = require("./lib/adapter/iceAuthorityWrap");
  let result;
  try {
    const authorityFile = ctx.moduleApi._resolveFilename(request, parent);
    result = wrapIceAuthority(exportsObject, {
      settings: ctx.settings,
      logger: ctx.logger,
      worldData: locateWorldData({ moduleApi: ctx.moduleApi, authorityFile, requireFn: ctx.requireFn || require }),
    });
  } catch (err) {
    result = { ok: false, reason: `INTERNAL: ${String((err && err.message) || err)}` };
  }
  ctx.iceAnomalies = result;
}

function iceAuthorityCached(moduleApi) {
  const cache = moduleApi && moduleApi._cache;
  return Boolean(cache) && Object.keys(cache).some((file) => ICE_AUTHORITY_FILE.test(file));
}

function iceAnomaliesWanted(settings) {
  return Boolean(settings) && settings.iceAnomaliesEnabled === true && settings.iceAnomalyDensity > 0;
}

function addIceAuthorityHook(ctx, hooks) {
  if (!iceAnomaliesWanted(ctx.settings)) return;
  if (iceAuthorityCached(ctx.moduleApi)) {
    ctx.iceAnomalies = { ok: false, reason: "FIRST_LOAD_MISSED" };
    return;
  }
  hooks.push({
    name: "iceAuthority",
    request: ICE_AUTHORITY_REQUEST,
    match: (request, exports) => ICE_AUTHORITY_REQUEST.test(request)
      && ICE_AUTHORITY_READS.every((name) => exportHas(exports, name, "function")),
    run: (exports, request, parent) => onIceAuthorityModule(ctx, exports, request, parent),
  });
}

function addRepairPriceHook(ctx, hooks) {
  const { repairCostWanted, repairRuntimeCached, createRepairPriceHook } = require("./lib/adapter/repairPriceHook");
  if (!repairCostWanted(ctx.settings)) return;
  if (repairRuntimeCached(ctx.moduleApi)) {
    ctx.repairCost = () => ({ applied: false, reason: "FIRST_LOAD_MISSED" });
    return;
  }
  const hook = createRepairPriceHook({ settings: ctx.settings, logger: ctx.logger });
  ctx.repairCost = hook.state;
  hooks.push(hook);
}

function addFuelBayHook(ctx, hooks) {
  const { fuelBayWanted, fittingStateCached, createFuelBayHook } = require("./lib/adapter/fuelBayHook");
  if (!fuelBayWanted(ctx.settings)) return;
  if (fittingStateCached(ctx.moduleApi)) {
    ctx.fuelBay = { ok: false, reason: "FIRST_LOAD_MISSED" };
    return;
  }
  const hook = createFuelBayHook({ logger: ctx.logger });
  ctx.fuelBayHook = hook;
  hooks.push(hook);
}

function addFogOfWarHook(ctx, hooks) {
  if (!ctx.settings || ctx.settings.fogOfWarEnabled !== true) return;
  const { mapServiceCached, createMapHelpersHook } = require("./lib/adapter/mapHelpersHook");
  if (mapServiceCached(ctx.moduleApi)) {
    ctx.fogOfWar = { ok: false, reason: "FIRST_LOAD_MISSED", active: false };
    return;
  }
  const { createMapSourceHooks, combinedHookState } = require("./lib/adapter/mapSourceHooks");
  const getController = () => (ctx.fogOfWar && ctx.fogOfWar.active === true ? ctx.fogOfWar : null);
  const fogHooks = [createMapHelpersHook({ getController }), ...createMapSourceHooks({ getController })];
  ctx.fogOfWarHook = combinedHookState(fogHooks);
  hooks.push(...fogHooks);
}

function addInsurancePayoutHook(ctx, hooks) {
  if (!ctx.settings || ctx.settings.insuranceBlockEnabled !== true) return;
  const { insuranceRuntimeCached, createInsurancePayoutHook, missedPayoutHook } = require("./lib/adapter/insuranceWrap");
  if (insuranceRuntimeCached(ctx.moduleApi)) {
    ctx.insurancePayout = missedPayoutHook("FIRST_LOAD_MISSED");
    return;
  }
  const hook = createInsurancePayoutHook({ logger: ctx.logger });
  ctx.insurancePayout = hook;
  hooks.push(hook);
}

function addFullLootHook(ctx, hooks) {
  const { fullLootWanted, shipDestructionCached, createFullLootHook,
    missedFullLootHook } = require("./lib/adapter/fullLootHook");
  if (!fullLootWanted(ctx.settings)) return;
  if (shipDestructionCached(ctx.moduleApi)) {
    ctx.fullLoot = missedFullLootHook("FIRST_LOAD_MISSED");
    return;
  }
  const hook = createFullLootHook();
  ctx.fullLoot = hook;
  hooks.push(hook);
}

function buildHooks(ctx) {
  const hooks = [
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
  ];
  if (ctx.settings && ctx.settings.stationsEnabled === true) {
    hooks.push({
      name: "stationDeployment",
      request: DEPLOYMENT_REQUEST,
      match: (request, exports) => DEPLOYMENT_REQUEST.test(request)
        && exportHas(exports, "deployStructureFromInventoryItem", "function"),
      run: (exports) => onDeploymentModule(ctx, exports),
    });
  }
  addIceAuthorityHook(ctx, hooks);
  addRepairPriceHook(ctx, hooks);
  addFuelBayHook(ctx, hooks);
  addFogOfWarHook(ctx, hooks);
  addInsurancePayoutHook(ctx, hooks);
  addFullLootHook(ctx, hooks);
  addFittedNpcsRecheckHook(ctx, hooks);
  return hooks;
}

function installModuleHook(moduleApi, hooks, logger = defaultLogger) {
  const originalLoad = moduleApi._load;
  const memo = createRequestMemo();
  let active = hooks.map((hook) => ({ hook, done: false }));
  moduleApi._load = function outlandsHookedLoad(request, parent) {
    const result = originalLoad.apply(this, arguments);
    if (active.length === 0 || typeof request !== "string" || !parent || !parent.filename) return result;
    if (memo.get(parent, request) === false) return result;
    const candidates = active.filter((entry) => entry.hook.request.test(request)
      && (!entry.hook.parent || entry.hook.parent.test(parent.filename)));
    if (candidates.length === 0) {
      memo.set(parent, request, false);
      return result;
    }
    let returned = result;
    for (const entry of candidates) {
      try {
        if (!entry.hook.match(request, result)) continue;
        entry.done = true;
        if (typeof entry.hook.replace === "function") {
          const replaced = entry.hook.replace(result, request, parent);
          if (replaced !== undefined && replaced !== null) returned = replaced;
        } else {
          entry.hook.run(result, request, parent);
        }
        logger.debug(`hook "${entry.hook.name}" applied`);
      } catch (err) {
        entry.done = true;
        logger.logError(`hook "${entry.hook.name}" failed - continuing without it`, err);
      }
    }
    active = active.filter((entry) => !entry.done);
    return returned;
  };
  return active;
}

const NEOCOM_LINE = /^( *)NEOCOM_ENABLED = True(?=\r?$)/gm;
const POLL_LINE = /^( *)POLL_SECONDS = 10(?=\r?$)/gm;
const MAP_FOG_LINE = /^( *)MAP_FOG = True(?=\r?$)/gm;
const MAP_FOG_STYLE_LINE = /^( *)MAP_FOG_STYLE = 'dim'(?=\r?$)/gm;
const MAP_PROBE_LINE = /^( *)MAP_PROBE = False(?=\r?$)/gm;
const RING_PROBE_LINE = /^ *RING_GALAXY_PROBE = None(?=\r?$)/gm;
const MAP_FOG_STYLES = Object.freeze(["dim", "hide", "neighbors"]);

function pyBool(flag) {
  return flag ? "True" : "False";
}

function replaceOnce(source, pattern, replacement) {
  const found = source.match(pattern);
  if (!found || found.length !== 1) return null;
  return source.replace(pattern, replacement);
}

function applyClientSettings(source, settings) {
  const opts = settings || {};
  if (typeof source !== "string") return null;
  const poll = Number(opts.stationsWindowPollSeconds);
  if (!Number.isSafeInteger(poll) || poll <= 0) return null;
  const neocom = replaceOnce(source, NEOCOM_LINE,
    `$1NEOCOM_ENABLED = ${opts.clientNeocomEnabled === false ? "False" : "True"}`);
  const polled = neocom === null ? null : replaceOnce(neocom, POLL_LINE, `$1POLL_SECONDS = ${poll}`);
  return polled === null ? null : applyMapSettings(polled, opts);
}

function applyMapSettings(source, opts) {
  const style = MAP_FOG_STYLES.includes(opts.mapVisitedOnlyStyle) ? opts.mapVisitedOnlyStyle : MAP_FOG_STYLES[0];
  const fog = replaceOnce(source, MAP_FOG_LINE,
    `$1MAP_FOG = ${pyBool(opts.enabled !== false && opts.mapVisitedOnlyEnabled !== false)}`);
  const styled = fog === null ? null : replaceOnce(fog, MAP_FOG_STYLE_LINE, `$1MAP_FOG_STYLE = '${style}'`);
  return styled === null ? null : replaceOnce(styled, MAP_PROBE_LINE,
    `$1MAP_PROBE = ${pyBool(opts.mapVisitedOnlyProbe === true)}`);
}

function ringProbeWanted(settings) {
  return Boolean(settings) && settings.ringGalaxyClientProbe === true;
}

function applyRingProbe(source, probeSource) {
  if (source === null || typeof probeSource !== "string" || probeSource.trim() === "") return null;
  return replaceOnce(source, RING_PROBE_LINE, () => probeSource.trimEnd());
}

function buildClientPayload(source, settings, probeSource) {
  const { buildPayload } = require("./lib/adapter/clientDelivery");
  const probe = ringProbeWanted(settings);
  const base = applyClientSettings(source, settings);
  const shaped = probe ? applyRingProbe(base, probeSource) : base;
  if (shaped === null) return { ok: false, reason: "CLIENT_SOURCE" };
  return buildPayload(shaped, settings.maxClientPayloadBytes + (probe ? RING_PROBE_PAYLOAD_BYTES : 0));
}

function clientWindowWanted(settings) {
  return Boolean(settings) && settings.enabled === true && settings.stationsEnabled === true
    && settings.stationsWindowEnabled === true;
}

function installClientDelivery(ctx, deps) {
  const fs = require("node:fs");
  const path = require("node:path");
  const { createClientDelivery, DELIVERY_KEY } = require("./lib/adapter/clientDelivery");
  const { installHandshakeHook, LOG_TAG } = require("./lib/adapter/handshakeHook");
  const readFile = deps.readFile || ((file) => fs.readFileSync(file, "utf8"));
  const root = deps.root || path.resolve(MOD_DIR, "..", "..");
  let payload;
  try {
    const probeSource = ringProbeWanted(ctx.settings) ? String(readFile(path.join(MOD_DIR, RING_PROBE_SOURCE_REL))) : null;
    payload = buildClientPayload(String(readFile(path.join(MOD_DIR, CLIENT_SOURCE_REL))), ctx.settings, probeSource);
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
  if (!clientWindowWanted(ctx.settings)) return;
  try {
    ctx.clientDelivery = installClientDelivery(ctx, deps);
  } catch (err) {
    ctx.clientDelivery = { delivery: null,
      hook: { ok: false, reason: "INTERNAL", line: "OUTLANDS_UI:UNAVAILABLE:INTERNAL" } };
    ctx.logger.logError("client delivery failed at preload - stations window off", err);
    return;
  }
  if (!ctx.clientDelivery.hook.ok) ctx.logger.debug(ctx.clientDelivery.hook.line);
}

function marketReadersWanted(settings) {
  if (!settings) return false;
  return (settings.empireMarketEnabled === true && settings.empireMarketRefuseListings === true)
    || settings.sellTypeGuardEnabled === true;
}

function armMarketReaders(ctx) {
  if (!marketReadersWanted(ctx.settings)) return;
  try {
    const { installMarketReaderHook } = require("./lib/adapter/marketReaders");
    ctx.marketReaders = installMarketReaderHook({ moduleApi: ctx.moduleApi, logger: ctx.logger });
  } catch (err) {
    ctx.marketReaders = { ok: false, reason: "INTERNAL" };
    ctx.logger.debug(`market readers: hook failed - ${(err && err.message) || err}`);
    return;
  }
  if (!ctx.marketReaders.ok) ctx.logger.debug(`market readers: not exposed - ${ctx.marketReaders.reason}`);
}

function loadSettings(env) {
  try {
    return require("./config").loadConfig({ env });
  } catch (err) {
    return { settings: { enabled: false }, warnings: [`config failed: ${(err && err.message) || err}`] };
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
  if (!loaded.settings || loaded.settings.enabled !== true) {
    unpublishRulesContract(globalObj, logger);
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
    runtime: null,
    stationPolicy: null,
    clientDelivery: null,
    iceAnomalies: null,
    repairCost: null,
    fuelBay: null,
    fuelBayHook: null,
    marketReaders: null,
    fogOfWar: null,
    fogOfWarHook: null,
    insurancePayout: null,
    fullLoot: null,
    fittedNpcs: null,
    fittedNpcsLine: null,
    rules: null,
    defer: typeof deps.defer === "function" ? deps.defer : setImmediate,
    starterKit: null,
    state: { serverSrc: null, bootstrapFile: null, started: false },
  };
  ctx.hooks = installModuleHook(moduleApi, buildHooks(ctx), logger);
  armClientDelivery(ctx, deps.handshakeDeps || {});
  armMarketReaders(ctx);
  registerFittedNpcs(ctx);
  publishRulesContract(ctx);
  offerStarterKit(ctx);
  logger.debug(`armed v${MOD_VERSION} - ${ctx.hooks.length} hook(s), loaded from ${MOD_DIR}`);
  return { ok: true, reason: null, ctx };
}

module.exports = { MOD_VERSION, INSTALL_FLAG, NO_INSTALL_ENV, CLIENT_SOURCE_REL, RING_PROBE_SOURCE_REL, exportHas, createRequestMemo,
  buildHooks, addFuelBayHook, addFogOfWarHook, installModuleHook, install, iceAnomaliesWanted, marketReadersWanted, applyClientSettings, buildClientPayload, clientWindowWanted };

if (process.env[NO_INSTALL_ENV] !== "1") {
  try {
    install();
  } catch (err) {
    defaultLogger.logError("loader failed to install - mod not running", err);
  }
}
