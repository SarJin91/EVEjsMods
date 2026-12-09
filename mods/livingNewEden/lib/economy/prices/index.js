"use strict";

const { createPoller } = require("../../presence/poller");
const catalog = require("./catalog");
const repository = require("./repository");
const { BASE_PERMILLE } = require("./model");
const { DAY_MS } = require("./schema");
const { createPricesService, COUNTER_NAMES } = require("./service");
const pricesView = require("./view");
const { itemLabels } = require("./labels");
const { sharedTexts } = require("../../i18n/content");

const INT_KEYS = Object.freeze(["passMs", "maxPassMs", "windowDays", "minIndexPermille", "maxIndexPermille",
  "smoothingPermille", "maxStepPermille", "supplyWeightPermille", "demandWeightPermille", "demandRefUnits",
  "warWeightHullPermille", "warWeightAmmoPermille", "warWeightMineralPermille", "warRefIsk", "maxStockRows",
  "maxRegionsPerPass", "maxIndexRows", "historyDays", "pruneBatch", "newsThresholdPermille", "newsCooldownDays",
  "newsMaxPerPass"]);
const POSITIVE_KEYS = Object.freeze(["passMs", "maxPassMs", "windowDays", "minIndexPermille", "maxIndexPermille",
  "smoothingPermille", "maxStepPermille", "demandRefUnits", "warRefIsk", "maxStockRows", "maxRegionsPerPass",
  "maxIndexRows", "historyDays", "pruneBatch", "newsThresholdPermille", "newsMaxPerPass"]);
const VIEW_KEYS = Object.freeze(["pageRows", "topMovers", "flowDays"]);

const messageOf = (err) => String((err && err.message) || err).slice(0, 160);
const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;
const EMPTY_SNAPSHOT = Object.freeze({ get: () => undefined, has: () => false, size: 0, keys: () => [].values(),
  values: () => [].values(), entries: () => [].values(), forEach() {}, [Symbol.iterator]: () => [].values() });

function settingsOf(config) {
  const C = config && config.prices;
  if (!C || typeof C !== "object") return { ok: false, detail: "prices missing" };
  for (const key of ["enabled", "mineralDemandFromHulls", "newsEnabled"]) {
    if (typeof C[key] !== "boolean") return { ok: false, detail: `prices.${key}` };
  }
  for (const key of INT_KEYS) {
    if (!isAmount(C[key])) return { ok: false, detail: `prices.${key}` };
  }
  for (const key of POSITIVE_KEYS) {
    if (!isPositiveInt(C[key])) return { ok: false, detail: `prices.${key}` };
  }
  if (C.minIndexPermille > BASE_PERMILLE || C.maxIndexPermille < BASE_PERMILLE) {
    return { ok: false, detail: "prices.minIndexPermille/maxIndexPermille" };
  }
  const V = C.view;
  if (!V || typeof V !== "object") return { ok: false, detail: "prices.view" };
  for (const key of VIEW_KEYS) {
    if (!isPositiveInt(V[key])) return { ok: false, detail: `prices.view.${key}` };
  }
  return { ok: true, settings: Object.freeze({ enabled: C.enabled, mineralDemandFromHulls: C.mineralDemandFromHulls,
    newsEnabled: C.newsEnabled, ...Object.fromEntries(INT_KEYS.map((k) => [k, C[k]])),
    view: Object.freeze(Object.fromEntries(VIEW_KEYS.map((k) => [k, V[k]]))) }) };
}

const offLabels = () => {
  try {
    return pricesView.labelsOf(sharedTexts());
  } catch (_err) {
    return {};
  }
};

