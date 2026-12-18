"use strict";

const { isModuleEnabled } = require("../../config");
const { createPoller } = require("../presence/poller");
const { createHullValueTable } = require("../economy/treasury/hullValues");
const { createRecipeTable, recipeParamsOf } = require("../economy/production/recipes");
const { REF_PRICE_MILLI, HULL_VALUE_FACTOR_PERMILLE } = require("../economy/data/mineralRefPrices");
const rules = require("./insuranceRules");
const poolRepository = require("./poolRepository");
const { createLossReplacementService, COUNTER_NAMES } = require("./service");
const { createFleetLedger } = require("./fleetLedger");
const { createCapsuleerInsurance } = require("./capsuleerInsurance");
const { DAY_MS, ACTOR } = require("./schema");
const { demandInTx, actorTotalsInTx, regionLossInTx } = require("./ledgerReads");
const lossView = require("./view");
const { FLAG_KEYS: POPULATION_FLAG_KEYS } = require("../population/corps/lossCover");
const { sharedTexts } = require("../i18n/content");

const INT_KEYS = Object.freeze(["passMs", "maxPassMs", "retentionDays", "pruneBatch", "maxBufferRows"]);
const INSURANCE_KEYS = Object.freeze(["premiumPermille", "payoutPermille", "burnPermille", "poolCapIsk"]);
const VIEW_KEYS = Object.freeze(["pageRows", "topRegions"]);

const messageOf = (err) => String((err && err.message) || err).slice(0, 160);
const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;
const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;

function settingsOf(config) {
  const C = config && config.lossReplacement;
  if (!C || typeof C !== "object") return { ok: false, detail: "lossReplacement missing" };
  for (const key of ["enabled", "fleetLedgerEnabled"]) {
    if (typeof C[key] !== "boolean") return { ok: false, detail: `lossReplacement.${key}` };
  }
  for (const key of INT_KEYS) {
    if (!isPositiveInt(C[key])) return { ok: false, detail: `lossReplacement.${key}` };
  }
  const I = C.insurance;
  if (!I || typeof I !== "object") return { ok: false, detail: "lossReplacement.insurance" };
  for (const key of INSURANCE_KEYS) {
    if (!isAmount(I[key])) return { ok: false, detail: `lossReplacement.insurance.${key}` };
  }
  for (const key of ["premiumPermille", "payoutPermille", "burnPermille"]) {
    if (I[key] > 1000) return { ok: false, detail: `lossReplacement.insurance.${key}` };
  }
  const insurance = Object.freeze(Object.fromEntries(INSURANCE_KEYS.map((k) => [k, I[k]])));
  const K = C.capsuleers;
  if (!K || typeof K !== "object" || typeof K.enabled !== "boolean") {
    return { ok: false, detail: "lossReplacement.capsuleers.enabled" };
  }
  const V = C.view;
  if (!V || typeof V !== "object") return { ok: false, detail: "lossReplacement.view" };
  for (const key of VIEW_KEYS) {
    if (!isPositiveInt(V[key])) return { ok: false, detail: `lossReplacement.view.${key}` };
  }
  if (!C.demand || typeof C.demand !== "object" || !isPositiveInt(C.demand.maxRows)) {
    return { ok: false, detail: "lossReplacement.demand.maxRows" };
  }
  const P = C.population && typeof C.population === "object" ? C.population : {};
  return { ok: true, settings: Object.freeze({ enabled: C.enabled, fleetLedgerEnabled: C.fleetLedgerEnabled,
    ...Object.fromEntries(INT_KEYS.map((k) => [k, C[k]])), insurance,
    capsuleers: Object.freeze({ enabled: K.enabled }),
    view: Object.freeze(Object.fromEntries(VIEW_KEYS.map((k) => [k, V[k]]))),
    demand: Object.freeze({ maxRows: C.demand.maxRows }),
    populationOn: POPULATION_FLAG_KEYS.some((k) => P[k] === true) }) };
}

