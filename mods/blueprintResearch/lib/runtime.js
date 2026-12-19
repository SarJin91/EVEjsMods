"use strict";

const path = require("node:path");
const crypto = require("node:crypto");
const { buildCatalog, positiveInt } = require("./core/catalog");
const { normalizeStarterIds, starterKeyOf, buildStarterIndex } = require("./core/starter");
const { readStarterMailbox, starterMailboxStamp, sameStarterStamp } = require("./adapter/starterMailbox");
const { openStore } = require("./store/blueprintResearchStore");
const { createClaimService } = require("./service/claimService");
const { createChatCommands } = require("./service/chatCommands");
const { PILLARS } = require("./adapter/gameModules");
const { PILLAR_STATE, formatProbeLog } = require("./adapter/index");
const { resolveSqliteDriver } = require("./adapter/sqliteDriver");
const { readCatalogRows, createTypeNames, createTypeFacts, createGroupTypes } = require("./adapter/catalogSource");
const { STATE: LAB_OVERRIDES_STATE, loadLabOverrides } = require("./adapter/labOverridesFile");
const { createLabService } = require("./service/labService");
const { labInputsFor } = require("./core/lab");
const { createOpsCounters, createOpsRunner } = require("./service/opsRunner");
const { buildRecipeGraph } = require("./core/recipes");
const { targetPoints } = require("./core/research");
const { createFlowCounters, createFlowService } = require("./service/flowService");
const { createCoverageService } = require("./service/coverageService");
const { createGateCounters, createGateService } = require("./service/gateService");
const { planPrerequisites, finalizeGate } = require("./core/gating");
const { STATE: PACK_PATHS_STATE, loadPackPaths } = require("./adapter/packPathsFile");
const { createCodexCounters, createCodexService } = require("./service/codexService");
const { createRedeemFromGame } = require("./adapter/redeem");
const { installChatFromGame } = require("./adapter/chatHook");
const { createNpcAccess } = require("./adapter/npcAccess");
const { loadHullGraphics } = require("./adapter/hullGraphicsFile");
const { createScanRegistry } = require("./core/scanRegistry");
const { createScanCounters, createKillCounters, createDropCounters,
  createDiscoveryService } = require("./service/discoveryService");
const { createBlueprintItems } = require("./adapter/blueprintItems");
const { filterBook, filterSummary } = require("./core/marketFilter");
const { createNoPointsCounters, createNoPointsService } = require("./service/noPointsService");
const { createClientCounters, createProbeService } = require("./service/probeService");
const { installClientServiceFromGame, sendOpen } = require("./adapter/clientService");
const { VARIANT_NO_ANALYSIS, VARIANT_NO_LAB, VARIANT_NO_ANALYSIS_NO_LAB } = require("./adapter/clientDelivery");
const { createItemAccessFromGame } = require("./adapter/itemAccess");
const { createAnalysisCounters, createAnalysisService } = require("./service/analysisService");
const { createUsageCounters, createUsageService } = require("./service/usageService");
const { installUsageFromGame } = require("./adapter/usageHook");

const STORE_FILE = "blueprintResearch.sqlite";
const ORDER_METHOD = "GetOrders";
const SUMMARY_METHODS = Object.freeze(new Set(["GetRegionBest", "GetSystemAsks", "GetStationAsks"]));

function createMarketCounters() {
  return { calls: 0, filtered: 0, rowsRemoved: 0, summaryRowsRemoved: 0, errors: 0 };
}

function createMarketRules(settings, npc) {
  return Object.freeze({
    categoryOf: (typeId) => npc.getItemCategoryId(typeId),
    categories: new Set(settings.marketFilterCategoryIds),
    minSeedId: BigInt(settings.marketSeedOrderIdMin),
    filterBuys: settings.marketFilterBuys === true,
  });
}

const NO_STARTER = Object.freeze({ byProduct: new Map(), byBlueprint: new Map(), entries: Object.freeze([]),
  missing: Object.freeze([]) });

