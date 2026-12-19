"use strict";

const { isModuleEnabled } = require("../../../config");
const { createHullValueTable } = require("../../economy/treasury/hullValues");
const { createRecipeTable, recipeParamsOf } = require("../../economy/production/recipes");
const { REF_PRICE_MILLI, HULL_VALUE_FACTOR_PERMILLE } = require("../../economy/data/mineralRefPrices");
const { createPoller } = require("../../presence/poller");
const { runStartForcesSeed } = require("./seed");

const RUNNING = "running";
const WORLD_SEED_READY = Object.freeze(["done", "already_applied"]);
const WORLD_SEED_PENDING = Object.freeze(["idle", "waiting_graph", "running", "deferred"]);
const COUNTER_NAMES = Object.freeze(["fleets", "ships", "capitals", "trimmed", "skipped", "failed"]);
const INCOME_KINDS = Object.freeze(["empire", "police", "pirate", "invader", "neutral"]);
const MAX_FACTION_ENTRIES = 16;

const messageOf = (err) => String((err && err.message) || err).slice(0, 160);
const capitalized = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

function seedSettingsOf(config) {
  const T = config.treasury || {};
  const U = config.upkeep || {};
  const F = config.fleets || {};
  const St = config.strategy || {};
  return Object.freeze({ ...config.startForces,
    fleetUpkeepPermillePerDay: T.fleetUpkeepPermillePerDay,
    incomeIskPerStationPerDay: T.incomeIskPerStationPerDay,
    baseIncomeIskPerDayByKind: Object.freeze(Object.fromEntries(INCOME_KINDS
      .map((k) => [k, T[`baseIncomeIskPerDay${capitalized(k)}`]]))),
    costPerShipPermille: U.costPerShipPermille,
    incomePerStation: U.incomePerStation,
    maxBfsSystems: St.maxBfsSystems,
    maxShipsPerFleet: F.maxShipsPerFleet,
    maxCompositionEntries: F.maxCompositionEntries });
}

function readyOf(service) {
  if (!service || typeof service.whenReady !== "function") return Promise.resolve(null);
  return Promise.resolve(service.whenReady());
}

function skipReasonOf(strategyStatus, stationsStatus, graphResult) {
  if (!strategyStatus || strategyStatus.state !== RUNNING) {
    return `strategy_${(strategyStatus && strategyStatus.state) || "unavailable"}`;
  }
  if (!stationsStatus || stationsStatus.state !== RUNNING) {
    return `stations_${(stationsStatus && stationsStatus.state) || "unavailable"}`;
  }
  if (!graphResult || graphResult.ok !== true || !graphResult.graph) return "graph_unavailable";
  return null;
}

function summaryLine(r, fresh) {
  return `startForces: ${r.state} fresh=${fresh ? 1 : 0} factions=${r.factions} seeded=${r.seeded} `
    + `existing=${r.existing} fleets=${r.fleets} ships=${r.ships} capitals=${r.capitals} trimmed=${r.trimmed} `
    + `skipped=${r.skipped} failed=${r.failed}`;
}

function worldSeedStateOf(world) {
  try {
    const seed = world && world.seed;
    const status = seed && typeof seed.getStatus === "function" ? seed.getStatus() : null;
    return status && typeof status.state === "string" && status.state !== "" ? status.state : "unavailable";
  } catch (_err) {
    return "unavailable";
  }
}