function createUnavailableLossReplacement(reason, detail) {
  const why = String(reason || "LOSS_REPLACEMENT_UNAVAILABLE");
  const status = Object.freeze({ state: "off", reason: why, ...(detail ? { detail: String(detail) } : {}),
    bufferRows: 0, bufferDropped: 0, lastPass: null, fleetLedger: false,
    counters: Object.freeze(Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]))) });
  const refusal = Object.freeze({ ok: false, reason: why });
  const off = Object.freeze({ ok: false, reason: "LOSS_REPLACEMENT_OFF" });
  return Object.freeze({
    getStatus: () => status,
    noteLedger: () => refusal,
    applyPoolDeltaInTx: () => off,
    readPoolInTx: () => off,
    getCapsuleerInsurance: () => null,
    noteCapsuleerBuys: () => refusal,
    replacementDemand: () => off,
    regionLossTotals: () => off,
    rules,
    insurance: null,
    stop() {},
  });
}

function mountListeners(repository, ledger) {
  if (!repository || typeof repository.setLossListener !== "function"
    || typeof repository.setReplenishListener !== "function") {
    return { ok: false, reason: "no_repository" };
  }
  const loss = repository.setLossListener(ledger.onLoss);
  if (!loss || loss.ok !== true) return { ok: false, reason: (loss && loss.reason) || "no_result" };
  const replenish = repository.setReplenishListener(ledger.onReplenish);
  if (!replenish || replenish.ok !== true) {
    repository.setLossListener(null);
    return { ok: false, reason: (replenish && replenish.reason) || "no_result" };
  }
  return { ok: true };
}

function capsuleerInsuranceOf(deps, config, S, service) {
  const maxIskBalance = config.capsuleers && config.capsuleers.maxIskBalance;
  if (!Number.isSafeInteger(maxIskBalance) || maxIskBalance <= 0) {
    return { insurance: null, note: "unavailable:capsuleers_config" };
  }
  let corps = null;
  try {
    corps = typeof deps.getCapsuleerCorps === "function" ? deps.getCapsuleerCorps() : null;
  } catch (_err) {
    corps = null;
  }
  if (!corps) return { insurance: null, note: "unavailable:no_corps" };
  try {
    return { insurance: createCapsuleerInsurance({ insurance: S.insurance, corps, maxIskBalance,
      getGraph: deps.getGraph, bump: service.bump, getSurvival: deps.getSurvival }), note: "on" };
  } catch (err) {
    return { insurance: null, note: `unavailable:${messageOf(err)}` };
  }
}