function createUnavailablePrices(reason, detail) {
  const why = String(reason || "PRICES_UNAVAILABLE");
  const status = Object.freeze({ state: "off", reason: why, ...(detail ? { detail: String(detail) } : {}),
    lastPassAt: null, lastPassMs: null, lastReadMs: null, regionsCursor: null, rows: 0, passes: 0, truncatedReads: 0,
    truncated: false, counters: Object.freeze(Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]))) });
  const off = Object.freeze({ ok: false, reason: "PRICES_OFF" });
  return Object.freeze({
    indexOf: () => BASE_PERMILLE,
    snapshot: () => EMPTY_SNAPSHOT,
    listRegion: () => off,
    topMovers: () => off,
    historyOf: () => off,
    newsAfter: () => off,
    viewData: () => pricesView.buildPricesView(null, { state: "off", reason: why, labels: offLabels() }),
    viewCacheKey: () => "pxoff",
    getStatus: () => status,
    stop() {},
  });
}

function startPrices(deps) {
  try {
    const { config, persistence, clock } = deps || {};
    const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const C = config && config.prices;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!persistence || persistence.ok !== true || !persistence.store
      || typeof persistence.store.transaction !== "function") {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") return { ok: false, reason: "PRICES_START_FAILED", detail: "clock" };
    const parsed = settingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "PRICES_START_FAILED", detail: parsed.detail };
    const S = parsed.settings;
    const store = persistence.store;
    const service = createPricesService({ store, settings: S, clock, telemetry: deps.telemetry || null,
      nowMs: deps.nowMs, getLossReplacement: deps.getLossReplacement, getStationRepository: deps.getStationRepository,
      getGraph: deps.getGraph });
    const loaded = store.transaction("prices.load", (db) => repository.listAllInTx(db, S.maxIndexRows));
    if (!loaded || loaded.ok !== true || !loaded.value || loaded.value.ok !== true) {
      return { ok: false, reason: "PRICES_START_FAILED",
        detail: `load ${String((loaded && (loaded.reason || (loaded.value && loaded.value.reason))) || "tx")}` };
    }
    service.load(loaded.value.rows, loaded.value.truncated);
    if (loaded.value.truncated) {
      logger.log(`prices: index has more than ${S.maxIndexRows} rows - the snapshot is truncated`);
    }
    const poller = createPoller({ label: "prices:pass", runPass: () => {
      service.runPass();
    }, intervalMs: S.passMs, now: () => clock.now(), setTimer: deps.setTimer,
    onError: (err) => logger.log(`prices: pass threw - ${messageOf(err)}`) });
    const started = poller.start();
    if (!started.ok) {
      service.stop("start_failed");
      return { ok: false, reason: "PRICES_START_FAILED", detail: `poller ${started.reason}` };
    }
    logger.log(`prices: running rows=${loaded.value.rows.length} passMs=${S.passMs} `
      + `maxRegionsPerPass=${S.maxRegionsPerPass}`);

    const off = () => ({ ok: false, reason: "PRICES_OFF" });
    const bad = (detail) => ({ ok: false, reason: "PRICES_INVALID_INPUT", detail });
    const today = () => Math.floor(clock.now() / DAY_MS);
    const readTx = (label, fn) => {
      const r = store.transaction(label, fn);
      if (!r || r.ok !== true) return { ok: false, reason: "PRICES_READ_FAILED", detail: String((r && r.reason) || "tx") };
      return r.value;
    };
    const graphOf = () => {
      try {
        return typeof deps.getGraph === "function" ? deps.getGraph() : null;
      } catch (_err) {
        return null;
      }
    };
    const viewData = () => {
      const labels = offLabels();
      if (!service.isOn()) {
        return pricesView.buildPricesView(null, { state: "off", reason: "PRICES_STOPPED", labels });
      }
      const t0 = typeof deps.nowMs === "function" ? deps.nowMs() : performance.now();
      try {
        const snap = service.snapshot();
        const cells = pricesView.pickCells(snap, S.view.pageRows);
        const data = readTx("prices.view", (db) => pricesView.readViewInTx(db, { today: today(),
          pageRows: S.view.pageRows, topMovers: S.view.topMovers, flowDays: S.view.flowDays, cells,
          newsEnabled: S.newsEnabled }));
        const graph = graphOf();
        let items = {};
        try {
          items = itemLabels(sharedTexts(), pricesView.codesOf(data));
        } catch (_err) {
          items = {};
        }
        return pricesView.buildPricesView(data, { state: "on", labels, items, pageRows: S.view.pageRows,
          regionName: (id) => (graph && typeof graph.getRegionName === "function" ? graph.getRegionName(id) : null),
          snapshotRows: snap.size, truncated: service.getStatus().truncated });
      } catch (err) {
        return pricesView.buildPricesView({ ok: false, reason: messageOf(err) }, { state: "on", labels });
      } finally {
        const t1 = typeof deps.nowMs === "function" ? deps.nowMs() : performance.now();
        service.observe("prices.viewMs", Math.max(0, t1 - t0));
      }
    };
    const facade = Object.freeze({
      indexOf: (regionId, commodity) => service.indexOf(regionId, commodity),
      snapshot: () => (service.isOn() ? service.snapshot() : EMPTY_SNAPSHOT),
      listRegion(regionId) {
        if (!service.isOn()) return off();
        if (!isAmount(regionId)) return bad("regionId");
        const r = readTx("prices.listRegion", (db) => repository.listRegionInTx(db, regionId,
          catalog.COMMODITIES.length));
        if (!r || r.ok !== true) return r;
        return { ok: true, rows: r.rows.map((x) => Object.freeze({ commodity: x.commodity,
          indexPermille: x.indexPermille, targetPermille: x.targetPermille, supplyPermille: x.supplyPermille,
          demandPermille: x.demandPermille, warPermille: x.warPermille, updatedAt: x.updatedAt })) };
      },
      topMovers(query) {
        if (!service.isOn()) return off();
        const q = query && typeof query === "object" ? query : {};
        if (!isPositiveInt(q.sinceDays)) return bad("sinceDays");
        if (!isPositiveInt(q.limit)) return bad("limit");
        const days = Math.min(q.sinceDays, S.historyDays);
        const limit = Math.min(q.limit, S.maxIndexRows);
        return readTx("prices.topMovers", (db) => repository.moversInTx(db, Math.max(0, today() - days + 1), limit));
      },
      historyOf(regionId, commodity, days) {
        if (!service.isOn()) return off();
        if (!isAmount(regionId)) return bad("regionId");
        if (!catalog.isCommodity(commodity)) return bad("commodity");
        if (!isPositiveInt(days)) return bad("days");
        const n = Math.min(days, S.historyDays);
        return readTx("prices.history", (db) => repository.historyInTx(db, regionId, commodity,
          Math.max(0, today() - n + 1), n));
      },
      newsAfter(afterSeq, limit, minAt) {
        if (!service.isOn()) return off();
        if (S.newsEnabled !== true) return { ok: false, reason: "PRICES_NEWS_OFF" };
        const since = minAt === undefined ? 0 : minAt;
        if (!isAmount(afterSeq)) return bad("afterSeq");
        if (!isPositiveInt(limit)) return bad("limit");
        if (!isAmount(since)) return bad("minAt");
        const r = readTx("prices.news", (db) => repository.newsAfterInTx(db, afterSeq, since, limit));
        if (!r || r.ok !== true) return r;
        const events = r.rows.map((x) => Object.freeze({ key: x.factKey, seq: x.seq, kind: x.kind,
          regionId: x.regionId, commodity: x.commodity, day: x.day, fromPermille: x.fromPermille,
          toPermille: x.toPermille, deltaPermille: x.deltaPermille, at: x.at }));
        return { ok: true, events, next: events.length > 0 ? events[events.length - 1].seq : afterSeq };
      },
      viewData,
      viewCacheKey: () => (service.isOn() ? `px${service.getPasses()}:${Math.floor(clock.now() / S.passMs)}`
        : "pxoff"),
      getStatus: () => service.getStatus(),
      runPass: () => service.runPass(),
      stop(reason) {
        if (!service.isOn()) return;
        poller.stop();
        service.stop(reason);
      },
    });
    return { ok: true, prices: facade };
  } catch (err) {
    return { ok: false, reason: "PRICES_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { settingsOf, startPrices, createUnavailablePrices };