function startStartForces(deps) {
  try {
    const { config, persistence, clock } = deps || {};
    if (!isModuleEnabled(config, "strategy")) return { ok: false, reason: "disabled_by_config" };
    const S = config.startForces;
    if (!S || S.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!persistence || persistence.ok !== true) return { ok: false, reason: "PERSISTENCE_UNAVAILABLE" };
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "START_FORCES_START_FAILED", detail: "clock" };
    }
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const telemetry = deps.telemetry || null;
    let hullValues;
    try {
      const recipes = createRecipeTable(deps.recipesData || require("../../economy/data/hullRecipes"),
        recipeParamsOf(config.production), deps.industryCatalog || undefined);
      hullValues = createHullValueTable(recipes, REF_PRICE_MILLI, HULL_VALUE_FACTOR_PERMILLE);
    } catch (err) {
      return { ok: false, reason: "START_FORCES_START_FAILED", detail: `hull values: ${messageOf(err)}` };
    }
    const settings = seedSettingsOf(config);
    const metric = (name, n) => {
      if (!telemetry || typeof telemetry.count !== "function" || !(n > 0)) return;
      try {
        telemetry.count(`startForces.${name}`, n);
      } catch (_err) {
      }
    };
    let stopped = false;
    let poller = null;
    let status = Object.freeze({ state: "waiting", reason: null, result: null });
    let readyResolve;
    const ready = new Promise((resolve) => { readyResolve = resolve; });
    const finish = (state, reason, result) => {
      status = Object.freeze({ state, reason: reason === undefined ? null : reason, result: result || null });
      readyResolve(status);
    };

    const run = ([strategyStatus, stationsStatus, graphResult]) => {
      if (stopped) return;
      const skip = skipReasonOf(strategyStatus, stationsStatus, graphResult);
      const birth = deps.worldBirth || null;
      if (skip !== null) {
        logger.log(`startForces: skipped ${skip}`);
        finish("skipped", skip);
        return;
      }
      const repos = [deps.fleets, deps.strategy, deps.stations, deps.world];
      if (!repos.every((s) => s && s.repository) || !deps.strategy.registry) {
        logger.log("startForces: skipped repository_unavailable");
        finish("skipped", "repository_unavailable");
        return;
      }
      if (!birth || birth.fresh !== true) {
        seedNow(graphResult.graph, birth);
        return;
      }
      const check = () => {
        if (stopped) return;
        const state = worldSeedStateOf(deps.world);
        if (WORLD_SEED_PENDING.includes(state)) {
          if (poller === null) {
            poller = createPoller({ label: "startForces:worldSeed", runPass: check, intervalMs: S.worldSeedPollMs,
              now: () => clock.now(), setTimer: deps.setTimer, onError: (err) => {
                logger.log(`startForces: world seed check failed ${messageOf(err)}`);
              } });
            poller.start();
          }
          return;
        }
        if (poller !== null) poller.stop();
        if (!WORLD_SEED_READY.includes(state)) {
          logger.log(`startForces: skipped world_seed_${state}; next start retries`);
          finish("skipped", `world_seed_${state}`);
          return;
        }
        seedNow(graphResult.graph, birth);
      };
      check();
    };

    const seedNow = (graph, birth) => {
      const r = runStartForcesSeed({ store: persistence.store, journal: persistence.journal, fleets: deps.fleets,
        strategy: deps.strategy, stations: deps.stations, world: deps.world, graph,
        worldSeed: persistence.worldSeed, worldBirth: birth, clock, settings, valueOf: hullValues.valueOf,
        virtualCorpFor: deps.virtualCorpFor });
      if (stopped) return;
      if (!r.ok) {
        metric("failed", 1);
        logger.log(`startForces: failed ${r.reason}${r.detail ? ` (${r.detail})` : ""}; next start retries`);
        finish("failed", r.reason);
        return;
      }
      for (const name of COUNTER_NAMES) metric(name, r[name]);
      logger.log(summaryLine(r, birth && birth.fresh === true));
      if (r.seeded > 0) {
        const shown = r.perFaction.slice(0, MAX_FACTION_ENTRIES)
          .map((p) => `f${p.factionId}:${p.fleets}/${p.ships}/${p.capitals}`);
        const more = r.perFaction.length - shown.length;
        logger.log(`startForces: seeded ${shown.join(" ")}${more > 0 ? ` +${more}` : ""}`);
      }
      if (r.failed > 0) logger.log(`startForces: failed ${r.failedDetail.join(", ")}; next start retries`);
      finish(r.state, null, r);
    };

    Promise.all([readyOf(deps.strategy), readyOf(deps.stations), readyOf(deps.graph)])
      .then(run)
      .catch((err) => {
        if (stopped) return;
        logger.log(`startForces: failed ${messageOf(err)}; next start retries`);
        finish("failed", "START_FORCES_THREW");
      });

    const startForces = Object.freeze({
      getStatus: () => status,
      whenReady: () => ready,
      stop(reason) {
        if (stopped) return;
        stopped = true;
        if (poller !== null) poller.stop();
        finish("stopped", reason === undefined ? null : String(reason));
      },
    });
    return { ok: true, startForces };
  } catch (err) {
    return { ok: false, reason: "START_FORCES_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startStartForces, seedSettingsOf };