function startLossReplacement(deps) {
  try {
    const { config, persistence, clock } = deps || {};
    const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const C = config && config.lossReplacement;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!isModuleEnabled(config, "fleets")) return { ok: false, reason: "dependency_disabled:fleets" };
    if (!persistence || persistence.ok !== true || !persistence.store
      || typeof persistence.store.transaction !== "function") {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "LOSS_REPLACEMENT_START_FAILED", detail: "clock" };
    }
    const parsed = settingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "LOSS_REPLACEMENT_START_FAILED", detail: parsed.detail };
    const S = parsed.settings;
    let hullValues;
    try {
      const recipes = createRecipeTable(deps.recipesData || require("../economy/data/hullRecipes"),
        recipeParamsOf(config.production), deps.industryCatalog || undefined);
      hullValues = createHullValueTable(recipes, REF_PRICE_MILLI, HULL_VALUE_FACTOR_PERMILLE);
    } catch (err) {
      return { ok: false, reason: "LOSS_REPLACEMENT_START_FAILED", detail: `hull values: ${messageOf(err)}` };
    }
    const service = createLossReplacementService({ store: persistence.store, settings: S, clock,
      telemetry: deps.telemetry || null, nowMs: deps.nowMs });
    const poller = createPoller({ label: "lossReplacement:flush", runPass: () => {
      service.runPass();
    }, intervalMs: S.passMs, now: () => clock.now(), setTimer: deps.setTimer,
    onError: (err) => logger.log(`lossReplacement: pass threw - ${messageOf(err)}`) });
    const started = poller.start();
    if (!started.ok) {
      service.stop("start_failed");
      return { ok: false, reason: "LOSS_REPLACEMENT_START_FAILED", detail: `poller ${started.reason}` };
    }
    const repository = S.fleetLedgerEnabled === true && typeof deps.getFleetRepository === "function"
      ? deps.getFleetRepository() : null;
    let fleetLedger = false;
    let ledgerNote = "off";
    let capsuleerInsurance = null;
    let insuranceNote = "off";
    if (S.capsuleers.enabled === true) {
      const made = capsuleerInsuranceOf(deps, config, S, service);
      capsuleerInsurance = made.insurance;
      insuranceNote = made.note;
    }
    if (S.fleetLedgerEnabled === true) {
      const ledger = createFleetLedger({ hullValues, getGraph: deps.getGraph, bump: service.bump,
        ...(capsuleerInsurance ? { onCapsuleerLoss: capsuleerInsurance.onFleetLossInTx } : {}) });
      const mounted = mountListeners(repository, ledger);
      fleetLedger = mounted.ok;
      ledgerNote = mounted.ok ? "on" : `unavailable:${mounted.reason}`;
    } else if (capsuleerInsurance) insuranceNote = "unavailable:fleet_ledger_off";
    if (capsuleerInsurance && !fleetLedger) {
      capsuleerInsurance = null;
      if (insuranceNote === "on") insuranceNote = `unavailable:fleet_ledger_${ledgerNote}`;
    }
    if (capsuleerInsurance) service.setPolicyPruner(capsuleerInsurance.pruneInTx);
    logger.log(`lossReplacement: running fleetLedger=${ledgerNote} retentionDays=${S.retentionDays}`
      + `${S.capsuleers.enabled === true ? ` capsuleerInsurance=${insuranceNote}` : ""}`);
    let stopped = false;
    const capsuleerStatus = () => {
      let brokeCorps = null;
      try {
        const caps = typeof deps.getCapsuleers === "function" ? deps.getCapsuleers() : null;
        const st = caps && typeof caps.getStatus === "function" ? caps.getStatus() : null;
        brokeCorps = st && Number.isSafeInteger(st.brokeCorps) ? st.brokeCorps : null;
      } catch (_err) {
        brokeCorps = null;
      }
      return Object.freeze({ insurance: stopped ? "off" : insuranceNote, brokeCorps });
    };
    const populationStatus = () => {
      let st = null;
      try {
        const pop = typeof deps.getPopulation === "function" ? deps.getPopulation() : null;
        st = pop && typeof pop.getStatus === "function" ? pop.getStatus() : null;
      } catch (_err) {
        st = null;
      }
      const corps = st && st.corps && typeof st.corps === "object" ? st.corps : null;
      return Object.freeze({ lossCover: (corps && corps.lossCover) || null, wallets: (st && st.wallets) || null });
    };
    const fromDayOf = (days) => Math.max(0, Math.floor(clock.now() / DAY_MS) - days + 1);
    const readTx = (label, fn) => {
      const r = persistence.store.transaction(label, fn);
      if (!r || r.ok !== true) return { ok: false, reason: String((r && r.reason) || "LOSS_REPLACEMENT_READ_FAILED") };
      return r.value;
    };
    function replacementDemand(query) {
      if (stopped) return { ok: false, reason: "LOSS_REPLACEMENT_OFF" };
      const q = query && typeof query === "object" ? query : {};
      if (!isPositiveInt(q.sinceDays)) return { ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail: "sinceDays" };
      const regionId = q.regionId === undefined || q.regionId === null ? null : q.regionId;
      if (regionId !== null && !isAmount(regionId)) {
        return { ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail: "regionId" };
      }
      const days = Math.min(q.sinceDays, S.retentionDays);
      const r = readTx("lossReplacement.demand", (db) => demandInTx(db, fromDayOf(days), regionId, S.demand.maxRows));
      if (!r || r.ok !== true) return r || { ok: false, reason: "LOSS_REPLACEMENT_READ_FAILED" };
      return { ok: true, days, rows: r.rows, truncated: r.truncated };
    }
    function regionLossTotals(query) {
      if (stopped) return { ok: false, reason: "LOSS_REPLACEMENT_OFF" };
      const q = query && typeof query === "object" ? query : {};
      if (!isPositiveInt(q.sinceDays)) return { ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail: "sinceDays" };
      const days = Math.min(q.sinceDays, S.retentionDays);
      const r = readTx("lossReplacement.regionLoss", (db) => regionLossInTx(db, fromDayOf(days), S.demand.maxRows));
      if (!r || r.ok !== true) return r || { ok: false, reason: "LOSS_REPLACEMENT_READ_FAILED" };
      return { ok: true, days, rows: r.rows, truncated: r.truncated };
    }
    function factionTotalsInTx(tx) {
      if (stopped) return { ok: false, reason: "LOSS_REPLACEMENT_OFF" };
      const r = actorTotalsInTx(tx, fromDayOf(S.retentionDays + 1), ACTOR.FACTION);
      return r.ok ? { ok: true, sinceDays: S.retentionDays + 1, totals: r.totals } : r;
    }
    const insuranceBlocked = rules.insuranceBlockedBy(deps.getSurvival);
    const labels = () => lossView.labelsOf(sharedTexts());
    const getViewData = () => {
      if (stopped) return lossView.buildLossView(null, { state: "off", labels: labels() });
      const today = Math.floor(clock.now() / DAY_MS);
      const snapshot = readTx("lossReplacement.view", (db) => lossView.readViewInTx(db, { today,
        fromDay: fromDayOf(S.retentionDays + 1), pageRows: S.view.pageRows, topRegions: S.view.topRegions,
        readBankruptcies: deps.readBankruptcies }));
      const graph = typeof deps.getGraph === "function" ? deps.getGraph() : null;
      const wallets = S.populationOn ? populationStatus().wallets : null;
      return lossView.buildLossView(snapshot, { state: "on", labels: labels(), pageRows: S.view.pageRows,
        regionName: (id) => (graph && typeof graph.getRegionName === "function" ? graph.getRegionName(id) : null),
        brokeCorps: S.capsuleers.enabled === true ? capsuleerStatus().brokeCorps : null,
        walletIncome: wallets ? wallets.income : null, insurance: insuranceBlocked() ? "off - outlands" : null });
    };
    const view = lossView.registerLossView({ views: deps.views || null, log: (line) => logger.log(line),
      cacheKey: () => `lr${stopped ? "x" : Math.floor(clock.now() / S.passMs)}`, getData: getViewData });
    const facade = Object.freeze({
      getStatus: () => service.getStatus({ fleetLedger,
        ...(S.capsuleers.enabled === true ? { capsuleers: capsuleerStatus() } : {}),
        ...(S.populationOn ? { population: populationStatus() } : {}) }),
      replacementDemand,
      regionLossTotals,
      factionTotalsInTx,
      labels,
      getCapsuleerInsurance: () => (stopped ? null : capsuleerInsurance),
      noteCapsuleerBuys: (list) => {
        if (stopped || !capsuleerInsurance) return { ok: false, reason: "LOSS_REPLACEMENT_OFF" };
        capsuleerInsurance.noteBuys(list);
        return { ok: true };
      },
      noteLedger: (row) => service.noteLedger(row),
      applyPoolDeltaInTx: (tx, pool, delta, at, expectedVersion) => (stopped
        ? { ok: false, reason: "LOSS_REPLACEMENT_OFF" }
        : poolRepository.applyPoolDeltaInTx(tx, pool, delta, at, expectedVersion)),
      readPoolInTx: (tx, pool) => (stopped ? { ok: false, reason: "LOSS_REPLACEMENT_OFF" }
        : poolRepository.readPoolInTx(tx, pool)),
      rules,
      insurance: S.insurance,
      runPass: () => service.runPass(),
      stop(reason) {
        if (stopped) return;
        stopped = true;
        if (fleetLedger && repository) {
          try {
            repository.setLossListener(null);
            repository.setReplenishListener(null);
          } catch (_err) {
          }
          fleetLedger = false;
        }
        poller.stop();
        if (view) view.unregister();
        service.stop(reason);
      },
    });
    return { ok: true, lossReplacement: facade };
  } catch (err) {
    return { ok: false, reason: "LOSS_REPLACEMENT_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { settingsOf, startLossReplacement, createUnavailableLossReplacement };