function createLazyCatalog(load, cfg, onError, now = () => Date.now(), starterIds = () => [], starterEvents = {},
  onCatalog = null, researchRanges = []) {
  const onMissing = typeof starterEvents.onMissing === "function" ? starterEvents.onMissing : () => {};
  const onBuilt = typeof starterEvents.onBuilt === "function" ? starterEvents.onBuilt : () => {};
  let built = null;
  let rows = null;
  let retryAtMs = null;
  let starter = null;
  const reportedMissing = new Set();
  function current() {
    if (built) return built;
    if (retryAtMs !== null && now() < retryAtMs) return null;
    const read = load();
    if (!read || read.ok !== true) {
      retryAtMs = now() + cfg.catalogRetryMs;
      onError(read || { ok: false, reason: "CATALOG_UNAVAILABLE" });
      return null;
    }
    rows = read.rows;
    built = buildCatalog(rows, cfg, researchRanges);
    if (typeof onCatalog === "function") onCatalog(rows, built);
    return built;
  }
  function starterIndex() {
    const ids = starterIds();
    if (starter !== null && starter.ids === ids) return starter.index;
    const key = starterKeyOf(ids);
    if (starter !== null && starter.key === key) {
      starter.ids = ids;
      return starter.index;
    }
    const index = key === "" ? NO_STARTER : buildStarterIndex(rows, ids, cfg);
    starter = { ids, key, index };
    for (const id of index.missing) {
      if (reportedMissing.has(id)) continue;
      reportedMissing.add(id);
      onMissing(id);
    }
    onBuilt(index.entries);
    return index;
  }
  const fromStarter = (method, id) => {
    const index = starterIndex();
    const typeId = positiveInt(id);
    if (method === "resolve") return index.byProduct.get(typeId) || index.byBlueprint.get(typeId) || null;
    return index[method].get(typeId) || null;
  };
  const via = (method) => (id) => {
    const catalog = current();
    if (!catalog) return null;
    return fromStarter(method, id) || catalog[method](id);
  };
  return Object.freeze({
    byProduct: via("byProduct"),
    byBlueprint: via("byBlueprint"),
    resolve: via("resolve"),
    starterEntries: () => (current() ? [...starterIndex().entries] : []),
    sortedByName: () => {
      const catalog = current();
      return catalog ? catalog.sortedByName() : [];
    },
    available: () => current() !== null,
    get size() {
      const catalog = current();
      return catalog ? catalog.size : 0;
    },
  });
}

function createStarterSource(settings, globalObj, logger) {
  const reportedOverflow = new Set();
  const external = settings.starterExternalEnabled === true;
  const none = Object.freeze([]);
  let held = null;
  const ids = () => {
    if (settings.starterEnabled !== true) return none;
    const stamp = external ? starterMailboxStamp(globalObj) : null;
    if (held !== null && (!external || sameStarterStamp(held.stamp, stamp))) return held.ids;
    const normalized = normalizeStarterIds(settings.starterTypeIds, readStarterMailbox(globalObj),
      { external, maxTypes: settings.starterMaxTypes });
    const fresh = normalized.overflow.filter((id) => !reportedOverflow.has(id));
    if (fresh.length > 0) {
      for (const id of fresh) reportedOverflow.add(id);
      logger.log(`starter: over starterMaxTypes=${settings.starterMaxTypes} - skipped ${fresh.join(",")}`);
    }
    held = { stamp, ids: Object.freeze(normalized.ids) };
    return held.ids;
  };
  const events = {
    onMissing: (id) => logger.log(`starter: type ${id} has no blueprint - skipped`),
    onBuilt: (entries) => {
      if (settings.starterEnabled !== true) return;
      const names = entries.map((entry) => entry.productName).join(", ");
      logger.log(`starter: on (${entries.length} types${names ? `: ${names}` : ""})`);
    },
  };
  return { ids, events };
}

function pillarText(enabled, state) {
  if (enabled !== true) return "off";
  return state === PILLAR_STATE.OK ? "on" : "drift";
}

function createRuntime(deps) {
  const settings = deps.settings;
  const logger = deps.logger;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const resolveDriver = deps.resolveDriver || resolveSqliteDriver;
  const open = deps.openStore || openStore;
  const marketWrapped = typeof deps.marketWrapped === "function" ? deps.marketWrapped : () => null;
  const noPointsWrapped = typeof deps.noPointsWrapped === "function" ? deps.noPointsWrapped : () => false;
  const counters = { events: 0, claims: { ok: 0, duplicate: 0, starter: 0, refused: {} }, store: { errors: 0 },
    scan: createScanCounters(), kill: createKillCounters(), drop: createDropCounters(),
    market: createMarketCounters(), noPoints: createNoPointsCounters(),
    client: deps.clientCounters || createClientCounters(), codex: createCodexCounters(),
    analysis: createAnalysisCounters(), usage: createUsageCounters(), flow: createFlowCounters(),
    lab: createOpsCounters(), gating: createGateCounters() };
  const timers = deps.timers || { setInterval, clearInterval };
  const clientDelivery = deps.clientDelivery || null;
  const delivery = clientDelivery && clientDelivery.hook && clientDelivery.hook.ok ? clientDelivery.delivery : null;
  const runtime = {
    ready: false,
    bootId: typeof deps.bootId === "string" ? deps.bootId : crypto.randomUUID(),
    counters,
    pillars: { discovery: "off", claim: "off", market: "off", noPoints: "off", client: "off", analysis: "off",
      usage: "off", flow: "off", lab: "off" },
    probe: null,
    recipes: null,
    packPaths: null,
    coverage: null,
    gate: null,
    gateService: null,
    flow: null,
    usage: null,
    usageHook: null,
    usageTimer: null,
    codex: null,
    analysis: null,
    lab: null,
    labRelated: "on",
    ops: null,
    clientService: null,
    noPoints: null,
    marketRules: null,
    storePath: path.join(deps.dataDir, STORE_FILE),
    store: null,
    catalog: null,
    claimService: null,
    chat: null,
    scanRegistry: null,
    discovery: null,
  };

  function summary() {
    const refused = Object.entries(counters.claims.refused).map(([reason, n]) => `${reason}=${n}`).join(",");
    const scan = counters.scan;
    return `summary claims ok=${counters.claims.ok} duplicate=${counters.claims.duplicate} `
      + `starterClaims=${counters.claims.starter} `
      + `refused=${refused || "0"} storeErrors=${counters.store.errors} scans=${scan.recorded} `
      + `scanPoints=${scan.points} scanErrors=${scan.errors} scanRegistry=${scan.registrySize} `
      + `kills=${counters.kill.settled} dropsBpc=${counters.drop.BPC} dropsBpo=${counters.drop.BPO} `
      + `dropErrors=${counters.drop.errors} dropsUnrecorded=${counters.drop.unrecorded} `
      + `marketRemoved=${counters.market.rowsRemoved + counters.market.summaryRowsRemoved} `
      + `marketErrors=${counters.market.errors} `
      + `noPointsMarket=${counters.noPoints.market} noPointsIndustry=${counters.noPoints.industry} `
      + `usagePoints=${counters.usage.points} usageTracked=${counters.usage.tracked} `
      + `flowPoints=${counters.flow.points} flowCapped=${counters.flow.capped} flowErrors=${counters.flow.errors} `
      + `labOps=${counters.lab.executed} labPoints=${counters.lab.points} `
      + `lockedClaims=${counters.claims.refused.LOCKED || 0} lockedBpoSkipped=${counters.drop.lockedBpoSkipped}`;
  }

  function recipesWanted() {
    return settings.flowEnabled === true || settings.claimComponentPercent > 0 || settings.labEnabled === true
      || settings.codexTreeEnabled === true || settings.gatingEnabled === true;
  }

  function starterTypeOf(built, starterIds) {
    const ids = new Set((Array.isArray(starterIds) ? starterIds : []).map(Number));
    return (typeId) => {
      if (ids.has(Number(typeId))) return true;
      const entry = built.byProduct(typeId);
      return Boolean(entry) && (entry.starter === true || ids.has(entry.blueprintTypeId));
    };
  }

  function gateExamples(gate, built) {
    const limit = Math.max(0, Math.floor(Number(settings.coverageLogExamples) || 0));
    const nameOf = (typeId) => {
      const entry = built.byProduct(typeId);
      return entry ? entry.productName : `type ${typeId}`;
    };
    return gate.types.slice(0, limit)
      .map((typeId) => `${nameOf(typeId)} needs ${nameOf(gate.prerequisitesOf(typeId)[0].typeId)}`);
  }

  function buildGate({ rows, built, entries, starterIds, labInputs }) {
    runtime.gate = null;
    if (settings.gatingEnabled !== true) {
      logger.log("gating: off");
      return;
    }
    if (!runtime.recipes) {
      logger.log("gating: off - NO_RECIPE_GRAPH");
      return;
    }
    try {
      const started = now();
      const isStarterType = starterTypeOf(built, starterIds);
      const candidates = planPrerequisites({ entries, catalog: built, graph: runtime.recipes, isStarterType,
        cfg: settings });
      const covered = runtime.coverage.compute({ rows, entries, graph: runtime.recipes, starterIds, labInputs,
        requires: candidates.requires });
      const gate = finalizeGate(candidates, covered.pathsOf, isStarterType);
      const size = gate.size;
      const examples = gateExamples(gate, built);
      runtime.gate = gate;
      logger.log(`gating: on gated=${size.gated} edges=${size.edges} invention=${size.invention} `
        + `droppedUncovered=${size.droppedUncovered} ms=${Math.max(0, now() - started)}`
        + (examples.length > 0 ? ` e.g. ${examples.join(", ")}` : ""));
    } catch (err) {
      runtime.gate = null;
      logger.log(`gating: off - ${String((err && err.message) || err)}`);
    }
  }

  function buildRecipes(rows, built, typeFacts) {
    try {
      runtime.recipes = buildRecipeGraph(rows, built, typeFacts, settings, now);
      logger.log(`recipes: products=${runtime.recipes.size.products} edges=${runtime.recipes.size.edges} `
        + `ms=${runtime.recipes.builtMs}`);
    } catch (err) {
      runtime.recipes = null;
      logger.logError("recipes: build failed - flow and the claim bonus give nothing", err);
    }
  }

  function logPointScale(entries) {
    let scaled = 0;
    let min = 0;
    let max = 0;
    for (const entry of entries) {
      if (entry.value > 0) scaled += 1;
      const target = targetPoints(entry, settings);
      if (min === 0 || target < min) min = target;
      if (target > max) max = target;
    }
    const mode = settings.pointsScaleEnabled === true ? "" : " (scale off)";
    logger.log(`points: scaled=${scaled} fallback=${entries.length - scaled} min=${min} max=${max}${mode}`);
  }

  function startPackPaths() {
    const loaded = (deps.loadPackPaths || loadPackPaths)(settings);
    runtime.packPaths = loaded.state;
    if (loaded.state === PACK_PATHS_STATE.ON) {
      logger.log(`packPaths: on (${loaded.packPaths.packs.length} packs, `
        + `${loaded.packPaths.researchRanges.length} research ranges)`);
    } else if (loaded.state === PACK_PATHS_STATE.OFF) {
      logger.log("packPaths: off");
    } else {
      for (const problem of loaded.problems) logger.log(`packPaths: error - ${problem}`);
      logger.log("packPaths: off - blueprints of other mods' packs are not researched");
    }
    return loaded.packPaths;
  }

  function startHulls() {
    const loaded = (deps.loadHullGraphics || loadHullGraphics)();
    if (loaded.ok) logger.log(`hulls: on (${loaded.hulls.size} graphics, SDE ${loaded.sde})`);
    else logger.log(`hulls: off - ${loaded.problem} - npcs are matched by graphicID only`);
    return loaded.hulls;
  }

  function currentRecipes() {
    if (runtime.recipes === null && runtime.catalog) runtime.catalog.available();
    return runtime.recipes;
  }

  function startFlow() {
    runtime.pillars.flow = settings.flowEnabled === true ? "on" : "off";
    if (!recipesWanted()) return;
    try {
      runtime.flow = createFlowService({ store: runtime.store, catalog: runtime.catalog, recipes: currentRecipes,
        cfg: settings, now, counters: counters.flow, log: logger });
      runtime.flow.pruneAtStart();
    } catch (err) {
      runtime.flow = null;
      runtime.pillars.flow = "off";
      logger.logError("flow off - start failed", err);
    }
  }

  function onSeedDelivered(command, result) {
    if (runtime.noPoints) runtime.noPoints.onSeedDelivered(command, result);
  }

  function onJobDelivered(session, jobID, result) {
    if (runtime.noPoints) runtime.noPoints.onJobDelivered(session, jobID, result);
  }

  function onNoPointsError(err) {
    if (runtime.noPoints) runtime.noPoints.onError(err);
    else counters.noPoints.errors += 1;
  }

  function shouldFilterMarket(method) {
    if (runtime.ready !== true || runtime.pillars.market !== "on" || runtime.marketRules === null) return false;
    if (method === ORDER_METHOD) return true;
    return settings.marketFilterSummaries === true && SUMMARY_METHODS.has(method);
  }

  function onMarketResult(method, params, result) {
    const rules = runtime.marketRules;
    if (rules === null) return result;
    counters.market.calls += 1;
    if (method === ORDER_METHOD) {
      const typeId = Number(params && params.type_id) || 0;
      if (typeId > 0 && !rules.categories.has(Number(rules.categoryOf(typeId)) || 0)) return result;
      const filtered = filterBook(result, rules);
      if (filtered.removed > 0) {
        counters.market.filtered += 1;
        counters.market.rowsRemoved += filtered.removed;
      }
      return filtered.book;
    }
    if (!SUMMARY_METHODS.has(method)) return result;
    const filtered = filterSummary(result, rules);
    if (filtered.removed > 0) {
      counters.market.filtered += 1;
      counters.market.summaryRowsRemoved += filtered.removed;
    }
    return filtered.rows;
  }

  let marketErrorLogged = false;
  function onMarketError(err) {
    counters.market.errors += 1;
    if (marketErrorLogged) return;
    marketErrorLogged = true;
    logger.log(`market: filter failed - daemon result passed through unchanged; further errors are only counted: `
      + `${String((err && err.stack) || err)}`);
  }

  function beginKill(systemID, shipEntity, options) {
    return runtime.discovery ? runtime.discovery.beginKill(systemID, shipEntity, options) : null;
  }

  function endKill(ctx) {
    if (runtime.discovery) runtime.discovery.endKill(ctx);
  }

  function onLootRoll(entries) {
    if (runtime.discovery) runtime.discovery.onLootRoll(entries);
  }

  let killErrorLogged = false;
  function onKillError(err) {
    counters.kill.errors += 1;
    if (killErrorLogged) return;
    killErrorLogged = true;
    logger.log(`kill: handler failed - vendor result passed through unchanged; further errors are only counted: `
      + `${String((err && err.stack) || err)}`);
  }

  function finishKill(ctx, result) {
    if (!runtime.discovery) return;
    const outcome = runtime.discovery.finishKill(ctx, result);
    if (outcome.ok && !outcome.duplicate) countEvent();
    else if (!outcome.ok && String(outcome.reason).startsWith("STORE_")) counters.store.errors += 1;
  }

  function onScanResult(args, result) {
    if (!runtime.discovery) return;
    const outcome = runtime.discovery.onShipScan(args, result);
    if (outcome.ok) countEvent();
    else if (outcome.reason === "STORE_WRITE_FAILED" || outcome.reason === "STORE_READ_FAILED") {
      counters.store.errors += 1;
    }
  }

  function onScanError(err) {
    if (runtime.discovery) runtime.discovery.onScanError(err);
    else counters.scan.errors += 1;
  }

  function countEvent() {
    counters.events += 1;
    if (settings.logSummaryEvery > 0 && counters.events % settings.logSummaryEvery === 0) logger.log(summary());
  }

  function noteClaim(characterId, typeId, result) {
    if (result.ok) {
      counters.claims.ok += 1;
      if (result.duplicate) counters.claims.duplicate += 1;
      if (result.starter === true) counters.claims.starter += 1;
      if (settings.log) {
        logger.log(`claim ok character=${characterId} blueprint=${result.blueprintTypeId} token=${result.tokenId} `
          + `duplicate=${result.duplicate}${result.starter === true ? " starter=true" : ""}`);
      }
    } else {
      const reason = String(result.reason);
      counters.claims.refused[reason] = (counters.claims.refused[reason] || 0) + 1;
      if (reason.startsWith("STORE_")) counters.store.errors += 1;
      if (reason === "RECEIPT_CONFLICT" || reason === "GRANT_FAILED" || reason.startsWith("STORE_")) {
        const detail = result.detail ? ` ${result.detail}` : "";
        logger.log(`claim error character=${characterId} type=${typeId} reason=${reason}${detail}`);
      } else if (settings.log) {
        logger.log(`claim refused character=${characterId} type=${typeId} reason=${reason}`);
      }
    }
    countEvent();
  }

  function selectClientVariant(analysisOn, labOn) {
    if (!analysisOn && !labOn && delivery.useVariant(VARIANT_NO_ANALYSIS_NO_LAB)) return;
    if (!analysisOn) delivery.useVariant(VARIANT_NO_ANALYSIS);
    else if (!labOn) delivery.useVariant(VARIANT_NO_LAB);
  }

  function startClient(adapter, world, report) {
    if (settings.clientWindowEnabled !== true) return;
    let reason = null;
    if (!delivery) {
      reason = (clientDelivery && clientDelivery.hook && clientDelivery.hook.reason) || "NOT_INSTALLED";
    } else if (clientDelivery.hook.state && clientDelivery.hook.state.status === "CONFLICT") {
      reason = "CONFLICTING_SOURCE";
    } else if (report.pillars[PILLARS.CLIENT] !== PILLAR_STATE.OK) {
      reason = "CLIENT_DRIFT";
    } else {
      const analysis = runtime.analysis;
      selectClientVariant(analysis !== null, settings.labEnabled !== true || runtime.lab !== null);
      const installed = installClientServiceFromGame(adapter, world, { report: runtime.probe.report,
        getCodex: runtime.codex.rpcGetCodex, getTree: runtime.codex.rpcGetTree, claim: runtime.codex.rpcClaim,
        analysisItems: analysis ? analysis.rpcListItems : analysisOff,
        quoteAnalysis: analysis ? analysis.rpcQuote : analysisOff,
        analyze: analysis ? analysis.rpcAnalyze : analysisOff,
        labInputs: runtime.lab ? runtime.lab.rpcInputs : analysisOff,
        labQuote: runtime.lab ? runtime.lab.rpcQuote : analysisOff,
        labRun: runtime.lab ? runtime.lab.rpcRun : analysisOff }, { log: logger });
      if (installed.ok) runtime.clientService = installed.service;
      else reason = installed.reason;
    }
    if (reason !== null) {
      runtime.pillars.client = "drift";
      logger.log(`client delivery refused reason=${reason}`);
      return;
    }
    runtime.pillars.client = "on";
    delivery.setReady(true);
    logger.log("client delivery ready");
  }

  function analysisOff() {
    return { ok: false, reason: "DISABLED" };
  }

  function labInputsOver(built, lab) {
    const outputPerRun = (typeId) => {
      const found = built.byProduct(typeId);
      return found ? found.outputPerRun : 1;
    };
    return (entry) => labInputsFor(entry, { graph: runtime.recipes, typeFacts: lab.typeFacts,
      overrides: lab.overrides, groupTypes: lab.groupTypes, outputPerRun }, settings);
  }

  let opsItems = null;
  function itemsFor(adapter) {
    if (opsItems === null) {
      const items = deps.itemAccess || createItemAccessFromGame(adapter);
      const checked = items.check();
      opsItems = checked.ok ? { items } : { reason: checked.reason };
    }
    return opsItems;
  }

  function runnerFor(items, cfg) {
    if (runtime.ops === null) {
      runtime.ops = createOpsRunner({ store: runtime.store, items, cfg, now, log: logger, flow: runtime.flow,
        countersOf: (mode) => (mode === "lab" ? counters.lab : counters.analysis) });
    }
    return runtime.ops;
  }

  function startAnalysis(adapter, report, cfg) {
    runtime.pillars.analysis = pillarText(settings.analysisEnabled, report.pillars[PILLARS.ANALYSIS]);
    if (runtime.pillars.analysis !== "on") return;
    if (runtime.pillars.noPoints !== "on") {
      runtime.pillars.analysis = "drift";
      logger.log(`analysis off - noPoints=${runtime.pillars.noPoints}, bought and built items would count`);
      return;
    }
    try {
      const access = itemsFor(adapter);
      if (!access.items) {
        runtime.pillars.analysis = "drift";
        logger.log(`analysis off - ${access.reason}`);
        return;
      }
      const analysisCfg = Object.freeze({ ...cfg, analysisEnabled: true });
      runtime.analysis = createAnalysisService({ store: runtime.store, catalog: runtime.catalog, cfg: analysisCfg,
        items: access.items, now, counters: counters.analysis, log: logger, delivery, sendOpen, flow: runtime.flow,
        runner: runnerFor(access.items, analysisCfg) });
    } catch (err) {
      runtime.analysis = null;
      runtime.pillars.analysis = "drift";
      logger.logError("analysis off - start failed", err);
    }
  }

  function startLabOverrides() {
    const loaded = (deps.loadLabOverrides || loadLabOverrides)(settings);
    if (loaded.state === LAB_OVERRIDES_STATE.ERROR) {
      for (const problem of loaded.problems) logger.log(`lab: overrides error - ${problem}`);
      logger.log("lab: overrides off - only inputs from data are used");
    }
    return loaded.overrides;
  }

  function startLab(adapter, report, cfg, sources) {
    runtime.pillars.lab = pillarText(settings.labEnabled, report.pillars[PILLARS.ANALYSIS]);
    if (runtime.pillars.lab !== "on") return;
    try {
      const access = itemsFor(adapter);
      if (!access.items) {
        runtime.pillars.lab = "drift";
        logger.log(`lab off - ${access.reason}`);
        return;
      }
      const labCfg = Object.freeze({ ...cfg, labEnabled: true });
      runtime.lab = createLabService({ store: runtime.store, catalog: runtime.catalog, cfg: labCfg,
        items: access.items, now, counters: counters.lab, log: logger, delivery, sendOpen, flow: runtime.flow,
        runner: runnerFor(access.items, labCfg), recipes: currentRecipes, typeFacts: sources.typeFacts,
        groupTypes: sources.groupTypes, overrides: sources.overrides });
    } catch (err) {
      runtime.lab = null;
      runtime.pillars.lab = "drift";
      logger.logError("lab off - start failed", err);
    }
  }

  function recoverOps() {
    if (runtime.ops === null) return;
    try {
      runtime.ops.recoverAtStart();
    } catch (err) {
      counters.analysis.errors += 1;
      logger.logError("analysis recovery failed", err);
    }
  }

  let usageErrorLogged = false;
  function noteUsageError(message, err) {
    counters.usage.tickErrors += 1;
    if (usageErrorLogged) return;
    usageErrorLogged = true;
    logger.logError(`usage: ${message}; further errors are only counted`, err);
  }

  let lastUsageFlushMs = 0;
  function flushUsage(nowMs) {
    lastUsageFlushMs = nowMs;
    const result = runtime.usage.flush(nowMs);
    if (settings.log && result.points > 0) {
      logger.log(`usage flush characters=${result.characters} points=${result.points} capped=${result.capped}`);
    }
    return result;
  }

  function usageTick() {
    try {
      const nowMs = now();
      runtime.usage.sample(nowMs);
      if (nowMs - lastUsageFlushMs >= settings.usageFlushMs) flushUsage(nowMs);
    } catch (err) {
      noteUsageError("tick failed", err);
    }
  }

  function onUsageFact(fact) {
    if (runtime.usage) runtime.usage.onActivation(fact);
  }

  function onUsageSkip(reason) {
    counters.usage.skipped[reason] = (counters.usage.skipped[reason] || 0) + 1;
  }

  function usageWanted() {
    return settings.usageEnabled === true && (settings.usageModulesEnabled === true
      || settings.usageChargesEnabled === true || settings.usageHullsEnabled === true);
  }

  function startUsage(adapter, report, cfg) {
    runtime.pillars.usage = pillarText(usageWanted(), report.pillars[PILLARS.USAGE]);
    if (runtime.pillars.usage === "drift") {
      logger.log("usage off - SYMBOL_MISSING");
      return;
    }
    if (runtime.pillars.usage !== "on") return;
    try {
      runtime.usage = createUsageService({ store: runtime.store, catalog: runtime.catalog, cfg, now,
        counters: counters.usage, log: logger, flow: runtime.flow,
        isOn: () => runtime.ready === true && runtime.pillars.usage === "on" });
      runtime.usage.pruneAtStart();
      const install = deps.installUsage || installUsageFromGame;
      const installed = install(adapter, { cfg, onFact: onUsageFact, onSkip: onUsageSkip,
        onError: (err) => noteUsageError("activation handler failed", err) });
      if (!installed.ok) {
        runtime.usage = null;
        runtime.pillars.usage = "drift";
        logger.log(`usage off - ${installed.reason}`);
        return;
      }
      runtime.usageHook = installed;
      lastUsageFlushMs = now();
      runtime.usageTimer = timers.setInterval(usageTick, settings.usageSampleMs);
      if (runtime.usageTimer && typeof runtime.usageTimer.unref === "function") runtime.usageTimer.unref();
    } catch (err) {
      runtime.usage = null;
      runtime.pillars.usage = "drift";
      logger.logError("usage off - start failed", err);
    }
  }

  function stopUsage() {
    if (runtime.usageTimer !== null) {
      timers.clearInterval(runtime.usageTimer);
      runtime.usageTimer = null;
    }
    if (runtime.usage) {
      try {
        flushUsage(now());
      } catch (err) {
        noteUsageError("final flush failed", err);
      }
    }
    if (runtime.usageHook) {
      try {
        runtime.usageHook.unwrap();
      } catch (err) {
        noteUsageError("unwrap failed", err);
      }
      runtime.usageHook = null;
    }
    runtime.usage = null;
  }

  function start(adapter, world) {
    const report = adapter.runProbe();
    for (const line of formatProbeLog(report, adapter.moduleCount)) logger.log(line);
    if (report.pillars[PILLARS.CORE] !== PILLAR_STATE.OK) {
      logger.log("idle - core seams missing, the server runs without the mod");
      return { ok: false, reason: "CORE_DRIFT" };
    }
    const driver = resolveDriver(adapter.getServerSrc());
    if (!driver.ok) {
      logger.log(`idle - STORE_OPEN_FAILED ${driver.reason}: ${driver.detail}`);
      return { ok: false, reason: "STORE_OPEN_FAILED" };
    }
    const opened = open({ Database: driver.Database, filePath: runtime.storePath, now });
    if (!opened.ok) {
      logger.log(`idle - ${opened.reason}: ${opened.detail} (${runtime.storePath})`);
      return { ok: false, reason: opened.reason };
    }
    runtime.store = opened.store;
    runtime.pillars.discovery = pillarText(settings.discoveryEnabled, report.pillars[PILLARS.DISCOVERY]);
    runtime.pillars.claim = pillarText(settings.claimEnabled, report.pillars[PILLARS.CLAIM]);
    runtime.pillars.market = pillarText(settings.marketFilterEnabled, report.pillars[PILLARS.MARKET]);
    if (runtime.pillars.market === "on" && marketWrapped() === false) runtime.pillars.market = "drift";
    if (runtime.pillars.market === "on") runtime.marketRules = createMarketRules(settings, createNpcAccess(adapter));
    runtime.pillars.noPoints = pillarText(settings.noPointsEnabled, report.pillars[PILLARS.NO_POINTS]);
    if (runtime.pillars.noPoints === "on" && noPointsWrapped() !== true) runtime.pillars.noPoints = "drift";
    let catalogWarned = false;
    const starter = createStarterSource(settings, deps.globalObj || globalThis, logger);
    const typeFacts = recipesWanted() ? (deps.typeFacts || createTypeFacts(adapter)) : null;
    const packPaths = startPackPaths();
    runtime.coverage = createCoverageService({ cfg: settings, log: logger, now, packPaths });
    let catalogGroups = null;
    const lab = settings.labEnabled === true ? { typeFacts, overrides: startLabOverrides(),
      groupTypes: deps.groupTypes || createGroupTypes(adapter, () => catalogGroups, (reason) => {
        runtime.labRelated = `off - ${reason}`;
        logger.log(`lab: related off - ${reason}`);
      }) } : null;
    const onCatalog = (rows, built) => {
      if (typeFacts) buildRecipes(rows, built, typeFacts);
      const entries = built.sortedByName();
      logPointScale(entries);
      catalogGroups = new Set(entries.map((entry) => entry.groupId).filter((id) => id > 0));
      const starterIds = starter.ids();
      const labInputs = lab ? labInputsOver(built, lab) : null;
      runtime.coverage.report({ rows, entries, graph: runtime.recipes, starterIds, labInputs });
      buildGate({ rows, built, entries, starterIds, labInputs });
    };
    runtime.catalog = createLazyCatalog(() => readCatalogRows(adapter, settings), settings, (failure) => {
      if (catalogWarned) return;
      catalogWarned = true;
      logger.log(`catalog unavailable - ${failure.reason}: ${failure.detail || ""}`.trim());
    }, now, starter.ids, starter.events, onCatalog, packPaths.researchRanges);
    if (settings.starterEnabled === true) runtime.catalog.starterEntries();
    else logger.log("starter: off");
    if (runtime.pillars.noPoints === "on") {
      runtime.noPoints = createNoPointsService({ store: runtime.store, catalog: runtime.catalog, cfg: settings,
        counters: counters.noPoints, log: logger, now,
        isOn: () => runtime.ready === true && runtime.pillars.noPoints === "on" });
      runtime.noPoints.pruneAtStart();
    }
    const cfg = Object.freeze({ ...settings, claimEnabled: runtime.pillars.claim === "on" });
    startFlow();
    runtime.gateService = createGateService({ store: runtime.store, catalog: runtime.catalog, cfg,
      gate: () => runtime.gate, counters: counters.gating });
    runtime.claimService = createClaimService({ store: runtime.store, catalog: runtime.catalog,
      redeem: createRedeemFromGame(adapter), cfg, now, flow: runtime.flow, gate: runtime.gateService });
    runtime.probe = createProbeService({ cfg: settings, now, log: logger, counters: counters.client, delivery,
      sendOpen });
    runtime.codex = createCodexService({ store: runtime.store, catalog: runtime.catalog,
      claimService: runtime.claimService, cfg, now, counters: counters.codex, log: logger, delivery, sendOpen,
      scans: () => runtime.scanRegistry, typeName: createTypeNames(adapter), onClaim: noteClaim,
      recipes: currentRecipes, pathsOf: runtime.coverage.pathsOf, gate: runtime.gateService });
    startAnalysis(adapter, report, cfg);
    if (lab) startLab(adapter, report, cfg, lab);
    else runtime.pillars.lab = "off";
    recoverOps();
    startUsage(adapter, report, cfg);
    try {
      startClient(adapter, world, report);
    } catch (err) {
      runtime.pillars.client = "drift";
      logger.logError("client delivery refused reason=INTERNAL", err);
    }
    try {
      const commands = createChatCommands({ claimService: runtime.claimService, catalog: runtime.catalog, cfg,
        onClaim: noteClaim, probe: (session) => runtime.probe.open(session),
        codex: (session) => runtime.codex.open(session),
        analysis: (session) => (runtime.analysis ? runtime.analysis.open(session) : { ok: false, reason: "DISABLED" }),
        lab: (session, typeId) => (runtime.lab ? runtime.lab.open(session, typeId) : { ok: false, reason: "DISABLED" }) });
      const chat = installChatFromGame(adapter, { match: commands.match, handle: commands.handle, logger });
      if (chat.ok) runtime.chat = chat.hook;
      else logger.log(`chat commands off - ${chat.reason}`);
    } catch (err) {
      logger.logError("chat commands off - install failed", err);
    }
    if (runtime.pillars.discovery === "on") {
      const discoveryCfg = Object.freeze({ ...cfg, discoveryEnabled: true,
        discoveryVanillaShips: settings.discoveryVanillaShips === true });
      runtime.scanRegistry = createScanRegistry({ now, ttlMs: settings.scanMemoryMs,
        maxEntries: settings.maxScanEntries });
      runtime.discovery = createDiscoveryService({ registry: runtime.scanRegistry, store: runtime.store,
        catalog: runtime.catalog, cfg: discoveryCfg, npc: createNpcAccess(adapter), counters, log: logger,
        isReady: () => runtime.ready, items: createBlueprintItems(adapter), bootId: runtime.bootId,
        flow: runtime.flow, gate: runtime.gateService,
        hulls: discoveryCfg.discoveryVanillaShips ? startHulls() : undefined });
      const prefixes = Array.isArray(settings.discoveryLoadoutPrefixes) ? settings.discoveryLoadoutPrefixes : [];
      if (!prefixes.some((p) => typeof p === "string" && p !== "")) {
        logger.log("discovery: no loadout prefixes - scans give nothing");
      }
    }
    runtime.ready = true;
    logger.log(`active - discovery=${runtime.pillars.discovery} claim=${runtime.pillars.claim} `
      + `market=${runtime.pillars.market} noPoints=${runtime.pillars.noPoints} analysis=${runtime.pillars.analysis} `
      + `usage=${runtime.pillars.usage} flow=${runtime.pillars.flow} lab=${runtime.pillars.lab} `
      + `tree=${settings.codexTreeEnabled === true ? "on" : "off"} `
      + `gating=${settings.gatingEnabled === true ? "on" : "off"} `
      + `store=${runtime.storePath}`);
    return { ok: true };
  }

  function stop() {
    stopUsage();
    runtime.ready = false;
    if (delivery) delivery.setReady(false);
    if (runtime.chat) runtime.chat.uninstall();
    if (runtime.store) runtime.store.close();
  }

  runtime.start = start;
  runtime.stop = stop;
  runtime.noteClaim = noteClaim;
  runtime.onScanResult = onScanResult;
  runtime.onScanError = onScanError;
  runtime.beginKill = beginKill;
  runtime.endKill = endKill;
  runtime.onLootRoll = onLootRoll;
  runtime.finishKill = finishKill;
  runtime.onKillError = onKillError;
  runtime.shouldFilterMarket = shouldFilterMarket;
  runtime.onMarketResult = onMarketResult;
  runtime.onMarketError = onMarketError;
  runtime.onSeedDelivered = onSeedDelivered;
  runtime.onJobDelivered = onJobDelivered;
  runtime.onNoPointsError = onNoPointsError;
  runtime.summary = summary;
  return runtime;
}

module.exports = { STORE_FILE, ORDER_METHOD, SUMMARY_METHODS, createLazyCatalog, createStarterSource,
  createRuntime };
